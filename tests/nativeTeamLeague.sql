\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_team_league_test' or to_regclass('private.native_team_leagues') is not null then
    raise exception 'Use the empty disposable fourm_native_team_league_test database';
  end if;
end $$;
begin;
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('league_test.email',true),'')
$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and auth.email()<>'expired@example.invalid'
$$;
create function private.admin_module(text) returns boolean language sql stable as $$
  select $1='calendar' and auth.email()='calendar-admin@example.invalid'
$$;
create table public.organisations (id uuid primary key,status text);
create table public.organisation_members (organisation_id uuid,user_email text,role text);
create table public.calendar (
  id bigint primary key, organisation_id uuid,is_manual boolean,is_league boolean,event_status text,
  is_visible boolean,sanction_status text,registration_access text,start_date date,end_date date,
  is_weekly boolean,is_quick_event boolean
);
create table public.players (id bigint primary key,name text,approved boolean,account_type text);
create view public.players_public as select * from public.players where approved;
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql

insert into public.organisations values
 ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved'),
 ('cccccccc-3333-4333-8333-333333333333','pending');
insert into public.organisation_members values
 ('aaaaaaaa-1111-4111-8111-111111111111',' Owner@example.invalid ','owner'),
 ('aaaaaaaa-1111-4111-8111-111111111111','admin@example.invalid','admin'),
 ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
 ('aaaaaaaa-1111-4111-8111-111111111111','expired@example.invalid','owner'),
 ('bbbbbbbb-2222-4222-8222-222222222222','other-owner@example.invalid','owner'),
 ('cccccccc-3333-4333-8333-333333333333','owner@example.invalid','owner');
insert into public.calendar
select n,'aaaaaaaa-1111-4111-8111-111111111111',true,true,'active',true,'approved','public','2035-01-20','2035-01-25',false,false
from generate_series(10,18) n;
update public.calendar set organisation_id='bbbbbbbb-2222-4222-8222-222222222222' where id=11;
update public.calendar set organisation_id='cccccccc-3333-4333-8333-333333333333' where id=12;
update public.calendar set is_manual=false where id=13;
update public.calendar set is_league=false where id=14;
update public.calendar set event_status='cancelled' where id=15;
update public.calendar set is_weekly=true where id=16;
update public.calendar set is_quick_event=true where id=17;
update public.calendar set is_visible=false where id=18;
insert into public.players select n,'Player '||n,n<>9,case when n=10 then 'coach' else 'player' end
from generate_series(1,10) n;
insert into public.players select n,'Synthetic Player '||n,true,'player' from generate_series(101,116) n;
insert into public.calendar
select 19,organisation_id,true,true,'active',true,'approved','public',start_date,end_date,false,false
from public.calendar where id=10;

do $$begin
  if not (select relrowsecurity from pg_class where oid='private.native_team_leagues'::regclass)
    or has_table_privilege('anon','private.native_team_leagues','SELECT')
    or has_table_privilege('authenticated','private.native_team_leagues','INSERT')
    or has_table_privilege('service_role','private.native_team_leagues','UPDATE')
    or has_function_privilege('anon','public.get_native_team_league(bigint)','EXECUTE')
    or has_function_privilege('anon','public.manage_native_team_league(bigint,integer,text,jsonb)','EXECUTE')
    or has_function_privilege('service_role','public.manage_native_team_league(bigint,integer,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.native_team_league_setup(jsonb)','EXECUTE') then
    raise exception 'A client gained direct access to the private team league store';
  end if;
end $$;

set local role anon;
do $$begin
  if public.get_public_native_team_league(10) is not null then raise exception 'Uninitialised league exposed'; end if;
end $$;
reset role;

set local role authenticated;
do $$
declare actor text; event_id bigint; league jsonb; new_setup jsonb; wrong_setup jsonb; fixture jsonb;
  assignments jsonb; conflict jsonb; games jsonb; wrong_games jsonb; home_players jsonb; away_players jsonb;
  revision integer;
