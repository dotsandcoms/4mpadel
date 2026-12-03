\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_admin_batch_event_archives_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_admin_batch_event_archives_test database.';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create extension dblink;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.actor',true),'')::uuid$$;
create function auth.email() returns text language sql stable as $$select current_setting('fixture.email',true)$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() in ('platform@fixture.invalid','host@fixture.invalid')
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('platform@fixture.invalid','expired-platform@fixture.invalid')
$$;
create table public.calendar (
  id bigint primary key,event_name text,rankedin_id text,rankedin_url text,
  start_date date default current_date-4,end_date date default current_date-2,
  is_manual boolean default false,is_league boolean default false,is_quick_event boolean default false,
  is_visible boolean default true,event_status text default 'completed',
  registration_access text default 'public',sanction_status text default 'approved',sapa_status text default 'None'
);
create table public.tournament_divisions(id bigint primary key,event_id bigint,is_active boolean,cancelled_at timestamptz);
create table public.draws(id bigint primary key,event_id bigint,division_id bigint,format text,status text,scoring_rules jsonb);
create table public.draw_entries(id bigint primary key,draw_id bigint,status text,player_one_name text);
create table public.draw_matches(id bigint primary key,draw_id bigint,status text,result_type text,
  entry_one_id bigint,entry_two_id bigint,americano_fixture_key text,scheduled_start timestamptz,court_name text);
create table public.tournament_schedules(event_id bigint primary key,published_revision integer,published_assignments jsonb);
create table public.event_registrations_public(event_id bigint,division_id bigint,status text,full_name text);
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$ select p_value::timestamptz $$;
create function public.get_public_native_team_league_with_pools(bigint) returns jsonb language sql stable as $$select null::jsonb$$;
create function public.get_event_points_sheet(bigint) returns jsonb language sql stable as $$select null::jsonb$$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202180000_admin_event_migration_review.sql
\ir ../supabase/migrations/20261202190000_queue_reviewed_event_archives.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202220000_admin_club_league_archives.sql
\ir ../supabase/migrations/20261203075427_admin_batch_event_archives.sql

create policy archive_fixture_worker on private.rankedin_history_jobs to service_role using (true) with check (true);
create policy archive_fixture_worker on private.rankedin_history_records to service_role using (true) with check (true);
insert into public.calendar(id,rankedin_id) values (100,'2001'),(101,'2003'),(102,'2004'),(103,'2005'),
  (107,'3003'),(200,'4200'),(201,'4201'),(202,'4202'),(2,'6002'),(10,'6010'),(11,'6011'),(12,'6012'),
  (9223372036854775807,'9223372036854775807');
insert into public.calendar(id,rankedin_id,is_league,rankedin_url) values
  (104,'940',true,'https://www.rankedin.com/en/teamleague/940/fixture'),
  (105,'3001',true,'https://www.rankedin.com/en/clubleague/3001/fixture'),
  (106,'3002',true,'https://www.rankedin.com/en/clubleague/3002/fixture');
update public.calendar set is_visible=false where id=107;

insert into private.rankedin_history_jobs(job_key,kind,args,lease_id,lease_until,next_attempt_at,completed_at) values
  ('tournament:publication:2004','tournament','{"event_id":"2004","event_key":"tournament:2004","publication":true}',
    '96000000-0000-4000-8000-000000000001',now()+interval '10 minutes',now()+interval '1 day',now()-interval '1 day');
insert into private.rankedin_history_jobs(job_key,kind,args,cursor_data,attempts,issue,next_attempt_at) values
  ('tournament:publication:2005','tournament','{"event_id":"2005","event_key":"tournament:2005","publication":true}',
    '{"skip":40}',3,'rate_limited',now()+interval '1 hour');
insert into private.rankedin_history_records(kind,record_key,event_key,data) values
  ('event','tournament:2005','tournament:2005','{"id":"2005","verifiedProjection":true}');
create temporary table initial_jobs as select * from private.rankedin_history_jobs;
create temporary table initial_history as select * from private.rankedin_history_records;

create function pg_temp.request(p_event text,p_provider text,p_type text default 'tournament') returns jsonb
language sql immutable as $$select jsonb_build_object('eventId',p_event,'providerId',p_provider,'eventType',p_type)$$;
create function pg_temp.expect_error(p_sql text,p_state text,p_message text default '%') returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state and sqlerrm like p_message then return; end if;
    raise;
  end;
  raise exception 'Expected % for %',p_state,p_sql;
end $$;
create function pg_temp.queue_guard() returns trigger language plpgsql as $$
begin
  if new.job_key='tournament:publication:4200' then raise exception 'The batch reached the queue before validating all inputs'; end if;
  if new.job_key='tournament:publication:4202' then
    raise exception 'Synthetic worker storage check failure' using errcode='23514';
  end if;
  return new;
