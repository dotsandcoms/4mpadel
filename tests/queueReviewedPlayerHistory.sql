\set ON_ERROR_STOP on
\pset pager off

do $$ begin
  if current_database()<>'fourm_queue_reviewed_player_history_test'
    or to_regclass('public.players') is not null
    or exists (select from pg_namespace where nspname in ('auth','private')) then
    raise exception 'Use an empty disposable fourm_queue_reviewed_player_history_test database.';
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
as $$ select value in ('platform@fixture.invalid','expired-platform@fixture.invalid') $$;
create table public.players (
  id bigint primary key,name text,approved boolean,account_type text,rankedin_id text,listed boolean
);
create view public.players_public as select id from public.players where approved and listed;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261208140101_verified_player_match_archive_readback.sql
\ir ../supabase/migrations/20261204053311_admin_player_rankedin_history_coverage.sql
\ir ../supabase/migrations/20261204053406_queue_reviewed_player_rankedin_history.sql
\ir ../supabase/migrations/20261208064500_rankedin_player_match_backfill.sql
grant select on public.players,public.players_public to service_role;

insert into public.players values
  (1,'Profile pending',true,'player',' r000000101 ',true),
  (2,'Verified history',true,'player','R000000102',true),
  (3,'Capture pending',true,'player','R000000103',true),
  (4,'Disabled worker job',true,'player','R000000104',true),
  (5,'Corrupt worker job',true,'player','R000000105',true),
  (6,'Unapproved',false,'player','R000000101',true),
  (7,'Hidden',true,'player','R000000107',false),
  (8,'Coach',true,'coach','R000000108',true),
  (9,'Shared source',true,'player','R000000109',true),
  (10,'Hidden shared source',true,'player','R000000109',false),
  (11,'Missing link',true,'player',null,true);

insert into private.rankedin_history_records(kind,record_key,data) values
  ('player','R000000102','{"player_ids":["R000000102"],"internal_id":"42"}'),
  ('player','R000000103','{"player_ids":["R000000103"],"internal_id":"43"}'),
  ('player','published-player-matches:R000000102:42','{"publication":{
    "version":1,"snapshotId":"12345678-1234-4123-8123-123456789abc",
    "providerId":"R000000102","internalId":"42","coverage":"complete-provider-feed",
    "total":0,"matches":[],"career":{"played":0,"wins":0,"losses":0}
  }}'),
  ('player','published-player-matches:R000000102:41','{"publication":{"snapshotId":"previous-identity"}}');

do $$ begin
  assert has_function_privilege('authenticated','public.request_admin_player_history_capture(bigint,text,text)','execute');
  assert not has_function_privilege('anon','public.request_admin_player_history_capture(bigint,text,text)','execute');
  assert not has_function_privilege('service_role','public.request_admin_player_history_capture(bigint,text,text)','execute');
  assert not has_table_privilege('authenticated','private.rankedin_history_jobs','INSERT');
  assert not has_table_privilege('authenticated','private.rankedin_history_records','UPDATE');
end $$;

set role authenticated;
do $$ declare actor text;
begin
  foreach actor in array array['','organiser@fixture.invalid','expired-platform@fixture.invalid'] loop
    perform set_config('fixture.email',actor,true);
    begin
      perform public.request_admin_player_history_capture(1,'R000000101',repeat('a',64));
      raise exception 'Unauthorised capture was accepted.';
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
set fixture.email='platform@fixture.invalid';
set fixture.session='fixture-platform-session';
create temporary table fixture_reviews as
select (entry->>'playerId')::bigint as player_id,entry->>'rankedinId' as provider,entry->>'reviewToken' as token
from jsonb_array_elements(public.admin_preview_rankedin_player_history()->'rows') entry;

