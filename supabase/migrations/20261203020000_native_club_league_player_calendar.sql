-- Read only the requested player's entries from public, released Club League rounds.
create index native_club_leagues_player_rosters_idx
  on private.native_club_leagues using gin (rounds jsonb_path_ops);

create function private.native_club_league_player_rounds(p_player bigint)
returns table(event_id bigint,round_data jsonb,pool jsonb,entry jsonb)
language sql stable set search_path='' as $$
  with identity as (
    select jsonb_build_array(jsonb_build_object('id',p_player::text)) players
  ), candidates as materialized (
    select league.event_id,public.get_public_native_club_league(league.event_id) season
    from private.native_club_leagues league cross join identity i
    where p_player>0 and league.rounds @> jsonb_build_array(jsonb_build_object('pools',
      jsonb_build_array(jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('players',i.players))))))
  )
  select s.event_id,r.value,p.value,e.value
  from candidates s cross join identity i
  cross join lateral jsonb_array_elements(s.season->'rounds') r
  cross join lateral jsonb_array_elements(r.value->'pools') p
  cross join lateral jsonb_array_elements(p.value->'entries') e
  where e.value->'players' @> i.players
$$;
revoke all on function private.native_club_league_player_rounds(bigint) from public,anon,authenticated,service_role;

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
    select event_id,'league' kind,'registered' status,null::boolean paid,team_name from league_rosters
    union all select event_id,'league','pending',null::boolean,team_name from league_requests
    union all
    select event_id,'league','registered',null::boolean,entry_name from (
      select distinct on (member.event_id) member.event_id,
        case when jsonb_array_length(member.entry->'players')>1 then nullif(left(btrim(member.entry->>'name'),300),'') end entry_name
      from private.native_club_league_player_rounds(actor_player_id) member
      order by member.event_id,(member.round_data->>'number')::integer desc
    ) club
    union all select event_id,'tournament','registered',paid,null::text from tournament_entries
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'eventId',event_id::text,'kind',kind,'status',status,'paid',paid,'teamName',team_name
  )) order by event_id),'[]'::jsonb) into result from events;

  return jsonb_build_object('events',result);
end $$;

revoke all on function public.get_my_calendar_participation() from public,anon,authenticated,service_role;
grant execute on function public.get_my_calendar_participation() to authenticated;

