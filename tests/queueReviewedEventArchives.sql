\set ON_ERROR_STOP on
\pset pager off

do $$ begin
  if current_database()<>'fourm_queue_reviewed_event_archives_test'
    or to_regclass('public.calendar') is not null
    or exists (select 1 from pg_namespace where nspname in ('auth','private')) then
    raise exception 'Use an empty disposable fourm_queue_reviewed_event_archives_test database.';
  end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create schema auth;
create schema private;
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$ select p_value::timestamptz $$;
create function auth.email() returns text language sql stable
as $$ select current_setting('fixture.email',true) $$;
create function private.permission_actor_active() returns boolean language sql stable
as $$ select auth.email() in ('platform@fixture.invalid','organiser@fixture.invalid') $$;
create function public.is_super_admin(email text) returns boolean language sql stable
as $$ select email in ('platform@fixture.invalid','expired-platform@fixture.invalid') $$;
create table public.calendar (
  id bigint primary key,rankedin_id text,rankedin_url text,is_visible boolean default true,
  event_status text default 'completed',sanction_status text default 'approved',
  registration_access text default 'public',start_date date default current_date-3,end_date date default current_date-1,
  is_league boolean default false,is_manual boolean default false,is_quick_event boolean default false
);
create table public.draws (event_id bigint,status text);
create table private.fixture_native_leagues (event_id bigint primary key);
create function public.get_public_native_team_league_with_pools(p_event bigint)
returns jsonb language sql stable as $$
  select jsonb_build_object('id',event_id::text) from private.fixture_native_leagues where event_id=p_event
$$;

create table private.fixture_publications (
  event_id bigint,provider_id text,has_results boolean,has_roster boolean,points jsonb,
  primary key(event_id,provider_id)
);
create table private.fixture_league_publications (league_id bigint,pool_id bigint,primary key(league_id,pool_id));
create function public.get_rankedin_event_publication(p_event bigint,p_provider text,p_part text,
  p_class text default null,p_stage integer default null,p_strength integer default null)
returns jsonb language sql stable as $$
  select jsonb_build_object('source','archive','section',p_part,'eventId',p_event,'providerId',p_provider,
    'stale',false,'updatedAt','2026-11-28T10:00:00Z','payload',case p_part
      when 'summary' then jsonb_build_object('hasResults',p.has_results,
        'classes','[{"Id":1,"IsPublished":true,"TournamentDraws":[{"Stage":0,"Strength":0}]}]'::jsonb)
      when 'draw' then '[{}]'::jsonb when 'points' then p.points else '[]'::jsonb end)
  from private.fixture_publications p where p.event_id=p_event and p.provider_id=p_provider
    and (p_part<>'points' or p.points is not null)
    and (p_part<>'draw' or (p_class='1' and p_stage=0 and p_strength=0))
$$;
create function public.get_rankedin_event_roster(p_event bigint,p_provider text)
returns jsonb language sql stable as $$
  select jsonb_build_object('source','archive','section','roster','eventId',p_event,'providerId',p_provider,
    'stale',false,'updatedAt','2026-11-28T10:00:00Z','payload','[{}]'::jsonb)
  from private.fixture_publications p
  where p.event_id=p_event and p.provider_id=p_provider and p.has_roster
$$;
create function public.get_public_team_league_season(p_league bigint,p_pool bigint)
returns jsonb language sql stable as $$
  select jsonb_build_object('source','archive','leagueId',p_league::text,'poolId',p_pool::text,
    'coverage','complete-published-season','updatedAt','2026-11-28T10:00:00Z',
    'board',jsonb_build_object('MatchesSectionModel',jsonb_build_object('Rounds',jsonb_build_array(jsonb_build_object('Matches',
      (select jsonb_agg(jsonb_build_object('MatchId',id::text)) from generate_series(1,28) id))))),
    'games',(select jsonb_object_agg(id::text,'[1,2,3,4]'::jsonb) from generate_series(1,28) id))
  from private.fixture_league_publications p where p.league_id=p_league and p.pool_id=p_pool
$$;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202190000_queue_reviewed_event_archives.sql

-- Hosted service_role bypasses RLS. CI may reuse a plain role from other fixtures.
create policy fixture_worker on private.rankedin_history_jobs to service_role using (true) with check (true);
create policy fixture_worker on private.rankedin_history_records to service_role using (true) with check (true);

