-- A proposed or agreed time is private and never reserves a court.
create table private.native_club_time_proposals (
  event_id bigint not null references private.native_club_leagues(event_id) on delete cascade,
  round_number integer not null check (round_number>0),
  fixture_id uuid not null,
  revision integer not null default 1 check (revision>0),
  side text not null check (side in ('home','away')),
  status text not null default 'pending' check (status in ('pending','agreed','closed')),
  starts_at timestamptz not null check (isfinite(starts_at)),
  base_booking jsonb not null check (jsonb_typeof(base_booking)='array' and jsonb_array_length(base_booking)=3),
  primary key (event_id,round_number,fixture_id)
);
alter table private.native_club_time_proposals enable row level security;
revoke all on private.native_club_time_proposals from public,anon,authenticated,service_role;

create function private.native_club_fixture_booking(p_fixture jsonb)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_array(p_fixture->'startsAt',p_fixture->'court',p_fixture->'durationMinutes')
$$;

create function private.native_club_time_in_event(p_event public.calendar,p_starts_at timestamptz)
returns boolean language sql stable set search_path='' as $$
  select isfinite(p_starts_at) and (p_starts_at at time zone 'Africa/Johannesburg')::date
    between p_event.start_date and coalesce(p_event.end_date,p_event.start_date)
$$;

create function private.native_club_active_time_proposal(
  p_event public.calendar,p_fixture jsonb,p_proposal private.native_club_time_proposals
) returns boolean language sql stable set search_path='' as $$
  select p_proposal.status in ('pending','agreed') and p_fixture->>'status'='unplayed'
    and p_proposal.base_booking=private.native_club_fixture_booking(p_fixture)
    and private.native_club_time_in_event(p_event,p_proposal.starts_at)
$$;