create or replace function public.get_public_player_upcoming_fixtures(p_player_id bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare upcoming jsonb;
begin
  if p_player_id is null or p_player_id<1 or not exists(
    select 1 from public.players p join public.players_public listed on listed.id=p.id
    where p.id=p_player_id and p.approved is true and p.account_type='player'
  ) then return null; end if;

  with active_draws as not materialized (
    select d.id,d.format,d.scoring_rules,c.id event_id,c.rankedin_id::text provider_event_id,c.event_name,c.venue,
      v.id division_id,v.name division_name
    from public.draws d join public.calendar c on c.id=d.event_id
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=c.id
    where c.is_league is distinct from true and c.is_visible is distinct from false
      and coalesce(c.registration_access,'public')='public' and (c.sanction_status is null or c.sanction_status='approved')
      and coalesce(c.event_status,'active') not in ('cancelled','finished','completed')
      and v.is_active is distinct from false and v.cancelled_at is null and d.status in ('published','in_progress')
  ), fixed_sides as (
    select m.id,m.draw_id,
      array_remove(array[nullif(btrim(first_side.player_one_name),''),nullif(btrim(first_side.player_two_name),'')],null) team_one,
      array_remove(array[nullif(btrim(second_side.player_one_name),''),nullif(btrim(second_side.player_two_name),'')],null) team_two,
      case when m.entry_one_id=mine.id then 1 else 2 end player_team
    from public.draw_entries mine
    join public.draw_matches m on m.draw_id=mine.draw_id and mine.id in (m.entry_one_id,m.entry_two_id)
    join public.draw_entries first_side on first_side.id=m.entry_one_id and first_side.draw_id=m.draw_id and first_side.status='active'
    join public.draw_entries second_side on second_side.id=m.entry_two_id and second_side.draw_id=m.draw_id and second_side.status='active'
    join active_draws d on d.id=m.draw_id and d.format in ('knockout','group_knockout','group_only')
    where (mine.player_one_id=p_player_id or mine.player_two_id=p_player_id)
      and not (p_player_id=any(array_remove(array[first_side.player_one_id,first_side.player_two_id],null))
        and p_player_id=any(array_remove(array[second_side.player_one_id,second_side.player_two_id],null)))
      and m.entry_one_id<>m.entry_two_id
      and nullif(btrim(first_side.player_one_name),'') is not null and nullif(btrim(second_side.player_one_name),'') is not null
  ), rotation_draws as materialized (
    select d.id,d.event_id,d.division_id,d.scoring_rules->'americano' rotation
    from active_draws d where d.format='americano'
      and jsonb_typeof(d.scoring_rules#>'{americano,players}')='array'
      and jsonb_typeof(d.scoring_rules#>'{americano,fixtures}')='array'
  ), rotation_registrations as materialized (
    select d.id draw_id,r.id registration_id
    from rotation_draws d join public.event_registrations r on r.event_id=d.event_id and r.division_id=d.division_id
    -- Legacy records without an exact player ID cannot confer match membership.
    where to_jsonb(r)->>'player_id'=p_player_id::text and lower(coalesce(r.status,''))<>'withdrawn'
  ), rotation_contact as materialized (
    select lower(btrim(p.email)) address from public.players p
    where p.id=p_player_id and lower(btrim(p.email)) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and not exists(select 1 from public.players other where other.id<>p.id and other.account_type='player'
        and lower(btrim(other.email))=lower(btrim(p.email)))
  ), rotation_keys as (
    select keys.draw_id,array_agg(keys.key) as registration_keys from (
      select r.draw_id,r.registration_id::text key from rotation_registrations r
      union
      select r.draw_id,owner.id::text||':partner'
      from rotation_registrations r join rotation_draws d on d.id=r.draw_id and d.rotation->>'variant'='team'
      join public.event_registrations owner on owner.event_id=d.event_id and owner.division_id=d.division_id
        and to_jsonb(owner)->>'partner_registration_id'=r.registration_id::text
        and owner.id<>r.registration_id and lower(coalesce(owner.status,''))<>'withdrawn'
      union
      -- Older saved rotations retain the registration contact rather than a
      -- profile FK. Require the same exact scoped registration, its frozen
      -- contact and a single 4M owner. An explicit stable ID always wins.
      select d.id,roster.value->>'id'
      from rotation_draws d
      cross join lateral jsonb_array_elements(d.rotation->'players') roster(value)
      cross join lateral (select coalesce(roster.value->>'id' like '%:partner',false) as is_partner) side
      join public.event_registrations r on r.event_id=d.event_id and r.division_id=d.division_id
        and r.id::text=regexp_replace(roster.value->>'id',':partner$','')
      join rotation_contact contact on lower(btrim(roster.value->>'email'))=contact.address
        and lower(btrim(case when side.is_partner then r.partner_email else r.email end))=contact.address
      where lower(coalesce(r.status,''))<>'withdrawn' and (
        (not side.is_partner and nullif(to_jsonb(r)->>'player_id','') is null)
        or (side.is_partner and d.rotation->>'variant'='team' and nullif(to_jsonb(r)->>'partner_registration_id','') is null)
      )
    ) keys group by keys.draw_id
  ), rotation_sides as (
    select m.id,m.draw_id,names.team_one,names.team_two,
      case when fixture.value->'one' ?| keys.registration_keys then 1 else 2 end player_team
    from rotation_draws d join rotation_keys keys on keys.draw_id=d.id
    cross join lateral jsonb_array_elements(d.rotation->'fixtures') fixture(value)
    join public.draw_matches m on m.draw_id=d.id and m.americano_fixture_key=fixture.value->>'id'
    cross join lateral (
      select array_agg(btrim(p.value->>'name') order by side.position) filter(where side.team=1) team_one,
        array_agg(btrim(p.value->>'name') order by side.position) filter(where side.team=2) team_two
      from (
        select 1 as team,a.id,a.position from jsonb_array_elements_text(
          case when jsonb_typeof(fixture.value->'one')='array' then fixture.value->'one' else '[]'::jsonb end
        ) with ordinality a(id,position)
        union all
        select 2,b.id,b.position from jsonb_array_elements_text(
          case when jsonb_typeof(fixture.value->'two')='array' then fixture.value->'two' else '[]'::jsonb end
        ) with ordinality b(id,position)
      ) side
      join jsonb_array_elements(d.rotation->'players') p(value) on p.value->'id'=to_jsonb(side.id)
      where jsonb_typeof(p.value->'name')='string' and nullif(btrim(p.value->>'name'),'') is not null
      having count(*)=4 and count(distinct side.id)=4 and count(*) filter(where side.team=1)=2
        and count(*) filter(where side.id=any(keys.registration_keys))=1
    ) names
    where (fixture.value->'one' ?| keys.registration_keys or fixture.value->'two' ?| keys.registration_keys)
      and coalesce(fixture.value->'score','null'::jsonb)='null'::jsonb
  ), tournament_sides as (
    select * from fixed_sides union all select * from rotation_sides
  ), tournament_bookings as materialized (
    select m.id::text id,'tournament'::text kind,d.event_id::text,d.provider_event_id,
      d.event_name,d.division_name,m.round_label,d.venue,
      case when s.event_id is null then m.scheduled_start else private.public_fixture_timestamp(released.value->>'scheduled_start') end starts_at,
      case when s.event_id is null then m.scheduled_end else private.public_fixture_timestamp(released.value->>'scheduled_end') end ends_at,
      case when s.event_id is null then nullif(btrim(m.court_name),'')
        when jsonb_typeof(released.value->'court_name')='string' then nullif(btrim(released.value->>'court_name'),'') end court,
      case when m.status='in_progress' then 'live' else 'scheduled' end status,
      side.team_one,side.team_two,side.player_team,s.event_id is not null managed
    from tournament_sides side join public.draw_matches m on m.id=side.id and m.draw_id=side.draw_id
    join active_draws d on d.id=m.draw_id
    left join public.tournament_schedules s on s.event_id=d.event_id
    left join lateral (select s.published_assignments->(m.id::text) value where s.published_revision is not null) released on true
    where m.status in ('pending','scheduled','in_progress') and m.result_type is null and m.winner_entry_id is null
  ), league_seasons as materialized (
    select c.id,c.rankedin_id::text provider_event_id,c.event_name,c.venue,
      public.get_public_native_team_league_with_pools(c.id) season
    from private.native_team_leagues l join public.calendar c on c.id=l.event_id
    where l.state='published' and coalesce(c.event_status,'active') not in ('cancelled','finished','completed')
      and l.teams @> jsonb_build_array(jsonb_build_object('players',jsonb_build_array(jsonb_build_object('id',p_player_id::text))))
  ), league_bookings as materialized (
    select f.value->>'id' id,'league'::text kind,l.id::text event_id,l.provider_event_id,l.event_name,
      pool.value->>'name' division_name,format('Team fixture · Round %s',f.value->>'round') round_label,l.venue,
      private.public_fixture_timestamp(f.value->>'startsAt') starts_at,
      private.public_fixture_timestamp(f.value->>'startsAt')+case when f.value->>'durationMinutes' ~ '^[0-9]{1,4}$'
        then make_interval(mins=>(f.value->>'durationMinutes')::integer) end ends_at,
      nullif(btrim(f.value->>'court'),'') court,'scheduled'::text status,
      array[home.value->>'name'] team_one,array[away.value->>'name'] team_two,
      case when home.value->'players' @> mine.players then 1 else 2 end player_team,false managed
    from league_seasons l
    cross join lateral (select jsonb_build_array(jsonb_build_object('id',p_player_id::text)) players) mine
    cross join lateral jsonb_array_elements(l.season->'fixtures') f(value)
    join lateral jsonb_array_elements(l.season->'teams') home(value) on home.value->>'id'=f.value->>'homeTeamId'
    join lateral jsonb_array_elements(l.season->'teams') away(value) on away.value->>'id'=f.value->>'awayTeamId'
    left join lateral jsonb_array_elements(l.season->'pools') pool(value) on pool.value->>'id'=f.value->>'poolId'
    where l.season->>'state'='published' and f.value->'games'='[]'::jsonb
      and nullif(btrim(home.value->>'name'),'') is not null and nullif(btrim(away.value->>'name'),'') is not null
      and (home.value->'players' @> mine.players)<>(away.value->'players' @> mine.players)
      and jsonb_typeof(f.value->'court')='string' and jsonb_typeof(f.value->'startsAt')='string'
  ), club_bookings as materialized (
    select f.value->>'id' id,'league'::text kind,c.id::text event_id,null::text provider_event_id,
      c.event_name,m.pool->>'name' division_name,format('Club League · Round %s',m.round_data->>'number') round_label,c.venue,
      booking.starts_at,booking.starts_at+make_interval(mins=>(f.value->>'durationMinutes')::integer) ends_at,
      nullif(btrim(f.value->>'court'),'') court,'scheduled'::text status,
      array[left(home.value->>'name',300)] team_one,array[left(away.value->>'name',300)] team_two,
      case when m.entry->>'id'=f.value->>'homeId' then 1 else 2 end player_team,true managed
    from private.native_club_league_player_rounds(p_player_id) m
    join public.calendar c on c.id=m.event_id
    cross join lateral jsonb_array_elements(m.pool->'fixtures') f
    join lateral jsonb_array_elements(m.pool->'entries') home on home.value->>'id'=f.value->>'homeId'
    join lateral jsonb_array_elements(m.pool->'entries') away on away.value->>'id'=f.value->>'awayId'
    cross join lateral (select private.public_fixture_timestamp(f.value->>'startsAt') starts_at) booking
    where m.round_data->>'state'='published' and f.value->>'status'='unplayed'
      and m.entry->>'id' in (f.value->>'homeId',f.value->>'awayId')
      and coalesce(c.event_status,'active') not in ('cancelled','finished','completed')
      and f.value->>'durationMinutes' ~ '^[0-9]{1,4}$'
  ), fixtures as (
    select * from tournament_bookings union all select * from league_bookings union all select * from club_bookings
  ), ordered as (
    select * from fixtures f where f.starts_at is not null and isfinite(f.starts_at) and f.court is not null
      and (not f.managed or f.ends_at is not null)
      and (f.ends_at is null or (isfinite(f.ends_at) and f.ends_at>f.starts_at))
      and greatest(f.starts_at+interval '2 hours',f.ends_at)>=statement_timestamp()
    order by f.starts_at,f.id limit 200
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'id',o.id,'kind',o.kind,'eventId',o.event_id,
    'providerEventId',case when o.provider_event_id ~ '^[1-9][0-9]{0,18}$'
      and (length(o.provider_event_id)<19 or o.provider_event_id<='9223372036854775807') then o.provider_event_id end,
    'eventName',o.event_name,'divisionName',nullif(btrim(o.division_name),''),'roundLabel',nullif(btrim(o.round_label),''),
    'startsAt',to_char(o.starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'status',o.status,'court',o.court,'venue',nullif(btrim(o.venue),''),
    'teamOne',o.team_one,'teamTwo',o.team_two,'playerTeam',o.player_team
  )) order by o.starts_at,o.id),'[]'::jsonb) into upcoming from ordered o;

  return jsonb_build_object('playerId',p_player_id::text,'fixtures',upcoming);
end $$;

revoke all on function public.get_public_player_upcoming_fixtures(bigint) from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_upcoming_fixtures(bigint) to anon,authenticated;
notify pgrst,'reload schema';
