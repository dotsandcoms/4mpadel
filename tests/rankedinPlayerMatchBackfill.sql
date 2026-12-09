\set ON_ERROR_STOP on
\pset pager off

do $$ begin
  if current_database() <> 'fourm_rankedin_player_match_backfill_test'
    or to_regclass('public.players') is not null or to_regnamespace('private') is not null then
    raise exception 'Use an empty disposable fourm_rankedin_player_match_backfill_test database.';
  end if;
  if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

begin;
create table public.players (id bigint primary key, rankedin_id text, approved boolean, account_type text, listed boolean);
create view public.players_public as select id from public.players where listed;
grant select on public.players, public.players_public to service_role;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql

insert into public.players values
  (1, ' r000000101 ', true, 'player', true),
  (2, 'R000000102', true, 'player', true),
  (3, 'R000000103', true, 'player', true),
  (4, 'R000000104', true, 'player', true),
  (5, 'R000000105', true, 'player', true),
  (6, 'r000000105', true, 'player', false),
  (7, 'R000000107', true, 'player', false),
  (8, 'R000000108', false, 'player', true),
  (9, 'R000000109', true, 'coach', true),
  (10, 'R000000110', true, 'player', true),
  (11, 'R000000111', true, 'player', true),
  (13, 'R000000113', true, 'player', true),
  (14, 'R000000114', true, 'player', true);

insert into private.rankedin_history_records(kind, record_key, data) values
  ('player', 'R000000102', '{"player_ids":["R000000102"],"internal_id":"42"}'),
  ('player', 'R000000103', '{"player_ids":["R000000108"],"internal_id":"43"}'),
  ('player', 'R000000104', '{"player_ids":["R000000104"],"internal_id":"44"}'),
  ('player', 'R000000110', '{"player_ids":["R000000110"],"internal_id":"9223372036854775808"}'),
  ('player', 'R000000111', '{"player_ids":["R000000111"],"internal_id":"51"}'),
  ('player', 'R000000113', '{"player_ids":["R000000113"],"internal_id":"53"}'),
  ('player', 'R000000114', '{"player_ids":["R000000114"],"internal_id":"54"}');

insert into private.rankedin_history_jobs(job_key, kind, args, next_attempt_at) values
  ('catalogue:sapa:finished', 'catalogue', '{"finished":true}', now()-interval '5 days'),
  ('participation:R000000102:42', 'participation', '{"player_id":"R000000102","internal_id":"42"}', now()-interval '4 days'),
  ('player_matches:R000000102:41', 'player_matches', '{"player_id":"R000000102","internal_id":"41"}', now()-interval '3 days'),
  ('player_matches:R000000102:42', 'player_matches', '{"player_id":"R000000102","internal_id":"42"}', now()-interval '2 days'),
  ('player_matches:R000000104:44', 'player_matches', '{"player_id":"R000000104","internal_id":"44"}', now()+interval '2 days'),
  ('player_matches:R000000111:51', 'player_matches', '{"player_id":"R000000111","internal_id":"51"}', now()-interval '1 day'),
  ('player_matches:R000000113:53', 'player_matches', '{"player_id":"R000000113","internal_id":"52"}', now()),
  ('player:R000000113', 'player', '{"player_id":"R000000113"}', now());

update private.rankedin_history_jobs set attempts=2, cursor_data='{"skip":40,"fingerprint":"fixture"}', issue='source_network'
where job_key='player_matches:R000000102:42';
update private.rankedin_history_jobs set lease_id='10000000-0000-4000-8000-000000000001', lease_until=now()+interval '8 minutes'
where job_key='player_matches:R000000111:51';
update private.rankedin_history_jobs set completed_at=now()-interval '8 days'
where job_key='player:R000000113';

\ir ../supabase/migrations/20261208064500_rankedin_player_match_backfill.sql

do $$ declare signature text;
begin
  assert (select count(*) from private.rankedin_history_jobs)=8, 'install changed the queue';
  foreach signature in array array['public.rankedin_history_seed_player_matches(text[])',
    'public.rankedin_history_claim_player_matches(text[])', 'private.rankedin_match_backfill_players(text[])'] loop
    assert has_function_privilege('service_role', signature, 'execute');
    assert not has_function_privilege('anon', signature, 'execute');
    assert not has_function_privilege('authenticated', signature, 'execute');
  end loop;
end $$;

