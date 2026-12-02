\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_club_league_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_native_club_league_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$ select nullif(current_setting('club_test.email',true),'') $$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and auth.email()<>'expired@example.invalid'
$$;
create function private.admin_module(text) returns boolean language sql stable as $$ select $1='calendar' and auth.email()='platform@example.invalid' $$;
create table public.organisations(id uuid primary key,status text);
create table public.organisation_members(organisation_id uuid,user_email text,role text);
create table public.calendar(
  id bigint primary key,organisation_id uuid,is_manual boolean default true,is_league boolean default true,
  is_weekly boolean default false,is_quick_event boolean default false,rankedin_id text,rankedin_url text,
  event_status text default 'active',is_visible boolean default true,sanction_status text default 'approved',
  registration_access text default 'public',start_date date default current_date,end_date date default current_date+10
);
create table public.players(id bigint primary key,name text,email text,approved boolean,account_type text);
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create table public.draws(event_id bigint,status text);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201160000_native_team_league.sql
create function public.get_public_native_team_league_with_pools(p_event bigint) returns jsonb language sql stable as $$
  select public.get_public_native_team_league(p_event)
$$;
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql
\ir ../supabase/migrations/20261203000000_native_club_league.sql

insert into public.organisations values
  ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
  ('aaaaaaaa-1111-4111-8111-111111111111',' owner@example.invalid ','owner'),
  ('aaaaaaaa-1111-4111-8111-111111111111','host@example.invalid','admin'),
  ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
  ('bbbbbbbb-2222-4222-8222-222222222222','other@example.invalid','owner');
insert into public.calendar(id,organisation_id) select id,'aaaaaaaa-1111-4111-8111-111111111111' from generate_series(701,712) id;
update public.calendar set is_visible=false where id=702;
update public.calendar set registration_access='code' where id=703;
update public.calendar set rankedin_url='https://www.rankedin.com/en/clubleague/100' where id=704;
update public.calendar set rankedin_id='102' where id=705;
update public.calendar set is_weekly=true where id=706;
update public.calendar set is_quick_event=true where id=707;
update public.calendar set event_status='cancelled' where id=708;
update public.calendar set sanction_status='pending' where id=709;
insert into public.players
  select n,'Club player '||n,'private-contact-'||n||'@example.invalid',n<>9,'player' from generate_series(1,9) n;

create function public.fixture_club_id(p_n integer) returns text language sql immutable as $$
  select 'a0000000-0000-4000-8000-'||lpad(p_n::text,12,'0')
$$;
create function public.fixture_club_setup() returns jsonb language sql stable as $$
  select jsonb_build_object('promoteCount',1,'pools',jsonb_agg(jsonb_build_object('id',public.fixture_club_id(i),'name','Pool '||i,
    'entries',(select jsonb_agg(jsonb_build_object('id',public.fixture_club_id(10+n),'playerIds',jsonb_build_array(n::text)) order by n)
      from generate_series(2*i-1,2*i) n)) order by i)) from generate_series(1,2) i