create function private.native_club_time_proposal_receipt(p_proposal private.native_club_time_proposals,p_side text)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('fixtureId',p_proposal.fixture_id,'revision',p_proposal.revision,
    'startsAt',to_char(p_proposal.starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'status',p_proposal.status)||
    case when p_side is null then jsonb_build_object('side',p_proposal.side)
      else jsonb_build_object('fromMySide',p_side=p_proposal.side) end
$$;

create function private.native_club_time_player_fixtures(p_round jsonb,p_actor bigint)
returns table(fixture jsonb,side text,pool_position bigint,fixture_position bigint)
language sql stable set search_path='' as $$
  select f.fixture,case when exists(
    select 1 from jsonb_array_elements(p_round->'pools'->(f.pool_position-1)::integer->'entries') e
    where e->>'id'=f.fixture->>'homeId'
      and e->'players' @> jsonb_build_array(jsonb_build_object('id',p_actor::text))
  ) then 'home' else 'away' end,f.pool_position,f.fixture_position
  from private.native_club_score_opposition(p_round,p_actor) f
$$;

-- Close a proposal on the first official booking change, even if staff later
-- restore the former booking. Retain its revision so clients can replace it.
create function private.close_changed_native_club_time_proposals()
returns trigger language plpgsql set search_path='' as $$
declare current_round jsonb:=new.rounds->-1;
begin
  with current_fixtures as materialized (
    select f.fixture from private.native_club_score_fixtures(current_round) f
    where current_round->>'state'='published' and f.fixture->>'status'='unplayed'
  )
  update private.native_club_time_proposals p set status='closed'
  where p.event_id=new.event_id and p.status in ('pending','agreed')
    and not exists (
      select 1 from current_fixtures f where p.round_number=(current_round->>'number')::integer
        and p.fixture_id=(f.fixture->>'id')::uuid
        and p.base_booking=private.native_club_fixture_booking(f.fixture)
    );
  return new;
end $$;
create trigger close_changed_native_club_time_proposals
after update of rounds on private.native_club_leagues
for each row when (old.rounds is distinct from new.rounds)
execute function private.close_changed_native_club_time_proposals();

create function public.get_my_native_club_time_proposals(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  event public.calendar; season jsonb; current_round jsonb; actor_player bigint;
  target_round integer; fixtures jsonb;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active player session is required' using errcode='42501';
  end if;
  if p_event is null or p_event<1 then raise exception 'Choose a Club League event' using errcode='22023';end if;
  actor_player:=private.native_team_league_registration_player(false);
  if actor_player is not null then
    select c.* into event from public.calendar c where c.id=p_event;
    season:=public.get_public_native_club_league(p_event);
    current_round:=season->'rounds'->-1;
    if current_round->>'state'='published' then
      select max((current_round->>'number')::integer),
        jsonb_agg(jsonb_build_object('fixtureId',f.fixture->>'id','revision',coalesce(p.revision,0),
          'proposal',case when private.native_club_active_time_proposal(event,f.fixture,p)
            then private.native_club_time_proposal_receipt(p,f.side) end)
          order by f.pool_position,f.fixture_position) filter (where f.fixture->>'status'='unplayed')
      into target_round,fixtures
      from private.native_club_time_player_fixtures(current_round,actor_player) f
      left join private.native_club_time_proposals p on p.event_id=p_event
        and p.round_number=(current_round->>'number')::integer and p.fixture_id=(f.fixture->>'id')::uuid;
    end if;
  end if;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'seasonRevision',
    case when target_round is not null then (season->>'revision')::integer else 0 end,
    'fixtures',coalesce(fixtures,'[]'::jsonb));
end $$;

create function public.save_my_native_club_time_proposal(
  p_event bigint,p_fixture uuid,p_expected_revision integer,p_expected_season_revision integer,p_action text,p_starts_at timestamptz
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; season private.native_club_leagues; current_round jsonb; actor_player bigint;
  actor_side text; fixture jsonb; target_round integer; proposal private.native_club_time_proposals;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active player session is required' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_fixture is null or p_expected_revision is null or p_expected_revision<0
    or p_expected_season_revision is null or p_expected_season_revision<1 or p_action is null
    or p_action not in ('propose','agree') or (p_action='propose')<>(p_starts_at is not null) then
    raise exception 'Choose a fixture and review its current proposed time' using errcode='22023';
  end if;
  select c.* into event from public.calendar c where c.id=p_event for no key update;
  if private.native_club_league_calendar_public(event) is distinct from true then
    raise exception 'Choose one of your released Club League fixtures' using errcode='42501';
  end if;
  select l.* into season from private.native_club_leagues l where l.event_id=p_event for update;
  current_round:=season.rounds->-1;
  actor_player:=private.native_team_league_registration_player(true);
  if actor_player is null or current_round->>'state' is distinct from 'published' or season.published_revision<1 then
    raise exception 'Choose one of your released Club League fixtures' using errcode='42501';
  end if;
  select f.fixture,f.side into fixture,actor_side
  from private.native_club_time_player_fixtures(current_round,actor_player) f where f.fixture->>'id'=p_fixture::text;
  if fixture is null then raise exception 'Choose one of your released Club League fixtures' using errcode='42501';end if;
  if fixture->>'status' is distinct from 'unplayed' or season.revision is distinct from p_expected_season_revision then
    raise exception 'The fixture changed. Reload it before continuing' using errcode='40001';
  end if;
  target_round:=(current_round->>'number')::integer;
  select p.* into proposal from private.native_club_time_proposals p
  where p.event_id=p_event and p.round_number=target_round and p.fixture_id=p_fixture for update;
  if coalesce(proposal.revision,0)<>p_expected_revision then
    raise exception 'The proposed time changed. Reload it before continuing' using errcode='40001';
  end if;

  if p_action='propose' then
    if private.native_club_time_in_event(event,p_starts_at) is distinct from true then
      raise exception 'Choose a date within this Club League event.' using errcode='22023';
    end if;
    insert into private.native_club_time_proposals as p(event_id,round_number,fixture_id,side,starts_at,base_booking)
    values(p_event,target_round,p_fixture,actor_side,p_starts_at,private.native_club_fixture_booking(fixture))
    on conflict(event_id,round_number,fixture_id) do update set
      side=excluded.side,starts_at=excluded.starts_at,base_booking=excluded.base_booking,status='pending',revision=p.revision+1
    returning p.* into proposal;
  else
    if proposal.status is distinct from 'pending'
      or private.native_club_active_time_proposal(event,fixture,proposal) is distinct from true then
      raise exception 'The proposed time changed. Reload it before continuing' using errcode='40001';
    end if;
    if proposal.side=actor_side then raise exception 'The opposing side must agree to this time' using errcode='42501';end if;
    update private.native_club_time_proposals p set status='agreed',revision=p.revision+1
    where p.event_id=p_event and p.round_number=target_round and p.fixture_id=p_fixture returning p.* into proposal;
  end if;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'seasonRevision',season.revision,
    'proposal',private.native_club_time_proposal_receipt(proposal,actor_side));
end $$;

create function public.get_native_club_time_proposals(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare event public.calendar; season private.native_club_leagues; current_round jsonb; target_round integer; proposals jsonb;
begin
  event:=private.native_club_league_event(p_event,false);
  select l.* into season from private.native_club_leagues l where l.event_id=p_event;
  current_round:=season.rounds->-1;
  if current_round->>'state'='published' and season.published_revision>0 and private.native_club_league_calendar_public(event) then
    target_round:=(current_round->>'number')::integer;
    select jsonb_agg(private.native_club_time_proposal_receipt(p,null) order by f.pool_position,f.fixture_position)
    into proposals
    from private.native_club_score_fixtures(current_round) f
    join private.native_club_time_proposals p on p.event_id=p_event and p.round_number=target_round and p.fixture_id=(f.fixture->>'id')::uuid
    where private.native_club_active_time_proposal(event,f.fixture,p);
  end if;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'seasonRevision',coalesce(season.revision,0),
    'proposals',coalesce(proposals,'[]'::jsonb));
end $$;

create function public.book_native_club_time_proposal(
  p_event bigint,p_fixture uuid,p_expected_revision integer,p_expected_season_revision integer,
  p_starts_at timestamptz,p_court text,p_duration_minutes integer
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; season private.native_club_leagues; current_round jsonb; fixture jsonb;
  target_round integer; proposal private.native_club_time_proposals; booked jsonb;
begin
  if p_fixture is null or p_expected_revision is null or p_expected_revision<1
    or p_expected_season_revision is null or p_expected_season_revision<1
    or p_starts_at is null or not isfinite(p_starts_at) or p_court is null or p_duration_minutes is null then
    raise exception 'Review the fixture time, named court and duration before booking' using errcode='22023';
  end if;
  event:=private.native_club_league_event(p_event,true);
  select l.* into season from private.native_club_leagues l where l.event_id=p_event for update;
  current_round:=season.rounds->-1;
  if season.revision is distinct from p_expected_season_revision or current_round->>'state' is distinct from 'published'
    or season.published_revision<1 or private.native_club_league_calendar_public(event) is distinct from true then
    raise exception 'The Club League changed. Reload it before booking' using errcode='40001';
  end if;
  target_round:=(current_round->>'number')::integer;
  select f.fixture into fixture from private.native_club_score_fixtures(current_round) f where f.fixture->>'id'=p_fixture::text;
  select p.* into proposal from private.native_club_time_proposals p
  where p.event_id=p_event and p.round_number=target_round and p.fixture_id=p_fixture for update;
  if proposal.revision is distinct from p_expected_revision
    or private.native_club_active_time_proposal(event,fixture,proposal) is distinct from true then
    raise exception 'The proposed time changed. Reload it before booking' using errcode='40001';
  end if;

  booked:=public.manage_native_club_league(p_event,season.revision,'save_schedule',jsonb_build_object('fixtures',
    jsonb_build_array(jsonb_build_object('id',p_fixture,
      'startsAt',to_char(p_starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'court',p_court,'durationMinutes',p_duration_minutes))));
  select f.fixture into strict fixture from private.native_club_score_fixtures(booked->'rounds'->-1) f
    where f.fixture->>'id'=p_fixture::text;
  update private.native_club_time_proposals p set status='closed',revision=p.revision+1
  where p.event_id=p_event and p.round_number=target_round and p.fixture_id=p_fixture returning p.* into proposal;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'seasonRevision',(booked->>'revision')::integer,
    'fixtureId',p_fixture,'startsAt',fixture->>'startsAt','court',fixture->>'court',
    'durationMinutes',(fixture->>'durationMinutes')::integer,'proposalRevision',proposal.revision);
end $$;

revoke all on function private.native_club_fixture_booking(jsonb),private.native_club_time_in_event(public.calendar,timestamptz),
  private.native_club_active_time_proposal(public.calendar,jsonb,private.native_club_time_proposals),
  private.native_club_time_proposal_receipt(private.native_club_time_proposals,text),
  private.native_club_time_player_fixtures(jsonb,bigint),private.close_changed_native_club_time_proposals()
  from public,anon,authenticated,service_role;
revoke all on function public.get_my_native_club_time_proposals(bigint),
  public.save_my_native_club_time_proposal(bigint,uuid,integer,integer,text,timestamptz),
  public.get_native_club_time_proposals(bigint),public.book_native_club_time_proposal(bigint,uuid,integer,integer,timestamptz,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_my_native_club_time_proposals(bigint),
  public.save_my_native_club_time_proposal(bigint,uuid,integer,integer,text,timestamptz),
  public.get_native_club_time_proposals(bigint),public.book_native_club_time_proposal(bigint,uuid,integer,integer,timestamptz,text,integer)
  to authenticated;

notify pgrst,'reload schema';
