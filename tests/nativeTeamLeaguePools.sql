\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_team_league_pools_test' or to_regclass('private.native_team_leagues') is not null then
    raise exception 'Use the empty disposable fourm_team_league_pools_test database';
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
create function auth.email() returns text language sql stable as $$ select nullif(current_setting('pool_test.email',true),'') $$;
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

insert into public.organisations values
 ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
 ('aaaaaaaa-1111-4111-8111-111111111111','host@example.invalid','admin'),
 ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
 ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar
select n,'aaaaaaaa-1111-4111-8111-111111111111',true,true,'active',true,'approved','public',
  current_date,current_date+10,false,false,null,null from generate_series(301,304) n;
update public.calendar set organisation_id='bbbbbbbb-2222-4222-8222-222222222222' where id=303;
update public.calendar set is_visible=false where id=304;
insert into public.players
select n,'Roster Player '||n,'player'||n||'@example.invalid',true,'player','{}' from generate_series(1,12) n;
insert into public.player_push_tokens
select 'player'||n||'@example.invalid','expo' from generate_series(1,12) n;

create function pg_temp.pool_id(p_number integer) returns text language sql immutable as $$
  select 'abcccccc-0000-4000-8000-'||lpad(p_number::text,12,'0')
$$;
create function pg_temp.pool_setup(p_count integer,p_grouped boolean) returns jsonb language sql as $$
  select jsonb_build_object('teams',jsonb_agg(jsonb_build_object(
    'id','20000000-0000-4000-8000-'||lpad(n::text,12,'0'),'name','Team '||n,
    'captainId',(2*n-1)::text,'players',jsonb_build_array(jsonb_build_object('id',(2*n-1)::text),jsonb_build_object('id',(2*n)::text))
  )||(case when p_grouped then jsonb_build_object('poolId',pg_temp.pool_id(case when n<=3 then 1 else 2 end)) else '{}'::jsonb end)
    order by n),'rules','{"gamesPerFixture":1,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb)
    ||(case when p_grouped then jsonb_build_object('pools',jsonb_build_array(
        jsonb_build_object('id',upper(pg_temp.pool_id(1)),'name',' Pool A '),
        jsonb_build_object('id',pg_temp.pool_id(2),'name','Pool B')
      )) else '{}'::jsonb end)
  from generate_series(1,p_count) n
$$;
create function pg_temp.pool_schedule(p_season jsonb,p_collide boolean default false) returns jsonb language sql as $$
  select jsonb_build_object('fixtures',jsonb_agg(jsonb_build_object(
    'id',f.value->'id','court',case when p_collide or f.value->>'poolId'=pg_temp.pool_id(1) then 'Court 1' else 'Court 2' end,
    'startsAt',to_char((current_date+2)::timestamp+make_interval(hours=>9+2*(f.value->>'round')::integer),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'durationMinutes',75
  ) order by f.position))
  from jsonb_array_elements(p_season->'fixtures') with ordinality f(value,position)
$$;
create function pg_temp.pool_games(p_season jsonb,p_fixture jsonb) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'homePlayerIds',jsonb_build_array(h#>'{players,0,id}',h#>'{players,1,id}'),
    'awayPlayerIds',jsonb_build_array(a#>'{players,0,id}',a#>'{players,1,id}'),
    'sets','[[6,4],[7,6]]'::jsonb
  ))
  from jsonb_array_elements(p_season->'teams') h, jsonb_array_elements(p_season->'teams') a
  where h->>'id'=p_fixture->>'homeTeamId' and a->>'id'=p_fixture->>'awayTeamId'
$$;
create function pg_temp.expect_pool_error(command text,expected_state text,expected_message text default '%')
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

-- Capture an actual legacy publication before applying the upgrade.
do $$
declare season jsonb;
begin
  perform set_config('pool_test.email','host@example.invalid',true);
  perform public.manage_native_team_league(302,0,'save_setup',pg_temp.pool_setup(2,false));
  season:=public.manage_native_team_league(302,1,'generate');
  perform public.manage_native_team_league(302,2,'save_schedule',pg_temp.pool_schedule(season));
  perform public.manage_native_team_league(302,3,'publish');
end $$;
create temporary table prior_publication as select public.get_public_native_team_league(302) as receipt;
\ir ../supabase/migrations/20261202110000_native_team_league_pools.sql
\ir ../supabase/migrations/20261204104311_native_team_league_published_fixture_moves.sql
\ir ../supabase/migrations/20261204104948_protect_released_team_league_calendar.sql

do $$begin
  if public.get_public_native_team_league(302) is distinct from (select receipt from prior_publication)
    or (public.get_public_native_team_league_with_pools(302)-'pools') is distinct from (select receipt from prior_publication)
    or public.get_public_native_team_league_with_pools(302)->'pools' is distinct from '[]'::jsonb then
    raise exception 'An existing public league changed during the migration';
  end if;
  if not has_function_privilege('anon','public.get_public_native_team_league_with_pools(bigint)','EXECUTE')
    or not has_function_privilege('authenticated','public.get_public_native_team_league_with_pools(bigint)','EXECUTE')
    or has_function_privilege('service_role','public.get_public_native_team_league_with_pools(bigint)','EXECUTE')
    or has_function_privilege('anon','public.manage_native_team_league(bigint,integer,text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.native_team_league_pool_fixtures(jsonb,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.push_broadcast_audience(bigint[],bigint[],text,text,text[])','EXECUTE')
    or has_table_privilege('authenticated','private.native_team_leagues','SELECT') then
    raise exception 'Pooling changed exact API permissions';
  end if;
end $$;

set local role authenticated;
do $$
declare
  setup jsonb:=pg_temp.pool_setup(5,true); invalid jsonb; season jsonb; same jsonb; signup jsonb;
  pool_a text:=pg_temp.pool_id(1); pool_b text:=pg_temp.pool_id(2); revision integer;
  request_id uuid; selected_team uuid;
begin
  perform set_config('pool_test.email','host@example.invalid',true);
  if public.get_native_team_league(301)->'pools' is distinct from '[]'::jsonb then
    raise exception 'A new admin season did not advertise pool support';
  end if;
  perform pg_temp.expect_pool_error('select public.get_native_team_league(303)','42501');
  perform pg_temp.expect_pool_error('select public.manage_native_team_league(303,0,''generate'')','42501');

  foreach invalid in array array[
    jsonb_set(setup,'{pools}','null'), jsonb_set(setup,'{pools}','{}'),
    jsonb_set(setup,'{pools,1,id}',to_jsonb(upper(pool_a))),
    jsonb_set(setup,'{pools,1,name}','" pool a "'), jsonb_set(setup,'{pools,1,name}','"  "'),
    jsonb_set(setup,'{pools,1,name}',to_jsonb(repeat('a',121))),
    jsonb_set(setup,'{pools,1,id}','"wrong-uuid"'),
    jsonb_set(setup,'{pools}',(select jsonb_agg('{}'::jsonb) from generate_series(1,33))),
    jsonb_set(setup,'{teams,0,poolId}','2'),
    jsonb_set(setup,'{teams,0,poolId}',to_jsonb(pg_temp.pool_id(3)))
  ] loop
    perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,0,''save_setup'',%L)',invalid),'P0001');
  end loop;
  if public.get_native_team_league(301)->'revision' is distinct from '0'::jsonb then
    raise exception 'Invalid setup advanced the season';
  end if;

  invalid:=jsonb_set(setup #- '{teams,0,poolId}','{teams,1,poolId}','null');
  season:=public.manage_native_team_league(301,0,'save_setup',invalid);
  if season#>'{teams,0,poolId}' is distinct from 'null'::jsonb or season#>'{teams,1,poolId}' is distinct from 'null'::jsonb
    or season#>>'{pools,0,id}' is distinct from pool_a or season#>>'{pools,0,name}' is distinct from 'Pool A' then
    raise exception 'Draft pool and team assignment normalization is wrong';
  end if;
  perform pg_temp.expect_pool_error('select public.manage_native_team_league(301,1,''generate'')','P0001','Assign every team%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,1,''save_setup'',%L)',setup-'pools'),
    'P0001','Include the league pools%');

  season:=public.manage_native_team_league(301,1,'save_setup',jsonb_set(setup,'{pools}','[]'));
  if season->'pools' is distinct from '[]'::jsonb or exists(select 1 from jsonb_array_elements(season->'teams') t where t ? 'poolId') then
    raise exception 'Explicit empty pools did not return the editable season to single-table mode';
  end if;
  same:=public.manage_native_team_league(301,2,'save_setup',pg_temp.pool_setup(5,false));
  if same is distinct from season then raise exception 'Legacy ungrouped setup did not remain an idempotent write'; end if;

  invalid:=jsonb_set(setup,'{teams,4,poolId}',to_jsonb(pool_a));
  perform public.manage_native_team_league(301,2,'save_setup',invalid);
  perform pg_temp.expect_pool_error('select public.manage_native_team_league(301,3,''generate'')','P0001','Each pool needs at least two%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,2,''save_setup'',%L)',setup),'40001');
  season:=public.manage_native_team_league(301,3,'save_setup',setup);
  if public.manage_native_team_league(301,4,'save_setup',setup) is distinct from season
    or public.get_public_native_team_league_with_pools(301) is not null then
    raise exception 'A grouped draft exposed private setup or changed on an identical request';
  end if;

  signup:=public.manage_native_team_league_registration(301,4,'open',null,null);
  selected_team:=(season#>>'{teams,0,id}')::uuid;
  if signup->'open' is distinct from 'true'::jsonb
    or public.get_public_native_team_league_registration(301)#>'{teams,0}' is distinct from
      jsonb_build_object('id',selected_team,'name','Team 1') then
    raise exception 'Grouped signup did not preserve the exact existing public team contract';
  end if;
  perform set_config('pool_test.email','player11@example.invalid',true);
  perform public.save_my_native_team_league_registration(301,selected_team,0,'request');
  perform set_config('pool_test.email','host@example.invalid',true);
  signup:=public.manage_native_team_league_registration(301,5,'close',null,null);
  request_id:=(signup#>>'{requests,0,id}')::uuid;
  perform pg_temp.expect_pool_error('select public.manage_native_team_league(301,6,''generate'')','P0001','%signup%');
  perform public.manage_native_team_league_registration(301,6,'approve',request_id,1);
  season:=public.get_native_team_league(301);
  if season#>>'{teams,0,poolId}' is distinct from pool_a
    or season#>>'{teams,0,captainId}' is distinct from '1'
    or season#>>'{teams,0,players,2,id}' is distinct from '11' then
    raise exception 'Approving a signup altered the team assignment or captain';
  end if;

  season:=public.manage_native_team_league(301,7,'generate');
  if jsonb_array_length(season->'fixtures')<>4 or exists(
    select 1 from jsonb_array_elements(season->'fixtures') f
      left join jsonb_array_elements(season->'teams') h on h->>'id'=f->>'homeTeamId'
      left join jsonb_array_elements(season->'teams') a on a->>'id'=f->>'awayTeamId'
    where f->>'poolId' is null or h->>'poolId' is distinct from f->>'poolId' or a->>'poolId' is distinct from f->>'poolId'
  ) or (select count(distinct f->>'id') from jsonb_array_elements(season->'fixtures') f)<>4
    or (select count(distinct least(f->>'homeTeamId',f->>'awayTeamId')||greatest(f->>'homeTeamId',f->>'awayTeamId'))
      from jsonb_array_elements(season->'fixtures') f)<>4
    or (select array_agg((f->>'round')::integer order by f->>'round') from jsonb_array_elements(season->'fixtures') f where f->>'poolId'=pool_a)
      is distinct from array[1,2,3]
    or (select array_agg((f->>'round')::integer order by f->>'round') from jsonb_array_elements(season->'fixtures') f where f->>'poolId'=pool_b)
      is distinct from array[1] then
    raise exception 'Uneven pools did not produce two independent complete round robins';
  end if;
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,8,''save_setup'',%L)',jsonb_set(setup,'{pools}','[]')),
    'P0001','Reset the generated fixtures%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,8,''save_schedule'',%L)',pg_temp.pool_schedule(season,true)),
    'P0001','A court has overlapping%');
  season:=public.manage_native_team_league(301,8,'save_schedule',pg_temp.pool_schedule(season));
  if season#>'{fixtures,0,durationMinutes}' is distinct from '75'::jsonb then raise exception 'The shared schedule lost fixture duration'; end if;

  revision:=(season->>'revision')::integer;
  season:=public.manage_native_team_league(301,revision,'publish');
  if season->>'state' is distinct from 'published' or public.get_public_native_team_league_with_pools(301) is distinct from season
    or public.get_public_native_team_league(301) is not null then
    raise exception 'Current and legacy public readers disagreed about the required pool-specific format';
  end if;
