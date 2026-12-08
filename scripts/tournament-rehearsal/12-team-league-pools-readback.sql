-- Controlled staging checkpoint for the native Team League calendar and released pools.
-- Set fourm.rehearsal_target to 'isolated-staging' inside the release transaction.
-- Canonical sources (SHA-256):
-- 20261201160000 0c75c4a4e53bc68efd04f766900f84e03fb8ca1bc59106479fef1a77809a9980
-- 20261202100000 576c0b3d6b31eabbb6870a59e2077f8f77e370ca5b084d4dcfbe50c1c2571cce
-- 20261202100500 368702939bd2be25a7ecb8cdd868e27aafee53b0d230f60bc7b56ade73f80776
-- 20261202110000 9b3c6683c15a0f3f9fd377291e3e6bdc6ff4f058ee538539c3bb563368eb961e
-- Scope: league storage, organiser roster/pools, court planning, scoring and public readers.
-- Registration, captain submissions, broadcast recipients and combined player readers release separately.
do $team_league_pools_release$
declare
  incompatible text;
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging' then
    raise exception 'Team League pools require an explicit isolated staging target' using errcode='55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3
    or not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null
    or not has_schema_privilege(current_user,'private','CREATE')
    or not has_schema_privilege(current_user,'public','CREATE') then
    raise exception 'Team League pools require the reviewed Supabase roles and database operator' using errcode='55000';
  end if;

  select string_agg(v.signature,', ' order by v.signature) into incompatible
  from (values
    ('private.permission_actor_active()','3d0fe2fa06ecc85a959445087727ac54'),
    ('private.admin_module(text)','cbe0e40dbe92006ef3081fe479e75f9b')
  ) v(signature,body)
  left join pg_proc p on p.oid=to_regprocedure(v.signature)
  where p.prorettype is distinct from 'boolean'::regtype or p.prosecdef is distinct from true
    or p.prokind is distinct from 'f' or p.provolatile is distinct from 's'
    or p.proconfig is distinct from array['search_path=""']
    or md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) is distinct from v.body;
  if incompatible is not null then
    raise exception 'Team League pools require the reviewed active-account and module authority: %',incompatible using errcode='55000';
  end if;

  with expected(relation,columns,types) as (
    values
      ('public.calendar',array['id'],array['bigint']),
      ('public.calendar',array['start_date','end_date'],array['date','timestamp without time zone']),
      ('public.calendar',array['cancelled_at'],array['timestamp with time zone']),
      ('public.calendar',array['organisation_id'],array['uuid']),
      ('public.calendar',array['is_manual','is_league','is_visible','is_weekly','is_quick_event'],array['boolean']),
      ('public.calendar',array['event_status','registration_access','sanction_status'],array['text','character varying']),
      ('public.organisations',array['id'],array['uuid']),
      ('public.organisations',array['status'],array['text','character varying']),
      ('public.organisation_members',array['organisation_id'],array['uuid']),
      ('public.organisation_members',array['role','user_email'],array['text','character varying']),
      ('public.players',array['id'],array['bigint']),
      ('public.players_public',array['id'],array['bigint']),
      ('public.players_public',array['name','account_type'],array['text','character varying']),
      ('public.players_public',array['approved'],array['boolean'])
  )
  select string_agg(e.relation||'.'||k.name,', ' order by e.relation,k.name) into incompatible
  from expected e cross join lateral unnest(e.columns) k(name)
  left join pg_attribute a on a.attrelid=to_regclass(e.relation) and a.attname=k.name
    and a.attnum>0 and not a.attisdropped
  where a.attnum is null or not (a.atttypid::regtype::text=any(e.types));
  if incompatible is not null then
    raise exception 'Missing or incompatible Team League columns: %',incompatible using errcode='55000';
  end if;

  if to_regtype('private.native_team_leagues') is not null or to_regclass('private.native_club_leagues') is not null
    or to_regclass('private.native_team_league_registration_requests') is not null
    or to_regclass('private.native_team_league_lineups') is not null
    or to_regclass('private.native_team_league_score_submissions') is not null
    or exists (
      select from pg_proc p
      where p.pronamespace in ('private'::regnamespace,'public'::regnamespace)
        and p.proname ~ '(^|_)native_team_league($|_)'
    ) then
    raise exception 'The Team League pools release overlaps installed league objects' using errcode='55000';
  end if;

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
  alter table private.native_team_leagues add column pools jsonb not null default '[]'
    check (jsonb_typeof(pools)='array' and jsonb_array_length(pools)<=32);

  -- Canonical organiser scope with stamped cancellation.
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
      or event.is_weekly is true or event.is_quick_event is true or event.cancelled_at is not null
      or lower(btrim(coalesce(event.event_status,''))) in ('cancelled','canceled') then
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
        or coalesce(jsonb_typeof(team->'captainId'),'null') not in ('string','null')
        or team_id=any(team_ids) or lower(team_name)=any(team_names)
        or jsonb_typeof(team->'players') is distinct from 'array' then
        raise exception 'Give each team a unique identity and name, a roster and a captain';
      end if;
      if jsonb_array_length(team->'players')>64 then
        raise exception 'A team can have up to 64 players';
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
      if captain_id is not null and not team_players @> jsonb_build_array(jsonb_build_object('id',captain_id)) then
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

  create function private.guard_native_team_league_roster_ready()
  returns trigger language plpgsql set search_path='' as $$
  begin
    -- Draft schedule edits, results and completion do not revalidate frozen rosters.
    if not ((old.fixtures='[]'::jsonb and new.fixtures<>'[]'::jsonb)
      or (old.state='draft' and new.state='published')) then return new; end if;

    if jsonb_array_length(new.teams)<2 or exists(
      select 1 from jsonb_array_elements(new.teams) t
      where t->>'captainId' is null or jsonb_array_length(t->'players')<2
    ) then raise exception 'Every team needs at least two approved players and a captain before generating or publishing fixtures'; end if;

    -- Season writers already hold the exact season row lock. Protect the current
    -- profile approvals while the verified roster becomes eligible for play.
    perform 1 from public.players p where p.id in (
      select (m->>'id')::bigint from jsonb_array_elements(new.teams) t,jsonb_array_elements(t->'players') m
    ) order by p.id for share;
    perform private.native_team_league_setup(jsonb_build_object('teams',new.teams,'rules',new.rules));
    return new;
  end $$;

  create trigger guard_native_team_league_roster_ready
  before update of fixtures,state on private.native_team_leagues
  for each row execute function private.guard_native_team_league_roster_ready();

  create function private.native_team_league_schedule(p_fixtures jsonb,p_review jsonb,p_first date,p_last date)
  returns jsonb language plpgsql stable set search_path='' as $$
  declare
    edit jsonb; fixture jsonb; fixture_id text; court text; stamp text;
    starts_at timestamptz; duration_minutes integer; local_date date; conflict_kind text;
    existing jsonb; edits jsonb:='{}'; planned jsonb;
  begin
    if jsonb_typeof(p_review) is distinct from 'array' then raise exception 'Review the complete league schedule'; end if;
    if jsonb_array_length(p_review)<>jsonb_array_length(p_fixtures) or jsonb_array_length(p_fixtures)=0 then
      raise exception 'Include every generated fixture when saving the league schedule';
    end if;
    select jsonb_object_agg(f.value->>'id',f.value) into existing from jsonb_array_elements(p_fixtures) f(value);
    for edit in select value from jsonb_array_elements(p_review) loop
      fixture_id:=edit->>'id'; stamp:=edit->>'startsAt'; court:=btrim(edit->>'court');
      fixture:=existing->fixture_id;
      if jsonb_typeof(edit->'id') is distinct from 'string' or edits ? fixture_id or fixture is null then
        raise exception 'Review each fixture from this league exactly once';
      end if;
      if coalesce(jsonb_typeof(edit->'startsAt'),'missing') not in ('string','null')
        or coalesce(jsonb_typeof(edit->'court'),'missing') not in ('string','null')
        or (stamp is null)<>(court is null) then
        raise exception 'Set both the court and start time for each scheduled fixture';
      end if;
      duration_minutes:=null;
      if edit->>'durationMinutes' is not null then
        if stamp is null then raise exception 'A fixture needs a start time and court before setting its duration'; end if;
        duration_minutes:=private.native_team_league_integer(edit->'durationMinutes',1,1440);
      elsif stamp is not null then
        duration_minutes:=(fixture->>'durationMinutes')::integer;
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
        if (p_first is not null and local_date<p_first) or (p_last is not null and (local_date>p_last
          or starts_at+make_interval(mins=>duration_minutes)>((p_last+1)::timestamp at time zone 'Africa/Johannesburg'))) then
          raise exception 'Schedule league fixtures within the event dates';
        end if;
        stamp:=to_char(starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
      end if;
      edits:=edits||jsonb_build_object(fixture_id,jsonb_build_object('startsAt',stamp,'court',court)
        ||case when duration_minutes is not null then jsonb_build_object('durationMinutes',duration_minutes) else '{}'::jsonb end);
    end loop;
    select jsonb_agg((f.value-'durationMinutes')||(edits->(f.value->>'id')) order by f.ordinality) into planned
    from jsonb_array_elements(p_fixtures) with ordinality f(value,ordinality);

    with slots as (
      select f.value->>'id' as fixture_id,(f.value->>'startsAt')::timestamptz as starts,
        (f.value->>'startsAt')::timestamptz+make_interval(mins=>coalesce((f.value->>'durationMinutes')::integer,0)) as ends,
        lower(f.value->>'court') as court,f.value->>'homeTeamId' as home,f.value->>'awayTeamId' as away
      from jsonb_array_elements(planned) f(value) where f.value->>'startsAt' is not null
    ), resources as (
      select s.fixture_id,s.starts,s.ends,r.kind,r.resource
      from slots s cross join lateral (values ('court',s.court),('team',s.home),('team',s.away)) r(kind,resource)
    ), checked as (
      select r.kind,r.starts,lag(r.starts) over ordered as previous_start,
        max(r.ends) over (ordered rows between unbounded preceding and 1 preceding) as previous_end
      from resources r window ordered as (partition by r.kind,r.resource order by r.starts,r.fixture_id)
    ) select kind into conflict_kind from checked
      where starts=previous_start or starts<previous_end order by kind limit 1;
    if found then raise exception 'A % has overlapping league fixture bookings',conflict_kind; end if;
    return planned;
  end $$;

  create function private.guard_native_team_league_booking_publication()
  returns trigger language plpgsql set search_path='' as $$
  declare first_day date; last_day date;
  begin
    if old.state='draft' and new.state='published' then
      select c.start_date::date,c.end_date::date into first_day,last_day
        from public.calendar c where c.id=new.event_id for share;
      perform private.native_team_league_schedule(new.fixtures,new.fixtures,first_day,last_day);
    end if;
    return new;
  end $$;

  create trigger guard_native_team_league_booking_publication before update of state on private.native_team_leagues
  for each row execute function private.guard_native_team_league_booking_publication();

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

  -- Core pool operations and both public wire formats. Match the staging Calendar visibility rules.
  create function private.native_team_league_snapshot(p_event bigint,p_season private.native_team_leagues)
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

  create function public.manage_native_team_league(p_event bigint,p_expected_revision integer,p_action text,p_data jsonb default '{}')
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
          or (event.sanction_status is not null and event.sanction_status<>'approved')
          or lower(btrim(coalesce(event.event_status,''))) in ('draft','pending','private','withdrawn') then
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
      and coalesce(c.registration_access,'public')='public' and c.cancelled_at is null
      and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','cancelled','canceled')
  $$;

  -- Keep the old wire format for devices that render one standings table.
  create function public.get_public_native_team_league(p_event bigint)
  returns jsonb language sql stable security definer set search_path='' as $$
    select snapshot-'pools'
    from public.get_public_native_team_league_with_pools(p_event) as league(snapshot)
    where snapshot->'pools'='[]'::jsonb
  $$;

  create function public.get_native_team_league(p_event bigint)
  returns jsonb language plpgsql stable security definer set search_path='' as $$
  declare season private.native_team_leagues;
  begin
    perform private.native_team_league_event(p_event,false);
    select * into season from private.native_team_leagues where event_id=p_event;
    return private.native_team_league_snapshot(p_event,season);
  end $$;

  -- Supabase defaults can include client grants. All storage is RPC-only.
  revoke all on function private.native_team_league_event(bigint,boolean),
    private.native_team_league_snapshot(bigint,private.native_team_leagues),
    private.native_team_league_integer(jsonb,integer,integer),private.native_team_league_setup(jsonb),
    private.native_team_league_fixtures(jsonb),private.native_team_league_schedule(jsonb,jsonb,date,date),
    private.native_team_league_lineup(jsonb,jsonb),private.native_team_league_sets(jsonb),
    private.native_team_league_result(jsonb,jsonb,integer,jsonb),private.native_team_league_pool_setup(jsonb),
    private.native_team_league_pool_teams(jsonb,jsonb,jsonb),private.native_team_league_pool_fixtures(jsonb,jsonb),
    private.guard_native_team_league_roster_ready(),private.guard_native_team_league_booking_publication()
    from public,anon,authenticated,service_role;
  revoke all on function public.get_native_team_league(bigint),public.manage_native_team_league(bigint,integer,text,jsonb),
    public.get_public_native_team_league(bigint),public.get_public_native_team_league_with_pools(bigint)
    from public,anon,authenticated,service_role;
  grant execute on function public.get_native_team_league(bigint),
    public.manage_native_team_league(bigint,integer,text,jsonb) to authenticated;
  grant execute on function public.get_public_native_team_league(bigint),
    public.get_public_native_team_league_with_pools(bigint) to anon,authenticated;

  notify pgrst,'reload schema';
end;
$team_league_pools_release$;
