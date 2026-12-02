-- Lineup proposals are private to the submitting captain and exact event managers.
-- A proposal does not change the official fixture, score or public season.
create table private.native_team_league_lineups (
  event_id bigint not null references private.native_team_leagues(event_id) on delete cascade,
  fixture_id uuid not null,
  team_id uuid not null,
  revision integer not null default 1 check (revision>0),
  pairs jsonb not null check (jsonb_typeof(pairs)='array'),
  primary key (event_id,fixture_id,team_id)
);
alter table private.native_team_league_lineups enable row level security;
revoke all on private.native_team_league_lineups from public,anon,authenticated,service_role;

create function private.native_team_league_captain(p_teams jsonb,p_lock boolean)
returns jsonb language plpgsql set search_path='' as $$
declare
  address text:=nullif(lower(btrim(auth.email())),'');
  player_id bigint; matches bigint; approved boolean; team jsonb;
begin
  if private.permission_actor_active() is distinct from true or address is null then return null; end if;
  if p_lock then
    perform 1 from public.players p where lower(btrim(p.email))=address order by p.id for share;
  end if;
  select count(*),min(p.id),bool_and(p.approved is true and p.account_type='player')
    into matches,player_id,approved from public.players p where lower(btrim(p.email))=address;
  if matches<>1 or approved is distinct from true then return null; end if;
  select t into team from jsonb_array_elements(p_teams) t
    where t->>'captainId'=player_id::text and t->'players' @> jsonb_build_array(jsonb_build_object('id',player_id::text));
  return team;
end $$;

create function private.native_team_league_lineup_editable(p_fixture jsonb,p_now timestamptz)
returns boolean language sql stable set search_path='' as $$
  select coalesce((p_fixture->>'startsAt')::timestamptz>p_now and p_fixture->'games'='[]'::jsonb,false)
$$;

