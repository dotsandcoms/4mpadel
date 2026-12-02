\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_club_score_submissions_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_native_club_score_submissions_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$ select nullif(current_setting('club_score.email',true),'') $$;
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
  registration_access text default 'public',start_date date default current_date,end_date date default current_date+10,
  registration_opens_at timestamptz,registration_closes_at timestamptz
);
create table public.players(id bigint primary key,name text,email text,approved boolean,account_type text);
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create table public.draws(event_id bigint,status text);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202083000_native_team_league_registration.sql
create function public.get_public_native_team_league_with_pools(p_event bigint) returns jsonb language sql stable as $$
  select public.get_public_native_team_league(p_event)
$$;
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql
\ir ../supabase/migrations/20261203000000_native_club_league.sql
\ir ../supabase/migrations/20261203050000_native_club_league_score_submissions.sql

insert into public.organisations values
  ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
  ('aaaaaaaa-1111-4111-8111-111111111111','owner@example.invalid','owner'),
  ('aaaaaaaa-1111-4111-8111-111111111111','admin@example.invalid','admin'),
  ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
  ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar(id,organisation_id) select id,
  case when id=802 then 'bbbbbbbb-2222-4222-8222-222222222222'::uuid
    else 'aaaaaaaa-1111-4111-8111-111111111111'::uuid end from generate_series(801,806) id;
update public.calendar set registration_access='code' where id=803;
insert into public.players
  select n,'Fixture player '||n,'player-'||n||'@example.invalid',n<>9,'player' from generate_series(1,10) n;
create function public.fixture_club_score_setup() returns jsonb language sql as $$
  select jsonb_build_object('promoteCount',1,'pools',jsonb_agg(jsonb_build_object(
    'id',format('a0000000-0000-4000-8000-%s',lpad(i::text,12,'0')),'name','Pool '||i,
    'entries',(select jsonb_agg(jsonb_build_object(
      'id',format('b0000000-0000-4000-8000-%s',lpad(n::text,12,'0')),'playerIds',
      jsonb_build_array((2*n-1)::text,(2*n)::text)) order by n) from generate_series(2*i-1,2*i) n)) order by i))
  from generate_series(1,2) i
