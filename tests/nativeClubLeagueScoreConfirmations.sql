\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_club_score_confirmations_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_native_club_score_confirmations_test database';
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
\ir ../supabase/migrations/20261203060000_native_club_score_opponent_confirmation.sql

insert into public.organisations values
  ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
  ('aaaaaaaa-1111-4111-8111-111111111111','owner@example.invalid','owner'),
  ('aaaaaaaa-1111-4111-8111-111111111111','admin@example.invalid','admin'),
  ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
  ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar(id,organisation_id) select id,
  case when id=802 then 'bbbbbbbb-2222-4222-8222-222222222222'::uuid
    else 'aaaaaaaa-1111-4111-8111-111111111111'::uuid end from generate_series(801,808) id;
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
  for event_id in 801..808 loop
    perform set_config('club_score.email','platform@example.invalid',true);
    perform public.manage_native_club_league(event_id,0,'save_setup',public.fixture_club_score_setup());
    reviewed:=public.manage_native_club_league(event_id,1,'generate');
    insert into public.fixture_club_scores
      select event_id,i,(reviewed->'rounds'->0->'pools'->i->'fixtures'->0->>'id')::uuid from generate_series(0,1) i;
    if event_id=801 then
      perform public.manage_native_club_league(event_id,2,'save_schedule',jsonb_build_object('fixtures',jsonb_build_array(
        jsonb_build_object('id',public.fixture_club_score_match(event_id,0),
          'startsAt',to_char(current_date,'YYYY-MM-DD')||'T10:00:00Z','court','Centre Court','durationMinutes',75))));
      perform public.manage_native_club_league(event_id,3,'publish');
    elsif event_id not in (803,804) then
      perform public.manage_native_club_league(event_id,2,'publish');
    end if;
  end loop;
end $$;

do $$begin
  assert not has_function_privilege('anon','public.get_my_native_club_score_confirmations(bigint)','execute');
  assert not has_function_privilege('anon','public.confirm_my_native_club_score_submission(bigint,uuid,uuid,integer)','execute');
  assert not has_function_privilege('service_role','public.confirm_my_native_club_score_submission(bigint,uuid,uuid,integer)','execute');
  assert not has_function_privilege('authenticated','private.native_club_score_opposition(jsonb,bigint)','execute');
  assert not has_table_privilege('authenticated','private.native_club_score_submissions','select');
end $$;

begin;
set local role authenticated;
do $$declare
  match uuid:=public.fixture_club_score_match(801,0); other_match uuid:=public.fixture_club_score_match(801,1);
  score_home jsonb:='[[6,1],[6,2]]'; score_away jsonb:='[[2,6],[3,6]]'; report_home jsonb; report_away jsonb;
  review jsonb; receipt jsonb; previous_fixture jsonb; final_fixture jsonb; official jsonb;
