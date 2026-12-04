-- Direct Team League notices share a booking fingerprint from enqueue to readback.
create function private.native_team_league_notice_booking(p_fixture jsonb)
returns jsonb language sql stable set search_path='' as $$
  select case
    when p_fixture->'games'='[]'::jsonb
      and jsonb_typeof(p_fixture->'startsAt')='string'
      and p_fixture->>'startsAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$'
      and pg_input_is_valid(p_fixture->>'startsAt','timestamp with time zone')
      and jsonb_typeof(p_fixture->'court')='string'
      and char_length(btrim(p_fixture->>'court')) between 1 and 120
      and jsonb_typeof(p_fixture->'durationMinutes')='number'
      and p_fixture->>'durationMinutes' ~ '^([1-9][0-9]{0,2}|1[0-3][0-9]{2}|14[0-3][0-9]|1440)$'
      and p_fixture->>'homeTeamId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      and p_fixture->>'awayTeamId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      and p_fixture->>'homeTeamId'<>p_fixture->>'awayTeamId'
    then jsonb_build_object(
      'startsAt',to_char((p_fixture->>'startsAt')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'court',btrim(p_fixture->>'court'),'durationMinutes',p_fixture->'durationMinutes',
      'homeTeamId',p_fixture->'homeTeamId','awayTeamId',p_fixture->'awayTeamId')
  end
$$;

create function private.native_team_league_fixture_recipients(p_teams jsonb,p_fixture jsonb)
returns table(player_id bigint,email text) language sql stable set search_path='' as $$
  with sides as (
    select team.value
    from jsonb_array_elements(case when jsonb_typeof(p_teams)='array' then p_teams else '[]'::jsonb end) team
    where team.value->>'id' in (p_fixture->>'homeTeamId',p_fixture->>'awayTeamId')
  ), members as (
    select member.value->>'id' id
    from sides
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(sides.value->'players')='array' then sides.value->'players' else '[]'::jsonb end
    ) member
    where (select count(*)=2 and count(distinct value->>'id')=2 from sides)
  )
  select distinct p.id,lower(btrim(p.email))
  from members join public.players p on p.id=case
    when members.id ~ '^[1-9][0-9]{0,18}$' and pg_input_is_valid(members.id,'bigint')
    then members.id::bigint end
  where p.approved is true and p.account_type='player'
    and btrim(p.email) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and not exists(select 1 from public.players other
      where other.id<>p.id and lower(btrim(other.email))=lower(btrim(p.email)))
    and exists(
      select 1 from auth.users u
      where lower(btrim(u.email))=lower(btrim(p.email))
        and u.deleted_at is null and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
        and (u.banned_until is null or u.banned_until<now())
        and not exists(select 1 from auth.users other where other.id<>u.id and other.deleted_at is null
          and lower(btrim(other.email))=lower(btrim(u.email)))
    )
$$;

create function private.native_team_league_fixture_notice_is_current(p_notice public.push_outbox,p_now timestamptz)
returns boolean language sql stable set search_path='' as $$
  with keys as (
    select p_notice.data->>'event_id' event_id,p_notice.data->>'league_fixture_id' fixture_id,
      p_notice.data->>'league_player_id' player_id
  )
  select exists(
    select 1 from keys
    join public.calendar c on c.id=case
      when keys.event_id ~ '^[1-9][0-9]{0,18}$' and pg_input_is_valid(keys.event_id,'bigint')
      then keys.event_id::bigint end
    join private.native_team_leagues l on l.event_id=c.id
    cross join lateral jsonb_array_elements(l.fixtures) fixture
    cross join lateral (select private.native_team_league_notice_booking(fixture.value) as booking) saved
    where p_notice.type='schedule_changed' and p_notice.obsolete is false and p_notice.expires_at>p_now
      and not (p_notice.data ? 'job_id')
      and jsonb_typeof(p_notice.data->'event_id')='string'
      and jsonb_typeof(p_notice.data->'league_fixture_id')='string'
      and jsonb_typeof(p_notice.data->'league_player_id')='string'
      and keys.fixture_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' and fixture.value->>'id'=keys.fixture_id
      and p_notice.path='/events/'||keys.event_id||'?tab=Draws&match='||keys.fixture_id
      and l.state='published' and c.is_manual is true and c.is_league is true and c.is_visible is true
      and c.is_weekly is distinct from true and c.is_quick_event is distinct from true
      and c.cancelled_at is null and coalesce(c.event_status,'active')='active'
      and coalesce(c.registration_access,'public')='public' and coalesce(c.sanction_status,'approved')='approved'
      and saved.booking=p_notice.data->'league_booking' and (saved.booking->>'startsAt')::timestamptz>p_now
      and exists(select 1 from private.native_team_league_fixture_recipients(l.teams,fixture.value) recipient
        where recipient.player_id::text=keys.player_id and recipient.email=p_notice.email)
  )
$$;
revoke all on function private.native_team_league_notice_booking(jsonb),
  private.native_team_league_fixture_recipients(jsonb,jsonb),
  private.native_team_league_fixture_notice_is_current(public.push_outbox,timestamptz)
  from public,anon,authenticated,service_role;


