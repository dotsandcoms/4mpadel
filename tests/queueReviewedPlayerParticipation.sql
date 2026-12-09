\set ON_ERROR_STOP on
\pset pager off

do $$ begin
  if current_database()<>'fourm_queue_reviewed_player_participation_test'
    or to_regclass('public.players') is not null
    or exists (select from pg_namespace where nspname in ('auth','private')) then
    raise exception 'Use an empty disposable fourm_queue_reviewed_player_participation_test database.';
  end if;
  if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

create schema auth;
create schema private;
create function auth.email() returns text language sql stable
as $$ select current_setting('fixture.email',true) $$;
create function auth.uid() returns uuid language sql stable
as $$ select '10000000-0000-4000-8000-000000000001'::uuid $$;
create function auth.jwt() returns jsonb language sql stable
as $$ select jsonb_build_object('session_id',current_setting('fixture.session',true)) $$;
create function private.permission_actor_active() returns boolean language sql stable
as $$ select auth.email() in ('platform@fixture.invalid','organiser@fixture.invalid') $$;
create function public.is_super_admin(value text) returns boolean language sql stable
as $$ select value in ('platform@fixture.invalid','inactive-platform@fixture.invalid') $$;

create table public.players (
  id bigint primary key,name text,approved boolean,account_type text,rankedin_id text,listed boolean
);
create view public.players_public as select id from public.players where approved and listed;
create table public.calendar (
  id bigint primary key,event_name text,slug text,is_manual boolean,is_league boolean,is_quick_event boolean,is_weekly boolean,
  rankedin_id text,rankedin_url text,start_date date,end_date date,is_visible boolean,event_status text,cancelled_at timestamptz,
  sanction_status text,registration_access text,sapa_status text
);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261204100339_serve_verified_player_rankedin_participation.sql
\ir ../supabase/migrations/20261204102320_admin_player_rankedin_participation_capture.sql
\ir ../supabase/migrations/20261208100246_claim_reviewed_rankedin_player_participation.sql

grant select(id,approved,account_type,rankedin_id) on public.players to service_role;
grant select on public.players_public to service_role;

-- The same roles can be shared with tests that do not create BYPASSRLS roles.
create policy fixture_worker on private.rankedin_history_jobs to service_role using (true) with check (true);
create policy fixture_worker on private.rankedin_history_records to service_role using (true) with check (true);

insert into public.players values
  (1,'Profile pending',true,'player',' r000000201 ',true),
  (2,'Verified past events',true,'player','R000000202',true),
  (3,'Backoff',true,'player','R000000203',true),
  (4,'Disabled job',true,'player','R000000204',true),
  (5,'Mismatched job',true,'player','R000000205',true),
  (6,'Unapproved',false,'player','R000000201',true),
  (7,'Hidden',true,'player','R000000207',false),
  (8,'Coach',true,'coach','R000000208',true),
  (9,'Ambiguous public link',true,'player','R000000209',true),
  (10,'Ambiguous hidden link',true,'player','R000000209',false);

insert into private.rankedin_history_records(kind,record_key,data) values
  ('player','R000000202','{"player_ids":["R000000202"],"internal_id":"42"}'),
  ('player','R000000203','{"player_ids":["R000000203"],"internal_id":"43"}'),
  ('player','R000000204','{"player_ids":["R000000204"],"internal_id":"44"}'),
  ('player','R000000205','{"player_ids":["R000000205"],"internal_id":"45"}'),
  ('player','published-player-participation:R000000202:42','{"publication":{
    "version":1,"snapshotId":"12345678-1234-4123-8123-123456789abc","providerId":"R000000202","internalId":"42",
    "coverage":"complete-provider-feed","capturedAt":"2026-01-01T12:34:56.000Z","total":0,"events":[]}}');

insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,completed_at,issue,enabled) values
  ('tournament:1001','tournament','{"event_id":"1001"}',now()-interval '10 days',null,null,true),
  ('tournament:publication:1002','tournament','{"event_id":"1002","event_key":"tournament:1002","publication":true}',
    now()-interval '1 day',null,null,true),
  ('clubleague:publication:1003','clubleague','{"event_id":"1003"}',now()-interval '20 days',null,null,true),
  ('participation:R000000201:41','participation','{"player_id":"R000000201","internal_id":"41"}',
    now()+interval '1 day',now()-interval '1 day',null,true),
  ('participation:R000000201:145','participation','{"player_id":"R000000201","internal_id":"145"}',
    now()+interval '1 day',now()-interval '1 day',null,true),
  ('participation:R000000202:42','participation','{"player_id":"R000000202","internal_id":"42"}',
    now()+interval '1 day',now()-interval '1 day','player_participation_total_missing',true),
  ('participation:R000000204:44','participation','{"player_id":"R000000204","internal_id":"44"}',
    now()+interval '1 day',now()-interval '1 day',null,false),
  ('participation:R000000205:45','participation','{"player_id":"R000000209","internal_id":"45"}',
    now()+interval '1 day',now()-interval '1 day',null,true);

create function pg_temp.expect_code(statement text, expected text) returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlstate=expected then return; end if;
    raise;
  end;
  raise exception 'Expected reviewed participation capture to reject with %',expected;
end $$;

do $$ begin
  assert has_function_privilege('authenticated','public.review_admin_player_participation_capture(bigint,text)','execute');
  assert has_function_privilege('authenticated','public.request_admin_player_participation_capture(bigint,text,text)','execute');
  assert not has_function_privilege('anon','public.review_admin_player_participation_capture(bigint,text)','execute');
  assert not has_function_privilege('anon','public.request_admin_player_participation_capture(bigint,text,text)','execute');
  assert not has_function_privilege('service_role','public.request_admin_player_participation_capture(bigint,text,text)','execute');
  assert not has_function_privilege('authenticated','public.rankedin_history_claim()','execute');
  assert has_function_privilege('service_role','public.rankedin_history_claim()','execute');
  assert not has_table_privilege('authenticated','private.rankedin_history_jobs','INSERT');
end $$;

set role authenticated;
do $$ declare actor text;
begin
  foreach actor in array array['','organiser@fixture.invalid','inactive-platform@fixture.invalid'] loop
    perform set_config('fixture.email',actor,true);
    perform pg_temp.expect_code($q$select public.review_admin_player_participation_capture(1,'R000000201')$q$,'42501');
    perform pg_temp.expect_code($q$select public.request_admin_player_participation_capture(1,'R000000201',repeat('a',64))$q$,'42501');
  end loop;
end $$;
set fixture.email='platform@fixture.invalid';
set fixture.session='fixture-platform-session';

create temporary table capture_reviews as
select p.player_id, p.provider,public.review_admin_player_participation_capture(p.player_id,p.provider) result
from (values (1,'R000000201'),(2,'R000000202'),(4,'R000000204'),(5,'R000000205')) p(player_id,provider);

do $$ declare prior jsonb; response jsonb;
begin
  select result into strict prior from capture_reviews where player_id=1;
  assert prior->>'stage'='profile' and prior->>'captureStatus'='idle'
    and prior->'verifiedEvents'='null'::jsonb and prior->'verifiedAt'='null'::jsonb;
  perform pg_temp.expect_code(format('select public.request_admin_player_participation_capture(1,%L,%L)',
    'R000000202',prior->>'reviewToken'),'40001');
  perform set_config('fixture.session','different-session',true);
  perform pg_temp.expect_code(format('select public.request_admin_player_participation_capture(1,%L,%L)',
    'R000000201',prior->>'reviewToken'),'40001');
  perform set_config('fixture.session','fixture-platform-session',true);
  response:=public.request_admin_player_participation_capture(1,'R000000201',prior->>'reviewToken');
  assert (response-'requestedAt')='{"playerId":"1","providerId":"R000000201","stage":"profile","status":"queued"}'::jsonb;
  assert public.request_admin_player_participation_capture(1,'R000000201',prior->>'reviewToken')->>'status'='already_queued';
  assert (select result->>'captureStatus'='blocked' and result->'reviewToken'='null'::jsonb from capture_reviews where player_id=4);
  assert (select result->>'captureStatus'='blocked' and result->'reviewToken'='null'::jsonb from capture_reviews where player_id=5);
  perform pg_temp.expect_code($q$select public.review_admin_player_participation_capture(7,'R000000207')$q$,'40001');
  perform pg_temp.expect_code($q$select public.review_admin_player_participation_capture(8,'R000000208')$q$,'40001');
  perform pg_temp.expect_code($q$select public.review_admin_player_participation_capture(9,'R000000209')$q$,'40001');
end $$;
reset role;