begin
  perform set_config('club_score.email','expired@example.invalid',true);
  perform pg_temp.expect_club_score_error('select public.get_my_native_club_score_confirmations(801)','42501');
  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(801)='{"eventId":"801","round":1,"submissions":[]}'::jsonb;
  report_home:=public.save_my_native_club_score_submission(801,match,0,score_home);
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',match,report_home->>'id'),'42501');
  perform set_config('club_score.email','player-2@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(801)->'submissions'='[]'::jsonb;
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',match,report_home->>'id'),'42501');
  -- Both players in one entry may independently report different scores.
  report_away:=public.save_my_native_club_score_submission(801,match,0,score_away);
  perform set_config('club_score.email','player-5@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(801)->'submissions'='[]'::jsonb;
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',match,report_home->>'id'),'42501');
  perform set_config('club_score.email','player-9@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(801)='{"eventId":"801","round":null,"submissions":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',match,report_home->>'id'),'42501');
  perform set_config('club_score.email','owner@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(801)='{"eventId":"801","round":null,"submissions":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',match,report_home->>'id'),'42501');

  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(803)='{"eventId":"803","round":null,"submissions":[]}'::jsonb;
  assert public.get_my_native_club_score_confirmations(804)='{"eventId":"804","round":null,"submissions":[]}'::jsonb;
  assert public.get_my_native_club_score_confirmations(999)='{"eventId":"999","round":null,"submissions":[]}'::jsonb;
  review:=public.get_my_native_club_score_confirmations(801);
  assert review->'round'='1'::jsonb and review->'eventId'='"801"'::jsonb;
  assert jsonb_array_length(review->'submissions')=2;
  assert review->'submissions' @> jsonb_build_array(report_home-'status',report_away-'status');
  assert (select bool_and((select count(*) from jsonb_object_keys(item))=4) from jsonb_array_elements(review->'submissions') item);
  assert review::text not like '%@example%' and review::text not like '%Fixture player%';
  assert public.get_my_native_club_score_submissions(801)#>'{fixtures,0,submission}'='null'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.confirm_my_native_club_score_submission(802,%L,%L,1)',
    public.fixture_club_score_match(802,0),report_home->>'id'),'42501');
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',other_match,report_home->>'id'),'42501');

  perform set_config('club_score.email','player-1@example.invalid',true);
  perform public.save_my_native_club_score_submission(801,match,1,'[[6,2],[6,3]]');
  perform set_config('club_score.email','player-3@example.invalid',true);
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',match,report_home->>'id'),'40001');
  previous_fixture:=public.get_public_native_club_league(801)#>'{rounds,0,pools,0,fixtures,0}';
  assert previous_fixture->>'status'='unplayed' and previous_fixture->>'court'='Centre Court';
  receipt:=public.confirm_my_native_club_score_submission(801,match,(report_away->>'id')::uuid,1);
  assert receipt=jsonb_build_object('eventId','801','round',1,'seasonRevision',5,'submission',
    report_away||'{"status":"approved","revision":2}'::jsonb);
  official:=public.get_public_native_club_league(801);
  assert official->'revision'='5'::jsonb;
  final_fixture:=official#>'{rounds,0,pools,0,fixtures,0}';
  assert final_fixture-array['sets','status']=previous_fixture-'status';
  assert final_fixture->'sets'='[{"home":2,"away":6},{"home":3,"away":6}]'::jsonb;
  assert official#>'{rounds,0,pools,0,standings,0,wins}'='1'::jsonb;
  assert official#>'{rounds,0,pools,0,standings,0,played}'='1'::jsonb;
  assert public.get_my_native_club_score_confirmations(801)='{"eventId":"801","round":1,"submissions":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,1)',match,report_away->>'id'),'40001');
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,2)',match,report_home->>'id'),'40001');

  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_score_submissions(801)#>>'{fixtures,0,submission,status}'='superseded';
  perform set_config('club_score.email','owner@example.invalid',true);
  assert public.get_native_club_score_submissions(801)->'submissions'='[]'::jsonb;
  perform public.manage_native_club_league(801,5,'save_result',jsonb_build_object('fixtureId',match,'sets',score_home));
  official:=public.get_public_native_club_league(801);
  assert official->'revision'='6'::jsonb and official#>'{rounds,0,pools,0,fixtures,0,sets}'='[{"home":6,"away":1},{"home":6,"away":2}]'::jsonb;
  assert official#>'{rounds,0,pools,0,standings,0,wins}'='1'::jsonb;
  assert official#>'{rounds,0,pools,0,standings,0,played}'='1'::jsonb;
  perform public.manage_native_club_league(801,6,'complete','{"allowUnplayed":true}');
  perform public.manage_native_club_league(801,7,'next_round');
  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(801)='{"eventId":"801","round":null,"submissions":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format(
    'select public.confirm_my_native_club_score_submission(801,%L,%L,2)',match,report_home->>'id'),'42501');
end $$;

-- A failure writing the approval rolls back the already calculated season update.
select set_config('club_score.email','player-1@example.invalid',true);
select public.save_my_native_club_score_submission(806,public.fixture_club_score_match(806,0),0,'[[6,1],[6,2]]');
reset role;
create temp table confirmation_rollback_target as select id from private.native_club_score_submissions where event_id=806;
grant select on confirmation_rollback_target to authenticated;
create function pg_temp.fail_fixture_approval() returns trigger language plpgsql as $$
begin
  raise exception 'Synthetic approval write failed' using errcode='22000';
end $$;
create trigger fail_fixture_approval before update of status on private.native_club_score_submissions
for each row when (new.event_id=806 and new.status='approved') execute function pg_temp.fail_fixture_approval();
set local role authenticated;
do $$declare snapshot jsonb:=public.get_public_native_club_league(806);
begin
  perform set_config('club_score.email','player-3@example.invalid',true);
  perform pg_temp.expect_club_score_error(format('select public.confirm_my_native_club_score_submission(806,%L,%L,1)',
    public.fixture_club_score_match(806,0),(select id from confirmation_rollback_target)),'22000');
  assert public.get_public_native_club_league(806)=snapshot;
  assert public.get_my_native_club_score_confirmations(806)#>'{submissions,0,revision}'='1'::jsonb;
