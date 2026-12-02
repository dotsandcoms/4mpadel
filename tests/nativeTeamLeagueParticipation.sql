\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_team_league_participation_test' or to_regclass('private.native_team_leagues') is not null then
    raise exception 'Use the empty disposable fourm_team_league_participation_test database';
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
create function auth.email() returns text language sql stable as $$ select nullif(current_setting('participation_test.email',true),'') $$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and auth.email()<>'expired@example.invalid'
$$;
create function private.admin_module(text) returns boolean language sql stable as $$
  select $1='calendar' and auth.email()='platform@example.invalid'
$$;
create function private.require_broadcast_admin() returns void language plpgsql as $$
begin
  if auth.email() is distinct from 'platform@example.invalid' then raise insufficient_privilege; end if;
end $$;
create table public.organisations (id uuid primary key,status text);
create table public.organisation_members (organisation_id uuid,user_email text,role text);
create table public.calendar (
  id bigint primary key, organisation_id uuid,is_manual boolean,is_league boolean,event_status text,
  is_visible boolean,sanction_status text,registration_access text,start_date date,end_date date,
  is_weekly boolean,is_quick_event boolean,registration_opens_at timestamptz,registration_closes_at timestamptz
);
create table public.players (id bigint primary key,name text,email text,approved boolean,account_type text,notification_prefs jsonb);
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create table public.event_registrations(event_id bigint,division_id uuid,status text,payment_status text,email text,partner_email text,partner_name text);
create table public.tournament_participants(event_id bigint,email text);
create table public.player_push_tokens(email text,token_kind text);
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261201160517_include_native_team_league_push_audience.sql
\ir ../supabase/migrations/20261202080000_native_team_league_captain_lineups.sql
\ir ../supabase/migrations/20261202083000_native_team_league_registration.sql
\ir ../supabase/migrations/20261202100000_native_team_league_draft_rosters.sql
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql

\ir ../supabase/migrations/20261202110000_native_team_league_pools.sql
\ir ../supabase/migrations/20261202120000_native_team_league_participation.sql

insert into public.organisations values
 ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
 ('aaaaaaaa-1111-4111-8111-111111111111','host@example.invalid','admin'),
 ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
 ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar
select n,'aaaaaaaa-1111-4111-8111-111111111111',true,true,'active',true,'approved','public',
  current_date,current_date+10,false,false,null,null from generate_series(401,406) n;
update public.calendar set organisation_id='bbbbbbbb-2222-4222-8222-222222222222' where id=406;
insert into public.players
select n,'Roster Player '||n,'player'||n||'@example.invalid',true,'player','{}' from generate_series(1,21) n;

create function pg_temp.participation_setup(p_count integer,p_games integer,p_grouped boolean) returns jsonb language sql as $$
  select jsonb_build_object('teams',jsonb_agg(jsonb_build_object(
      'id','20000000-0000-4000-8000-'||lpad(n::text,12,'0'),'name','Team '||n,
      'captainId',(3*n-2)::text,
      'players',(select jsonb_agg(jsonb_build_object('id',p::text) order by p) from generate_series(3*n-2,3*n) p)
    )||(case when p_grouped then jsonb_build_object('poolId',
      case when n<=3 then 'abcccccc-0000-4000-8000-000000000001' else 'abcccccc-0000-4000-8000-000000000002' end)
      else '{}'::jsonb end) order by n),
    'rules',jsonb_build_object('gamesPerFixture',p_games,'winPoints',2,'drawPoints',1,'lossPoints',0))
    ||(case when p_grouped then '{"pools":[
      {"id":"abcccccc-0000-4000-8000-000000000001","name":"Pool A"},
      {"id":"abcccccc-0000-4000-8000-000000000002","name":"Pool B"}
    ]}'::jsonb else '{}'::jsonb end)
  from generate_series(1,p_count) n