insert into public.calendar(id,rankedin_id) values
  (1,'1001'),(2,'1002'),(3,'1003'),(4,'1004'),(5,'1005'),(6,'1006'),(7,'1007'),
  (8,'1008'),(9,'1009'),(10,'1010'),(11,'1011'),(12,'1011'),(13,'1013'),(14,'1014'),
  (15,'1015'),(16,'1016'),(17,'940'),(18,'951'),(19,'1019'),(20,'1020'),(21,'1021'),(22,'1022'),(23,'1023');
update public.calendar set is_visible=false where id=8;
update public.calendar set registration_access='invite_only' where id=9;
update public.calendar set rankedin_url='https://rankedin.com/en/tournament/99999/elsewhere' where id=10;
update public.calendar set is_manual=true where id=13;
insert into public.draws values (13,'published');
update public.calendar set is_quick_event=true where id=14;
update public.calendar set event_status='active',start_date=current_date+1,end_date=current_date+2 where id=15;
update public.calendar set event_status='cancelled' where id=16;
update public.calendar set is_league=true,rankedin_url='https://www.rankedin.com/en/teamleague/940/official' where id=17;
update public.calendar set is_league=true,rankedin_url='https://www.rankedin.com/en/teamleague/951/other' where id=18;
update public.calendar set sanction_status='pending' where id=19;
update public.calendar set rankedin_id=null,rankedin_url='https://www.rankedin.com/en/tournament/1020/archived' where id=20;
insert into private.fixture_publications values
  (4,'1004',true,true,null),
  (21,'1021',true,true,'null'),
  (22,'9999',true,true,'null');
insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-tournament:'||provider_id,'tournament:'||provider_id,'{}'::jsonb
from private.fixture_publications;


do $$ begin
  assert has_function_privilege('authenticated','public.request_admin_event_archive(bigint,text)','execute');
  assert not has_function_privilege('anon','public.request_admin_event_archive(bigint,text)','execute');
  assert not has_function_privilege('service_role','public.request_admin_event_archive(bigint,text)','execute');
  assert not has_function_privilege('authenticated','private.admin_migration_archive_target(bigint)','execute');
  assert not has_table_privilege('authenticated','private.rankedin_history_jobs','INSERT');
  assert not has_table_privilege('authenticated','private.rankedin_history_records','SELECT');
end $$;

set role authenticated;
do $$
declare actor text;
begin
  foreach actor in array array['','organiser@fixture.invalid','expired-platform@fixture.invalid'] loop
    perform set_config('fixture.email',actor,true);
    begin
      perform public.request_admin_event_archive(1,'1001');
      raise exception 'Unauthorised request was accepted.';
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
set fixture.email='platform@fixture.invalid';

do $$
declare event record;
begin
  for event in select * from (values (1,'1002'),(1,' 1001'),(1,null),(8,'1008'),(9,'1009'),(10,'1010'),
      (11,'1011'),(13,'1013'),(14,'1014'),(15,'1015'),(16,'1016'),(18,'951'),(19,'1019'),(21,'1021'),
      (99999,'99999')) as invalid(event_id,provider) loop
    begin
      perform public.request_admin_event_archive(event.event_id,event.provider);
      raise exception 'Unreviewed source was accepted for event %.',event.event_id;
    exception when serialization_failure then null; end;
  end loop;
end $$;
reset role;

-- A publication request must use the established worker job, leaving discovery and global throttling intact.
insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,issue)
values ('tournament:1001','tournament','{"event_id":"1001","event_key":"tournament:1001"}',now()+interval '1 day',null),
  ('tournament:publication:5999','tournament','{"event_id":"5999","event_key":"tournament:5999","publication":true}',
    now()+interval '1 hour','rate_limited');

set role authenticated;
do $$ declare receipt jsonb;
begin
  receipt:=public.request_admin_event_archive(1,'1001');
  assert receipt->>'status'='queued' and receipt->>'eventId'='1' and receipt->>'providerId'='1001';
  assert (receipt->>'requestedAt')::timestamptz between now()-interval '1 minute' and clock_timestamp();
  assert public.request_admin_event_archive(1,'1001')->>'status'='already_queued';
  assert public.request_admin_event_archive(17,'940')->>'status'='queued';
  assert public.request_admin_event_archive(20,'1020')->>'status'='queued';
  assert public.request_admin_event_archive(22,'1022')->>'status'='queued', 'Foreign provider coverage blocked refresh.';