set role service_role;
do $$ declare job jsonb;
begin
  job:=public.rankedin_history_claim_player_participation(array['R000000201']);
  assert job->>'key'='player:R000000201' and job->'args'='{"player_id":"R000000201"}'::jsonb;
end $$;
reset role;
set role authenticated;
do $$ declare token text;
begin
  select result->>'reviewToken' into strict token from capture_reviews where player_id=1;
  assert public.request_admin_player_participation_capture(1,'R000000201',token)->>'status'='running';
end $$;
reset role;
set role service_role;
do $$ declare lease uuid; child jsonb;
begin
  select lease_id into strict lease from private.rankedin_history_jobs where job_key='player:R000000201';
  assert public.rankedin_history_finish('player:R000000201',lease,'done',604800,'{}',null,
    '[{"kind":"player","key":"R000000201","data":{"internal_id":"41","player_ids":["R000000201"]}}]',
    '[{"key":"participation:R000000201:41","kind":"participation","args":{"player_id":"R000000201","internal_id":"41"}}]');
  child:=public.rankedin_history_claim_player_participation(array['R000000201']);
  assert child->>'key'='participation:R000000201:41', 'The reviewed profile promotes only its current feed.';
  assert public.rankedin_history_finish(child->>'key',(child->>'lease_id')::uuid,'done',604800);
end $$;
reset role;

-- Confirm an already-due feed explicitly to test promotion ahead of backfill.
update private.rankedin_history_jobs set next_attempt_at=now() where job_key='participation:R000000201:41';

create temporary table completed_gap as select * from private.rankedin_history_jobs where job_key='participation:R000000202:42';
create temporary table preserved_records as select * from private.rankedin_history_records;
insert into private.rankedin_history_jobs (job_key,kind,args,next_attempt_at,attempts,cursor_data,issue) values
  ('participation:R000000203:43','participation','{"player_id":"R000000203","internal_id":"43"}',
    now()+interval '1 hour',2,'{"skip":2}','rate_limited');
create temporary table embargoed as select * from private.rankedin_history_jobs where job_key='participation:R000000203:43';

set role authenticated;
do $$ declare prior jsonb; refreshed jsonb;
begin
  select result into strict prior from capture_reviews where player_id=1;
  perform pg_temp.expect_code(format('select public.request_admin_player_participation_capture(1,%L,%L)',
    'R000000201',prior->>'reviewToken'),'40001');
  refreshed:=public.review_admin_player_participation_capture(1,'R000000201');
  assert refreshed->>'stage'='participation' and refreshed->>'captureStatus'='queued';
  assert public.request_admin_player_participation_capture(1,'R000000201',refreshed->>'reviewToken')->>'status'='queued';
  assert public.request_admin_player_participation_capture(1,'R000000201',refreshed->>'reviewToken')->>'status'='already_queued';

  select result into strict prior from capture_reviews where player_id=2;
  assert prior->>'stage'='participation' and prior->>'captureStatus'='gap' and prior->'verifiedEvents'='0'::jsonb
    and prior->>'captureIssue'='player_participation_total_missing' and prior->>'verifiedAt' is not null;
  assert public.request_admin_player_participation_capture(2,'R000000202',prior->>'reviewToken')->>'status'='queued';
  assert public.request_admin_player_participation_capture(2,'R000000202',prior->>'reviewToken')->>'status'='already_queued';
  refreshed:=public.review_admin_player_participation_capture(2,'R000000202');
  assert refreshed->'verifiedEvents'='0'::jsonb and refreshed->>'captureStatus'='queued' and refreshed->'reviewToken'='null'::jsonb;

  prior:=public.review_admin_player_participation_capture(3,'R000000203');
  assert prior->>'captureStatus'='retry';
  assert public.request_admin_player_participation_capture(3,'R000000203',prior->>'reviewToken')->>'status'='already_queued';
end $$;
reset role;

set role service_role;
do $$ begin
  assert public.rankedin_history_claim() is null, 'A manual archive request bypassed the global provider backoff.';
end $$;
reset role;
do $$ begin
  assert exists (select from completed_gap g join private.rankedin_history_jobs j using (job_key)
    where j.next_attempt_at<=now() and j.participation_review_requested_at is not null
      and to_jsonb(g)-array['next_attempt_at','participation_review_requested_at']
        =to_jsonb(j)-array['next_attempt_at','participation_review_requested_at']);
  assert exists (select from embargoed b join private.rankedin_history_jobs j using (job_key) where to_jsonb(b)=to_jsonb(j));
  assert not exists (select * from preserved_records except select * from private.rankedin_history_records);
  assert not exists (select from private.rankedin_history_jobs where kind='player_matches');