end $$;
reset role;
update public.calendar set is_visible=false where id=806;
set local role authenticated;
do $$begin
  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_score_confirmations(806)='{"eventId":"806","round":null,"submissions":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.confirm_my_native_club_score_submission(806,%L,%L,1)',
    public.fixture_club_score_match(806,0),(select id from confirmation_rollback_target)),'42501');
end $$;
rollback;

-- Exercise the shared Calendar lock against a concurrent peer, manual scorer
-- and organiser report review. Each winner commits exactly one league revision.
set role authenticated;
select set_config('club_score.email','player-1@example.invalid',false);
select public.save_my_native_club_score_submission(event_id,public.fixture_club_score_match(event_id,0),0,'[[6,1],[6,2]]')
from unnest(array[805,807,808]) event_id;
reset role;
create extension if not exists dblink;
create function public.fixture_peer_confirmation(p_event bigint,p_report uuid) returns text language plpgsql as $$
begin
  return public.confirm_my_native_club_score_submission(p_event,public.fixture_club_score_match(p_event,0),
    p_report,1)->>'seasonRevision';
exception when serialization_failure then return sqlstate;
end $$;
create function pg_temp.race_peer_confirmation(p_event bigint,p_first_actor text,p_first_query text,p_report uuid) returns void language plpgsql as $$
declare conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
  split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  leader text:='score_leader'; follower text:='score_follower'; follower_pid integer; blocked boolean:=false;
begin
  perform dblink_connect(leader,conn);
  perform dblink_connect(follower,conn);
  select pid into follower_pid from dblink(follower,'select pg_backend_pid()') t(pid integer);
  perform dblink_exec(leader,'begin');
  perform dblink_exec(leader,'set local role authenticated');
  perform dblink_exec(leader,format('set local club_score.email=%L',p_first_actor));
  assert (select revision from dblink(leader,p_first_query) t(revision text))='4';
  perform dblink_exec(follower,'set role authenticated');
  perform dblink_exec(follower,'set club_score.email=''player-4@example.invalid''');
  assert dblink_send_query(follower,format('select public.fixture_peer_confirmation(%s,%L)',p_event,p_report))=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit; end if;
    perform pg_sleep(0.01);
  end loop;
  assert blocked, 'Concurrent confirmation did not wait for the shared Calendar lock';
  perform dblink_exec(leader,'commit');
  assert (select revision from dblink_get_result(follower) t(revision text))='40001';
  assert public.get_public_native_club_league(p_event)->'revision'='4'::jsonb;
  assert public.get_public_native_club_league(p_event)#>'{rounds,0,pools,0,standings,0,played}'='1'::jsonb;
  perform dblink_disconnect(leader);
  perform dblink_disconnect(follower);
end $$;
select pg_temp.race_peer_confirmation(805,'player-3@example.invalid',
  format('select public.fixture_peer_confirmation(805,%L)',id),id)
from private.native_club_score_submissions where event_id=805;
select pg_temp.race_peer_confirmation(807,'owner@example.invalid',format(
  'select public.manage_native_club_league(807,3,''save_result'',%L)->>''revision''',
  jsonb_build_object('fixtureId',fixture_id,'sets','[[0,6],[1,6]]'::jsonb)),id)
from private.native_club_score_submissions where event_id=807;
select pg_temp.race_peer_confirmation(808,'owner@example.invalid',format(
  'select public.review_native_club_score_submission(808,%L,1,3,''approve'')->>''seasonRevision''',id),id)
from private.native_club_score_submissions where event_id=808;
do $$begin
  assert (select status='approved' and revision=2 from private.native_club_score_submissions where event_id=805);
  assert (select status='pending' and revision=1 from private.native_club_score_submissions where event_id=807);
  assert (select status='approved' and revision=2 from private.native_club_score_submissions where event_id=808);
  assert public.get_public_native_club_league(807)#>'{rounds,0,pools,0,fixtures,0,sets}'='[{"home":0,"away":6},{"home":1,"away":6}]'::jsonb;
end $$;
select 'Native Club League opponent confirmation passed';