begin
  foreach actor in array array['staff@example.invalid','expired@example.invalid','other-owner@example.invalid',''] loop
    perform set_config('league_test.email',actor,true);
    begin
      perform public.manage_native_team_league(10,0,'reset');
      raise exception 'Unexpected actor admitted';
    exception when insufficient_privilege then null;
    end;
  end loop;
  perform set_config('league_test.email','owner@example.invalid',true);
  foreach event_id in array array[11,12,13,14,15,16,17,99] loop
    begin
      perform public.get_native_team_league(event_id);
      raise exception 'Invalid or foreign league was readable';
    exception when insufficient_privilege then null;
    end;
  end loop;
  league:=public.get_native_team_league(10);
  if league->'revision' is distinct from '0'::jsonb or league->>'state'<>'draft'
    or league->'rules' is distinct from '{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb then
    raise exception 'Default league receipt is incorrect';
  end if;
  if public.get_public_native_team_league(10) is not null then raise exception 'Private draft visible'; end if;
  if public.get_native_team_league(18)->>'state' is distinct from 'draft' then raise exception 'Hidden draft cannot be prepared'; end if;
  begin
    perform public.manage_native_team_league(18,0,'publish');
    raise exception using errcode='XX000',message='Hidden league was published';
  exception when raise_exception then
    if sqlerrm not like 'The event needs public visibility%' then raise; end if;
  end;

  select jsonb_build_object('teams',jsonb_agg(jsonb_build_object(
    'id','11111111-1111-4111-8111-00000000000'||n,'name','Team '||n,'captainId',(n*2-1)::text,
    'players',jsonb_build_array(jsonb_build_object('id',(2*n-1)::text,'name','spoofed name','email','private'),
      jsonb_build_object('id',(2*n)::text,'name','spoofed name'))
  ) order by n),'rules','{"gamesPerFixture":2,"winPoints":3,"drawPoints":1,"lossPoints":0}'::jsonb)
    into new_setup from generate_series(1,3) n;
  foreach wrong_setup in array array[
    jsonb_set(new_setup,'{teams,1,players,0,id}','"1"'),
    jsonb_set(new_setup,'{teams,1,captainId}','"1"'),
    jsonb_set(new_setup,'{teams,1,players,0,id}','"9"'),
    jsonb_set(new_setup,'{teams,1,players,0,id}','"10"'),
    jsonb_set(new_setup,'{teams,1,name}','" TEAM 1 "'),
    jsonb_set(new_setup,'{rules,gamesPerFixture}','0')
  ] loop
    begin
      perform public.manage_native_team_league(10,0,'save_setup',wrong_setup);
      raise exception using errcode='XX000',message='Invalid setup was saved';
    exception when raise_exception then null;
    end;
  end loop;
  league:=public.manage_native_team_league(10,0,'save_setup',new_setup);
  if league->'revision' is distinct from '1'::jsonb or league#>>'{teams,0,players,0,name}'<>'Player 1'
    or league::text like '%private%' or league::text like '%spoofed%' then raise exception 'Setup projection is not canonical'; end if;
  begin
    perform public.manage_native_team_league(10,0,'generate');
    raise exception 'A stale league revision could change the fixtures';
  exception when serialization_failure then null;
  end;
  perform set_config('league_test.email','admin@example.invalid',true);
  league:=public.manage_native_team_league(10,1,'generate');
  if league->'revision' is distinct from '2'::jsonb or jsonb_array_length(league->'fixtures')<>3
    or (select count(distinct f->'round') from jsonb_array_elements(league->'fixtures') f)<>3
    or (select count(distinct array[least(f->>'homeTeamId',f->>'awayTeamId'),greatest(f->>'homeTeamId',f->>'awayTeamId')])
      from jsonb_array_elements(league->'fixtures') f)<>3 then raise exception 'Three-team round robin is wrong'; end if;
  if public.manage_native_team_league(10,2,'save_setup',new_setup) is distinct from league then
    raise exception 'An unchanged setup rewrote generated fixtures';
  end if;
  begin
    perform public.manage_native_team_league(10,2,'save_setup',jsonb_set(new_setup,'{teams,0,name}','"Renamed"'));
    raise exception using errcode='XX000',message='Changed setup overwrote generated fixtures';
  exception when raise_exception then null;
  end;
  begin
    perform public.manage_native_team_league(10,2,'publish');
    raise exception using errcode='XX000',message='Unscheduled fixtures were published';
  exception when raise_exception then null;
  end;
  league:=public.manage_native_team_league(10,2,'reset');
  if league->'fixtures' is distinct from '[]'::jsonb or jsonb_array_length(league->'teams')<>3 then raise exception 'Reset discarded setup'; end if;
  league:=public.manage_native_team_league(10,3,'generate');
  select jsonb_agg(jsonb_build_object('id',f->>'id','startsAt',to_char(
    '2035-01-21 12:00:00'::timestamp+ordinality*interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS')||'+02:00',
    'court','Court '||ordinality) order by ordinality) into assignments
  from jsonb_array_elements(league->'fixtures') with ordinality as list(f,ordinality);
  conflict:=jsonb_set(assignments,'{1,startsAt}',assignments#>'{0,startsAt}');
  foreach wrong_setup in array array[
    conflict,assignments-0,jsonb_set(assignments,'{1,id}',assignments#>'{0,id}'),
    jsonb_set(assignments,'{0,startsAt}','"2035-01-26T10:00:00+02:00"'),
    jsonb_set(assignments,'{0,startsAt}','"2035-01-21T10:00:00"'),
    jsonb_set(assignments,'{0,durationMinutes}','61'),
    jsonb_set(assignments,'{0,durationMinutes}','0'),
    jsonb_set(assignments,'{0,durationMinutes}','"60"'),
    jsonb_set(jsonb_set(assignments,'{0,startsAt}','"2035-01-25T23:30:00+02:00"'),'{0,durationMinutes}','31')
  ] loop
    begin
      perform public.manage_native_team_league(10,4,'save_schedule',jsonb_build_object('fixtures',wrong_setup));
      raise exception using errcode='XX000',message='An invalid schedule was saved';
    exception when raise_exception then null;
    end;
  end loop;
  league:=public.manage_native_team_league(10,4,'save_schedule',jsonb_build_object('fixtures',jsonb_set(assignments,'{0,durationMinutes}','60')));
  if league#>>'{fixtures,0,startsAt}'<>'2035-01-21T11:00:00.000000Z'
    or league#>'{fixtures,0,durationMinutes}' is distinct from '60'::jsonb
    or league#>'{fixtures,1,durationMinutes}' is not null
    or public.get_public_native_team_league(10) is not null then raise exception 'Draft schedule was public or time was not canonical'; end if;
  if public.manage_native_team_league(10,5,'save_schedule',jsonb_build_object('fixtures',assignments)) is distinct from league then
    raise exception 'An older client erased the saved duration';
  end if;
  execute 'reset role';
  update public.calendar set start_date='2035-01-22' where id=10;
  execute 'set local role authenticated';
  begin
    perform public.manage_native_team_league(10,5,'publish');
    raise exception using errcode='XX000',message='Changing the event dates allowed an obsolete schedule to publish';
  exception when raise_exception then
    if SQLERRM<>'Schedule league fixtures within the event dates' then raise; end if;
  end;
  execute 'reset role';
  update public.calendar set start_date='2035-01-20' where id=10;
  execute 'set local role authenticated';
  league:=public.manage_native_team_league(10,5,'publish');
  if league is distinct from public.get_public_native_team_league(10) then raise exception 'Published league snapshot is incomplete'; end if;
  begin
    perform public.manage_native_team_league(10,6,'complete');
    raise exception using errcode='XX000',message='An unscored league was completed';
  exception when raise_exception then null;
  end;
  revision:=6;
  for fixture in select value from jsonb_array_elements(league->'fixtures') loop
    select jsonb_agg(p->'id' order by ordinality) into home_players
    from jsonb_array_elements(league->'teams') t, jsonb_array_elements(t->'players') with ordinality as ps(p,ordinality)
    where t->>'id'=fixture->>'homeTeamId';
    select jsonb_agg(p->'id' order by ordinality) into away_players
    from jsonb_array_elements(league->'teams') t, jsonb_array_elements(t->'players') with ordinality as ps(p,ordinality)
    where t->>'id'=fixture->>'awayTeamId';
    games:=jsonb_build_array(
      jsonb_build_object('homePlayerIds',home_players,'awayPlayerIds',away_players,'sets','[[6,4],[7,6]]'::jsonb),
      jsonb_build_object('homePlayerIds',home_players,'awayPlayerIds',away_players,'sets','[[6,4],[3,6],[9,11]]'::jsonb)
    );
    if revision=6 then
      foreach wrong_games in array array[
        games-0,jsonb_set(games,'{0,awayPlayerIds}',home_players),
        jsonb_set(games,'{0,sets}','[[6,4],[7,6],[6,1]]'),
        jsonb_set(games,'{0,sets}','[[7,0],[7,6]]'),
        jsonb_set(games,'{1,sets}','[[6,4],[3,6],[9,10]]')
      ] loop
        begin
          perform public.manage_native_team_league(10,revision,'save_result',jsonb_build_object('fixtureId',fixture->>'id','games',wrong_games));
          raise exception using errcode='XX000',message='An invalid result was saved';
        exception when raise_exception then null;
        end;
      end loop;
    end if;
    league:=public.manage_native_team_league(10,revision,'save_result',jsonb_build_object('fixtureId',fixture->>'id','games',games));
    revision:=revision+1;
  end loop;
  league:=public.manage_native_team_league(10,revision,'complete');
  if league->>'state'<>'completed' or league->'revision' is distinct from '10'::jsonb then raise exception 'League completion failed'; end if;
  begin
    perform public.manage_native_team_league(10,10,'save_result',jsonb_build_object('fixtureId',fixture->>'id','games',games));
    raise exception using errcode='XX000',message='A completed league result was edited';
  exception when raise_exception then null;
  end;
  perform set_config('league_test.email','calendar-admin@example.invalid',true);
  new_setup:=jsonb_set(new_setup,'{teams,3}',jsonb_build_object('id','11111111-1111-4111-8111-000000000004',
    'name','Team 4','captainId','7','players','[{"id":"7"},{"id":"8"}]'::jsonb));
  perform public.manage_native_team_league(11,0,'save_setup',new_setup);
  league:=public.manage_native_team_league(11,1,'generate');
  if jsonb_array_length(league->'fixtures')<>6 or (select count(distinct f->'round') from jsonb_array_elements(league->'fixtures') f)<>3
    then raise exception 'Four-team round robin is wrong'; end if;
  select jsonb_agg(jsonb_build_object('id',f->>'id','startsAt',to_char(
    '2035-01-21 12:00:00'::timestamp+(f->>'round')::integer*interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS')||'+02:00',
    'court',case when ordinality%2=0 then 'Court A' else 'Court B' end) order by ordinality) into assignments
  from jsonb_array_elements(league->'fixtures') with ordinality as list(f,ordinality);
  begin
    perform public.manage_native_team_league(11,2,'save_schedule',jsonb_build_object('fixtures',jsonb_set(assignments,'{1,court}','"court b"')));
    raise exception using errcode='XX000',message='A court clash was saved';
  exception when raise_exception then null;
  end;
  conflict:=jsonb_set(jsonb_set(assignments,'{0,durationMinutes}','45'),'{1,startsAt}','"2035-01-21T11:30:00+00:00"');
  begin
    perform public.manage_native_team_league(11,2,'save_schedule',jsonb_build_object('fixtures',jsonb_set(conflict,'{1,court}','" court b "')));
    raise exception using errcode='XX000',message='An overlapping same-court booking was saved';
  exception when raise_exception then
    if SQLERRM<>'A court has overlapping league fixture bookings' then raise; end if;
  end;
  league:=public.manage_native_team_league(11,2,'save_schedule',jsonb_build_object('fixtures',conflict));
  conflict:=jsonb_set(conflict,'{0}',jsonb_build_object('id',assignments#>>'{0,id}','startsAt',null,'court',null));
  league:=public.manage_native_team_league(11,3,'save_schedule',jsonb_build_object('fixtures',conflict));
  if league#>'{fixtures,0,durationMinutes}' is not null or league#>>'{fixtures,0,startsAt}' is not null then
    raise exception 'Removing a booking retained its time block';
  end if;
end $$;
reset role;

set local role authenticated;
do $$
declare
  league jsonb; setup jsonb; assignments jsonb; fixture jsonb; games jsonb;
  home_players jsonb; away_players jsonb; revision integer:=4;
begin
  perform set_config('league_test.email','owner@example.invalid',true);
  select jsonb_build_object('teams',jsonb_agg(jsonb_build_object(
    'id','22222222-2222-4222-8222-00000000000'||n,'name','Synthetic Team '||n,'captainId',(99+2*n)::text,
    'players',jsonb_build_array(jsonb_build_object('id',(99+2*n)::text),jsonb_build_object('id',(100+2*n)::text))
  ) order by n),'rules','{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb)
    into setup from generate_series(1,8) n;
  perform public.manage_native_team_league(19,0,'save_setup',setup);
  league:=public.manage_native_team_league(19,1,'generate');
  if jsonb_array_length(league->'fixtures')<>28
    or (select count(distinct f->'round') from jsonb_array_elements(league->'fixtures') f)<>7
    or (select count(distinct array[least(f->>'homeTeamId',f->>'awayTeamId'),greatest(f->>'homeTeamId',f->>'awayTeamId')])
      from jsonb_array_elements(league->'fixtures') f)<>28 then raise exception 'Eight-team round robin is wrong'; end if;
  select jsonb_agg(jsonb_build_object('id',f->>'id','startsAt',to_char(
    '2035-01-21 07:00:00'::timestamp+(f->>'round')::integer*interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS')||'+02:00',
    'court','Court '||((ordinality-1)%4+1)) order by ordinality) into assignments
  from jsonb_array_elements(league->'fixtures') with ordinality as list(f,ordinality);
  perform public.manage_native_team_league(19,2,'save_schedule',jsonb_build_object('fixtures',assignments));
  league:=public.manage_native_team_league(19,3,'publish');
  for fixture in select value from jsonb_array_elements(league->'fixtures') loop
    select jsonb_agg(p->'id' order by ordinality) into home_players
    from jsonb_array_elements(league->'teams') t, jsonb_array_elements(t->'players') with ordinality as ps(p,ordinality)
    where t->>'id'=fixture->>'homeTeamId';
    select jsonb_agg(p->'id' order by ordinality) into away_players
    from jsonb_array_elements(league->'teams') t, jsonb_array_elements(t->'players') with ordinality as ps(p,ordinality)
    where t->>'id'=fixture->>'awayTeamId';
    select jsonb_agg(jsonb_build_object('homePlayerIds',home_players,'awayPlayerIds',away_players,
      'sets',case when game%2=0 then '[[4,6],[5,7]]'::jsonb else '[[6,4],[7,6]]'::jsonb end) order by game) into games
    from generate_series(1,4) game;
    league:=public.manage_native_team_league(19,revision,'save_result',jsonb_build_object('fixtureId',fixture->>'id','games',games));
    revision:=revision+1;
  end loop;
  league:=public.manage_native_team_league(19,revision,'complete');
  if league->'eventId' is distinct from '19'::jsonb or league->'revision' is distinct from '33'::jsonb
    or league->>'state' is distinct from 'completed'
    or (select sum(jsonb_array_length(f->'games')) from jsonb_array_elements(league->'fixtures') f)<>112
    or league is distinct from public.get_public_native_team_league(19) then
    raise exception 'Eight-team public league did not retain all 112 completed doubles games';
  end if;
end $$;
reset role;

set local role anon;
do $$begin
  if public.get_public_native_team_league(10)->>'state' is distinct from 'completed'
    or public.get_public_native_team_league(11) is not null
    or public.get_public_native_team_league(19)->'revision' is distinct from '33'::jsonb
    or (select sum(jsonb_array_length(f->'games'))
      from jsonb_array_elements(public.get_public_native_team_league(19)->'fixtures') f)<>112
    then raise exception 'Anonymous publication boundary is wrong'; end if;
end $$;
reset role;
savepoint publication_visibility;
update public.calendar set is_visible=false where id=10;
set local role anon;
do $$begin
  if public.get_public_native_team_league(10) is not null then raise exception 'Hidden league was exposed'; end if;
end $$;
rollback to savepoint publication_visibility;
savepoint publication_access;
update public.calendar set registration_access='code' where id=10;
set local role anon;
do $$begin
  if public.get_public_native_team_league(10) is not null then raise exception 'Protected league was exposed'; end if;
end $$;
rollback to savepoint publication_access;
savepoint publication_approval;
update public.calendar set sanction_status='pending' where id=10;
set local role anon;
do $$begin
  if public.get_public_native_team_league(10) is not null then raise exception 'Unapproved league was exposed'; end if;
end $$;
rollback to savepoint publication_approval;
rollback;