end $$;
reset role;

set local role anon;
do $$begin
  if public.get_public_native_team_league_with_pools(301) is null
    or public.get_public_native_team_league(301) is not null
    or public.get_public_native_team_league_with_pools(999) is not null
    or public.get_public_native_team_league_with_pools(304) is not null then
    raise exception 'Anonymous publication missed the exact access gate';
  end if;
end $$;
reset role;

do $$
declare audience jsonb;
begin
  perform set_config('pool_test.email','platform@example.invalid',true);
  audience:=private.push_broadcast_audience(array[301::bigint],array[]::bigint[],'all','all',array[]::text[]);
  if audience->'total' is distinct from '11'::jsonb or audience->'ready' is distinct from '11'::jsonb
    or not audience->'recipients' @> '[{"email":"player11@example.invalid"}]'::jsonb
    or audience->'recipients' @> '[{"email":"player12@example.invalid"}]'::jsonb
    or private.push_broadcast_audience(array[301::bigint],array[]::bigint[],'paid','all',array[]::text[])->'total' is distinct from '0'::jsonb then
    raise exception 'The pooled broadcast audience lost an assigned roster or included a nonmember';
  end if;
end $$;

set local role authenticated;
do $$
declare
  published jsonb:=public.get_public_native_team_league_with_pools(301);
  fixture_a jsonb:=published#>'{fixtures,0}'; fixture_b jsonb:=published#>'{fixtures,3}';
  mine jsonb; saved jsonb; reviewed jsonb; games_a jsonb; games_b jsonb; captain_id text;
  booking jsonb; moved jsonb; changed_fixture jsonb; unchanged_fields text[]:=array['startsAt','court','durationMinutes'];
  denied_actor text;