$$;
create function pg_temp.publish_participation_league(p_event bigint,p_count integer,p_games integer,p_grouped boolean)
returns jsonb language plpgsql as $$
declare season jsonb; schedule jsonb;
begin
  perform public.manage_native_team_league(p_event,0,'save_setup',pg_temp.participation_setup(p_count,p_games,p_grouped));
  season:=public.manage_native_team_league(p_event,1,'generate');
  select jsonb_build_object('fixtures',jsonb_agg(jsonb_build_object(
    'id',f.value->'id','court','Court '||f.position,
    'startsAt',to_char((current_date+2)::timestamp+make_interval(hours=>8+2*(f.value->>'round')::integer),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'durationMinutes',60
  ) order by f.position)) into schedule from jsonb_array_elements(season->'fixtures') with ordinality f(value,position);
  perform public.manage_native_team_league(p_event,2,'save_schedule',schedule);
  return public.manage_native_team_league(p_event,3,'publish');
end $$;
create function pg_temp.score_participation_league(p_event bigint,p_season jsonb,p_games integer) returns jsonb language plpgsql as $$
declare season jsonb:=p_season; fixture jsonb; official_games jsonb;
begin
  for fixture in select value from jsonb_array_elements(season->'fixtures') loop
    select jsonb_agg(jsonb_build_object(
      'homePlayerIds',jsonb_build_array(h#>'{players,0,id}',h#>'{players,1,id}'),
      'awayPlayerIds',jsonb_build_array(a#>'{players,0,id}',a#>'{players,1,id}'),
      'sets',case when g%2=1 then '[[6,4],[6,2]]'::jsonb else '[[4,6],[7,5],[8,10]]'::jsonb end
    ) order by g) into official_games
    from jsonb_array_elements(season->'teams') h,jsonb_array_elements(season->'teams') a,generate_series(1,p_games) g
    where h->>'id'=fixture->>'homeTeamId' and a->>'id'=fixture->>'awayTeamId';
    season:=public.manage_native_team_league(p_event,(season->>'revision')::integer,'save_result',
      jsonb_build_object('fixtureId',fixture->'id','games',official_games));
  end loop;
  return season;
end $$;
create function pg_temp.expect_participation_error(command text,expected_state text,expected_message text default '%')
returns void language plpgsql as $$
begin
  begin
    execute command;
  exception when others then
    if sqlstate=expected_state and sqlerrm like expected_message then return; end if;
    raise;
  end;
  raise exception 'Expected rejection for %',command;
end $$;
create function pg_temp.participation_row(p_fixture jsonb,p_game integer) returns jsonb language sql as $$
  select jsonb_build_object('fixtureId',p_fixture->'id','poolId',p_fixture->'poolId','round',p_fixture->'round','gameNumber',p_game,
    'homePlayerIds',p_fixture->'games'->(p_game-1)->'homePlayerIds','awayPlayerIds',p_fixture->'games'->(p_game-1)->'awayPlayerIds',
    'sets',p_fixture->'games'->(p_game-1)->'sets')
$$;

do $$begin
  if not has_function_privilege('authenticated','public.get_native_team_league_participation(bigint,integer,integer,integer)','EXECUTE')
    or has_function_privilege('anon','public.get_native_team_league_participation(bigint,integer,integer,integer)','EXECUTE')
    or has_function_privilege('service_role','public.get_native_team_league_participation(bigint,integer,integer,integer)','EXECUTE') then
    raise exception 'Participation review is not restricted to authenticated actors';
  end if;
end $$;

set local role authenticated;
do $$
declare
  season jsonb; fixture jsonb; host_team jsonb; captain text; proposed jsonb; reviewed jsonb;
  page jsonb; expected jsonb; offset_page jsonb; pool_a_last jsonb; pool_b_first jsonb;
begin
  perform set_config('participation_test.email','host@example.invalid',true);
  perform public.manage_native_team_league(403,0,'save_setup',pg_temp.participation_setup(2,2,false));
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(403,1,0,100)',
    'P0001','Complete the league%');
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(405,0,0,100)',
    'P0001','Complete the league%');

  season:=pg_temp.publish_participation_league(401,5,2,true);
  fixture:=season#>'{fixtures,0}';
  select t into host_team from jsonb_array_elements(season->'teams') t where t->>'id'=fixture->>'homeTeamId';
  captain:='player'||(host_team->>'captainId')||'@example.invalid';
  proposed:=jsonb_build_array(jsonb_build_array(host_team#>'{players,0,id}',host_team#>'{players,2,id}'),
    jsonb_build_array(host_team#>'{players,1,id}',host_team#>'{players,2,id}'));
  perform set_config('participation_test.email',captain,true);
  perform public.save_my_native_team_league_lineup(401,(fixture->>'id')::uuid,0,proposed);
  perform set_config('participation_test.email','host@example.invalid',true);
  season:=pg_temp.score_participation_league(401,season,2);
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,8,0,100)',
    'P0001','Complete the league%');
  season:=public.manage_native_team_league(401,8,'complete');

  fixture:=season#>'{fixtures,0}';
  reviewed:=public.get_native_team_league_fixture_lineups(401,(fixture->>'id')::uuid);
  page:=public.get_native_team_league_participation(401,9,0,1);
  expected:=jsonb_build_object('eventId',401,'seasonRevision',9,'fixtureCount',4,'gamesPerFixture',2,
    'totalGames',8,'offset',0,'games',jsonb_build_array(pg_temp.participation_row(fixture,1)));
  if page is distinct from expected or reviewed#>'{home,pairs}' is distinct from proposed
    or page#>'{games,0,homePlayerIds}' is not distinct from proposed->0 then
    raise exception 'Saved captain proposal replaced official scored participation or receipt metadata';
  end if;
  offset_page:=public.get_native_team_league_participation(401,9,1,3);
  if offset_page->'offset' is distinct from '1'::jsonb or offset_page->'totalGames' is distinct from page->'totalGames'
    or offset_page->'games' is distinct from jsonb_build_array(
      pg_temp.participation_row(fixture,2),pg_temp.participation_row(season#>'{fixtures,1}',1),
      pg_temp.participation_row(season#>'{fixtures,1}',2)) then
    raise exception 'Pagination did not preserve stored fixture and game ordinality';
  end if;
  pool_a_last:=season#>'{fixtures,2}'; pool_b_first:=season#>'{fixtures,3}';
  page:=public.get_native_team_league_participation(401,9,5,500);
  if page->'games' is distinct from jsonb_build_array(pg_temp.participation_row(pool_a_last,2),
    pg_temp.participation_row(pool_b_first,1),pg_temp.participation_row(pool_b_first,2))
    or page#>'{games,0,poolId}' is not distinct from page#>'{games,1,poolId}'
    or public.get_native_team_league_participation(401,9,8,1)->'games' is distinct from '[]'::jsonb
    or public.get_native_team_league_participation(401,9,2147483647,500)->'games' is distinct from '[]'::jsonb
    or public.get_native_team_league(401) is distinct from season then
    raise exception 'The last page did not preserve the pool transition, exact scope and read-only season';
  end if;
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,8,0,100)',
    '40001','The league changed%');
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,-1,100)','P0001','Choose a league revision%');
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,0,0)','P0001','Choose a league revision%');
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,0,501)','P0001','Choose a league revision%');
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,null,0,1)','P0001','Choose a league revision%');
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(406,9,0,100)','42501');

  perform set_config('participation_test.email','platform@example.invalid',true);
  if public.get_native_team_league_participation(401,9,5,500) is distinct from page then
    raise exception 'Calendar administrators did not receive the same exact evidence';
  end if;
  perform set_config('participation_test.email',captain,true);
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,0,100)','42501');
  perform set_config('participation_test.email','staff@example.invalid',true);
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,0,100)','42501');
  perform set_config('participation_test.email','foreign@example.invalid',true);
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,0,100)','42501');
  perform set_config('participation_test.email','expired@example.invalid',true);
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,0,100)','42501');
end $$;
reset role;

