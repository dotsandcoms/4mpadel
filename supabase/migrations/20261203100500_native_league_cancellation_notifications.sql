-- Calendar changes before the native cancellation command closes its signup
-- records. Resolve only their exact player IDs and the applicable released roster.
create function private.native_league_cancellation_recipients(p_before public.calendar)
returns table(email text) language sql stable security definer set search_path='' as $$
  with eligible_event as (
    select p_before.id id
    where p_before.is_manual is true and p_before.is_league is true
      and p_before.is_weekly is distinct from true and p_before.is_quick_event is distinct from true
      and p_before.cancelled_at is null and coalesce(p_before.event_status,'') not in ('cancelled','canceled','withdrawn','completed','finished')
  ), team as (
    select t.event_id,t.state,t.teams
    from eligible_event e join private.native_team_leagues t on t.event_id=e.id
    where t.state in ('draft','published')
      and not exists(select 1 from private.native_club_leagues c where c.event_id=e.id)
  ), club as (
    select c.event_id,current_round.number,current_round.details,c.published_revision
    from eligible_event e join private.native_club_leagues c on c.event_id=e.id
    cross join lateral (select jsonb_array_length(c.rounds) number,c.rounds->-1 details) current_round
    where not exists(select 1 from private.native_team_leagues t where t.event_id=e.id)
      and private.native_club_league_calendar_eligible(p_before)
      and current_round.details->'number'=to_jsonb(current_round.number)
      and current_round.details->>'state' in ('draft','published')
  ), candidate_ids as (
    select request.player_id::text player_id from team
    join private.native_team_league_registration_requests request on request.event_id=team.event_id
    where request.status in ('pending','approved')
    union
    select member->>'id' from team
    cross join lateral jsonb_array_elements(team.teams) roster(team_row)
    cross join lateral jsonb_array_elements(case when jsonb_typeof(team_row->'players')='array' then team_row->'players' else '[]'::jsonb end) roster_player(member)
    where team.state='published'
    union
    select party.id::text from club
    join private.native_club_signup_requests request on request.event_id=club.event_id and request.round_number=club.number
    cross join lateral unnest(array[request.player_id,request.partner_id]) party(id)
    where request.status in ('invited','pending','approved') and request.merged_into is null
    union
    select member->>'id' from club
    cross join lateral jsonb_array_elements(case when jsonb_typeof(details->'pools')='array' then details->'pools' else '[]'::jsonb end) clubs(pool)
    cross join lateral jsonb_array_elements(case when jsonb_typeof(pool->'entries')='array' then pool->'entries' else '[]'::jsonb end) pairs(entry)
    cross join lateral jsonb_array_elements(case when jsonb_typeof(entry->'players')='array' then entry->'players' else '[]'::jsonb end) pair_player(member)
    where club.details->>'state'='published' and club.published_revision>0
  )
  select distinct lower(btrim(p.email))
  from candidate_ids candidate join public.players p on p.id=case
    when candidate.player_id ~ '^[1-9][0-9]{0,18}$'
      and (char_length(candidate.player_id)<19 or candidate.player_id collate "C"<='9223372036854775807')
    then candidate.player_id::bigint end
  where p.approved is true and p.account_type='player'
    and btrim(p.email) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and not exists(select 1 from public.players other where other.id<>p.id and lower(btrim(other.email))=lower(btrim(p.email)))
    and exists(
      select 1 from auth.users u where lower(btrim(u.email))=lower(btrim(p.email))
        and u.deleted_at is null and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
        and (u.banned_until is null or u.banned_until<now())
        and not exists(select 1 from auth.users other where other.id<>u.id and other.deleted_at is null
          and lower(btrim(other.email))=lower(btrim(u.email)))
    )
$$;

create function private.notify_native_league_cancelled() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  subject text:='Your league';
begin
  if old.is_visible is true and new.is_visible is true
    and coalesce(old.registration_access,'public')='public' and coalesce(new.registration_access,'public')='public'
    and coalesce(old.sanction_status,'approved')='approved' and coalesce(new.sanction_status,'approved')='approved' then
    subject:=coalesce(nullif(btrim(new.event_name),''),subject);
  end if;
  perform public.enqueue_push(recipient.email,'event_cancelled','League cancelled',
    subject||' has been cancelled. Open the app for details.','/events/'||new.id::text,
    jsonb_build_object('event_id',new.id::text))
  from private.native_league_cancellation_recipients(old) recipient
  where not exists(select 1 from public.event_registrations r where r.event_id=new.id
    and recipient.email in (lower(btrim(r.email)),lower(btrim(r.partner_email))));
  return new;
end $$;
create trigger notify_native_league_cancelled after update of event_status on public.calendar
  for each row when (new.event_status='cancelled' and old.event_status is distinct from 'cancelled' and new.cancelled_at is not null)
  execute function private.notify_native_league_cancelled();

-- Keep the established follower channel for everyone else. A native player
-- gets the participant notice even if they turned off follower-only updates.
create or replace function public.notify_followed_event_cancelled() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.event_status='cancelled' and old.event_status is distinct from 'cancelled' then
    perform public.enqueue_push(follower.email,'event_cancelled','Event cancelled',
      coalesce(new.event_name,'The tournament you follow')||' has been cancelled.','/events/'||new.id::text,
      jsonb_build_object('followed_event',true,'event_id',new.id))
    from (
      select distinct lower(btrim(f.email)) email from public.event_notification_follows f
      where f.event_id=new.id and f.following and nullif(btrim(f.email),'') is not null
    ) follower
    where not exists(select 1 from public.event_registrations r where r.event_id=new.id
      and follower.email in (lower(btrim(r.email)),lower(btrim(r.partner_email))))
      and not exists(select 1 from private.native_league_cancellation_recipients(old) recipient
        where new.cancelled_at is not null and recipient.email=follower.email);
  end if;
  return new;
end $$;

-- Removing a schedule on the player's behalf during cancellation is not an
-- unfollow. Keep that cancellation eligible for the existing delivery check.
create or replace function public.unfollow_removed_schedule_event() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.event_notification_follows f set following=false,created_at=now()
  where f.event_id=old.event_id and f.email=lower(btrim(old.user_email)) and f.following
    and not exists(
      select 1 from public.calendar c where c.id=old.event_id and c.is_manual is true and c.is_league is true
        and c.is_weekly is distinct from true and c.is_quick_event is distinct from true
        and c.event_status='cancelled' and c.cancelled_at between transaction_timestamp() and clock_timestamp()
        and (exists(select 1 from private.native_team_leagues t where t.event_id=c.id and t.state in ('draft','published'))
          or exists(select 1 from private.native_club_leagues l where l.event_id=c.id and l.rounds->-1->>'state' in ('draft','published')))
    );
  return old;
end $$;

revoke all on function private.native_league_cancellation_recipients(public.calendar),private.notify_native_league_cancelled(),
  public.notify_followed_event_cancelled(),public.unfollow_removed_schedule_event() from public,anon,authenticated,service_role;
