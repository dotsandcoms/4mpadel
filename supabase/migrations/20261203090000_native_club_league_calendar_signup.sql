-- Calendar participation reads open Club League requests across all events by player.
create index native_club_calendar_active_player_requests
  on private.native_club_signup_requests(player_id,event_id,round_number)
  where merged_into is null and status in ('invited','pending','approved');
create index native_club_calendar_active_partner_requests
  on private.native_club_signup_requests(partner_id,event_id,round_number)
  where merged_into is null and status in ('invited','pending','approved');

create or replace function public.get_my_calendar_participation()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor_player_id bigint:=private.native_team_league_registration_player(false);
  address text:=lower(btrim(auth.email()));
  local_day date:=(statement_timestamp() at time zone 'Africa/Johannesburg')::date;
  roster_match jsonb;
  result jsonb;
begin
  if actor_player_id is null then return '{"events":[]}'::jsonb; end if;
  roster_match:=jsonb_build_array(jsonb_build_object('id',actor_player_id::text));

  with league_rosters as materialized (
    select c.id event_id, min(nullif(btrim(t.value->>'name'),'')) team_name
    from private.native_team_leagues s
    join public.calendar c on c.id=s.event_id
    cross join lateral jsonb_array_elements(s.teams) t(value)
    where s.teams @> jsonb_build_array(jsonb_build_object('players',roster_match))
      and t.value->'players' @> roster_match and private.native_team_league_registration_visible(c)
    group by c.id having count(*)=1
  ), league_requests as (
    select c.id event_id, nullif(btrim(t.value->>'name'),'') team_name
    from private.native_team_league_registration_requests r
    join private.native_team_leagues s on s.event_id=r.event_id and s.signup_configured and s.state='draft'
      and s.fixtures='[]'::jsonb
    join public.calendar c on c.id=s.event_id
    join lateral jsonb_array_elements(s.teams) t(value) on t.value->>'id'=r.team_id::text
    where r.player_id=actor_player_id and r.status='pending'
      and private.native_team_league_registration_visible(c)
      and coalesce(c.event_status,'') not in ('finished','completed')
      and coalesce(c.end_date::date,c.start_date::date,local_day)>=local_day
      and not exists (select 1 from league_rosters roster where roster.event_id=c.id)
  ), club_requests as materialized (
    -- Only the exact request participants can see status; tentative pairs and pools stay private here.
    select distinct on (r.event_id) r.event_id,
      case when r.status='invited' then
        case when r.player_id=actor_player_id then 'invitation_sent' else 'invitation_received' end
        else r.status end club_status
    from private.native_club_signup_requests r
    join private.native_club_leagues s on s.event_id=r.event_id
      and r.round_number=(s.rounds->-1->>'number')::integer and s.rounds->-1->>'state'='draft'
    join public.calendar c on c.id=r.event_id
    where r.merged_into is null and r.status in ('invited','pending','approved')
      and (r.player_id=actor_player_id or r.partner_id=actor_player_id)
      and private.native_club_league_calendar_public(c)
      and coalesce(c.event_status,'') not in ('finished','completed')
      and coalesce(c.end_date::date,c.start_date::date,local_day)>=local_day
    order by r.event_id,r.updated_at desc,r.id desc
  ), club_rosters as (
    select distinct on (member.event_id) member.event_id,
      case when jsonb_array_length(member.entry->'players')>1 then nullif(left(btrim(member.entry->>'name'),300),'') end entry_name
    from private.native_club_league_player_rounds(actor_player_id) member
    where not exists (select 1 from club_requests request where request.event_id=member.event_id)
    order by member.event_id,(member.round_data->>'number')::integer desc
  ), tournament_evidence as (
    select p.event_id,true paid
    from public.tournament_participants p
    where p.is_paid is true and p.is_test is distinct from true
      and (p.profile_id=actor_player_id or (p.profile_id is null and lower(btrim(p.email))=address and exists (
        select 1 from public.calendar imported where imported.id=p.event_id and imported.is_manual is not true
      )))
      -- A synced legacy row cannot stand on its own after the original entry is withdrawn or removed.
      and p.metadata->>'source' is distinct from 'event_registration'
      and not coalesce(p.metadata ? 'registration_id',false)
      and p.metadata->>'manual_unpaid' is distinct from 'true'
    union all
    select d.event_id,null::boolean paid
    from public.draw_entries e
    join public.draws d on d.id=e.draw_id and d.status in ('published','in_progress','completed')
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
      and v.is_active is distinct from false and v.cancelled_at is null
    left join public.event_registrations original on original.id=e.source_registration_id
    where e.status='active' and (e.player_one_id=actor_player_id or e.player_two_id=actor_player_id)
      and coalesce(original.status,'') not in ('withdrawn','cancelled','canceled')
  ), tournament_entries as (
    select c.id event_id,bool_or(m.paid) paid
    from tournament_evidence m
    join public.calendar c on c.id=m.event_id
    where c.is_league is distinct from true and c.is_visible is distinct from false
      and coalesce(c.registration_access,'public')='public' and c.event_status is distinct from 'cancelled'
      and coalesce(c.sanction_status,'approved')='approved'
      and not exists (
        select 1 from public.event_registrations r where r.event_id=c.id
        and (lower(btrim(r.email))=address or lower(btrim(r.partner_email))=address
          or to_jsonb(r)->>'player_id'=actor_player_id::text)
      )
    group by c.id
  ), events as (
    select event_id,'league' kind,'registered' status,null::boolean paid,team_name,null::text club_status from league_rosters
    union all select event_id,'league','pending',null::boolean,team_name,null::text from league_requests
    union all select event_id,'league','pending',null::boolean,null::text,club_status from club_requests
    union all select event_id,'league','registered',null::boolean,entry_name,'rostered' from club_rosters
    union all select event_id,'tournament','registered',paid,null::text,null::text from tournament_entries
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'eventId',event_id::text,'kind',kind,'status',status,'paid',paid,'teamName',team_name,'clubStatus',club_status
  )) order by event_id),'[]'::jsonb) into result from events;

  return jsonb_build_object('events',result);
end $$;

revoke all on function public.get_my_calendar_participation() from public,anon,authenticated,service_role;
grant execute on function public.get_my_calendar_participation() to authenticated;
notify pgrst,'reload schema';
