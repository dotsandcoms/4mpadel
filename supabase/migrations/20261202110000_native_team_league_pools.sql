-- Published single-pool seasons retain the existing public receipt for older apps.
-- Pooled seasons use the same locks, season revision, schedule and result pipeline.
alter table private.native_team_leagues add column pools jsonb not null default '[]'
  check (jsonb_typeof(pools)='array' and jsonb_array_length(pools)<=32);

create or replace function private.native_team_league_snapshot(p_event bigint,p_season private.native_team_leagues)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object(
    'eventId',p_event,'revision',coalesce(p_season.revision,0),'state',coalesce(p_season.state,'draft'),
    'pools',coalesce(p_season.pools,'[]'::jsonb),'teams',coalesce(p_season.teams,'[]'::jsonb),
    'rules',coalesce(p_season.rules,'{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb),
    'fixtures',coalesce(p_season.fixtures,'[]'::jsonb)
  )
$$;

create function private.native_team_league_pool_setup(p_input jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare pool jsonb; pool_id text; pool_name text; pools jsonb:='[]'; ids text[]:='{}'; names text[]:='{}';
begin
  if jsonb_typeof(p_input) is distinct from 'array' then raise exception 'Choose a list of league pools'; end if;
  if jsonb_array_length(p_input)>32 then raise exception 'Set up at most 32 league pools'; end if;
  for pool in select value from jsonb_array_elements(p_input) loop
    pool_id:=lower(pool->>'id'); pool_name:=btrim(pool->>'name');
    if jsonb_typeof(pool->'id') is distinct from 'string' or pool_id !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or jsonb_typeof(pool->'name') is distinct from 'string' or char_length(pool_name) not between 1 and 120
      or pool_id=any(ids) or lower(pool_name)=any(names) then
      raise exception 'Give each league pool a unique ID and name';
    end if;
    pools:=pools||jsonb_build_array(jsonb_build_object('id',pool_id,'name',pool_name));
    ids:=array_append(ids,pool_id); names:=array_append(names,lower(pool_name));
  end loop;
  return pools;
end $$;

create function private.native_team_league_pool_teams(p_teams jsonb,p_input jsonb,p_pools jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare team jsonb; pool_input jsonb; pool_id text; teams jsonb:='[]';
begin
  -- The roster validator preserves the input order and strips untrusted fields.
  -- Apply only validated assignments from those same submitted team rows.
  for team,pool_input in
    select t.value,i.value->'poolId'
    from jsonb_array_elements(p_teams) with ordinality t(value,position)
    join jsonb_array_elements(p_input) with ordinality i(value,position) using (position)
    order by t.position
  loop
    pool_id:=lower(pool_input#>>'{}');
    if coalesce(jsonb_typeof(pool_input),'null') not in ('string','null')
      or (pool_id is not null and not p_pools @> jsonb_build_array(jsonb_build_object('id',pool_id))) then
      raise exception 'Assign teams to a pool from this league';
    end if;
    teams:=teams||jsonb_build_array(team||jsonb_build_object('poolId',pool_id));
  end loop;
  return teams;
end $$;

create function private.native_team_league_pool_fixtures(p_teams jsonb,p_pools jsonb)
returns jsonb language plpgsql volatile set search_path='' as $$
declare pool_id text; members jsonb; fixtures jsonb:='[]';
begin
  if p_pools='[]'::jsonb then return private.native_team_league_fixtures(p_teams); end if;
  if exists(select 1 from jsonb_array_elements(p_teams) t
    where not p_pools @> jsonb_build_array(jsonb_build_object('id',t->>'poolId'))) then
    raise exception 'Assign every team to a league pool before generating fixtures';
  end if;
  for pool_id in select value->>'id' from jsonb_array_elements(p_pools) loop
    select coalesce(jsonb_agg(t.value order by t.position),'[]'::jsonb) into members
    from jsonb_array_elements(p_teams) with ordinality t(value,position) where t.value->>'poolId'=pool_id;
    if jsonb_array_length(members)<2 then raise exception 'Each pool needs at least two teams before generating fixtures'; end if;
    select fixtures||jsonb_agg(f.value||jsonb_build_object('poolId',pool_id) order by f.position) into fixtures
    from jsonb_array_elements(private.native_team_league_fixtures(members)) with ordinality f(value,position);
  end loop;
  return fixtures;
end $$;

create or replace function public.manage_native_team_league(p_event bigint,p_expected_revision integer,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare event public.calendar; season private.native_team_leagues; setup jsonb; next_pools jsonb; next_fixtures jsonb;
begin
  event:=private.native_team_league_event(p_event,true);
  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_data) is distinct from 'object'
    or p_action is null or p_action not in ('save_setup','generate','reset','save_schedule','publish','save_result','complete')
    or (p_action in ('generate','reset','publish','complete') and p_data<>'{}'::jsonb) then
    raise exception 'Review the league revision and choose a valid action';
  end if;
  insert into private.native_team_leagues(event_id) values(p_event) on conflict(event_id) do nothing;
  select * into season from private.native_team_leagues where event_id=p_event for update;
  if season.revision<>p_expected_revision then raise exception 'The league changed. Reload it before continuing' using errcode='40001'; end if;
  if p_action in ('save_setup','generate','reset','save_schedule','publish') and season.state<>'draft' then
    raise exception 'Only a private draft league can change setup or schedule';
  end if;
  if p_action in ('save_result','complete') and season.state<>'published' then
    raise exception 'Publish the league before recording or completing results';
  end if;

  case p_action
    when 'save_setup' then
      if not (p_data ? 'pools') and season.pools<>'[]'::jsonb then
        raise exception 'Include the league pools when editing this setup';
      end if;
      next_pools:=private.native_team_league_pool_setup(coalesce(p_data->'pools','[]'::jsonb));
      setup:=private.native_team_league_setup(p_data);
      if next_pools<>'[]'::jsonb then
        setup:=jsonb_set(setup,'{teams}',private.native_team_league_pool_teams(setup->'teams',p_data->'teams',next_pools));
      end if;
      if setup->'teams'=season.teams and setup->'rules'=season.rules and next_pools=season.pools then
        return private.native_team_league_snapshot(p_event,season);
      end if;
      if season.fixtures<>'[]'::jsonb then raise exception 'Reset the generated fixtures before changing setup'; end if;
      season.teams:=setup->'teams'; season.rules:=setup->'rules'; season.pools:=next_pools;
    when 'generate' then
      if season.fixtures<>'[]'::jsonb then raise exception 'The league already has generated fixtures'; end if;
      season.fixtures:=private.native_team_league_pool_fixtures(season.teams,season.pools);
    when 'reset' then
      if season.fixtures='[]'::jsonb then return private.native_team_league_snapshot(p_event,season); end if;
      season.fixtures:='[]';
    when 'save_schedule' then
      next_fixtures:=private.native_team_league_schedule(season.fixtures,p_data->'fixtures',event.start_date::date,event.end_date::date);
      if next_fixtures=season.fixtures then return private.native_team_league_snapshot(p_event,season); end if;
      season.fixtures:=next_fixtures;
    when 'publish' then
      if event.is_visible is false or coalesce(event.registration_access,'public')<>'public'
        or (event.sanction_status is not null and event.sanction_status<>'approved') then
        raise exception 'The event needs public visibility, registration access and approval before publishing the league';
      end if;
      if season.fixtures='[]'::jsonb or exists(select 1 from jsonb_array_elements(season.fixtures) f
        where f->>'startsAt' is null or f->>'court' is null) then
        raise exception 'Schedule every league fixture before publishing';
      end if;
      perform private.native_team_league_schedule(season.fixtures,
        (select jsonb_agg(jsonb_build_object('id',f->>'id','startsAt',f->'startsAt','court',f->'court')) from jsonb_array_elements(season.fixtures) f),
        event.start_date::date,event.end_date::date);
      season.state:='published';
    when 'save_result' then
      next_fixtures:=private.native_team_league_result(season.fixtures,season.teams,(season.rules->>'gamesPerFixture')::integer,p_data);
      if next_fixtures=season.fixtures then return private.native_team_league_snapshot(p_event,season); end if;
      season.fixtures:=next_fixtures;
    when 'complete' then
      if season.fixtures='[]'::jsonb or exists(select 1 from jsonb_array_elements(season.fixtures) f
        where jsonb_array_length(f->'games')<>(season.rules->>'gamesPerFixture')::integer) then
        raise exception 'Record the results for every league fixture before completing';
      end if;
      season.state:='completed';
  end case;
  update private.native_team_leagues s
    set revision=season.revision+1,state=season.state,teams=season.teams,rules=season.rules,fixtures=season.fixtures,pools=season.pools
    where s.event_id=p_event returning s.* into season;
  return private.native_team_league_snapshot(p_event,season);
end $$;

create function public.get_public_native_team_league_with_pools(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.native_team_league_snapshot(p_event,l)
  from private.native_team_leagues l join public.calendar c on c.id=l.event_id
  where l.event_id=p_event and l.state in ('published','completed')
    and c.is_manual is true and c.is_league is true and c.is_visible is distinct from false
    and c.is_weekly is distinct from true and c.is_quick_event is distinct from true
    and (c.sanction_status is null or c.sanction_status='approved')
    and coalesce(c.registration_access,'public')='public' and c.event_status is distinct from 'cancelled'
$$;

-- Keep the old wire format for devices that render one standings table.
create or replace function public.get_public_native_team_league(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select snapshot-'pools'
  from public.get_public_native_team_league_with_pools(p_event) as league(snapshot)
  where snapshot->'pools'='[]'::jsonb
$$;

create or replace function public.get_my_native_team_league_lineups(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season jsonb; team jsonb; own_team uuid; fixtures jsonb;
begin
  season:=public.get_public_native_team_league_with_pools(p_event);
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

create or replace function public.save_my_native_team_league_lineup(p_event bigint,p_fixture uuid,p_expected_revision integer,p_pairs jsonb)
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
  season:=public.get_public_native_team_league_with_pools(p_event);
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

-- Resolve published league rosters through the same exact public calendar gate.
-- The existing resolver remains the single authority for preview and send.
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

revoke all on function private.native_team_league_pool_setup(jsonb),private.native_team_league_pool_teams(jsonb,jsonb,jsonb),
  private.native_team_league_pool_fixtures(jsonb,jsonb),public.get_public_native_team_league_with_pools(bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.get_public_native_team_league_with_pools(bigint) to anon,authenticated;
notify pgrst,'reload schema';