set local role service_role;
do $$ declare bad text[]; receipt jsonb; task jsonb;
begin
  foreach bad slice 1 in array array[
    array['R000000101','R000000112'], array['R000000101','R000000105'], array['R000000101','R000000107'],
    array['R000000101','R000000108'], array['R000000101','R000000109'], array['R000000101','r000000102'],
    array['R000000101','R000000101'], array['R000000101',null]
  ] loop
    begin
      perform public.rankedin_history_seed_player_matches(bad);
      raise exception 'Invalid seed selection was accepted.';
    exception when invalid_parameter_value then null; end;
    begin
      perform public.rankedin_history_claim_player_matches(bad);
      raise exception 'Invalid claim selection was accepted.';
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform public.rankedin_history_seed_player_matches(array[]::text[]);
    raise exception 'Empty exact selection silently became a cohort run.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.rankedin_history_claim_player_matches(array_fill('R000000101'::text, array[26]));
    raise exception 'A batch larger than 25 was accepted.';
  exception when invalid_parameter_value then null; end;
  assert (select count(*) from private.rankedin_history_jobs)=8;
  assert (select count(*) from private.rankedin_history_jobs where lease_id is not null)=1;

  receipt:=public.rankedin_history_seed_player_matches(array['R000000101','R000000102']);
  assert receipt='{"eligible":2,"profilesQueued":1,"matchesQueued":0}'::jsonb, receipt::text;
  receipt:=public.rankedin_history_seed_player_matches();
  assert receipt='{"eligible":8,"profilesQueued":2,"matchesQueued":1}'::jsonb, receipt::text;
  assert public.rankedin_history_seed_player_matches() = '{"eligible":8,"profilesQueued":0,"matchesQueued":0}'::jsonb;
  assert (select count(*) from private.rankedin_history_jobs)=12;
  assert not exists(select from private.rankedin_history_jobs where job_key in ('player:R000000102', 'player:R000000104',
    'player_matches:R000000103:43', 'player:R000000105', 'player:R000000107'));

  update private.rankedin_history_jobs set issue='rate_limited', next_attempt_at=now()+interval '30 minutes'
  where job_key='catalogue:sapa:finished';
  assert public.rankedin_history_claim_player_matches() is null, 'provider cooldown must apply across workers';
  update private.rankedin_history_jobs set issue=null, next_attempt_at=now()-interval '5 days'
  where job_key='catalogue:sapa:finished';

  assert public.rankedin_history_claim_player_matches(array['R000000104','R000000111']) is null;
  task:=public.rankedin_history_claim_player_matches();
  assert task->>'key'='player_matches:R000000102:42' and task->'attempts'='2'::jsonb
    and task->'cursor'='{"skip":40,"fingerprint":"fixture"}'::jsonb, task::text;
  assert public.rankedin_history_claim_player_matches(array['R000000102']) is null, 'active lease or obsolete provider identity was claimed';
  assert public.rankedin_history_finish(task->>'key', (task->>'lease_id')::uuid, 'done', 604800);
  assert public.rankedin_history_claim_player_matches(array['R000000102']) is null, 'ordinary refresh interval was ignored';

  task:=public.rankedin_history_claim_player_matches(array['R000000113']);
  assert task->>'key'='player:R000000113', 'existing due profile should refresh current identity';
  assert public.rankedin_history_finish(task->>'key', (task->>'lease_id')::uuid, 'done', 604800, '{}', null,
    '[{"kind":"player","key":"R000000113","data":{"player_ids":["R000000113"],"internal_id":"153"}}]',
    '[{"kind":"player_matches","key":"player_matches:R000000113:153","args":{"player_id":"R000000113","internal_id":"153"}}]');
  task:=public.rankedin_history_claim_player_matches(array['R000000113']);
  assert task->>'key'='player_matches:R000000113:153', task::text;

  task:=public.rankedin_history_claim_player_matches(array['R000000101']);
  assert task->>'key'='player:R000000101' and task->>'kind'='player' and task->'args'='{"player_id":"R000000101"}'::jsonb;
  assert public.rankedin_history_claim_player_matches(array['R000000101']) is null;
  assert (select lease_id = '10000000-0000-4000-8000-000000000001'::uuid
    from private.rankedin_history_jobs where job_key = 'player_matches:R000000111:51'), 'active lease changed';
  assert not exists(select from private.rankedin_history_jobs where kind in ('catalogue','participation') and lease_id is not null);
end $$;

reset role;
rollback;