begin
  select t->>'captainId' into captain_id from jsonb_array_elements(published->'teams') t
    where t->>'id'=fixture_a->>'homeTeamId';
  perform set_config('pool_test.email','player'||captain_id||'@example.invalid',true);
  games_a:=pg_temp.pool_games(published,fixture_a);
  games_b:=pg_temp.pool_games(published,fixture_b);
  mine:=public.get_my_native_team_league_lineups(301);
  if mine->>'teamId' is distinct from fixture_a->>'homeTeamId'
    or jsonb_array_length(mine->'fixtures')<>2
    or not mine->'fixtures' @> jsonb_build_array(jsonb_build_object('id',fixture_a->'id','editable',true))
    or mine->'fixtures' @> jsonb_build_array(jsonb_build_object('id',fixture_b->'id')) then
    raise exception 'The captain reader returned a different pool or omitted their fixture';
  end if;
  perform pg_temp.expect_pool_error(format('select public.save_my_native_team_league_lineup(301,%L,0,%L)',
    fixture_b->>'id',jsonb_build_array(games_a#>'{0,homePlayerIds}')),'42501');
  saved:=public.save_my_native_team_league_lineup(301,(fixture_a->>'id')::uuid,0,jsonb_build_array(games_a#>'{0,homePlayerIds}'));
  if saved->'revision' is distinct from '1'::jsonb or public.get_public_native_team_league_with_pools(301) is distinct from published then
    raise exception 'Saving a grouped lineup changed the public or official league';
  end if;
  perform pg_temp.expect_pool_error(format('select public.get_native_team_league_fixture_lineups(301,%L)',fixture_a->>'id'),'42501');
  perform set_config('pool_test.email','host@example.invalid',true);
  reviewed:=public.get_native_team_league_fixture_lineups(301,(fixture_a->>'id')::uuid);
  if reviewed#>'{home,pairs}' is distinct from saved->'pairs'
    or reviewed->'away' is distinct from 'null'::jsonb
    or public.get_native_team_league_fixture_lineups(302,(fixture_a->>'id')::uuid) is not null
    or public.get_native_team_league_fixture_lineups(301,(fixture_b->>'id')::uuid)->'home' is distinct from 'null'::jsonb then
    raise exception 'Staff review crossed a season or pool fixture boundary';
  end if;

  booking:=jsonb_build_object('fixtureId',fixture_a->'id',
    'startsAt',to_char((current_date+3)::timestamp+interval '8 hours','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'court','Court 3','durationMinutes',60);
  foreach denied_actor in array array['player1@example.invalid','staff@example.invalid','expired@example.invalid','foreign@example.invalid'] loop
    perform set_config('pool_test.email',denied_actor,true);
    perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,10,''move_fixture'',%L)',booking),'42501');
  end loop;
  perform set_config('pool_test.email','host@example.invalid',true);
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(303,4,''move_fixture'',%L)',booking),'42501');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(302,4,''move_fixture'',%L)',booking),
    'P0001','Choose a fixture from this league');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(304,0,''move_fixture'',%L)',booking),
    'P0001','Only a published league fixture%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,10,''move_fixture'',%L)',booking-'startsAt'),
    'P0001','Review one fixture%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,10,''move_fixture'',%L)',
    booking||jsonb_build_object('games',games_a)),'P0001','Review one fixture%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,10,''move_fixture'',%L)',
    booking||jsonb_build_object('startsAt',fixture_b->'startsAt','court',lower(fixture_b->>'court'))),
    'P0001','A court has overlapping%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,10,''move_fixture'',%L)',
    booking||jsonb_build_object('startsAt',published#>'{fixtures,1,startsAt}')),'P0001','A team has overlapping%');
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,10,''move_fixture'',%L)',
    booking||jsonb_build_object('startsAt',to_char(current_date+12,'YYYY-MM-DD')||'T10:00:00+02:00')),
    'P0001','Schedule league fixtures within the event dates');
  if public.get_public_native_team_league_with_pools(301) is distinct from published then
    raise exception 'A rejected booking modified the live league';
  end if;

  moved:=public.manage_native_team_league(301,10,'move_fixture',booking);
  changed_fixture:=moved#>'{fixtures,0}';
  if moved->'revision' is distinct from '11'::jsonb or moved-'revision'-'fixtures' is distinct from published-'revision'-'fixtures'
    or (moved->'fixtures')-0 is distinct from (published->'fixtures')-0
    or changed_fixture-unchanged_fields is distinct from fixture_a-unchanged_fields
    or (changed_fixture->>'startsAt')::timestamptz is distinct from (booking->>'startsAt')::timestamptz
    or changed_fixture->'court' is distinct from booking->'court'
    or changed_fixture->'durationMinutes' is distinct from booking->'durationMinutes'
    or public.get_public_native_team_league_with_pools(301) is distinct from moved then
    raise exception 'The published move did not update exactly the reviewed booking';
  end if;
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,10,''move_fixture'',%L)',booking),'40001');
  if public.manage_native_team_league(301,11,'move_fixture',booking) is distinct from moved then
    raise exception 'The same booking changed the published revision again';
  end if;
  perform set_config('pool_test.email','player'||captain_id||'@example.invalid',true);
  select f into mine from jsonb_array_elements(public.get_my_native_team_league_lineups(301)->'fixtures') f
    where f->'id'=fixture_a->'id';
  if mine->'startsAt' is distinct from changed_fixture->'startsAt' or mine->'court' is distinct from booking->'court'
    or mine->'pairs' is distinct from saved->'pairs' or mine->'revision' is distinct from saved->'revision' then
    raise exception 'Moving the fixture changed the saved captain lineup or left its booking stale';
  end if;

  perform set_config('pool_test.email','host@example.invalid',true);
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,11,''save_result'',%L)',
    jsonb_build_object('fixtureId',fixture_a->'id','games',games_b)),'P0001','A game lineup must contain%');
  published:=public.manage_native_team_league(301,11,'save_result',jsonb_build_object('fixtureId',fixture_a->'id','games',games_a));
  if published#>'{fixtures,0,games}' is distinct from games_a
    or published#>'{fixtures,3,games}' is distinct from '[]'::jsonb
    or published#>'{fixtures,3,poolId}' is distinct from fixture_b->'poolId' then
    raise exception 'Recording a result in Pool A affected Pool B';
  end if;
  perform pg_temp.expect_pool_error(format('select public.manage_native_team_league(301,12,''move_fixture'',%L)',booking),
    'P0001','A fixture with recorded games%');
  perform pg_temp.expect_pool_error('select public.manage_native_team_league(301,12,''complete'')','P0001','Record the results for every%');
