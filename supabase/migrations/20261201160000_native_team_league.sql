-- A native season owns its setup, generated fixtures and recorded games.
-- All API access goes through the exact-event RPCs below.
create table private.native_team_leagues (
  event_id bigint primary key references public.calendar(id) on delete cascade,
  revision integer not null default 0 check (revision >= 0),
  state text not null default 'draft' check (state in ('draft','published','completed')),
  teams jsonb not null default '[]' check (jsonb_typeof(teams)='array'),
  rules jsonb not null default '{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}' check (jsonb_typeof(rules)='object'),
  fixtures jsonb not null default '[]' check (jsonb_typeof(fixtures)='array')
);
alter table private.native_team_leagues enable row level security;
revoke all on private.native_team_leagues from public,anon,authenticated,service_role;

create function private.native_team_league_event(p_event bigint,p_lock boolean)
returns public.calendar language plpgsql set search_path='' as $$
declare event public.calendar; host_access boolean;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active organiser session is required' using errcode='42501';
  end if;
  if p_lock then
    select c.* into event from public.calendar c where c.id=p_event for share;
  else
    select c.* into event from public.calendar c where c.id=p_event;
  end if;
  if event.id is null or event.is_manual is distinct from true or event.is_league is distinct from true
    or event.is_weekly is true or event.is_quick_event is true or event.event_status='cancelled' then
    raise exception 'Choose an active native team league' using errcode='42501';
  end if;
  if private.admin_module('calendar') is true then return event; end if;
  if p_lock then
    select true into host_access from public.organisations o join public.organisation_members m on m.organisation_id=o.id
    where o.id=event.organisation_id and o.status='approved' and m.role in ('owner','admin')
      and lower(btrim(m.user_email))=lower(btrim(auth.email())) for share of o,m;
  else
    select exists(
      select 1 from public.organisations o join public.organisation_members m on m.organisation_id=o.id
      where o.id=event.organisation_id and o.status='approved' and m.role in ('owner','admin')
        and lower(btrim(m.user_email))=lower(btrim(auth.email()))
    ) into host_access;
  end if;
  if host_access is distinct from true then
    raise exception 'Current owner or admin access to the approved league organisation is required' using errcode='42501';
  end if;
  return event;
end $$;