$$;
create table public.fixture_club_scores(event_id bigint,pool_index integer,fixture_id uuid,primary key(event_id,pool_index));
grant select on public.fixture_club_scores to authenticated;
create function public.fixture_club_score_match(p_event bigint,p_pool integer)
returns uuid language sql stable as $$ select fixture_id from public.fixture_club_scores where event_id=p_event and pool_index=p_pool $$;
create function pg_temp.expect_club_score_error(p_sql text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state then return; end if;
    raise;
  end;
  raise exception 'Expected failure % for %',p_state,p_sql;
end $$;

-- Build the fixtures through the actual organiser rounds and publication lifecycle.
do $$declare event_id bigint; reviewed jsonb;
begin
  for event_id in 801..805 loop
    perform set_config('club_score.email','platform@example.invalid',true);
    perform public.manage_native_club_league(event_id,0,'save_setup',public.fixture_club_score_setup());
    reviewed:=public.manage_native_club_league(event_id,1,'generate');
    insert into public.fixture_club_scores
      select event_id,i,(reviewed->'rounds'->0->'pools'->i->'fixtures'->0->>'id')::uuid from generate_series(0,1) i;
    if event_id not in (803,804) then perform public.manage_native_club_league(event_id,2,'publish'); end if;
  end loop;
end $$;

do $$begin
  assert (select relrowsecurity from pg_class where oid='private.native_club_score_submissions'::regclass);
  assert not has_table_privilege('authenticated','private.native_club_score_submissions','select');
  assert not has_table_privilege('authenticated','private.native_club_score_submissions','insert');
  assert not has_table_privilege('service_role','private.native_club_score_submissions','select');
  assert not has_function_privilege('anon','public.get_my_native_club_score_submissions(bigint)','execute');
  assert not has_function_privilege('anon','public.save_my_native_club_score_submission(bigint,uuid,integer,jsonb)','execute');
  assert not has_function_privilege('service_role','public.review_native_club_score_submission(bigint,uuid,integer,integer,text)','execute');
end $$;

begin;
set local role authenticated;
do $$declare
  first_match uuid:=public.fixture_club_score_match(801,0); second_match uuid:=public.fixture_club_score_match(801,1);
  own jsonb; first_report jsonb; opposing_report jsonb; manual_report jsonb; response jsonb; official jsonb;
  score jsonb:='[[6,1],[6,2]]'; other_score jsonb:='[[2,6],[3,6]]'; round_number jsonb;
begin
  perform set_config('club_score.email','expired@example.invalid',true);
  perform pg_temp.expect_club_score_error('select public.get_my_native_club_score_submissions(801)','42501');
  perform set_config('club_score.email','player-9@example.invalid',true);
  assert public.get_my_native_club_score_submissions(801)='{"eventId":"801","round":null,"fixtures":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(801,%L,0,%L)',first_match,score),'42501');

  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_score_submissions(801)=jsonb_build_object('eventId','801','round',1,
    'fixtures',jsonb_build_array(jsonb_build_object('fixtureId',first_match,'submission',null)));
  assert public.get_my_native_club_score_submissions(803)='{"eventId":"803","round":null,"fixtures":[]}'::jsonb;
  assert public.get_my_native_club_score_submissions(804)='{"eventId":"804","round":null,"fixtures":[]}'::jsonb;
  perform pg_temp.expect_club_score_error('select public.get_native_club_score_submissions(801)','42501');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(801,%L,0,%L)',second_match,score),'42501');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(802,%L,0,%L)',first_match,score),'42501');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(803,%L,0,%L)',public.fixture_club_score_match(803,0),score),'42501');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(804,%L,0,%L)',public.fixture_club_score_match(804,0),score),'42501');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(801,%L,0,%L)',first_match,'[[6,5],[6,2]]'),'P0001');
  first_report:=public.save_my_native_club_score_submission(801,first_match,0,score);
  assert first_report->>'status'='pending' and first_report->'revision'='1'::jsonb and first_report->'sets'=score;
  assert first_report=public.get_my_native_club_score_submissions(801)#>'{fixtures,0,submission}';
  own:=public.save_my_native_club_score_submission(801,first_match,1,other_score);
  assert own->'id'=first_report->'id' and own->'revision'='2'::jsonb and own->'sets'=other_score;
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(801,%L,1,%L)',first_match,score),'40001');
  assert public.get_public_native_club_league(801)#>>'{rounds,0,pools,0,fixtures,0,status}'='unplayed';

  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_score_submissions(801)#>'{fixtures,0,submission}'='null'::jsonb;
  opposing_report:=public.save_my_native_club_score_submission(801,first_match,0,other_score);
  assert opposing_report->'id'<>first_report->'id';

  perform set_config('club_score.email','staff@example.invalid',true);
  perform pg_temp.expect_club_score_error('select public.get_native_club_score_submissions(801)','42501');
  perform set_config('club_score.email','foreign@example.invalid',true);
  perform pg_temp.expect_club_score_error('select public.get_native_club_score_submissions(801)','42501');
  perform pg_temp.expect_club_score_error(format('select public.review_native_club_score_submission(802,%L,2,3,%L)',first_report->>'id','approve'),'40001');

  perform set_config('club_score.email','admin@example.invalid',true);
  response:=public.get_native_club_score_submissions(801);
  assert response->'round'='1'::jsonb and response->'revision'='3'::jsonb and jsonb_array_length(response->'submissions')=2;
  assert response#>>'{submissions,0,playerName}'='Fixture player 1' and response#>>'{submissions,1,playerName}'='Fixture player 3';
  assert not (response#>'{submissions,0}' ? 'playerId') and response::text not like '%@example%';
  perform pg_temp.expect_club_score_error(format('select public.review_native_club_score_submission(801,%L,1,3,%L)',first_report->>'id','approve'),'40001');
  response:=public.review_native_club_score_submission(801,(first_report->>'id')::uuid,2,3,'decline');
  assert response->'seasonRevision'='3'::jsonb and response#>>'{submission,status}'='declined' and response#>'{submission,revision}'='3'::jsonb;
  assert public.get_public_native_club_league(801)#>>'{rounds,0,pools,0,fixtures,0,status}'='unplayed';
  assert jsonb_array_length(public.get_native_club_score_submissions(801)->'submissions')=1;

  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_score_submissions(801)#>>'{fixtures,0,submission,status}'='declined';
  own:=public.save_my_native_club_score_submission(801,first_match,3,score);
  assert own->'id'=first_report->'id' and own->'revision'='4'::jsonb and own->>'status'='pending';

  perform set_config('club_score.email','owner@example.invalid',true);
  response:=public.review_native_club_score_submission(801,(first_report->>'id')::uuid,4,3,'approve');
  assert response->'seasonRevision'='4'::jsonb and response#>>'{submission,status}'='approved' and response#>'{submission,revision}'='5'::jsonb;
  official:=public.get_public_native_club_league(801);
  assert official#>'{rounds,0,pools,0,fixtures,0,sets}'='[{"home":6,"away":1},{"home":6,"away":2}]'::jsonb;
  assert official#>'{rounds,0,pools,0,standings,0,wins}'='1'::jsonb;
  assert public.get_native_club_score_submissions(801)->'submissions'='[]'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.review_native_club_score_submission(801,%L,1,3,%L)',opposing_report->>'id','approve'),'40001');
  perform pg_temp.expect_club_score_error(format('select public.review_native_club_score_submission(801,%L,1,4,%L)',opposing_report->>'id','approve'),'40001');
  assert public.get_public_native_club_league(801)=official;

  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_score_submissions(801)#>>'{fixtures,0,submission,status}'='superseded';
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(801,%L,1,%L)',first_match,score),'40001');

  perform set_config('club_score.email','player-5@example.invalid',true);
  manual_report:=public.save_my_native_club_score_submission(801,second_match,0,score);
  perform set_config('club_score.email','owner@example.invalid',true);
  perform public.manage_native_club_league(801,4,'save_result',jsonb_build_object('fixtureId',second_match,'sets',other_score));
  perform pg_temp.expect_club_score_error(format('select public.review_native_club_score_submission(801,%L,1,5,%L)',manual_report->>'id','approve'),'40001');
  perform public.manage_native_club_league(801,5,'complete','{"allowUnplayed":false}');
  perform public.manage_native_club_league(801,6,'next_round');
  assert public.get_native_club_score_submissions(801)='{"eventId":"801","round":null,"revision":7,"submissions":[]}'::jsonb;
  perform set_config('club_score.email','player-5@example.invalid',true);
  own:=public.get_my_native_club_score_submissions(801);
  assert own->'round'='1'::jsonb and own#>>'{fixtures,0,submission,status}'='superseded';
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(801,%L,1,%L)',second_match,score),'42501');
  perform set_config('club_score.email','player-2@example.invalid',true);
  assert public.get_my_native_club_score_submissions(801)='{"eventId":"801","round":1,"fixtures":[]}'::jsonb;
end $$;

-- A pending report cannot be reviewed while a released event is hidden or protected.
set local role authenticated;
select set_config('club_score.email','player-1@example.invalid',true);
select public.save_my_native_club_score_submission(805,public.fixture_club_score_match(805,0),0,'[[6,1],[6,2]]');
reset role;
update public.calendar set is_visible=false where id=805;
create temp table fixture_hidden_report as select id from private.native_club_score_submissions where event_id=805;
grant select on fixture_hidden_report to authenticated;
set local role authenticated;
do $$begin
  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_score_submissions(805)='{"eventId":"805","round":null,"fixtures":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_score_submission(805,%L,1,%L)',
    public.fixture_club_score_match(805,0),'[[6,0],[6,0]]'),'42501');
  perform set_config('club_score.email','owner@example.invalid',true);
  assert public.get_native_club_score_submissions(805)='{"eventId":"805","round":null,"revision":3,"submissions":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.review_native_club_score_submission(805,%L,1,3,%L)',
    (select id from fixture_hidden_report),'approve'),'40001');