end $$;
create trigger batch_fixture_queue_guard before insert on private.rankedin_history_jobs for each row execute function pg_temp.queue_guard();

do $$declare actor text;
begin
  foreach actor in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(actor,'public.request_admin_event_archives(jsonb)','EXECUTE')=(actor='authenticated');
    assert not has_function_privilege(actor,'private.queue_reviewed_event_archive(bigint,text,text,boolean)','EXECUTE');
  end loop;
  assert not has_table_privilege('authenticated','private.rankedin_history_jobs','SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');
end $$;
set role anon;
select pg_temp.expect_error($q$select public.request_admin_event_archives('[]')$q$,'42501');
reset role;
set role service_role;
select pg_temp.expect_error($q$select public.request_admin_event_archives('[]')$q$,'42501');
reset role;

set role authenticated;
set fixture.email='platform@fixture.invalid';
select pg_temp.expect_error($q$select public.request_admin_event_archives('[]')$q$,'42501');
set fixture.actor='93000000-0000-4000-8000-000000000001';
set fixture.email='host@fixture.invalid';
select pg_temp.expect_error($q$select public.request_admin_event_archives('[]')$q$,'42501');
set fixture.email='expired-platform@fixture.invalid';
select pg_temp.expect_error($q$select public.request_admin_event_archives('[]')$q$,'42501');
set fixture.email='platform@fixture.invalid';
do $$declare malformed jsonb; first_item jsonb:=pg_temp.request('200','4200');
begin
  foreach malformed in array array[NULL,'null'::jsonb,'[]'::jsonb,'{}'::jsonb,'"single"'::jsonb] loop
    perform pg_temp.expect_error(format('select public.request_admin_event_archives(%L)',malformed),'22023');
  end loop;
  foreach malformed in array array['null'::jsonb,'{}'::jsonb,'[]'::jsonb,'42'::jsonb,
    pg_temp.request('0','2001'),pg_temp.request('00','2001'),pg_temp.request('+1','2001'),pg_temp.request(' 1','2001'),
    pg_temp.request('9223372036854775808','2001'),pg_temp.request('1','9223372036854775808'),pg_temp.request('1','2e6'),
    pg_temp.request('1','0'),pg_temp.request('1','2001','quick_event'),pg_temp.request('1','2001','TOURNAMENT'),
    pg_temp.request('1','2001')||'{"unreviewed":true}'::jsonb,pg_temp.request('1','2001')- 'providerId',
    jsonb_set(pg_temp.request('1','2001'),'{eventId}','1'),jsonb_set(pg_temp.request('1','2001'),'{providerId}','2001'),
    jsonb_set(pg_temp.request('1','2001'),'{eventType}','null'),pg_temp.request('200','9999')
  ] loop
    perform pg_temp.expect_error(format('select public.request_admin_event_archives(%L)',jsonb_build_array(first_item,malformed)), '22023');
  end loop;
  perform pg_temp.expect_error($q$select public.request_admin_event_archives((select jsonb_agg(pg_temp.request(n::text,(n+4000)::text))
    from generate_series(100,125) n))$q$,'22023');
  perform pg_temp.expect_error($q$select public.request_admin_event_archives(jsonb_build_array(
    pg_temp.request('201','4201'),pg_temp.request('202','4202')))$q$,'23514','Synthetic worker storage check failure');
end $$;
reset role;
do $$begin
  assert (select count(*) from private.rankedin_history_jobs)=2;
  assert (select count(*) from private.rankedin_history_records)=1;
end $$;

set role authenticated;
do $$declare result jsonb; request jsonb:=jsonb_build_array(
  pg_temp.request('105','3001','club_league'),pg_temp.request('101','2002'),pg_temp.request('102','2004'),
  pg_temp.request('100','2001'),pg_temp.request('106','3002'),pg_temp.request('104','940','team_league'),
  pg_temp.request('103','2005'),pg_temp.request('107','3003'),pg_temp.request('9223372036854775807','9223372036854775807'));