-- Keep the installed worker RPC and its existing delivery policy.
CREATE OR REPLACE FUNCTION public.push_delivery_context(p_outbox uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE o public.push_outbox; j public.tournament_notification_jobs; c public.calendar; prefs jsonb; until_time timestamptz; valid boolean:=true; m jsonb;
BEGIN
 SELECT * INTO o FROM push_outbox WHERE id=p_outbox;
 IF o.id IS NULL OR o.obsolete OR o.expires_at<=now() THEN RETURN jsonb_build_object('skip','Notification superseded or expired'); END IF;
 IF o.type='schedule_changed' AND o.data ? 'league_fixture_id'
   AND NOT private.native_team_league_fixture_notice_is_current(o,now()) THEN
  RETURN jsonb_build_object('skip','Team League fixture notice is no longer current');
 END IF;
 prefs:=push_preferences_for_email(o.email);
 IF o.data->>'followed_event'='true' AND (prefs->>'followed_events'='false' OR NOT EXISTS(SELECT 1 FROM event_notification_follows WHERE event_id=(o.data->>'event_id')::bigint AND email=o.email AND following)) THEN RETURN jsonb_build_object('skip','Event no longer followed'); END IF;
 IF o.data ? 'job_id' THEN
  SELECT * INTO j FROM tournament_notification_jobs WHERE id=(o.data->>'job_id')::uuid;
  SELECT * INTO c FROM calendar WHERE id=j.event_id;
  valid:=j.id IS NOT NULL AND j.active AND j.revision=o.data->>'revision' AND j.expires_at>now() AND c.is_visible IS DISTINCT FROM false AND (c.sanction_status IS NULL OR c.sanction_status='approved') AND c.event_status IS DISTINCT FROM 'cancelled';
  IF j.data->>'audience'='follower' THEN
   valid:=valid AND EXISTS(SELECT 1 FROM event_notification_follows WHERE event_id=j.event_id AND email=o.email AND following)
    AND (j.type='registration_closed' OR NOT EXISTS(SELECT 1 FROM event_notification_participants(j.event_id) p WHERE p.email=o.email)) AND prefs->>'followed_events' IS DISTINCT FROM 'false';
  ELSIF j.data->>'audience'='draw-follower' THEN
   valid:=valid AND c.registration_access IS DISTINCT FROM 'private' AND EXISTS(SELECT 1 FROM event_notification_follows WHERE event_id=j.event_id AND email=o.email AND following)
    AND prefs->>'followed_events' IS DISTINCT FROM 'false';
  ELSIF j.data->>'audience' IN('participant','match') THEN
   valid:=valid AND EXISTS(SELECT 1 FROM event_notification_participants(j.event_id,nullif(j.data->>'division_id','')::uuid) p WHERE p.email=o.email);
  ELSIF j.data->>'audience'='interested' THEN
   valid:=valid AND (EXISTS(SELECT 1 FROM event_notification_participants(j.event_id) p WHERE p.email=o.email) OR (prefs->>'followed_events' IS DISTINCT FROM 'false' AND EXISTS(SELECT 1 FROM event_notification_follows WHERE event_id=j.event_id AND email=o.email AND following)));
  ELSIF j.data->>'audience'='unpaid' THEN
   valid:=valid AND EXISTS(SELECT 1 FROM event_registrations r LEFT JOIN tournament_divisions v ON v.id=r.division_id WHERE r.id=(j.data->>'registration_id')::uuid AND lower(trim(r.email))=o.email AND r.status IS DISTINCT FROM 'withdrawn' AND r.payment_status NOT IN('paid','comped','refunded') AND v.cancelled_at IS NULL AND least(coalesce(v.entries_close_at,c.registration_closes_at),coalesce(c.registration_closes_at,v.entries_close_at))=(j.data->>'deadline')::timestamptz);
  ELSIF j.data->>'audience'='award' THEN
   valid:=valid AND EXISTS(SELECT 1 FROM player_ranking_points a JOIN players p ON p.id=a.player_id WHERE a.id=(j.data->>'award_id')::uuid AND lower(trim(p.email))=o.email AND a.points=(j.data->>'points')::integer AND a.round_code=j.data->>'round' AND to_jsonb(a.reversal_of) IS NOT DISTINCT FROM nullif(j.data->'reversal','null'));
  END IF;
  IF j.type='registration_closed' AND j.data->>'audience'='follower' THEN valid:=valid AND EXISTS(SELECT 1 FROM event_notification_follows WHERE event_id=j.event_id AND email=o.email AND following AND created_at<=(j.data->>'at')::timestamptz); END IF;
  IF j.type='early_bird_ending' THEN valid:=valid AND c.early_bird_fee IS NOT NULL AND (c.registration_closes_at IS NULL OR c.registration_closes_at>now()); END IF;
  IF j.type IN('registration_open','registration_closing') THEN valid:=valid AND (c.registration_closes_at IS NULL OR c.registration_closes_at>now()); END IF;
  IF j.data ? 'field' THEN valid:=valid AND nullif(to_jsonb(c)->>(j.data->>'field'),'')::timestamptz=(j.data->>'at')::timestamptz; END IF;
  IF j.data ? 'published_revision' THEN
   valid:=valid AND coalesce(c.registration_access,'public')='public'
    AND EXISTS(SELECT 1 FROM tournament_schedules s WHERE s.event_id=j.event_id AND s.status='published' AND s.published_revision=(j.data->>'published_revision')::integer);
  END IF;
  IF j.data ? 'draw_id' THEN
   valid:=valid AND coalesce(c.registration_access,'public')='public'
    AND EXISTS(SELECT 1 FROM draws d JOIN tournament_divisions v ON v.id=d.division_id WHERE d.id=(j.data->>'draw_id')::uuid AND d.event_id=j.event_id AND d.status IN('published','in_progress','completed') AND v.cancelled_at IS NULL);
  END IF;
  IF j.data ? 'match_id' THEN
   m:=notification_match_state((j.data->>'match_id')::uuid);
   valid:=valid AND md5(m::text)=j.data->>'state' AND EXISTS(SELECT 1 FROM notification_match_recipients((j.data->>'match_id')::uuid) p WHERE p.email=o.email)
    AND EXISTS(SELECT 1 FROM draw_matches mm JOIN draws d ON d.id=mm.draw_id JOIN tournament_divisions v ON v.id=d.division_id WHERE mm.id=(j.data->>'match_id')::uuid AND d.status IN('published','in_progress','completed') AND v.cancelled_at IS NULL);
   IF j.type='match_reminder' THEN valid:=valid AND coalesce((prefs->>'reminder_minutes')::int,30)=(j.data->>'reminder_minutes')::int AND (m->>'start')::timestamptz>now() AND m->>'status' IN('pending','scheduled'); END IF;
  END IF;
  IF j.data ? 'finalisation' THEN valid:=valid AND EXISTS(SELECT 1 FROM tournament_finalisations tf WHERE tf.event_id=j.event_id AND tf.division_id=(j.data->>'division_id')::uuid AND tf.fingerprint=j.data->>'finalisation'); END IF;
  IF j.data ? 'event_details' THEN valid:=valid AND notification_event_details(to_jsonb(c))=j.data->'event_details';
  ELSIF j.data ? 'event_revision' THEN valid:=valid AND md5(jsonb_build_array(to_jsonb(c)->'start_date',to_jsonb(c)->'end_date',to_jsonb(c)->'venue',to_jsonb(c)->'registration_closes_at',to_jsonb(c)->'draw_released')::text)=j.data->>'event_revision'; END IF;
 END IF;
 IF valid IS DISTINCT FROM true THEN RETURN jsonb_build_object('skip','Tournament update is no longer relevant'); END IF;
 until_time:=greatest(o.not_before,notification_quiet_until(prefs));
 IF until_time>=coalesce(o.expires_at,o.created_at+interval '24 hours') THEN RETURN jsonb_build_object('skip','Update expires during quiet hours'); END IF;
 RETURN jsonb_build_object('defer_until',until_time,'preferences',prefs);
END $function$;
revoke all on function public.push_delivery_context(uuid) from public,anon,authenticated;
grant execute on function public.push_delivery_context(uuid) to service_role;

-- Admin announcements can report results after an event finishes.
-- Apply the announcement age limit independently of the link destination.
create or replace function messaging.notification_is_current(p_notification public.push_outbox,p_now timestamptz default now())
returns boolean language plpgsql stable set search_path='' as $function$
declare
  event_key text; event_id bigint; final_day date;
  recent boolean := coalesce(p_notification.created_at>=p_now-interval '14 days',false);
begin
  if p_now is null or p_notification.obsolete or p_notification.not_before>p_now then return false; end if;
  if p_notification.type='schedule_changed' and p_notification.data ? 'league_fixture_id' then
    return private.native_team_league_fixture_notice_is_current(p_notification,p_now);
  end if;
  if p_notification.type='admin_broadcast' then return recent; end if;
  event_key:=p_notification.data->>'event_id';
  if event_key is null or event_key !~ '^[1-9][0-9]{0,17}$' then
    event_key:=substring(p_notification.path from '^/events/([1-9][0-9]{0,17})(?:[?]|$)');
    if event_key is null and p_notification.path ~ '^/events/register[?]' then
      event_key:=substring(p_notification.path from '[?&]id=([1-9][0-9]{0,17})(?:&|$)');
    end if;
  end if;
  if event_key is not null then
    event_id:=event_key::bigint;
    select coalesce(c.end_date,c.start_date) into final_day from public.calendar c where c.id=event_id;
    if not found then return false; end if;
    if final_day is not null then return final_day>=(p_now at time zone 'Africa/Johannesburg')::date; end if;
  end if;
  return recent;
end $function$;
revoke all on function messaging.notification_is_current(public.push_outbox,timestamptz) from public,anon,authenticated,service_role;
