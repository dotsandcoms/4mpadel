-- Player reports are private evidence. Only organiser approval can record a result.
create table private.native_club_score_submissions (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null references private.native_club_leagues(event_id) on delete cascade,
  round_number integer not null check (round_number>0),
  fixture_id uuid not null,
  player_id bigint not null check (player_id>0),
  player_name text not null check (btrim(player_name)<>''),
  revision integer not null default 1 check (revision>0),
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  sets jsonb not null check (jsonb_typeof(sets)='array'),
  unique (event_id,round_number,fixture_id,player_id)
);
alter table private.native_club_score_submissions enable row level security;
revoke all on private.native_club_score_submissions from public,anon,authenticated,service_role;

-- Supplying an exact player restricts the result to their own sides.
create function private.native_club_score_fixtures(p_round jsonb,p_player bigint default null)
returns table(fixture jsonb,player_name text,pool_position bigint,fixture_position bigint)
language sql stable set search_path='' as $$
  select f.value,member.name,p.ordinality,f.ordinality
  from jsonb_array_elements(p_round->'pools') with ordinality p(value,ordinality)
  left join lateral (
    select e.value->>'id' entry_id,participant.value->>'name' name
    from jsonb_array_elements(p.value->'entries') as e(value)
    cross join lateral jsonb_array_elements(e.value->'players') as participant(value)
    where p_player is not null and participant.value->>'id'=p_player::text
  ) member on true
  cross join lateral jsonb_array_elements(p.value->'fixtures') with ordinality f(value,ordinality)
  where p_player is null or member.entry_id in (f.value->>'homeId',f.value->>'awayId')
$$;

create function private.native_club_score_receipt(p_report private.native_club_score_submissions,p_status text)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object('id',p_report.id,'fixtureId',p_report.fixture_id,
    'revision',p_report.revision,'status',p_status,'sets',p_report.sets)
$$;

create function public.get_my_native_club_score_submissions(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor_player bigint; latest jsonb; target_round integer; own_fixtures jsonb;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active player session is required' using errcode='42501';
  end if;
  if p_event is null or p_event<1 then
    raise exception 'Choose a Club League event' using errcode='22023';
  end if;
  actor_player:=private.native_team_league_registration_player(false);
  if actor_player is not null then
    latest:=public.get_public_native_club_league(p_event)->'rounds'->-1;
    select max((latest->>'number')::integer),jsonb_agg(jsonb_build_object('fixtureId',f.fixture->>'id',
      'submission',case when s.id is not null then private.native_club_score_receipt(s,
        case when s.status='pending' and (latest->>'state'<>'published' or f.fixture->>'status'<>'unplayed')
          then 'superseded' else s.status end) end)
      order by f.pool_position,f.fixture_position)
      filter (where s.id is not null or (latest->>'state'='published' and f.fixture->>'status'='unplayed'))
    into target_round,own_fixtures
    from private.native_club_score_fixtures(latest,actor_player) f
    left join private.native_club_score_submissions s on s.event_id=p_event
      and s.round_number=(latest->>'number')::integer and s.fixture_id=(f.fixture->>'id')::uuid and s.player_id=actor_player;
  end if;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'fixtures',coalesce(own_fixtures,'[]'::jsonb));
end $$;