begin
  result:=public.request_admin_event_archives(request)->'receipts';
  assert jsonb_array_length(result)=9;
  assert (select jsonb_agg(r.value-'status'-'requestedAt' order by r.position)
    from jsonb_array_elements(result) with ordinality r(value,position))=request;
  assert result#>'{1}'=pg_temp.request('101','2002')||'{"status":"changed","requestedAt":null}'::jsonb;
  assert result#>'{4}'=pg_temp.request('106','3002')||'{"status":"changed","requestedAt":null}'::jsonb;
  assert result#>'{7}'=pg_temp.request('107','3003')||'{"status":"changed","requestedAt":null}'::jsonb;
  assert (select array_agg(r.value->>'status' order by r.position) from jsonb_array_elements(result) with ordinality r(value,position))
    =array['queued','changed','running','queued','changed','queued','already_queued','changed','queued'];
  assert not exists(select from jsonb_array_elements(result) r where r->>'status'<>'changed'
    and coalesce((r->>'requestedAt')::timestamptz<now()+interval '5 seconds',false) is not true);
  result:=public.request_admin_event_archives(request)->'receipts';
  assert (select array_agg(r.value->>'status' order by r.position) from jsonb_array_elements(result) with ordinality r(value,position))
    =array['already_queued','changed','running','already_queued','changed','already_queued','already_queued','changed','already_queued'];
  assert public.request_admin_event_archive(100,'2001')->>'status'='already_queued';
  assert public.request_admin_event_archive(105,'3001','club_league')->>'status'='already_queued';
  result:=public.request_admin_event_archives((select jsonb_agg(pg_temp.request(n::text,(n+4000)::text))
    from generate_series(700,724) n))->'receipts';
  assert jsonb_array_length(result)=25 and not exists(select from jsonb_array_elements(result) r where r->>'status'<>'changed');
end $$;
reset role;

do $$begin
  assert (select count(*) from private.rankedin_history_jobs)=6;
  assert (select args from private.rankedin_history_jobs where job_key='teamleague:publication:940:12616')
    ='{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}'::jsonb;
  assert (select args from private.rankedin_history_jobs where job_key='clubleague:publication:3001')
    ='{"event_id":"3001","event_key":"clubleague:3001","publication":true}'::jsonb;
  assert not exists(select from private.rankedin_history_jobs j join initial_jobs previous using(job_key) where j is distinct from previous);
  assert not exists(select * from private.rankedin_history_records except select * from initial_history);
  assert not exists(select * from initial_history except select * from private.rankedin_history_records);
end $$;
set role service_role;
do $$begin
  assert public.rankedin_history_claim() is null, 'A batch must preserve provider-wide throttling';
end $$;
reset role;
drop trigger batch_fixture_queue_guard on private.rankedin_history_jobs;

-- A batch displayed in reverse order takes the lower numeric lock first. A
-- second connection can still take the higher row lock while that batch waits.
create temporary table archive_connections as select format('dbname=%L user=%L port=%L host=%L',
  current_database(),current_user,current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))) value;
select dblink_connect('batch_archives',(select value from archive_connections));
select dblink_connect('probe_archive_lock',(select value from archive_connections));
select dblink_exec('batch_archives','set statement_timeout=''10s''');
select dblink_exec('batch_archives','set role authenticated');
select dblink_exec('batch_archives','set fixture.actor=''93000000-0000-4000-8000-000000000001''');
select dblink_exec('batch_archives','set fixture.email=''platform@fixture.invalid''');
select set_config('fixture.batch_pid',pid::text,false) from dblink('batch_archives','select pg_backend_pid()') remote(pid integer);
create function pg_temp.wait_for_batch_lock() returns void language plpgsql as $$
declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=current_setting('fixture.batch_pid')::integer and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy('batch_archives')=0 then
      raise exception 'The reviewed batch did not wait for the first event';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;

begin;
select id from public.calendar where id=2 for update;
select dblink_send_query('batch_archives',format('select public.request_admin_event_archives(%L)',
  jsonb_build_array(pg_temp.request('10','6010'),pg_temp.request('2','6002'))));
select pg_temp.wait_for_batch_lock();
select id from dblink('probe_archive_lock','select id from public.calendar where id=10 for update nowait') remote(id bigint);
commit;
do $$declare result jsonb;
begin
  select value into strict result from dblink_get_result('batch_archives') remote(value jsonb);
  assert result#>>'{receipts,0,eventId}'='10' and result#>>'{receipts,1,eventId}'='2';
  assert result#>>'{receipts,0,status}'='queued' and result#>>'{receipts,1,status}'='queued';
end $$;
select * from dblink_get_result('batch_archives') remote(value jsonb);

begin;
update public.calendar set rankedin_id='6013' where id=11;
select dblink_send_query('batch_archives',format('select public.request_admin_event_archives(%L)',
  jsonb_build_array(pg_temp.request('12','6012'),pg_temp.request('11','6011'))));
select pg_temp.wait_for_batch_lock();
commit;
do $$declare result jsonb;
begin
  select value into strict result from dblink_get_result('batch_archives') remote(value jsonb);
  assert result#>>'{receipts,0,status}'='queued' and result#>>'{receipts,1,status}'='changed';
  assert not exists(select from private.rankedin_history_jobs where job_key in ('tournament:publication:6011','tournament:publication:6013'));
end $$;
select * from dblink_get_result('batch_archives') remote(value jsonb);
select dblink_disconnect('batch_archives');
select dblink_disconnect('probe_archive_lock');
select 'Reviewed archive batch validation, scoping, worker preservation and concurrency passed' as result;