do $$ declare review record; receipt jsonb;
begin
  select * into strict review from fixture_reviews where player_id=1;
  begin
    perform public.request_admin_player_history_capture(1,'R000000102',review.token);
    raise exception 'Review token worked for another provider.';
  exception when serialization_failure then null; end;
  begin
    perform public.request_admin_player_history_capture(1,'r000000101',review.token);
    raise exception 'A noncanonical provider was accepted.';
  exception when invalid_parameter_value then null; end;
  perform set_config('fixture.session','different-platform-session',true);
  begin
    perform public.request_admin_player_history_capture(1,review.provider,review.token);
    raise exception 'A review token worked for another session.';
  exception when serialization_failure then null; end;
  perform set_config('fixture.session','fixture-platform-session',true);
  for review in select * from (values (6,'R000000101'),(7,'R000000107'),(8,'R000000108'),(9,'R000000109'),
      (10,'R000000109'),(11,'R000000111'),(999,'R000000999')) as invalid(player_id,provider) loop
    begin
      perform public.request_admin_player_history_capture(review.player_id,review.provider,repeat('a',64));
      raise exception 'An ineligible player entered the queue.';
    exception when serialization_failure then null; end;
  end loop;
  select * into strict review from fixture_reviews where player_id=1;
  receipt:=public.request_admin_player_history_capture(1,review.provider,review.token);
  assert (receipt-'requestedAt')='{"playerId":"1","providerId":"R000000101","stage":"profile","status":"queued"}'::jsonb;
  assert (receipt->>'requestedAt')::timestamptz between now()-interval '1 minute' and clock_timestamp();
  assert public.request_admin_player_history_capture(1,review.provider,review.token)->>'status'='already_queued';
end $$;
reset role;

set role service_role;
do $$ declare job jsonb;
begin
  job:=public.rankedin_history_claim();
  assert job->>'key'='player:R000000101' and job->>'kind'='player';
  assert job->'args'='{"player_id":"R000000101"}'::jsonb;
end $$;
reset role;

set role authenticated;
do $$ declare review record;
begin
  select * into strict review from fixture_reviews where player_id=1;
  assert public.request_admin_player_history_capture(1,review.provider,review.token)->>'status'='running';
end $$;
reset role;

set role service_role;
do $$ declare lease uuid;
begin
  select lease_id into strict lease from private.rankedin_history_jobs where job_key='player:R000000101';
  assert public.rankedin_history_finish('player:R000000101',lease,'done',604800,'{}',null,
    '[{"kind":"player","key":"R000000101","data":{"player_ids":["R000000101"],"internal_id":"41"}}]',
    '[{"key":"player_matches:R000000101:41","kind":"player_matches","args":{"player_id":"R000000101","internal_id":"41"}}]');
end $$;
reset role;

set role authenticated;
do $$ declare review record; current_review jsonb;
begin
  select * into strict review from fixture_reviews where player_id=1;
  begin
    perform public.request_admin_player_history_capture(1,review.provider,review.token);
    raise exception 'A profile-stage review survived an internal ID change.';
  exception when serialization_failure then null; end;
  select entry into strict current_review
  from jsonb_array_elements(public.admin_preview_rankedin_player_history('1')->'rows') entry
  where entry->>'playerId'='1';
  assert current_review->>'captureStage'='matches';
  assert public.request_admin_player_history_capture(1,review.provider,current_review->>'reviewToken')->>'status'='already_queued';
end $$;
reset role;

insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,enabled) values
  ('player:R000000104','player','{"player_id":"R000000104"}',now()+interval '1 day',false),
  ('player:R000000105','player','{"player_id":"R000000999"}',now()+interval '1 day',true);
insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at,completed_at,attempts,cursor_data,issue) values
  ('player_matches:R000000103:43','player_matches','{"player_id":"R000000103","internal_id":"43"}',
    now()+interval '1 day',now()-interval '2 days',3,'{"skip":40}','rate_limited');
create temporary table existing_history_jobs as select * from private.rankedin_history_jobs;
create temporary table existing_history_records as select * from private.rankedin_history_records;

set role authenticated;
do $$ declare review record; receipt jsonb;
begin
  select * into strict review from fixture_reviews where player_id=2;
  receipt:=public.request_admin_player_history_capture(2,review.provider,review.token);
  assert receipt->>'stage'='matches' and receipt->>'status'='queued';
  assert public.get_public_player_rankedin_match_history(2,review.provider)->'total'='0'::jsonb;
  select * into strict review from fixture_reviews where player_id=3;
  assert public.request_admin_player_history_capture(3,review.provider,review.token)->>'status'='already_queued';
  for review in select * from fixture_reviews where player_id in (4,5) loop
    begin
      perform public.request_admin_player_history_capture(review.player_id,review.provider,review.token);
      raise exception 'A disabled job or wrong target could be replaced.';
    exception when serialization_failure then null; end;
  end loop;