create function public.save_my_native_club_score_submission(
  p_event bigint,p_fixture uuid,p_expected_revision integer,p_sets jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; season private.native_club_leagues; current_round jsonb;
  actor_player bigint; submitter_name text; chosen_fixture jsonb; target_round integer;
  normalized_sets jsonb; saved private.native_club_score_submissions;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active player session is required' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_fixture is null or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Choose a Club League fixture and its current submission revision' using errcode='22023';
  end if;

  -- Organiser changes take the same Calendar / season locks for writing.
  select c.* into event from public.calendar c where c.id=p_event for share;
  if private.native_club_league_calendar_public(event) is distinct from true then
    raise exception 'Choose one of your released Club League fixtures' using errcode='42501';
  end if;
  select l.* into season from private.native_club_leagues l where l.event_id=p_event for share;
  current_round:=season.rounds->-1;
  actor_player:=private.native_team_league_registration_player(true);
  if actor_player is null or current_round->>'state' is distinct from 'published' then
    raise exception 'Choose one of your released Club League fixtures' using errcode='42501';
  end if;
  select f.fixture,f.player_name into chosen_fixture,submitter_name
  from private.native_club_score_fixtures(current_round,actor_player) f where f.fixture->>'id'=p_fixture::text;
  if chosen_fixture is null then
    raise exception 'Choose one of your released Club League fixtures' using errcode='42501';
  end if;
  if chosen_fixture->>'status' is distinct from 'unplayed' then
    raise exception 'This Club League fixture already has an official result' using errcode='40001';
  end if;
  target_round:=(current_round->>'number')::integer;
  normalized_sets:=private.native_team_league_sets(p_sets);

  if p_expected_revision=0 then
    insert into private.native_club_score_submissions(event_id,round_number,fixture_id,player_id,player_name,sets)
    values(p_event,target_round,p_fixture,actor_player,submitter_name,normalized_sets)
    on conflict (event_id,round_number,fixture_id,player_id) do nothing returning * into saved;
  else
    update private.native_club_score_submissions s
    set sets=normalized_sets,status='pending',revision=s.revision+1
    where s.event_id=p_event and s.round_number=target_round and s.fixture_id=p_fixture and s.player_id=actor_player
      and s.revision=p_expected_revision and s.status in ('pending','declined')
    returning s.* into saved;
  end if;
  if saved.id is null then
    raise exception 'This score submission changed. Reload it before continuing' using errcode='40001';
  end if;
  return private.native_club_score_receipt(saved,saved.status);
end $$;

create function public.get_native_club_score_submissions(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare event public.calendar; season private.native_club_leagues; current_round jsonb; target_round integer; pending jsonb;
begin
  event:=private.native_club_league_event(p_event,false);
  select l.* into season from private.native_club_leagues l where l.event_id=p_event;
  current_round:=season.rounds->-1;
  if current_round->>'state'='published' and private.native_club_league_calendar_public(event) then
    target_round:=(current_round->>'number')::integer;
    select jsonb_agg(private.native_club_score_receipt(s,s.status)||jsonb_build_object('playerName',s.player_name)
      order by f.pool_position,f.fixture_position,s.player_name,s.id)
    into pending
    from private.native_club_score_fixtures(current_round) f
    join private.native_club_score_submissions s on s.event_id=p_event and s.round_number=target_round
      and s.fixture_id=(f.fixture->>'id')::uuid and s.status='pending'
    where f.fixture->>'status'='unplayed';
  end if;
  return jsonb_build_object('eventId',p_event::text,'round',target_round,'revision',coalesce(season.revision,0),
    'submissions',coalesce(pending,'[]'::jsonb));
end $$;

create function public.review_native_club_score_submission(
  p_event bigint,p_submission uuid,p_expected_revision integer,p_expected_season_revision integer,p_decision text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; season private.native_club_leagues; current_round jsonb; report private.native_club_score_submissions;
  chosen_fixture jsonb; review_revision integer;
begin
  if p_submission is null or p_expected_revision is null or p_expected_revision<1
    or p_expected_season_revision is null or p_expected_season_revision<1
    or p_decision is null or p_decision not in ('approve','decline') then
    raise exception 'Choose a Club League score and its current review revision' using errcode='22023';
  end if;
  event:=private.native_club_league_event(p_event,true);
  select l.* into season from private.native_club_leagues l where l.event_id=p_event for update;
  current_round:=season.rounds->-1;
  if season.revision is distinct from p_expected_season_revision or current_round->>'state' is distinct from 'published'
    or private.native_club_league_calendar_public(event) is distinct from true then
    raise exception 'This Club League round changed. Reload it before reviewing scores' using errcode='40001';
  end if;

  select s.* into report from private.native_club_score_submissions s
  where s.event_id=p_event and s.round_number=(current_round->>'number')::integer and s.id=p_submission for update;
  if report.status is distinct from 'pending' or report.revision is distinct from p_expected_revision then
    raise exception 'This score submission changed. Reload it before continuing' using errcode='40001';
  end if;
  select f.fixture into chosen_fixture from private.native_club_score_fixtures(current_round) f
  where f.fixture->>'id'=report.fixture_id::text;
  if chosen_fixture->>'status' is distinct from 'unplayed' then
    raise exception 'This score submission no longer has an unplayed fixture' using errcode='40001';
  end if;

  review_revision:=season.revision;
  if p_decision='approve' then
    review_revision:=(public.manage_native_club_league(p_event,season.revision,'save_result',
      jsonb_build_object('fixtureId',report.fixture_id,'sets',report.sets))->>'revision')::integer;
  end if;
  update private.native_club_score_submissions s
  set status=case p_decision when 'approve' then 'approved' else 'declined' end,revision=s.revision+1
  where s.id=p_submission and s.event_id=p_event returning s.* into report;
  return jsonb_build_object('eventId',p_event::text,'seasonRevision',review_revision,
    'submission',private.native_club_score_receipt(report,report.status));
end $$;

revoke all on function private.native_club_score_fixtures(jsonb,bigint),
  private.native_club_score_receipt(private.native_club_score_submissions,text) from public,anon,authenticated,service_role;
revoke all on function public.get_my_native_club_score_submissions(bigint),
  public.save_my_native_club_score_submission(bigint,uuid,integer,jsonb),
  public.get_native_club_score_submissions(bigint),
  public.review_native_club_score_submission(bigint,uuid,integer,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.get_my_native_club_score_submissions(bigint),
  public.save_my_native_club_score_submission(bigint,uuid,integer,jsonb),
  public.get_native_club_score_submissions(bigint),
  public.review_native_club_score_submission(bigint,uuid,integer,integer,text) to authenticated;

notify pgrst,'reload schema';