end $$;
reset role;
insert into private.fixture_league_publications values (940,12616);
set role authenticated;
do $$ begin
  begin
    perform public.request_admin_event_archive(17,'940');
    raise exception 'Completed league archive could be replaced.';
  exception when serialization_failure then null; end;
end $$;
reset role;
do $$ begin
  assert (select count(*) from private.rankedin_history_jobs)=6;
  assert (select args from private.rankedin_history_jobs where job_key='tournament:publication:1001')
    ='{"event_id":"1001","event_key":"tournament:1001","publication":true}'::jsonb;
  assert (select args from private.rankedin_history_jobs where job_key='teamleague:publication:940:12616')
    ='{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}'::jsonb;
  assert exists (select 1 from private.rankedin_history_jobs where job_key='tournament:1001' and next_attempt_at>now());
end $$;
set role service_role;
do $$ begin
  assert public.rankedin_history_claim() is null, 'Request bypassed worker-wide throttling.';
end $$;
reset role;

-- Preserve a live lease, a pending page, future retry/backoff and an archived partial result.
insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,completed_at,attempts,cursor_data,issue,enabled,lease_id,lease_until)
select 'tournament:publication:'||job.id,'tournament',
  jsonb_build_object('event_id',job.id,'event_key','tournament:'||job.id,'publication',true),
  now()+interval '1 day',job.completed,job.attempts,job.cursor_data,job.issue,job.enabled,job.lease_id,job.lease_until
from (values
  ('1002', now()-interval '1 day',0,'{}'::jsonb,null::text,true,'30000000-0000-4000-8000-000000000001'::uuid,now()+interval '10 minutes'),
  ('1003', null,3,'{"skip":40}'::jsonb,'rate_limited',true,null,null),
  ('1004', now()-interval '1 day',0,'{}'::jsonb,'results_unavailable',true,null,null),
  ('1005', now()-interval '1 day',0,'{}'::jsonb,null,true,null,null),
  ('1006', now()-interval '1 day',3,'{"skip":80}'::jsonb,'offline',true,null,null),
  ('1007', now()-interval '1 day',0,'{}'::jsonb,'rate_limited',true,null,null)
) job(id,completed,attempts,cursor_data,issue,enabled,lease_id,lease_until);
insert into private.rankedin_history_jobs(job_key,kind,args,enabled)
values ('tournament:publication:1023','tournament','{"event_id":"1023","event_key":"tournament:1023","publication":true}',false);
update private.rankedin_history_jobs set args='{"event_id":"99","event_key":"tournament:99","publication":true}'
where job_key='tournament:publication:1005';
insert into private.rankedin_history_records(kind,record_key,event_key,data)
values ('event','tournament:1004','tournament:1004','{"id":"1004","event_type":"tournament","partial":true}');
create temporary table tested_archive_jobs as select * from private.rankedin_history_jobs;
create temporary table tested_archive_records as select * from private.rankedin_history_records;

set role authenticated;
do $$ begin
  assert public.request_admin_event_archive(2,'1002')->>'status'='running';
  assert public.request_admin_event_archive(3,'1003')->>'status'='already_queued';
  assert public.request_admin_event_archive(6,'1006')->>'status'='already_queued';
  assert public.request_admin_event_archive(7,'1007')->>'status'='already_queued';
  assert public.request_admin_event_archive(4,'1004')->>'status'='queued';
  assert public.request_admin_event_archive(4,'1004')->>'status'='already_queued';
  begin
    perform public.request_admin_event_archive(5,'1005');
    raise exception 'A job with the wrong provider was accepted.';
  exception when serialization_failure then null; end;
  begin
    perform public.request_admin_event_archive(23,'1023');
    raise exception 'An explicitly disabled job was revived.';
  exception when serialization_failure then null; end;
end $$;
reset role;

do $$ begin
  assert not exists (
    select from private.rankedin_history_jobs j join tested_archive_jobs original using (job_key)
    where (to_jsonb(j)-'next_attempt_at') is distinct from (to_jsonb(original)-'next_attempt_at')
      or (j.job_key<>'tournament:publication:1004' and j.next_attempt_at is distinct from original.next_attempt_at)
  ), 'Request changed a live lease, cursor, completion timestamp or undued backoff.';
  assert exists (select 1 from private.rankedin_history_jobs where job_key='tournament:publication:1004' and next_attempt_at<=now());
  assert not exists (select * from private.rankedin_history_records except select * from tested_archive_records);
  assert not exists (select * from tested_archive_records except select * from private.rankedin_history_records);