end $$;
reset role;

set role service_role;
do $$ begin
  assert public.rankedin_history_claim() is null, 'Capture bypassed the worker-wide provider rate limit.';
end $$;
reset role;

do $$ begin
  assert not exists (select * from existing_history_jobs except select * from private.rankedin_history_jobs);
  assert (select args from private.rankedin_history_jobs where job_key='player_matches:R000000102:42')
    ='{"player_id":"R000000102","internal_id":"42"}'::jsonb;
  assert not exists (select * from existing_history_records except select * from private.rankedin_history_records);
  assert not exists (select * from private.rankedin_history_records except select * from existing_history_records);
end $$;

update private.rankedin_history_jobs set completed_at=now()-interval '1 day',next_attempt_at=now()+interval '1 day'
where job_key='player_matches:R000000102:42';
create temporary table settled_history_job as
select * from private.rankedin_history_jobs where job_key='player_matches:R000000102:42';

set role authenticated;
do $$ declare review record;
begin
  select * into strict review from fixture_reviews where player_id=2;
  assert public.request_admin_player_history_capture(2,review.provider,review.token)->>'status'='queued';
  assert public.request_admin_player_history_capture(2,review.provider,review.token)->>'status'='already_queued';
end $$;
reset role;

do $$ begin
  assert exists (
    select 1 from settled_history_job prior join private.rankedin_history_jobs current using (job_key)
    where current.next_attempt_at<=now() and (to_jsonb(current)-'next_attempt_at')=(to_jsonb(prior)-'next_attempt_at')
  );
end $$;

update private.rankedin_history_records set data=jsonb_set(data,'{publication,snapshotId}','"23456789-1234-4123-8123-123456789abc"')
where record_key='published-player-matches:R000000102:42';
update public.players set rankedin_id='R000000103' where id=6;
update public.players set approved=true where id=6;

set role authenticated;
do $$ declare review record;
begin
  for review in select * from fixture_reviews where player_id in (2,3) loop
    begin
      perform public.request_admin_player_history_capture(review.player_id,review.provider,review.token);
      raise exception 'A token survived a changed snapshot or newly shared identity.';
    exception when serialization_failure then null; end;
  end loop;
end $$;
reset role;

-- Two real connections cover live row-lock conflicts and concurrent link claims.
create extension dblink;
select dblink_connect('capture_writer',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
set role authenticated;
create temporary table current_player_review as
select entry->>'reviewToken' token
from jsonb_array_elements(public.admin_preview_rankedin_player_history()->'rows') entry
where entry->>'playerId'='2';
reset role;

select dblink_exec('capture_writer','begin');
select dblink_exec('capture_writer',$$update private.rankedin_history_jobs set attempts=attempts+1
  where job_key='player_matches:R000000102:42'$$);
set role authenticated;
do $$ begin
  begin
    perform public.request_admin_player_history_capture(2,'R000000102',(select token from current_player_review));
    raise exception 'Capture changed a job while the worker was updating it.';
  exception when serialization_failure then null; end;
end $$;
reset role;
select dblink_exec('capture_writer','rollback');

select dblink_exec('capture_writer','begin');
select dblink_exec('capture_writer',$$insert into public.players values (12,'Concurrent link',true,'player','R000000102',true)$$);
set role authenticated;
do $$ begin
  begin
    perform public.request_admin_player_history_capture(2,'R000000102',(select token from current_player_review));
    raise exception 'Capture raced a new approved profile claiming the same provider.';
  exception when serialization_failure then null; end;
end $$;
reset role;
select dblink_exec('capture_writer','commit');
set role authenticated;
do $$ begin
  begin
    perform public.request_admin_player_history_capture(2,'R000000102',(select token from current_player_review));
    raise exception 'Capture accepted a token after the provider became shared.';
  exception when serialization_failure then null; end;
end $$;
reset role;
select dblink_disconnect('capture_writer');