create function public.get_my_native_team_league_lineups(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season jsonb; team jsonb; own_team uuid; fixtures jsonb;
begin
  season:=public.get_public_native_team_league(p_event);
  if season->>'state' is distinct from 'published' then return null; end if;
  team:=private.native_team_league_captain(season->'teams',false);
  if team is null then return null; end if;
  own_team:=(team->>'id')::uuid;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',f.value->>'id','round',f.value->'round','startsAt',f.value->'startsAt','court',f.value->'court',
    'opponentName',opponent.value->>'name','pairs',l.pairs,'revision',coalesce(l.revision,0),
    'editable',private.native_team_league_lineup_editable(f.value,statement_timestamp())
  ) order by f.ordinality),'[]'::jsonb) into fixtures
  from jsonb_array_elements(season->'fixtures') with ordinality f(value,ordinality)
  join jsonb_array_elements(season->'teams') opponent(value) on opponent.value->>'id'=
    case when f.value->>'homeTeamId'=own_team::text then f.value->>'awayTeamId' else f.value->>'homeTeamId' end
  left join private.native_team_league_lineups l
    on l.event_id=p_event and l.fixture_id=(f.value->>'id')::uuid and l.team_id=own_team
  where own_team::text in (f.value->>'homeTeamId',f.value->>'awayTeamId');
  return jsonb_build_object('eventId',p_event,'teamId',own_team,'teamName',team->>'name',
    'gamesPerFixture',season#>'{rules,gamesPerFixture}','players',team->'players','fixtures',fixtures);
end $$;

create function public.save_my_native_team_league_lineup(p_event bigint,p_fixture uuid,p_expected_revision integer,p_pairs jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  season jsonb; team jsonb; fixture jsonb; own_team uuid; pair jsonb; normalized jsonb:='[]';
  submission private.native_team_league_lineups;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active captain session is required' using errcode='42501';
  end if;
  if p_event is null or p_fixture is null or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Choose a league fixture and its current lineup revision';
  end if;
  -- The season writer takes the same event lock first and updates the season row.
  -- A shared season lock prevents publishing, scoring or completing during this edit.
  perform 1 from public.calendar c where c.id=p_event for share;
  perform 1 from private.native_team_leagues l where l.event_id=p_event for share;
  season:=public.get_public_native_team_league(p_event);
  if season->>'state' is distinct from 'published' then
    raise exception 'Captain lineups require a published public league' using errcode='42501';
  end if;
  team:=private.native_team_league_captain(season->'teams',true);
  own_team:=(team->>'id')::uuid;
  select f into fixture from jsonb_array_elements(season->'fixtures') f
    where f->>'id'=p_fixture::text and own_team::text in (f->>'homeTeamId',f->>'awayTeamId');
  if fixture is null then raise exception 'Choose one of your team’s fixtures' using errcode='42501'; end if;
  if jsonb_typeof(p_pairs) is distinct from 'array' then raise exception 'Enter the pairs for every fixture game'; end if;
  if jsonb_array_length(p_pairs)<>(season#>>'{rules,gamesPerFixture}')::integer then
    raise exception 'Enter one pair for each of the % fixture games',season#>>'{rules,gamesPerFixture}';
  end if;
  for pair in select value from jsonb_array_elements(p_pairs) loop
    normalized:=normalized||jsonb_build_array(private.native_team_league_lineup(pair,team->'players'));
  end loop;

  select l.* into submission from private.native_team_league_lineups l
    where l.event_id=p_event and l.fixture_id=p_fixture and l.team_id=own_team for update;
  if not private.native_team_league_lineup_editable(fixture,clock_timestamp()) then
    raise exception 'Lineups close when the fixture starts or its result is recorded';
  end if;
  if coalesce(submission.revision,0)<>p_expected_revision then
    raise exception 'The lineup changed. Reload it before continuing' using errcode='40001';
  end if;
  if submission.revision is null then
    insert into private.native_team_league_lineups(event_id,fixture_id,team_id,pairs)
      values(p_event,p_fixture,own_team,normalized)
      on conflict(event_id,fixture_id,team_id) do nothing returning * into submission;
    if not found then raise exception 'The lineup changed. Reload it before continuing' using errcode='40001'; end if;
  elsif submission.pairs is distinct from normalized then
    update private.native_team_league_lineups l set pairs=normalized,revision=l.revision+1
      where l.event_id=p_event and l.fixture_id=p_fixture and l.team_id=own_team returning l.* into submission;
  end if;
  return jsonb_build_object('eventId',p_event,'teamId',own_team,'fixtureId',p_fixture,
    'revision',submission.revision,'pairs',submission.pairs);
end $$;

create function public.get_native_team_league_fixture_lineups(p_event bigint,p_fixture uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fixture jsonb; home jsonb; away jsonb;
begin
  perform private.native_team_league_event(p_event,false);
  select f into fixture from private.native_team_leagues l,jsonb_array_elements(l.fixtures) f
    where l.event_id=p_event and l.state in ('published','completed') and f->>'id'=p_fixture::text;
  if fixture is null then return null; end if;
  select jsonb_build_object('revision',l.revision,'pairs',l.pairs) into home from private.native_team_league_lineups l
    where l.event_id=p_event and l.fixture_id=p_fixture and l.team_id=(fixture->>'homeTeamId')::uuid;
  select jsonb_build_object('revision',l.revision,'pairs',l.pairs) into away from private.native_team_league_lineups l
    where l.event_id=p_event and l.fixture_id=p_fixture and l.team_id=(fixture->>'awayTeamId')::uuid;
  return jsonb_build_object('eventId',p_event,'fixtureId',p_fixture,'home',home,'away',away);
end $$;

revoke all on function private.native_team_league_captain(jsonb,boolean),
  private.native_team_league_lineup_editable(jsonb,timestamptz)
  from public,anon,authenticated,service_role;
revoke all on function public.get_my_native_team_league_lineups(bigint),
  public.save_my_native_team_league_lineup(bigint,uuid,integer,jsonb),
  public.get_native_team_league_fixture_lineups(bigint,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_my_native_team_league_lineups(bigint),
  public.save_my_native_team_league_lineup(bigint,uuid,integer,jsonb),
  public.get_native_team_league_fixture_lineups(bigint,uuid) to authenticated;
notify pgrst,'reload schema';