end $$;

-- Verify both operator/worker races on a second real connection.
create extension dblink;
insert into public.calendar(id,rankedin_id) values (24,'1024'),(26,'1026');
-- Restrict worker claims to the concurrency fixture.
update private.rankedin_history_jobs set issue=null,next_attempt_at=now()+interval '1 day';
insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at)
values ('tournament:4090','tournament','{"event_id":"4090","event_key":"tournament:4090"}',now()-interval '1 day'),
  ('tournament:publication:4091','tournament','{"event_id":"4091","event_key":"tournament:4091","publication":false}',now()-interval '1 day');
set role authenticated;
do $$ begin
  assert public.request_admin_event_archive(4,'1004')->>'status'='queued';
end $$;
set role service_role;
do $$ declare job jsonb;
begin
  job:=public.rankedin_history_claim();
  assert job->>'key'='tournament:publication:1004', 'Exact archive refresh did not get priority over discovery backlog.';
  assert public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'gap',86400,'{}','results_unavailable');
end $$;
reset role;

create temporary table archive_connection as
select format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,current_setting('port'),
  trim(split_part(current_setting('unix_socket_directories'),',',1))) connection;
select dblink_connect('archive_request',(select connection from archive_connection));
select dblink_exec('archive_request','SET statement_timeout = ''10s''');
select dblink_exec('archive_request','SET role authenticated');
select dblink_exec('archive_request','SET fixture.email = ''platform@fixture.invalid''');
select set_config('fixture.archive_pid',pid::text,false)
from dblink('archive_request','select pg_backend_pid()') connection(pid integer);

create function pg_temp.wait_for_archive_lock()
returns void language plpgsql as $$
declare
  other_pid integer:=current_setting('fixture.archive_pid')::integer;
  deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists (select from pg_locks where pid=other_pid and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy('archive_request')=0 then
      raise exception 'The concurrent archive request did not wait on its scope lock.';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;

begin;
set local role authenticated;
do $$ begin
  assert public.request_admin_event_archive(24,'1024')->>'status'='queued';
end $$;
reset role;
select dblink_send_query('archive_request',$$select public.request_admin_event_archive(24,'1024')$$);
select pg_temp.wait_for_archive_lock();
commit;
do $$ begin
  assert (select value->>'status' from dblink_get_result('archive_request') result(value jsonb))='already_queued';
  assert (select count(*) from private.rankedin_history_jobs where job_key='tournament:publication:1024')=1;
end $$;
select * from dblink_get_result('archive_request') result(value jsonb);

-- A claim already underway keeps its exact lease and the next admin request reports running.
begin;
set local role service_role;
do $$ declare job jsonb;
begin
  job:=public.rankedin_history_claim();
  assert job->>'key'='tournament:publication:1024';
  perform set_config('fixture.expected_lease',job->>'lease_id',false);
end $$;
reset role;
select dblink_send_query('archive_request',$$select public.request_admin_event_archive(24,'1024')$$);
select pg_temp.wait_for_archive_lock();
commit;
do $$ begin
  assert (select value->>'status' from dblink_get_result('archive_request') result(value jsonb))='running';
  assert exists (select 1 from private.rankedin_history_jobs
    where job_key='tournament:publication:1024' and lease_id::text=current_setting('fixture.expected_lease'));
end $$;
select * from dblink_get_result('archive_request') result(value jsonb);

-- A relink committed while the request waits invalidates the reviewed identity.
begin;
update public.calendar set rankedin_id='1526' where id=26;
select dblink_send_query('archive_request',$query$
  do $$
  begin
    perform public.request_admin_event_archive(26,'1026');
    raise exception 'An old review survived a calendar relink.';
  exception when serialization_failure then null;
  end $$;
$query$);
select pg_temp.wait_for_archive_lock();
commit;
select * from dblink_get_result('archive_request') result(value text);
select * from dblink_get_result('archive_request') result(value text);
select dblink_disconnect('archive_request');

do $$ begin
  assert not exists (select 1 from private.rankedin_history_jobs
    where job_key in ('tournament:publication:1026','tournament:publication:1526'));
end $$;
select 'Reviewed archive queue permission, scoping, backoff and concurrency checks passed' as result;