end $$;
reset role;

-- Event visibility still gates both public and captain-facing reads and broadcasts.
savepoint league_hidden;
update public.calendar set is_visible=false where id=301;
do $$begin
  perform set_config('pool_test.email','player1@example.invalid',true);
  if public.get_public_native_team_league_with_pools(301) is not null or public.get_my_native_team_league_lineups(301) is not null then
    raise exception 'Hidden grouped league data remained public or available to captains';
  end if;
  perform set_config('pool_test.email','platform@example.invalid',true);
  if private.push_broadcast_audience(array[301::bigint],array[]::bigint[],'all','all',array[]::text[])->'total' is distinct from '0'::jsonb then
    raise exception 'Hidden grouped league reached the broadcast audience';
  end if;
end $$;
rollback to league_hidden;

set local role authenticated;
do $$
declare season jsonb:=public.get_public_native_team_league_with_pools(301); fixture jsonb;
begin
  perform set_config('pool_test.email','host@example.invalid',true);
  for fixture in select value from jsonb_array_elements(season->'fixtures') where value->'games'='[]'::jsonb loop
    season:=public.manage_native_team_league(301,(season->>'revision')::integer,'save_result',
      jsonb_build_object('fixtureId',fixture->'id','games',pg_temp.pool_games(season,fixture)));
  end loop;
  season:=public.manage_native_team_league(301,(season->>'revision')::integer,'complete');
  if season->>'state' is distinct from 'completed' or season->'revision' is distinct from '16'::jsonb
    or season is distinct from public.get_public_native_team_league_with_pools(301)
    or exists(select 1 from jsonb_array_elements(season->'fixtures') f where jsonb_array_length(f->'games')<>1)
    or public.get_public_native_team_league(301) is not null then
    raise exception 'The exact multi-pool season did not finish with four official results';
  end if;