end $$;
reset role;
update public.calendar set is_visible=true,registration_access='code' where id=805;
set local role authenticated;
do $$begin
  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_score_submissions(805)='{"eventId":"805","round":null,"fixtures":[]}'::jsonb;
  perform set_config('club_score.email','owner@example.invalid',true);
  assert public.get_native_club_score_submissions(805)->'submissions'='[]'::jsonb;
end $$;
rollback;

-- Two concurrent first submissions for the same actor use the same expected revision.
create extension if not exists dblink;
create function public.fixture_save_club_score() returns text language plpgsql as $$
begin
  return public.save_my_native_club_score_submission(805,public.fixture_club_score_match(805,0),0,'[[6,1],[6,2]]')->>'revision';
exception when serialization_failure then return sqlstate;
end $$;
select dblink_connect('club_score_first',format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
  split_part(current_setting('unix_socket_directories'),',',1),current_setting('port')));
select dblink_connect('club_score_second',format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
  split_part(current_setting('unix_socket_directories'),',',1),current_setting('port')));
select dblink_exec('club_score_first','begin');
select dblink_exec('club_score_first','set local role authenticated');
select dblink_exec('club_score_first','set local club_score.email=''player-1@example.invalid''');
do $$begin
  assert (select reply from dblink('club_score_first','select public.fixture_save_club_score()') as t(reply text))='1';
end $$;
select dblink_exec('club_score_second','set role authenticated');
select dblink_exec('club_score_second','set club_score.email=''player-1@example.invalid''');
select dblink_send_query('club_score_second','select public.fixture_save_club_score()');
do $$declare second_pid integer;
begin
  -- Wait for the second transaction to reach the unique-key conflict.
  select pid into second_pid from pg_stat_activity where datname=current_database()
    and pid<>pg_backend_pid() and query='select public.fixture_save_club_score()' and state='active';
  for attempt in 1..500 loop
    perform pg_stat_clear_snapshot();
    if second_pid is null then
      select pid into second_pid from pg_stat_activity where datname=current_database()
        and pid<>pg_backend_pid() and query='select public.fixture_save_club_score()' and state='active';
    end if;
    if second_pid is not null and cardinality(pg_blocking_pids(second_pid))>0 then return; end if;
    perform pg_sleep(0.01);
  end loop;
  raise exception 'Concurrent score write did not reach the expected row lock';
end $$;
select dblink_exec('club_score_first','commit');
do $$begin
  assert (select reply from dblink_get_result('club_score_second') as t(reply text))='40001';
  assert (select count(*)=1 and min(revision)=1 from private.native_club_score_submissions where event_id=805);
  assert public.get_public_native_club_league(805)#>>'{rounds,0,pools,0,fixtures,0,status}'='unplayed';
end $$;
select dblink_disconnect('club_score_first');
select dblink_disconnect('club_score_second');
select 'Native Club League score submissions passed';