create function private.native_team_league_snapshot(p_event bigint,p_season private.native_team_leagues)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object(
    'eventId',p_event,'revision',coalesce(p_season.revision,0),'state',coalesce(p_season.state,'draft'),
    'teams',coalesce(p_season.teams,'[]'::jsonb),
    'rules',coalesce(p_season.rules,'{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb),
    'fixtures',coalesce(p_season.fixtures,'[]'::jsonb)
  )
$$;

create function private.native_team_league_integer(p_value jsonb,p_min integer,p_max integer)
returns integer language plpgsql immutable set search_path='' as $$
declare value integer;
begin
  if jsonb_typeof(p_value) is distinct from 'number' or (p_value#>>'{}') !~ '^[0-9]{1,5}$' then
    raise exception 'League rules and scores require whole numbers';
  end if;
  value:=(p_value#>>'{}')::integer;
  if value not between p_min and p_max then
    raise exception 'Enter a number between % and %',p_min,p_max;
  end if;
  return value;
end $$;

create function private.native_team_league_setup(p_data jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  team jsonb; player jsonb; rule_input jsonb:=p_data->'rules'; team_input jsonb:=p_data->'teams';
  team_id text; team_name text; captain_id text; player_id text; player_name text;
  team_ids text[]:='{}'; team_names text[]:='{}'; all_players bigint[]:='{}';
  team_players jsonb; teams jsonb:='[]'; rules jsonb;
begin
  if jsonb_typeof(rule_input) is distinct from 'object' or jsonb_typeof(team_input) is distinct from 'array' then
    raise exception 'Choose league teams and scoring rules';
  end if;
  if jsonb_array_length(team_input) not between 2 and 64 then raise exception 'Set up between 2 and 64 teams'; end if;
  rules:=jsonb_build_object(
    'gamesPerFixture',private.native_team_league_integer(rule_input->'gamesPerFixture',1,32),
    'winPoints',private.native_team_league_integer(rule_input->'winPoints',0,32767),
    'drawPoints',private.native_team_league_integer(rule_input->'drawPoints',0,32767),
    'lossPoints',private.native_team_league_integer(rule_input->'lossPoints',0,32767)
  );
  for team in select value from jsonb_array_elements(team_input) loop
    team_id:=lower(team->>'id'); team_name:=btrim(team->>'name'); captain_id:=team->>'captainId';
    if jsonb_typeof(team->'id') is distinct from 'string' or team_id !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or jsonb_typeof(team->'name') is distinct from 'string' or char_length(team_name) not between 1 and 120
      or jsonb_typeof(team->'captainId') is distinct from 'string'
      or team_id=any(team_ids) or lower(team_name)=any(team_names)
      or jsonb_typeof(team->'players') is distinct from 'array' then
      raise exception 'Give each team a unique identity and name, a roster and a captain';
    end if;
    if jsonb_array_length(team->'players') not between 2 and 64 then
      raise exception 'Each team needs between 2 and 64 players';
    end if;
    team_players:='[]';
    for player in select value from jsonb_array_elements(team->'players') loop
      player_id:=player->>'id';
      if jsonb_typeof(player->'id') is distinct from 'string' or player_id !~ '^[1-9][0-9]{0,18}$'
        or (char_length(player_id)=19 and player_id>'9223372036854775807') then
        raise exception 'Choose registered 4M players by their profile ID';
      end if;
      if player_id::bigint=any(all_players) then raise exception 'A player can appear on only one league team'; end if;
      select btrim(p.name) into player_name from public.players_public p
      where p.id=player_id::bigint and p.approved is true and p.account_type='player';
      if not found or nullif(player_name,'') is null then raise exception 'Choose approved 4M players for the league'; end if;
      all_players:=array_append(all_players,player_id::bigint);
      team_players:=team_players||jsonb_build_array(jsonb_build_object('id',player_id,'name',player_name));
    end loop;
    if not team_players @> jsonb_build_array(jsonb_build_object('id',captain_id)) then
      raise exception 'The captain must be on the team roster';
    end if;
    teams:=teams||jsonb_build_array(jsonb_build_object('id',team_id,'name',team_name,'captainId',captain_id,'players',team_players));
    team_ids:=array_append(team_ids,team_id); team_names:=array_append(team_names,lower(team_name));
  end loop;
  return jsonb_build_object('teams',teams,'rules',rules);
end $$;

create function private.native_team_league_fixtures(p_teams jsonb)
returns jsonb language plpgsql volatile set search_path='' as $$
declare
  rotation text[]; size integer; n integer; i integer; first text; second text; result jsonb:='[]';
begin
  select array_agg(team->>'id' order by ordinality) into rotation from jsonb_array_elements(p_teams) with ordinality as t(team,ordinality);
  size:=coalesce(cardinality(rotation),0);
  if size<2 then raise exception 'Save at least two teams before generating fixtures'; end if;
  if size%2=1 then rotation:=array_append(rotation,null::text); size:=size+1; end if;
  for n in 1..size-1 loop
    for i in 1..size/2 loop
      first:=rotation[i]; second:=rotation[size+1-i];
      if first is null or second is null then continue; end if;
      result:=result||jsonb_build_array(jsonb_build_object(
        'id',gen_random_uuid(),'round',n,'homeTeamId',case when (n+i)%2=0 then first else second end,
        'awayTeamId',case when (n+i)%2=0 then second else first end,'startsAt',null,'court',null,'games','[]'::jsonb
      ));
    end loop;
    rotation:=array[rotation[1],rotation[size]]||rotation[2:size-1];
  end loop;
  return result;
end $$;

create function private.native_team_league_schedule(p_fixtures jsonb,p_review jsonb,p_first date,p_last date)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  edit jsonb; fixture jsonb; fixture_id text; court text; stamp text; starts_at timestamptz; local_date date;
  edits jsonb:='{}'; planned jsonb:='[]';
begin
  if jsonb_typeof(p_review) is distinct from 'array' then raise exception 'Review the complete league schedule'; end if;
  if jsonb_array_length(p_review)<>jsonb_array_length(p_fixtures) or jsonb_array_length(p_fixtures)=0 then
    raise exception 'Include every generated fixture when saving the league schedule';
  end if;
  for edit in select value from jsonb_array_elements(p_review) loop
    fixture_id:=edit->>'id'; stamp:=edit->>'startsAt'; court:=btrim(edit->>'court');
    if jsonb_typeof(edit->'id') is distinct from 'string' or edits ? fixture_id or not p_fixtures @> jsonb_build_array(jsonb_build_object('id',fixture_id)) then
      raise exception 'Review each fixture from this league exactly once';
    end if;
    if coalesce(jsonb_typeof(edit->'startsAt'),'missing') not in ('string','null')
      or coalesce(jsonb_typeof(edit->'court'),'missing') not in ('string','null')
      or (stamp is null)<>(court is null) then
      raise exception 'Set both the court and start time for each scheduled fixture';
    end if;
    if stamp is not null then
      if stamp !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$'
        or char_length(court) not between 1 and 120 then
        raise exception 'Use an ISO date and time with a timezone and a named court';
      end if;
      begin
        starts_at:=stamp::timestamptz;
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception 'Use a valid fixture date and time';
      end;
      local_date:=(starts_at at time zone 'Africa/Johannesburg')::date;
      if (p_first is not null and local_date<p_first) or (p_last is not null and local_date>p_last) then
        raise exception 'Schedule league fixtures within the event dates';
      end if;
      stamp:=to_char(starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    end if;
    edits:=edits||jsonb_build_object(fixture_id,jsonb_build_object('startsAt',stamp,'court',court));
  end loop;
  for fixture in select value from jsonb_array_elements(p_fixtures) loop
    planned:=planned||jsonb_build_array(fixture||(edits->(fixture->>'id')));
  end loop;
  if exists (
    select 1 from jsonb_array_elements(planned) with ordinality a(m,i)
    join jsonb_array_elements(planned) with ordinality b(m,i) on a.i<b.i and a.m->>'startsAt'=b.m->>'startsAt'
    where lower(a.m->>'court')=lower(b.m->>'court')
      or (a.m->>'homeTeamId') in (b.m->>'homeTeamId',b.m->>'awayTeamId')
      or (a.m->>'awayTeamId') in (b.m->>'homeTeamId',b.m->>'awayTeamId')
  ) then raise exception 'A court or team is booked for more than one fixture at the same time'; end if;
  return planned;
end $$;

create function private.native_team_league_lineup(p_lineup jsonb,p_players jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare first text; second text;
begin
  if jsonb_typeof(p_lineup) is distinct from 'array' then raise exception 'Pick two players from each fixture team'; end if;
  if jsonb_array_length(p_lineup)<>2 or jsonb_typeof(p_lineup->0) is distinct from 'string'
    or jsonb_typeof(p_lineup->1) is distinct from 'string' then raise exception 'Pick two players from each fixture team'; end if;
  first:=p_lineup->>0; second:=p_lineup->>1;
  if first=second or not p_players @> jsonb_build_array(jsonb_build_object('id',first),jsonb_build_object('id',second)) then
    raise exception 'A game lineup must contain two different players from its fixture team';
  end if;
  return p_lineup;
end $$;

create function private.native_team_league_sets(p_sets jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare score jsonb; i integer:=0; home integer; away integer; high integer; low integer; wins integer:=0; losses integer:=0;
begin
  if jsonb_typeof(p_sets) is distinct from 'array' then raise exception 'Record the completed sets for each game'; end if;
  if jsonb_array_length(p_sets) not between 2 and 3 then raise exception 'Record two or three completed sets per game'; end if;
  for score in select value from jsonb_array_elements(p_sets) loop
    i:=i+1;
    if wins=2 or losses=2 then raise exception 'A game ends when one pair has won two sets'; end if;
    if jsonb_typeof(score) is distinct from 'array' then raise exception 'Each set needs both scores'; end if;
    if jsonb_array_length(score)<>2 then raise exception 'Each set needs both scores'; end if;
    home:=private.native_team_league_integer(score->0,0,32767);
    away:=private.native_team_league_integer(score->1,0,32767);
    high:=greatest(home,away); low:=least(home,away);
    if not ((high=6 and low<=4) or (high=7 and low in (5,6))
      or (i=3 and ((high=10 and low<=8) or (high>=11 and high-low=2)))) then
      raise exception 'Use a completed padel set score or a deciding match tiebreak';
    end if;
    wins:=wins+case when home>away then 1 else 0 end;
    losses:=losses+case when away>home then 1 else 0 end;
  end loop;
  if greatest(wins,losses)<>2 then raise exception 'A game needs two set wins for one pair'; end if;
  return p_sets;
end $$;

create function private.native_team_league_result(p_fixtures jsonb,p_teams jsonb,p_expected_games integer,p_data jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare fixture jsonb; game jsonb; games jsonb:='[]'; fixture_id text:=p_data->>'fixtureId';
  picked jsonb:=p_data->'games'; home_players jsonb; away_players jsonb;
begin
  select item into fixture from jsonb_array_elements(p_fixtures) item where item->>'id'=fixture_id;
  if not found or jsonb_typeof(picked) is distinct from 'array' then raise exception 'Choose a fixture from this league and enter its games'; end if;
  if jsonb_array_length(picked)<>p_expected_games then raise exception 'Record all % games for this fixture',p_expected_games; end if;
  select item->'players' into home_players from jsonb_array_elements(p_teams) item where item->>'id'=fixture->>'homeTeamId';
  select item->'players' into away_players from jsonb_array_elements(p_teams) item where item->>'id'=fixture->>'awayTeamId';
  if home_players is null or away_players is null then raise exception 'The fixture teams are no longer available'; end if;
  for game in select value from jsonb_array_elements(picked) loop
    games:=games||jsonb_build_array(jsonb_build_object(
      'homePlayerIds',private.native_team_league_lineup(game->'homePlayerIds',home_players),
      'awayPlayerIds',private.native_team_league_lineup(game->'awayPlayerIds',away_players),
      'sets',private.native_team_league_sets(game->'sets')
    ));
  end loop;
  return (select jsonb_agg(case when item->>'id'=fixture_id then item||jsonb_build_object('games',games) else item end order by ordinality)
    from jsonb_array_elements(p_fixtures) with ordinality f(item,ordinality));
end $$;

create function public.get_native_team_league(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season private.native_team_leagues;
begin
  perform private.native_team_league_event(p_event,false);
  select * into season from private.native_team_leagues where event_id=p_event;
  return private.native_team_league_snapshot(p_event,season);
end $$;

create function public.manage_native_team_league(p_event bigint,p_expected_revision integer,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare event public.calendar; season private.native_team_leagues; setup jsonb; next_fixtures jsonb;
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
      setup:=private.native_team_league_setup(p_data);
      if setup->'teams'=season.teams and setup->'rules'=season.rules then
        return private.native_team_league_snapshot(p_event,season);
      end if;
      if season.fixtures<>'[]'::jsonb then raise exception 'Reset the generated fixtures before changing setup'; end if;
      season.teams:=setup->'teams'; season.rules:=setup->'rules';
    when 'generate' then
      if season.fixtures<>'[]'::jsonb then raise exception 'The league already has generated fixtures'; end if;
      season.fixtures:=private.native_team_league_fixtures(season.teams);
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
    set revision=season.revision+1,state=season.state,teams=season.teams,rules=season.rules,fixtures=season.fixtures
    where s.event_id=p_event returning s.* into season;
  return private.native_team_league_snapshot(p_event,season);
end $$;

create function public.get_public_native_team_league(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.native_team_league_snapshot(p_event,l)
  from private.native_team_leagues l join public.calendar c on c.id=l.event_id
  where l.event_id=p_event and l.state in ('published','completed')
    and c.is_manual is true and c.is_league is true and c.is_visible is distinct from false
    and c.is_weekly is distinct from true and c.is_quick_event is distinct from true
    and (c.sanction_status is null or c.sanction_status='approved')
    and coalesce(c.registration_access,'public')='public' and c.event_status is distinct from 'cancelled'
$$;

revoke all on function private.native_team_league_event(bigint,boolean),
  private.native_team_league_snapshot(bigint,private.native_team_leagues),private.native_team_league_integer(jsonb,integer,integer),
  private.native_team_league_setup(jsonb),private.native_team_league_fixtures(jsonb),private.native_team_league_schedule(jsonb,jsonb,date,date),
  private.native_team_league_lineup(jsonb,jsonb),private.native_team_league_sets(jsonb),private.native_team_league_result(jsonb,jsonb,integer,jsonb)
  from public,anon,authenticated,service_role;
revoke all on function public.get_native_team_league(bigint),public.manage_native_team_league(bigint,integer,text,jsonb),
  public.get_public_native_team_league(bigint) from public,anon,authenticated,service_role;
grant execute on function public.get_native_team_league(bigint),public.manage_native_team_league(bigint,integer,text,jsonb) to authenticated;
grant execute on function public.get_public_native_team_league(bigint) to anon,authenticated;
notify pgrst,'reload schema';