end $$;

do $$
declare before_move jsonb; after_move jsonb; booking jsonb;
begin
  perform set_config('pool_test.email','host@example.invalid',true);
  before_move:=public.get_public_native_team_league(302);
  booking:=jsonb_build_object('fixtureId',before_move#>'{fixtures,0,id}',
    'startsAt',before_move#>'{fixtures,0,startsAt}','court','Legacy Centre Court','durationMinutes',70);
  after_move:=public.manage_native_team_league(302,4,'move_fixture',booking);
  if public.get_public_native_team_league(302) is distinct from after_move-'pools'
    or after_move#>'{fixtures,0,court}' is distinct from booking->'court' then
    raise exception 'The older single-pool reader missed its fixture move';
  end if;
end $$;
reset role;

-- Calendar deletion must leave both released season states and their fixtures intact.
insert into public.calendar(id,is_manual,is_league,event_status) values (305,true,false,'active');
grant select,delete on public.calendar to authenticated;

set local role authenticated;
do $$
declare completed jsonb; published jsonb; draft jsonb; deleted_count integer;
begin
  perform set_config('pool_test.email','platform@example.invalid',true);
  completed:=public.get_public_native_team_league_with_pools(301);
  published:=public.get_public_native_team_league_with_pools(302);
  draft:=public.manage_native_team_league(304,0,'save_setup',pg_temp.pool_setup(2,false));
  assert completed->>'state'='completed' and published->>'state'='published' and draft->>'state'='draft';

  perform pg_temp.expect_pool_error('delete from public.calendar where id=301',
    'PCL01','This event has a published Team League. Hide the event from the website to keep its fixtures and standings.');
  perform pg_temp.expect_pool_error('delete from public.calendar where id=302', 'PCL01');
  perform pg_temp.expect_pool_error('delete from public.calendar where id in (301,304)', 'PCL01');
  assert public.get_public_native_team_league_with_pools(301) is not distinct from completed;
  assert public.get_public_native_team_league_with_pools(302) is not distinct from published;
  assert public.get_native_team_league(304) is not distinct from draft;

  delete from public.calendar where id in (304,305);
  get diagnostics deleted_count=row_count;
  assert deleted_count=2, 'Draft seasons and ordinary Calendar events should remain deletable.';
end $$;
reset role;

do $$begin
  assert not exists(select from private.native_team_leagues where event_id=304);
  assert not has_function_privilege('anon','private.protect_released_team_league_delete()','EXECUTE');
  assert not has_function_privilege('authenticated','private.protect_released_team_league_delete()','EXECUTE');
  assert not has_function_privilege('service_role','private.protect_released_team_league_delete()','EXECUTE');
end $$;

\ir ../supabase/migrations/20261204133001_native_team_league_score_submissions.sql
do $$begin
  assert not has_table_privilege('anon','private.native_team_league_score_submissions','SELECT');
  assert not has_table_privilege('authenticated','private.native_team_league_score_submissions','SELECT,INSERT,UPDATE,DELETE');
  assert not has_table_privilege('service_role','private.native_team_league_score_submissions','SELECT,INSERT,UPDATE,DELETE');
  assert not has_function_privilege('anon','public.get_my_native_team_league_score_submission(bigint,uuid)','EXECUTE');
  assert not has_function_privilege('anon','public.save_my_native_team_league_score_submission(bigint,uuid,integer,integer,jsonb)','EXECUTE');
  assert not has_function_privilege('anon','public.get_native_team_league_score_submissions(bigint)','EXECUTE');
  assert not has_function_privilege('anon','public.review_native_team_league_score_submission(bigint,uuid,integer,integer,text)','EXECUTE');
  assert not has_function_privilege('authenticated','private.supersede_native_team_league_score_submissions()','EXECUTE');
end $$;

set local role authenticated;
do $$
declare
  published jsonb:=public.get_public_native_team_league_with_pools(302);
  fixture jsonb:=published#>'{fixtures,0}'; fixture_id uuid:=(fixture->>'id')::uuid;
  league_revision integer:=(published->>'revision')::integer;
  home_email text; away_email text;
  home_report jsonb; away_report jsonb; review jsonb; moved jsonb;
  games jsonb:=pg_temp.pool_games(published,fixture);
  alternative jsonb:=jsonb_set(games,'{0,sets}','[[4,6],[6,7]]');
begin
  select 'player'||(h->>'captainId') into home_email
    from jsonb_array_elements(published->'teams') h where h->>'id'=fixture->>'homeTeamId';
  select 'player'||(a->>'captainId') into away_email
    from jsonb_array_elements(published->'teams') a where a->>'id'=fixture->>'awayTeamId';
  home_email:=home_email||'@example.invalid';
  away_email:=away_email||'@example.invalid';

  perform set_config('pool_test.email','player2@example.invalid',true);
  assert public.get_my_native_team_league_score_submission(302,fixture_id) is null;
  perform pg_temp.expect_pool_error(format('select public.save_my_native_team_league_score_submission(302,%L,%s,0,%L)',
    fixture_id,league_revision,games),'42501');
  perform set_config('pool_test.email',home_email,true);
  assert public.get_my_native_team_league_score_submission(301,fixture_id) is null;
  assert public.get_my_native_team_league_score_submission(302,fixture_id)->'submission' is not distinct from 'null'::jsonb;
  perform pg_temp.expect_pool_error(format('select public.save_my_native_team_league_score_submission(302,%L,%s,0,%L)',
    fixture_id,league_revision-1,games),'40001');
  perform pg_temp.expect_pool_error(format('select public.save_my_native_team_league_score_submission(302,%L,%s,0,%L)',
    fixture_id,league_revision,jsonb_set(games,'{0,homePlayerIds}',games#>'{0,awayPlayerIds}')),'P0001','A game lineup must contain%');
  perform pg_temp.expect_pool_error(format('select public.save_my_native_team_league_score_submission(302,%L,%s,0,%L)',
    fixture_id,league_revision,'[]'),'P0001','Record all%');
  home_report:=public.save_my_native_team_league_score_submission(302,fixture_id,league_revision,0,games);
  assert home_report->>'eventId'='302' and home_report->>'fixtureId'=fixture_id::text;
  assert home_report->'open'='true'::jsonb and home_report#>>'{submission,status}'='pending';
  assert home_report#>'{submission,revision}'='1'::jsonb and home_report#>'{submission,games}'=games;
  assert public.get_my_native_team_league_score_submission(302,fixture_id) is not distinct from home_report;
  assert public.save_my_native_team_league_score_submission(302,fixture_id,league_revision,0,games) is not distinct from home_report;
  perform pg_temp.expect_pool_error(format('select public.save_my_native_team_league_score_submission(302,%L,%s,0,%L)',
    fixture_id,league_revision,alternative),'40001');

  perform set_config('pool_test.email',away_email,true);
  assert public.get_my_native_team_league_score_submission(302,fixture_id)->'submission' is not distinct from 'null'::jsonb;
  away_report:=public.save_my_native_team_league_score_submission(302,fixture_id,league_revision,0,alternative);
  assert away_report#>>'{submission,id}'<>home_report#>>'{submission,id}';
  assert public.get_public_native_team_league_with_pools(302) is not distinct from published;
  perform pg_temp.expect_pool_error('select public.get_native_team_league_score_submissions(302)','42501');

  perform set_config('pool_test.email','foreign@example.invalid',true);
  perform pg_temp.expect_pool_error('select public.get_native_team_league_score_submissions(302)','42501');
  perform pg_temp.expect_pool_error(format('select public.review_native_team_league_score_submission(302,%L,1,%s,''approve'')',
    home_report#>>'{submission,id}',league_revision),'42501');
  perform set_config('pool_test.email','host@example.invalid',true);
  assert jsonb_array_length(public.get_native_team_league_score_submissions(302)->'submissions')=2;
  assert public.get_native_team_league_score_submissions(302)#>>'{submissions,0,playerName}' like 'Roster Player %';
  perform pg_temp.expect_pool_error(format('select public.review_native_team_league_score_submission(302,%L,2,%s,''decline'')',
    home_report#>>'{submission,id}',league_revision),'40001');

  review:=public.review_native_team_league_score_submission(302,(home_report#>>'{submission,id}')::uuid,1,league_revision,'decline');
  assert review#>>'{submission,status}'='declined' and review#>'{submission,revision}'='2'::jsonb;
  assert review->'season' is not distinct from published;
  assert jsonb_array_length(public.get_native_team_league_score_submissions(302)->'submissions')=1;
  perform set_config('pool_test.email',home_email,true);
  assert public.get_my_native_team_league_score_submission(302,fixture_id)->'submission' is not distinct from review->'submission';
  home_report:=public.save_my_native_team_league_score_submission(302,fixture_id,league_revision,2,games);
  assert home_report#>'{submission,revision}'='3'::jsonb;

  perform set_config('pool_test.email','host@example.invalid',true);
  moved:=public.manage_native_team_league(302,league_revision,'move_fixture',jsonb_build_object(
    'fixtureId',fixture_id,'startsAt',fixture->'startsAt','court','Reviewed outdoor court','durationMinutes',70));
  league_revision:=(moved->>'revision')::integer;
  assert public.get_native_team_league_score_submissions(302)->'submissions' is not distinct from '[]'::jsonb;
  perform set_config('pool_test.email',home_email,true);
  home_report:=public.get_my_native_team_league_score_submission(302,fixture_id);
  assert home_report->'open'='true'::jsonb and home_report#>>'{submission,status}'='superseded';
  home_report:=public.save_my_native_team_league_score_submission(302,fixture_id,league_revision,4,games);
  assert home_report#>'{submission,revision}'='5'::jsonb;
  perform set_config('pool_test.email',away_email,true);
  away_report:=public.get_my_native_team_league_score_submission(302,fixture_id);
  assert away_report#>>'{submission,status}'='superseded';
  away_report:=public.save_my_native_team_league_score_submission(302,fixture_id,league_revision,2,alternative);
  assert away_report#>'{submission,revision}'='3'::jsonb;

  perform set_config('pool_test.email','host@example.invalid',true);
  review:=public.review_native_team_league_score_submission(302,(home_report#>>'{submission,id}')::uuid,5,league_revision,'approve');
  league_revision:=league_revision+1;
  assert review->'seasonRevision'=to_jsonb(league_revision);
  assert review#>>'{submission,status}'='approved' and review#>'{submission,revision}'='6'::jsonb;
  assert review#>'{season,fixtures,0,games}'=games;
  assert review->'season' is not distinct from public.get_public_native_team_league_with_pools(302);
  assert public.get_native_team_league_score_submissions(302)->'submissions' is not distinct from '[]'::jsonb;
  perform pg_temp.expect_pool_error(format('select public.review_native_team_league_score_submission(302,%L,3,%s,''approve'')',
    away_report#>>'{submission,id}',league_revision),'40001');
  perform set_config('pool_test.email',away_email,true);
  away_report:=public.get_my_native_team_league_score_submission(302,fixture_id);
  assert away_report->'open'='false'::jsonb and away_report#>>'{submission,status}'='superseded';
  perform pg_temp.expect_pool_error(format('select public.save_my_native_team_league_score_submission(302,%L,%s,4,%L)',
    fixture_id,league_revision,alternative),'40001');

  perform set_config('pool_test.email','host@example.invalid',true);
  perform public.manage_native_team_league(302,league_revision,'save_result',jsonb_build_object('fixtureId',fixture_id,'games',alternative));
  perform public.manage_native_team_league(302,league_revision+1,'complete');
  perform set_config('pool_test.email',home_email,true);
  home_report:=public.get_my_native_team_league_score_submission(302,fixture_id);
  assert home_report->'open'='false'::jsonb and home_report#>>'{submission,status}'='superseded';
  assert public.get_public_native_team_league_with_pools(302)#>'{fixtures,0,games}'=alternative;
end $$;
reset role;
rollback;
