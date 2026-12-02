-- Use released Club League players in the existing broadcast preview and send.
CREATE OR REPLACE FUNCTION private.push_broadcast_audience(
 p_event_ids bigint[], p_player_ids bigint[], p_payment text, p_partner text, p_excluded_emails text[]
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.require_broadcast_admin();
 IF p_payment IS NULL OR p_payment NOT IN ('all','paid','pending') OR
    p_partner IS NULL OR p_partner NOT IN ('all','has_partner','solo') THEN
  RAISE EXCEPTION 'Invalid audience filter';
 END IF;
 IF coalesce(cardinality(p_event_ids),0) > 100 OR coalesce(cardinality(p_player_ids),0) > 1000
    OR coalesce(cardinality(p_excluded_emails),0) > 10000 THEN
  RAISE EXCEPTION 'Audience selection is too large';
 END IF;
 WITH registrations AS (
  SELECT r.* FROM public.event_registrations r
  WHERE r.event_id = ANY(p_event_ids) AND lower(coalesce(r.status,'')) <> 'withdrawn'
   AND (p_payment = 'all' OR (p_payment = 'paid') = (lower(coalesce(r.payment_status,'pending')) = 'paid'))
   AND (p_partner = 'all' OR (p_partner = 'has_partner') =
       (nullif(trim(r.partner_name),'') IS NOT NULL OR nullif(trim(r.partner_email),'') IS NOT NULL))
 ), candidates AS (
  SELECT lower(trim(address)) email FROM registrations r
  CROSS JOIN LATERAL unnest(ARRAY[r.email,r.partner_email]) address
  WHERE NOT EXISTS (
   SELECT 1 FROM public.event_registrations w WHERE w.event_id = r.event_id
    AND w.division_id IS NOT DISTINCT FROM r.division_id AND lower(w.status) = 'withdrawn'
    AND lower(trim(w.email)) = lower(trim(address))
    AND NOT EXISTS (SELECT 1 FROM public.event_registrations a WHERE a.event_id = w.event_id
     AND a.division_id IS NOT DISTINCT FROM w.division_id AND lower(trim(a.email)) = lower(trim(w.email))
     AND lower(coalesce(a.status,'')) <> 'withdrawn')
  )
  UNION
  SELECT lower(trim(t.email)) FROM public.tournament_participants t
  WHERE t.event_id = ANY(p_event_ids) AND p_payment = 'all' AND p_partner = 'all'
   AND NOT EXISTS (SELECT 1 FROM public.event_registrations w WHERE w.event_id = t.event_id
    AND lower(trim(w.email)) = lower(trim(t.email)) AND lower(w.status) = 'withdrawn'
    AND NOT EXISTS (SELECT 1 FROM public.event_registrations a WHERE a.event_id = w.event_id
     AND lower(trim(a.email)) = lower(trim(w.email)) AND lower(coalesce(a.status,'')) <> 'withdrawn'))
  UNION
  SELECT lower(trim(p.email))
  FROM unnest(p_event_ids) e(event_id)
  CROSS JOIN LATERAL jsonb_array_elements(public.get_public_native_team_league_with_pools(e.event_id)->'teams') t(team)
  CROSS JOIN LATERAL jsonb_array_elements(t.team->'players') m(member)
  JOIN public.players p ON p.id=(m.member->>'id')::bigint AND p.approved IS TRUE AND p.account_type='player'
  WHERE p_payment='all' AND p_partner='all'
  UNION
  SELECT lower(trim(p.email))
  FROM unnest(p_event_ids) e(event_id)
  CROSS JOIN LATERAL jsonb_array_elements(public.get_public_native_club_league(e.event_id)->'rounds') r(round_data)
  CROSS JOIN LATERAL jsonb_array_elements(r.round_data->'pools') b(pool)
  CROSS JOIN LATERAL jsonb_array_elements(b.pool->'entries') t(entry)
  CROSS JOIN LATERAL jsonb_array_elements(t.entry->'players') m(member)
  JOIN public.players p ON p.id=(m.member->>'id')::bigint AND p.approved IS TRUE AND p.account_type='player'
  WHERE p_payment='all' AND p_partner='all'
  UNION
  SELECT lower(trim(p.email)) FROM public.players p WHERE p.id = ANY(p_player_ids)
 ), recipients AS (
  SELECT c.email, coalesce(nullif(p.name,''), c.email) name,
   CASE WHEN p.notification_prefs->>'push_enabled' = 'false' OR p.notification_prefs->>'admin_broadcast' = 'false'
    THEN 'disabled' WHEN NOT EXISTS (SELECT 1 FROM public.player_push_tokens t
     WHERE lower(trim(t.email)) = c.email AND t.token_kind = 'expo') THEN 'no_device' ELSE 'ready' END availability
  FROM candidates c
  LEFT JOIN LATERAL (SELECT player.name, player.notification_prefs FROM public.players player
   WHERE lower(trim(player.email)) = c.email ORDER BY player.id LIMIT 1) p ON true
  WHERE c.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
   AND NOT EXISTS (SELECT 1 FROM unnest(p_excluded_emails) excluded WHERE lower(trim(excluded)) = c.email)
 ) SELECT jsonb_build_object(
  'total', count(*), 'ready', count(*) FILTER (WHERE availability = 'ready'),
  'disabled', count(*) FILTER (WHERE availability = 'disabled'),
  'no_device', count(*) FILTER (WHERE availability = 'no_device'),
  'fingerprint', md5(coalesce(string_agg(email || ':' || availability, ',' ORDER BY email),'')),
  'recipients', coalesce(jsonb_agg(to_jsonb(recipients) ORDER BY email),'[]'::jsonb)
 ) INTO result FROM recipients;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION private.push_broadcast_audience(bigint[],bigint[],text,text,text[])
  FROM PUBLIC, anon, authenticated, service_role;

-- Report native Club League evidence alongside the established event formats.
create or replace function private.admin_migration_event_evidence(
  p_event public.calendar,p_event_type text,p_provider text,p_conflict boolean
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  eligible boolean; native boolean:=false; native_type text; archived boolean:=false; archive jsonb; season jsonb;
  draw_public boolean:=false; schedule_public boolean:=false; roster_public boolean:=false; results_public boolean:=false;
  league_rows jsonb; points_sheet jsonb; points_evidence text; fallback text; state text; tournament boolean; club_owned boolean;
begin
  eligible:=p_event.is_visible is distinct from false and p_event.event_status is distinct from 'cancelled'
    and coalesce(p_event.registration_access,'public')='public'
    and (p_event.sanction_status is null or p_event.sanction_status='approved');
  tournament:=p_event.is_league is distinct from true;
  club_owned:=not tournament and exists(select 1 from private.native_club_leagues c where c.event_id=p_event.id);
  if club_owned then p_event_type:='club_league'; end if;
  if eligible and p_event.is_manual is true then
    if club_owned then
      season:=public.get_public_native_club_league(p_event.id);
      native:=season->>'source' is not distinct from 'native' and season->>'eventId'=p_event.id::text;
      native_type:='club_league';
      if native then
        with pools as (
          select p.value pool from jsonb_array_elements(season->'rounds') r
          cross join lateral jsonb_array_elements(r->'pools') p
        ), fixtures as (
          select f.value fixture from pools p cross join lateral jsonb_array_elements(p.pool->'fixtures') f
        )
        select exists(select 1 from fixtures),exists(select 1 from pools where pool->'entries'<>'[]'::jsonb),
          coalesce((select bool_and(fixture ? 'startsAt' and fixture ? 'court') from fixtures),false),
          exists(select 1 from fixtures where fixture->>'status'='played')
        into draw_public,roster_public,schedule_public,results_public;
      end if;
    elsif tournament then
      with public_draws as materialized (
        select d.id,d.status,d.scoring_rules from public.draws d
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=p_event.id
          and v.is_active is distinct from false and v.cancelled_at is null
        where d.event_id=p_event.id and d.status in ('published','in_progress','completed')
          and d.format in ('knockout','group_knockout','group_only','americano')
      )
      select exists(select 1 from public_draws),exists(
        select 1 from public_draws d join public.draw_entries e on e.draw_id=d.id and e.status='active'
        where nullif(btrim(e.player_one_name),'') is not null
        union all
        select 1 from public_draws d where jsonb_typeof(d.scoring_rules#>'{americano,players}')='array'
          and d.scoring_rules#>'{americano,players}'<>'[]'::jsonb
      ),exists(
        select 1 from public_draws d join public.draw_matches m on m.draw_id=d.id
        where (m.americano_fixture_key is not null or (m.entry_one_id is not null and m.entry_two_id is not null))
          and m.status in ('completed','retired') and (m.result_type is null or m.result_type in ('played','retirement'))
      ),exists(
        select 1 from public_draws d join public.draw_matches m on m.draw_id=d.id
        left join public.tournament_schedules s on s.event_id=p_event.id
        left join lateral (select s.published_assignments->(m.id::text) value where s.published_revision is not null) release on true
        where (m.americano_fixture_key is not null or (m.entry_one_id is not null and m.entry_two_id is not null))
          and m.status not in ('cancelled','walkover')
          and (case when s.event_id is null then isfinite(m.scheduled_start) and nullif(btrim(m.court_name),'') is not null
            else private.public_fixture_timestamp(release.value->>'scheduled_start') is not null
              and nullif(btrim(release.value->>'court_name'),'') is not null end)
      ) into draw_public,roster_public,results_public,schedule_public;
      native:=draw_public;
      native_type:=case when p_event.is_quick_event is true then 'quick_event' else 'tournament' end;
      roster_public:=roster_public or exists(
        select 1 from public.event_registrations_public e
        join public.tournament_divisions v on v.id=e.division_id and v.event_id=p_event.id
          and v.is_active is distinct from false and v.cancelled_at is null
        where e.event_id=p_event.id and lower(coalesce(e.status,''))<>'withdrawn' and nullif(btrim(e.full_name),'') is not null
      );
    elsif p_event.is_quick_event is distinct from true then
      season:=public.get_public_native_team_league_with_pools(p_event.id);
      native:=season->>'state' in ('published','completed') and season->>'eventId'=p_event.id::text;
      native:=coalesce(native,false);
      native_type:='team_league';
      if native then
        league_rows:=season->'fixtures';
        draw_public:=jsonb_typeof(league_rows)='array' and league_rows<>'[]'::jsonb;
        roster_public:=jsonb_typeof(season->'teams')='array' and season->'teams'<>'[]'::jsonb;
        if draw_public then
          select bool_and(private.public_fixture_timestamp(f->>'startsAt') is not null and nullif(btrim(f->>'court'),'') is not null),
            bool_or(jsonb_typeof(f->'games')='array' and f->'games'<>'[]'::jsonb)
          into schedule_public,results_public from jsonb_array_elements(league_rows) f;
        end if;
      end if;
    end if;
  end if;

  if eligible and not native and not p_conflict and p_provider is not null and coalesce(
    p_event.event_status in ('finished','completed') or coalesce(p_event.end_date,p_event.start_date)<(now() at time zone 'Africa/Johannesburg')::date,
    false
  ) then
    if p_event_type='tournament' and tournament then archive:=private.admin_migration_tournament_archive(p_event.id,p_provider);
    elsif p_event_type='team_league' and p_provider='940' then archive:=private.admin_migration_kitkat_archive();
    elsif p_event_type='club_league' then
      archive:=private.admin_migration_club_league_archive(p_event.id,p_provider);
      if archive->'verified' is distinct from 'true'::jsonb then archive:=null; end if;
    end if;
    archived:=case when p_event_type='club_league' then archive->'verified' is not distinct from 'true'::jsonb
      else private.admin_migration_archive_complete(archive) end;
  end if;

  if not eligible or (p_conflict and not native) then
    state:='excluded';
    fallback:='not_applicable';
  else
    state:=case when native then 'native' when archived then 'archived' when p_provider is not null then 'rankedin' else 'setup' end;
    fallback:=case when native or p_provider is null or (archived and p_event_type='club_league')
      then 'pending' else 'provider' end;
  end if;
  if state='excluded' then points_evidence:=fallback;
  elsif archive->>'points' is not null then points_evidence:=archive->>'points';
  elsif (native or p_provider is null) and lower(coalesce(nullif(btrim(p_event.sapa_status),''),'none'))='none' then
    points_evidence:='not_applicable';
  elsif native and tournament then
    points_sheet:=public.get_event_points_sheet(p_event.id);
    points_evidence:=case when jsonb_typeof(points_sheet->'divisions')='array' and points_sheet->'divisions'<>'[]'::jsonb
      then 'published' else 'pending' end;
  else points_evidence:=fallback; end if;

  return jsonb_build_object('state',state,'eventType',case when native then native_type else p_event_type end,
    'archiveUpdatedAt',archive->>'updatedAt',
    'evidence',jsonb_build_object(
      'draw',case when draw_public then 'published' when archive->'draw'='true'::jsonb then 'archived' else fallback end,
      'schedule',case when schedule_public then 'published'
        when archive->>'scheduleStatus'='withheld' then 'not_applicable'
        when archive->>'scheduleStatus'='partial' then 'pending'
        when archive->'schedule'='true'::jsonb then 'archived' else fallback end,
      'roster',case when roster_public and state<>'excluded' then 'published' when archive->'roster'='true'::jsonb then 'archived' else fallback end,
      'results',case when results_public then 'published' when archive->'results'='true'::jsonb then 'archived' else fallback end,
      'points',points_evidence));
end $$;

revoke all on function private.admin_migration_event_evidence(public.calendar,text,text,boolean)
  from public,anon,authenticated,service_role;