end $$;

-- A worker already saving the row and a concurrent new identity both force a new review.
create extension dblink;
select dblink_connect('participation_writer',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('participation_writer','begin');
select dblink_exec('participation_writer',$$update private.rankedin_history_jobs set attempts=attempts+1
  where job_key='participation:R000000202:42'$$);
set role authenticated;
do $$ begin
  perform pg_temp.expect_code(format('select public.request_admin_player_participation_capture(2,%L,%L)',
    'R000000202',(select result->>'reviewToken' from capture_reviews where player_id=2)),'40001');
end $$;
reset role;
select dblink_exec('participation_writer','rollback');

select dblink_exec('participation_writer','begin');
select dblink_exec('participation_writer',$$insert into public.players values (11,'Concurrent link',true,'player','R000000202',true)$$);
set role authenticated;
do $$ begin
  perform pg_temp.expect_code(format('select public.request_admin_player_participation_capture(2,%L,%L)',
    'R000000202',(select result->>'reviewToken' from capture_reviews where player_id=2)),'40001');
end $$;
reset role;
select dblink_exec('participation_writer','commit');
select dblink_disconnect('participation_writer');

update public.players set approved=false where id=11;
update private.rankedin_history_records set data=jsonb_set(data,'{publication,snapshotId}','"23456789-1234-4123-8123-123456789abc"')
where record_key='published-player-participation:R000000202:42';
set role authenticated;
do $$ begin
  perform pg_temp.expect_code(format('select public.request_admin_player_participation_capture(2,%L,%L)',
    'R000000202',(select result->>'reviewToken' from capture_reviews where player_id=2)),'40001');
end $$;
reset role;

update private.rankedin_history_jobs set next_attempt_at=now()-interval '1 second'
where job_key='participation:R000000203:43';
set role service_role;
do $$ declare job jsonb;
begin
  job:=public.rankedin_history_claim_player_participation(array['R000000201']);
  assert job->>'key'='participation:R000000201:41';
  assert public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'done',604800);
  job:=public.rankedin_history_claim_player_participation(array['R000000202']);
  assert job->>'key'='participation:R000000202:42';
  assert public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'done',604800);
  assert (select lease_id is null from private.rankedin_history_jobs where job_key='tournament:1001'),
    'The scoped worker did not claim ordinary jobs.';
end $$;
reset role;
select 'Reviewed participation capture, verified archive preservation, queue contention and worker isolation passed' as result;

-- These are the existing service-role read grants used by exact history workers.
insert into public.players values (12,'Isolated scoped participation fixture',true,'player','R000000128',true);

do $$begin
  assert has_function_privilege('service_role','public.rankedin_history_claim_player_participation(text[])','EXECUTE');
  assert has_function_privilege('service_role','public.rankedin_history_player_participation_status(text[])','EXECUTE');
  assert not has_function_privilege('anon','public.rankedin_history_claim_player_participation(text[])','EXECUTE');
  assert not has_function_privilege('authenticated','public.rankedin_history_player_participation_status(text[])','EXECUTE');
end $$;

set role authenticated;
do $$declare review jsonb; begin
  review:=public.review_admin_player_participation_capture(12,'R000000128');
  assert public.request_admin_player_participation_capture(12,'R000000128',review->>'reviewToken')->>'status'='queued';
end $$;
reset role;

-- The rate limit of another provider job still governs this scoped run.
update private.rankedin_history_jobs set next_attempt_at=now()+interval '1 hour' where job_key='participation:R000000203:43';
set role service_role;
do $$begin
  assert public.rankedin_history_player_participation_status(array['R000000128'])='{"reviewed":1,"pending":1,"running":0}'::jsonb;
  assert public.rankedin_history_claim_player_participation(array['R000000128']) is null;
  perform pg_temp.expect_code($q$select public.rankedin_history_claim_player_participation(array['R000000128','R000000208'])$q$,'22023');
  perform pg_temp.expect_code($q$select public.rankedin_history_claim_player_participation(array['R000000128','R000000128'])$q$,'22023');
  perform pg_temp.expect_code($q$select public.rankedin_history_player_participation_status(array[]::text[])$q$,'22023');