$$;
create function public.fixture_team_setup() returns jsonb language sql stable as $$
  select jsonb_build_object('teams',jsonb_agg(jsonb_build_object('id',public.fixture_club_id(20+n),'name','Team '||n,
    'captainId',(2*n-1)::text,'players',jsonb_build_array(jsonb_build_object('id',(2*n-1)::text),jsonb_build_object('id',(2*n)::text))) order by n),
    'rules','{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb)
  from generate_series(1,2) n
$$;
create function pg_temp.expect_club_error(p_sql text,p_state text,p_message text default '%') returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state and sqlerrm like p_message then return; end if;
    raise;
  end;
  raise exception 'Expected failure for %',p_sql;
end $$;
create function pg_temp.club_slot(p_fixture text,p_day integer,p_hour integer,p_court text) returns jsonb language sql stable as $$
  select jsonb_build_object('fixtures',jsonb_build_array(jsonb_build_object('id',p_fixture,
    'startsAt',to_char((current_date+p_day)::timestamp+make_interval(hours=>p_hour),'YYYY-MM-DD"T"HH24:MI:SS')||'Z',
    'court',p_court,'durationMinutes',90)))
$$;

do $$begin
  assert (select relrowsecurity from pg_class where oid='private.native_club_leagues'::regclass);
  assert not has_table_privilege('authenticated','private.native_club_leagues','SELECT');
  assert not has_table_privilege('service_role','private.native_club_leagues','INSERT');
  assert not has_function_privilege('anon','public.get_native_club_league(bigint)','EXECUTE');
  assert not has_function_privilege('anon','public.manage_native_club_league(bigint,integer,text,jsonb)','EXECUTE');
  assert not has_function_privilege('authenticated','private.native_club_league_event(bigint,boolean)','EXECUTE');
  assert has_function_privilege('anon','public.get_public_native_club_league(bigint)','EXECUTE');
end $$;

begin;
set local role authenticated;
do $$declare
  league jsonb; setup jsonb:=public.fixture_club_setup(); foreign_actor text; forbidden_id bigint;
  one text; two text; original text; next_one text; review jsonb; previous_public jsonb; release jsonb;
begin
  foreach foreign_actor in array array['staff@example.invalid','other@example.invalid','expired@example.invalid',''] loop
    perform set_config('club_test.email',foreign_actor,true);
    perform pg_temp.expect_club_error('select public.get_native_club_league(701)','42501');
    perform pg_temp.expect_club_error('select public.manage_native_club_league(701,0,''save_setup'',public.fixture_club_setup())','42501');
  end loop;
  perform set_config('club_test.email','owner@example.invalid',true);
  assert public.get_native_club_league(701)='{ "source":"native","eventId":"701","revision":0,"promoteCount":1,"rounds":[] }'::jsonb;
  assert public.get_public_native_club_league(701) is null;
  foreach forbidden_id in array array[704,705,706,707,708,999] loop
    perform pg_temp.expect_club_error(format('select public.get_native_club_league(%s)',forbidden_id),'42501');
  end loop;
  league:=public.manage_native_club_league(701,0,'save_setup',setup);
  assert league#>>'{rounds,0,state}'='draft' and league->'revision'='1'::jsonb and league::text not like '%private-contact%';
  assert public.manage_native_club_league(701,1,'save_setup',setup)=league;
  perform pg_temp.expect_club_error('select public.manage_native_club_league(701,0,''generate'')','40001');
  perform pg_temp.expect_club_error('select public.get_native_team_league(701)','42501','%Club League%');
  perform pg_temp.expect_club_error('select public.manage_native_team_league(701,0,''save_setup'',public.fixture_team_setup())','42501','%Club League%');
  perform pg_temp.expect_club_error('select public.manage_native_club_league(701,1,''publish'')','P0001','Generate%');

  league:=public.manage_native_club_league(701,1,'generate');
  original:=league#>>'{rounds,0,pools,0,fixtures,0,id}';
  assert original is not null and league->'revision'='2'::jsonb;
  league:=public.manage_native_club_league(701,2,'reset');
  assert league->'revision'='3'::jsonb and league#>'{rounds,0,pools,0,fixtures}'='[]'::jsonb;
  assert public.manage_native_club_league(701,3,'reset')=league;
  league:=public.manage_native_club_league(701,3,'generate');
  one:=league#>>'{rounds,0,pools,0,fixtures,0,id}';
  two:=league#>>'{rounds,0,pools,1,fixtures,0,id}';
  assert one is not null and two is not null and one<>original and one<>two;
  review:=pg_temp.club_slot(one,1,8,'Centre Court');
  league:=public.manage_native_club_league(701,4,'save_schedule',review);
  assert league->'revision'='5'::jsonb and league#>>'{rounds,0,pools,0,fixtures,0,court}'='Centre Court';
  assert league#>>'{rounds,0,pools,1,fixtures,0,startsAt}' is null and public.get_public_native_club_league(701) is null;
  assert public.manage_native_club_league(701,5,'save_schedule',review)=league;
  perform pg_temp.expect_club_error(format('select public.manage_native_club_league(701,5,''save_schedule'',%L::jsonb)',
    pg_temp.club_slot(two,1,8,' centre court ')),'P0001','A court has overlapping%');
  league:=public.manage_native_club_league(701,5,'publish');
  assert league->'revision'='6'::jsonb and public.get_public_native_club_league(701)=league;

  league:=public.manage_native_club_league(701,6,'save_schedule',pg_temp.club_slot(two,1,8,'Court Two'));
  assert league->'revision'='7'::jsonb and public.get_public_native_club_league(701)=league;
  league:=public.manage_native_club_league(701,7,'save_result',jsonb_build_object('fixtureId',one,'sets','[[6,2],[4,6],[10,7]]'::jsonb));
  assert league->'revision'='8'::jsonb and league#>>'{rounds,0,pools,0,fixtures,0,status}'='played';
  assert league#>'{rounds,0,pools,0,standings,0}' @> '{"wins":1,"played":1,"setsFor":2,"setsAgainst":1}'::jsonb;
  perform pg_temp.expect_club_error(format('select public.manage_native_club_league(701,8,''save_schedule'',%L::jsonb)',
    pg_temp.club_slot(one,2,8,'Court Two')),'P0001','A recorded result%');
  perform pg_temp.expect_club_error('select public.manage_native_club_league(701,8,''complete'',''{"allowUnplayed":false}'')','P0001','Resolve unplayed%');
  league:=public.manage_native_club_league(701,8,'save_result',jsonb_build_object('fixtureId',two,'sets','[[2,6],[4,6]]'::jsonb));
  assert public.manage_native_club_league(701,9,'save_result',jsonb_build_object('fixtureId',two,'sets','[[2,6],[4,6]]'::jsonb))=league;
  league:=public.manage_native_club_league(701,9,'complete','{"allowUnplayed":false}');
  previous_public:=public.get_public_native_club_league(701);
  assert previous_public=league and previous_public#>>'{rounds,0,state}'='completed';

  league:=public.manage_native_club_league(701,10,'next_round');
  assert league->'revision'='11'::jsonb and league#>>'{rounds,1,state}'='draft';
  assert league#>'{rounds,0}'=previous_public#>'{rounds,0}' and public.get_public_native_club_league(701)=previous_public;
  assert league#>'{rounds,1,pools,0,entries}' @> jsonb_build_array(jsonb_build_object('id',public.fixture_club_id(14)));
  assert league#>'{rounds,1,pools,1,entries}' @> jsonb_build_array(jsonb_build_object('id',public.fixture_club_id(12)));
  select jsonb_build_object('promoteCount',0,'pools',jsonb_agg(jsonb_build_object('id',pool.value->'id','name',pool.value->'name',
    'entries',(select jsonb_agg(jsonb_build_object('id',entry.value->'id','playerIds',case when entry.value->>'id'=public.fixture_club_id(14)
      then '["5"]'::jsonb else jsonb_build_array(entry.value#>>'{players,0,id}') end) order by entry.ordinality)
      from jsonb_array_elements(pool.value->'entries') with ordinality entry(value,ordinality))) order by pool.ordinality)) into review
  from jsonb_array_elements(league#>'{rounds,1,pools}') with ordinality pool(value,ordinality);
  league:=public.manage_native_club_league(701,11,'save_setup',review);
  assert league->'revision'='12'::jsonb and league->'promoteCount'='0'::jsonb;
  assert league#>'{rounds,1,pools,0,entries}' @> '[{"players":[{"id":"5"}]}]'::jsonb;
  assert public.get_public_native_club_league(701)=previous_public;

  league:=public.manage_native_club_league(701,12,'generate');
  next_one:=league#>>'{rounds,1,pools,0,fixtures,0,id}';
  perform pg_temp.expect_club_error(format('select public.manage_native_club_league(701,13,''save_schedule'',%L::jsonb)',
    pg_temp.club_slot(next_one,1,8,'Court Three')),'P0001','A player has overlapping%');
  league:=public.manage_native_club_league(701,13,'save_schedule',pg_temp.club_slot(next_one,2,8,'Court Three'));
  assert public.get_public_native_club_league(701)=previous_public;
  league:=public.manage_native_club_league(701,14,'publish');
  release:=public.get_public_native_club_league(701);
  assert release=league and release#>'{rounds,0}'=previous_public#>'{rounds,0}' and release->'promoteCount'='0'::jsonb;
  perform pg_temp.expect_club_error(format('select public.manage_native_club_league(701,15,''save_result'',%L::jsonb)',
    jsonb_build_object('fixtureId',one,'sets','[[6,2],[6,2]]'::jsonb)),'P0001','Choose a fixture from the current%');
  league:=public.manage_native_club_league(701,15,'complete','{"allowUnplayed":true}');
  assert league#>>'{rounds,1,state}'='completed' and league#>>'{rounds,1,pools,0,fixtures,0,status}'='unplayed';
  assert public.get_public_native_club_league(701)=league;
end $$;
reset role;

set local role anon;
do $$begin
  assert public.get_public_native_club_league(701)#>>'{rounds,1,state}'='completed';
end $$;
reset role;
update public.calendar set is_visible=false where id=701;
do $$begin assert public.get_public_native_club_league(701) is null; end $$;
rollback;

begin;
set local role authenticated;
do $$declare event_id bigint; setup jsonb:=public.fixture_club_setup(); league jsonb;
begin
  perform set_config('club_test.email','platform@example.invalid',true);
  foreach event_id in array array[702,703,709] loop
    perform public.manage_native_club_league(event_id,0,'save_setup',setup);
    league:=public.manage_native_club_league(event_id,1,'generate');
    perform pg_temp.expect_club_error(format('select public.manage_native_club_league(%s,2,''publish'')',event_id),
      'P0001','Make the approved event public%');
  end loop;
  league:=public.get_native_club_league(702);
  perform public.manage_native_club_league(702,2,'save_schedule',pg_temp.club_slot(league#>>'{rounds,0,pools,0,fixtures,0,id}',4,8,'Dates Court'));
end $$;
reset role;
update public.calendar set is_visible=true,end_date=current_date+2 where id=702;
set local role authenticated;
do $$declare fixture_id text; saved jsonb;
begin
  perform set_config('club_test.email','owner@example.invalid',true);
  perform pg_temp.expect_club_error('select public.manage_native_club_league(702,3,''publish'')','P0001','Schedule league fixtures within%');
  fixture_id:=public.get_native_club_league(702)#>>'{rounds,0,pools,0,fixtures,0,id}';
  saved:=public.manage_native_club_league(702,3,'save_schedule',jsonb_build_object('fixtures',jsonb_build_array(jsonb_build_object(
    'id',fixture_id,'startsAt',null,'court',null,'durationMinutes',null))));
  assert not ((saved#>'{rounds,0,pools,0,fixtures,0}') ? 'startsAt');
  assert public.manage_native_club_league(702,4,'publish')#>>'{rounds,0,state}'='published';
end $$;
reset role;
rollback;

-- Real concurrent writes must wait on the other format's Calendar lock and
-- then recheck claims and versions visible after that peer commits.
create extension dblink;
create function public.fixture_league_claim(p_event bigint,p_club boolean) returns text language plpgsql as $$
begin
  if p_club then perform public.manage_native_club_league(p_event,0,'save_setup',public.fixture_club_setup());
  else perform public.manage_native_team_league(p_event,0,'save_setup',public.fixture_team_setup()); end if;
  return 'saved';
exception when others then return sqlstate;
end $$;
select dblink_connect('club_peer',format('dbname=%L user=%L port=%L host=%L', current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select set_config('club_test.peer_pid',pid::text,false) from dblink('club_peer','SELECT pg_backend_pid()') as peer(pid integer);
select dblink_exec('club_peer','SET statement_timeout = ''10s''');
select dblink_exec('club_peer','SET ROLE authenticated');
select dblink_exec('club_peer','SET club_test.email = ''host@example.invalid''');

create function pg_temp.await_club_peer() returns void language plpgsql as $$
declare peer integer:=current_setting('club_test.peer_pid')::integer; deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    if pg_backend_pid()=any(pg_blocking_pids(peer)) then return; end if;
    if dblink_is_busy('club_peer')=0 or clock_timestamp()>=deadline then
      raise exception 'Competing league write did not wait for the first Calendar claim';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
create function pg_temp.expect_club_peer(p_state text) returns void language plpgsql as $$
declare actual text;
begin
  select result into actual from dblink_get_result('club_peer') as reply(result text);
  assert actual=p_state,format('Concurrent caller returned %s instead of %s',actual,p_state);
  perform * from dblink_get_result('club_peer') as remainder(result text);
end $$;

begin;
set local role authenticated;
do $$begin
  perform set_config('club_test.email','owner@example.invalid',true);
  assert public.fixture_league_claim(710,true)='saved';
end $$;
reset role;
select dblink_send_query('club_peer','select public.fixture_league_claim(710,false)');
select pg_temp.await_club_peer();
commit;
select pg_temp.expect_club_peer('42501');

begin;
set local role authenticated;
do $$begin
  perform set_config('club_test.email','owner@example.invalid',true);
  assert public.fixture_league_claim(711,false)='saved';
end $$;
reset role;
select dblink_send_query('club_peer','select public.fixture_league_claim(711,true)');
select pg_temp.await_club_peer();
commit;
select pg_temp.expect_club_peer('42501');

begin;
set local role authenticated;
do $$begin
  perform set_config('club_test.email','owner@example.invalid',true);
  assert public.fixture_league_claim(712,true)='saved';
end $$;
reset role;
select dblink_send_query('club_peer','select public.fixture_league_claim(712,true)');
select pg_temp.await_club_peer();
commit;
select pg_temp.expect_club_peer('40001');
select dblink_disconnect('club_peer');

do $$begin
  assert (select array_agg(event_id order by event_id) from private.native_club_leagues)=array[710,712]::bigint[];
  assert (select array_agg(event_id order by event_id) from private.native_team_leagues)=array[711]::bigint[];
  assert (select revision from private.native_club_leagues where event_id=712)=1;
end $$;