set local role anon;
do $$begin
  perform pg_temp.expect_participation_error('select public.get_native_team_league_participation(401,9,0,100)','42501');
end $$;
reset role;

set local role authenticated;
do $$
declare season jsonb; page jsonb; remainder jsonb;
begin
  perform set_config('participation_test.email','host@example.invalid',true);
  season:=pg_temp.publish_participation_league(402,7,32,false);
  season:=pg_temp.score_participation_league(402,season,32);
  season:=public.manage_native_team_league(402,25,'complete');
  page:=public.get_native_team_league_participation(402,26,0,500);
  remainder:=public.get_native_team_league_participation(402,26,500,500);
  if season#>'{fixtures,0}' ? 'poolId' or page#>'{games,0,poolId}' is distinct from 'null'::jsonb
    or page->'fixtureCount' is distinct from '21'::jsonb or page->'totalGames' is distinct from '672'::jsonb
    or jsonb_array_length(page->'games')<>500 or jsonb_array_length(remainder->'games')<>172
    or page#>'{games,499}' is distinct from pg_temp.participation_row(season#>'{fixtures,15}',20)
    or remainder#>'{games,0}' is distinct from pg_temp.participation_row(season#>'{fixtures,15}',21)
    or remainder#>'{games,171}' is distinct from pg_temp.participation_row(season#>'{fixtures,20}',32) then
    raise exception 'An ungrouped season above the page cap omitted, duplicated or reordered recorded games';
  end if;
end $$;
rollback;