end $$;
reset role;
update private.rankedin_history_jobs set next_attempt_at=now()-interval '1 second' where job_key='participation:R000000203:43';
create temporary table unrelated_scoped_jobs as select * from private.rankedin_history_jobs where job_key<>'player:R000000128';

-- Preserve a same-player but wrong internal ID through the scoped profile-to-feed handoff.
insert into private.rankedin_history_jobs(job_key,kind,args) values
  ('participation:R000000128:999','participation','{"player_id":"R000000128","internal_id":"999"}');
insert into unrelated_scoped_jobs select * from private.rankedin_history_jobs where job_key='participation:R000000128:999';
insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,completed_at) values
  ('participation:R000000128:45','participation','{"player_id":"R000000128","internal_id":"45"}',
    now()+interval '1 day',now()-interval '1 day');

\set capture `node tests/fixtures/build-rankedin-player-participation.mjs --reviewed`
set fixture.scoped_capture=:'capture';
set role service_role;
do $$declare
  batch jsonb:=current_setting('fixture.scoped_capture')::jsonb;
  page jsonb:=batch->'page';
  claimed jsonb;
begin
  claimed:=public.rankedin_history_claim_player_participation(array['R000000128']);
  assert claimed->>'key'='player:R000000128';
  assert public.rankedin_history_claim_player_participation(array['R000000128']) is null;
  assert public.rankedin_history_player_participation_status(array['R000000128'])->'running'='1'::jsonb;
  assert not public.rankedin_history_finish(claimed->>'key',gen_random_uuid(),'done',604800);
  assert public.rankedin_history_finish(claimed->>'key',(claimed->>'lease_id')::uuid,'done',604800,'{}',null,
    '[{"kind":"player","key":"R000000128","data":{"internal_id":"45","player_ids":["R000000128"]}}]',
    jsonb_build_array(batch->'target'));
  assert (select next_attempt_at>now() from private.rankedin_history_jobs where job_key='participation:R000000128:45');
  claimed:=public.rankedin_history_claim_player_participation(array['R000000128']);
  assert claimed->>'key'='participation:R000000128:45' and claimed->'args'=batch#>'{target,args}';
  assert public.rankedin_history_claim_player_participation(array['R000000128']) is null;
  assert public.rankedin_history_finish(claimed->>'key',(claimed->>'lease_id')::uuid,'retry',60,'{"cursor":"saved"}'::jsonb,'source_network');
  assert public.rankedin_history_claim_player_participation(array['R000000128']) is null;
  update private.rankedin_history_jobs set next_attempt_at=now() where job_key='participation:R000000128:45';
  claimed:=public.rankedin_history_claim_player_participation(array['R000000128']);
  assert claimed->'cursor'='{"cursor":"saved"}'::jsonb and claimed->'attempts'='1'::jsonb;
  assert jsonb_array_length(page->'records')=1 and jsonb_array_length(page->'jobs')=0;
  assert public.rankedin_history_finish(claimed->>'key',(claimed->>'lease_id')::uuid,page->>'state',
    (page->>'nextSeconds')::integer,page->'cursor',null,page->'records',page->'jobs');
  assert public.rankedin_history_claim_player_participation(array['R000000128']) is null;
  assert public.rankedin_history_player_participation_status(array['R000000128'])='{"reviewed":1,"pending":0,"running":0}'::jsonb;
end $$;
reset role;

set role anon;
do $$begin
  assert public.get_public_player_rankedin_participation(12,'R000000128')->'events' @> '[{"providerId":"201","kind":"tournament"}]';
end $$;
reset role;

do $$begin
  assert not exists (select * from unrelated_scoped_jobs except select * from private.rankedin_history_jobs);
  assert not exists (select * from private.rankedin_history_jobs where job_key not in ('player:R000000128','participation:R000000128:45')
    except select * from unrelated_scoped_jobs);
end $$;

begin;
revoke execute on function public.get_public_player_rankedin_participation(bigint,text,integer,integer) from anon;
set local role service_role;
do $$begin
  perform pg_temp.expect_code($q$select public.rankedin_history_player_participation_status(array['R000000128'])$q$,'55000');
end $$;
rollback;
select 'Exact reviewed participation scope and signed-out readback passed' as result;
