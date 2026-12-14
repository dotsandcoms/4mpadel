\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database() <> 'fourm_admin_player_rankedin_history_coverage_test'
    or exists (select 1 from pg_tables where schemaname in ('public', 'private', 'auth')) then
    raise exception 'Use an empty disposable admin player history coverage database';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema auth;
create schema private;
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('coverage_test.email', true), '')
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('coverage_test.uid', true), '')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select jsonb_build_object('session_id', nullif(current_setting('coverage_test.session_id', true), ''))
$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.uid() is not null and auth.jwt()->>'session_id' is not null
    and current_setting('coverage_test.active', true) = 'true'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email = 'admin@example.invalid'
$$;
create table public.players (id bigint primary key, name text, approved boolean, account_type text, rankedin_id text, listed boolean);
create view public.players_public as select id from public.players where approved and listed;
create table public.player_matches (rankedin_id text primary key, past_matches jsonb, past_matches_updated_at timestamptz,
  upcoming_matches_updated_at timestamptz, updated_at timestamptz);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261208140101_verified_player_match_archive_readback.sql
\ir ../supabase/migrations/20261204053311_admin_player_rankedin_history_coverage.sql

insert into public.players values
  (9007199254740993, 'Alpha Verified', true, 'player', ' r000000001 ', true),
  (2, 'Beta Zero', true, 'player', 'R000000002', true),
  (3, 'Shared Public', true, 'player', 'R000000003', true),
  (4, 'Hidden Duplicate', true, 'player', ' r000000003 ', false),
  (5, 'Missing Link', true, 'player', '   ', true),
  (6, 'Invalid Link', true, 'player', 'private-invalid-link@example.invalid', true),
  (7, 'Private Match Edition', true, 'player', 'R000000007', true),
  (8, 'Stale Edition', true, 'player', 'R000000008', true),
  (9, 'Unverified Profile', true, 'player', 'R000000009', true),
  (10, 'Unapproved Duplicate', false, 'player', 'R000000001', true),
  (11, 'Coach Duplicate', true, 'coach', 'R000000002', true),
  (12, 'Blocked Job', true, 'player', 'R000000012', true);

insert into public.player_matches values
  ('R000000001', '[{"Info":{"EventName":"private-legacy-positive"}}]', now() - interval '1 hour', now(), now()),
  ('R000000002', '[{"Info":{"EventName":"private-legacy-verified-zero"}}]', now(), now(), now()),
  ('R000000003', '[{"Info":{"EventName":"private-legacy-shared"}}]', now(), now(), now()),
  ('private-invalid-link@example.invalid', '[{"Info":{"EventName":"private-legacy-invalid"}}]', now(), now(), now()),
  ('R000000007', '[{"Info":{"EventName":"private-legacy-stale"}}]', now() - interval '8 days', now(), now()),
  ('R000000008', '[{"Info":{"EventName":"private-legacy-fresh-a"}}, {"Info":{"EventName":"private-legacy-fresh-b"}}]',
    now() - interval '2 days', now(), now()),
  ('R000000009', '[{"Info":{"EventName":"private-legacy-mixed"}}, {"Info":{"EventName":"  eVeNTNamE  "}}]', now(), now(), now()),
  (' r000000009 ', '[{"Info":{"EventName":"private-legacy-wrong-key"}}]', now(), now(), now()),
  ('R000000012', '[{"Info":{"EventName":"private-legacy-unstamped"}}]', null, now(), now());

create function pg_temp.history_publication(p_provider text, p_internal text, p_played boolean) returns jsonb
language sql immutable as $$
  select jsonb_build_object('publication', jsonb_build_object(
    'version', 1, 'snapshotId', '01234567-0123-4123-8123-0123456789ab', 'providerId', p_provider,
    'internalId', p_internal, 'coverage', 'complete-provider-feed', 'total', p_played::integer,
    'career', jsonb_build_object('played', p_played::integer, 'wins', p_played::integer, 'losses', 0),
    'matches', case when p_played then jsonb_build_array(jsonb_build_object('MatchId', '123', 'Info', jsonb_build_object(
      'EventName', 'private-archive-match', 'Date', '08/06/2025 09:00', 'Challenger',
      jsonb_build_object('Name', 'Owner', 'RankedinId', p_provider), 'Challenged', jsonb_build_object('Name', 'Opponent')
    ))) else '[]'::jsonb end
  ))
$$;
insert into private.rankedin_history_records(kind, record_key, data, last_seen_at) values
  ('player', 'R000000001', '{"player_ids":["R000000001"],"internal_id":"101"}', now()),
  ('player', 'R000000002', '{"player_ids":["R000000002"],"internal_id":"102"}', now()),
  ('player', 'R000000003', '{"player_ids":["R000000003"],"internal_id":"103"}', now()),
  ('player', 'R000000007', '{"player_ids":["R000000007"],"internal_id":"107"}', now()),
  ('player', 'R000000009', '{"player_ids":["R000000003"],"internal_id":"109"}', now()),
  ('player', 'R000000008', '{"player_ids":["R000000008"],"internal_id":"108"}', now()),
  ('player', 'R000000012', '{"player_ids":["R000000012"],"internal_id":"112"}', now()),
  ('player', 'published-player-matches:R000000001:101', pg_temp.history_publication('R000000001', '101', true), now() - interval '2 days'),
  ('player', 'published-player-matches:R000000002:102', pg_temp.history_publication('R000000002', '102', false), now()),
  ('player', 'published-player-matches:R000000003:103', pg_temp.history_publication('R000000003', '103', true), now()),
  ('player', 'published-player-matches:R000000007:107',
    jsonb_set(pg_temp.history_publication('R000000007', '107', true), '{publication,matches,0,ShowResult}', 'false'), now()),
  ('player', 'published-player-matches:R000000008:208', pg_temp.history_publication('R000000008', '208', true), now()),
  ('match', 'player-match:456', '{"player_ids":["R000000008"],"event_name":"private-raw-match"}', now());
insert into private.rankedin_history_jobs(job_key, kind, args, cursor_data, completed_at, next_attempt_at, attempts, issue) values
  ('player_matches:R000000001:101', 'player_matches', '{"player_id":"R000000001","internal_id":"101"}',
    '{"providerResponse":"private-worker-payload"}', now() - interval '1 day', now() + interval '1 day', 0, 'player_match_total_missing'),
  ('player_matches:R000000007:107', 'player_matches', '{"player_id":"R000000007","internal_id":"107"}',
    '{}', now() - interval '1 day', now() + interval '1 day', 0, null),
  ('player_matches:R000000008:208', 'player_matches', '{"player_id":"R000000008","internal_id":"208"}',
    '{}', now(), now() + interval '1 day', 0, 'source_http_500'),
  ('player:R000000009', 'player', '{"player_id":"R000000009"}',
    '{}', null, now() + interval '15 minutes', 1, 'private-worker-error'),
  ('player_matches:R000000012:112', 'player_matches', '{"player_id":"R000000012","internal_id":"wrong"}',
    '{}', now(), now() + interval '1 day', 0, 'private-wrong-owner');

create function pg_temp.coverage_row(p_report jsonb, p_id text) returns jsonb language sql immutable as $$
  select row from jsonb_array_elements(p_report->'rows') row where row->>'playerId' = p_id
$$;

do $$begin
  if has_function_privilege('anon', 'public.admin_preview_rankedin_player_history(text,text,integer,integer)', 'EXECUTE')
    or has_function_privilege('service_role', 'public.admin_preview_rankedin_player_history(text,text,integer,integer)', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.admin_rankedin_player_history_capture(bigint,text)', 'EXECUTE')
    or (select bool_or(has_function_privilege(rolname,'private.admin_rankedin_player_history_legacy(text)','EXECUTE'))
      from pg_roles where rolname in ('anon','authenticated','service_role'))
    or has_table_privilege('authenticated', 'public.player_matches', 'SELECT')
    or has_table_privilege('authenticated', 'private.rankedin_history_jobs', 'SELECT') then
    raise exception 'The admin report or worker state has an unintended execute or select grant';
  end if;
end $$;

set local role authenticated;
set local coverage_test.email = 'non-admin@example.invalid';
set local coverage_test.uid = '00000000-0000-0000-0000-000000000001';
set local coverage_test.session_id = '00000000-0000-0000-0000-000000000002';
set local coverage_test.active = 'true';
do $$begin
  perform public.admin_preview_rankedin_player_history();
  raise exception 'Non-admin access succeeded';
exception when insufficient_privilege then null;
end $$;
set local coverage_test.email = 'admin@example.invalid';
set local coverage_test.active = 'false';
do $$begin
  perform public.admin_preview_rankedin_player_history();
  raise exception 'Inactive admin access succeeded';
exception when insufficient_privilege then null;
end $$;

set local coverage_test.active = 'true';
do $$declare
  report jsonb := public.admin_preview_rankedin_player_history();
  verified jsonb := pg_temp.coverage_row(report, '9007199254740993');
  zero_matches jsonb := pg_temp.coverage_row(report, '2');
  hidden_duplicate jsonb := pg_temp.coverage_row(report, '3');
  stale jsonb := pg_temp.coverage_row(report, '8');
  unverified jsonb := pg_temp.coverage_row(report, '9');
  blocked jsonb := pg_temp.coverage_row(report, '12');
  public_receipt jsonb := public.get_public_player_rankedin_match_history(9007199254740993, 'R000000001');
  search_page jsonb;
  skipped_page jsonb;
begin
  if report->'summary' is distinct from '{"total":9,"verified":2,"missingLink":1,"invalidLink":1,"sharedLink":1,"unavailable":4}'::jsonb
    or report->'total' is distinct from '9'::jsonb or pg_temp.coverage_row(report, '4') is not null
    or report::text ~ 'private-(archive|raw|worker|invalid|wrong|legacy)' or report::text like '%internalId%' then
    raise exception 'Report population, totals or privacy is wrong';
  end if;
  if verified->>'status' is distinct from 'verified' or verified->>'rankedinId' is distinct from 'R000000001'
    or verified->'verifiedMatches' is distinct from public_receipt->'total'
    or verified->>'verifiedAt' is distinct from public_receipt->>'updatedAt'
    or verified->>'captureStatus' is distinct from 'gap'
    or verified->>'captureIssue' is distinct from 'player_match_total_missing'
    or verified->>'captureAt' = verified->>'verifiedAt'
    or length(verified->>'reviewToken') is distinct from 64
    or zero_matches->>'status' is distinct from 'verified' or zero_matches->'verifiedMatches' is distinct from '0'::jsonb then
    raise exception 'A verified public edition, verified zero or newer capture gap was misclassified';
  end if;
  if hidden_duplicate->>'status' is distinct from 'shared_link' or hidden_duplicate->>'reviewToken' is not null
    or public.get_public_player_rankedin_match_history(3, 'R000000003') is not null
    or pg_temp.coverage_row(report, '5')->>'status' is distinct from 'missing_link'
    or pg_temp.coverage_row(report, '6')->>'status' is distinct from 'invalid_link'
    or pg_temp.coverage_row(report, '6')->>'rankedinId' is not null then
    raise exception 'Missing, invalid or hidden shared links were misclassified';
  end if;
  if pg_temp.coverage_row(report, '7')->>'unavailableReason' is distinct from 'archive_unverified'
    or pg_temp.coverage_row(report, '7')->>'captureStatus' is distinct from 'complete'
    or stale->>'unavailableReason' is distinct from 'archive_missing' or stale->>'captureStatus' is distinct from 'idle'
    or unverified->>'unavailableReason' is distinct from 'profile_unverified' or unverified->>'captureStage' is distinct from 'profile'
    or unverified->>'captureStatus' is distinct from 'retry' or unverified->>'captureIssue' is distinct from 'capture_issue'
    or blocked->>'captureStatus' is distinct from 'blocked' or blocked->>'captureIssue' is not null then
    raise exception 'Unavailable archives, obsolete editions or exact job state were misclassified';
  end if;
  if report->'evidence' is distinct from jsonb_build_object('verifiedWithMatches',1,'verifiedZero',1,'legacyOnly',3,
      'legacyFreshWithin7Days',1,'lastLegacyPastRefresh',now() - interval '2 days')
    or verified->'legacyMatches' is distinct from '1'::jsonb
    or verified->'legacyPastUpdatedAt' is distinct from to_jsonb(now() - interval '1 hour')
    or zero_matches->'legacyMatches' is distinct from '1'::jsonb
    or zero_matches->'legacyPastUpdatedAt' is distinct from to_jsonb(now())
    or hidden_duplicate->'legacyMatches' is distinct from 'null'::jsonb
    or pg_temp.coverage_row(report, '6')->'legacyMatches' is distinct from 'null'::jsonb
    or pg_temp.coverage_row(report, '7')->'legacyPastUpdatedAt' is distinct from to_jsonb(now() - interval '8 days')
    or stale->'legacyMatches' is distinct from '2'::jsonb or stale->'legacyPastUpdatedAt' is distinct from to_jsonb(now() - interval '2 days')
    or unverified->'legacyMatches' is distinct from 'null'::jsonb or unverified->'legacyPastUpdatedAt' is distinct from 'null'::jsonb
    or blocked->'legacyMatches' is distinct from '1'::jsonb or blocked->'legacyPastUpdatedAt' is distinct from 'null'::jsonb then
    raise exception 'Verified zero, legacy-only, stale, or mixed cache evidence was misclassified';
  end if;
  search_page := public.admin_preview_rankedin_player_history(null, 'verified', 2, 1);
  skipped_page := public.admin_preview_rankedin_player_history(null, null, 2147483647, 100);
  if search_page->'total' is distinct from '2'::jsonb or search_page->'summary' is distinct from report->'summary'
    or search_page->'evidence' is distinct from report->'evidence' or skipped_page->'evidence' is distinct from report->'evidence'
    or search_page#>>'{rows,0,playerId}' is distinct from '2'
    or public.admin_preview_rankedin_player_history(' R000000001 ')->'total' is distinct from '1'::jsonb
    or public.admin_preview_rankedin_player_history(' R000000008 ', 'verified')->'evidence' is distinct from
      jsonb_build_object('verifiedWithMatches',0,'verifiedZero',0,'legacyOnly',1,
        'legacyFreshWithin7Days',1,'lastLegacyPastRefresh',now() - interval '2 days')
    or public.admin_preview_rankedin_player_history('hidden')->'total' is distinct from '0'::jsonb
    or skipped_page->'rows' is distinct from '[]'::jsonb then
    raise exception 'Search, status filter, pagination or the large-page guard is wrong';
  end if;
  perform set_config('coverage_test.original_review_token', verified->>'reviewToken', true);
  perform set_config('coverage_test.session_id', '00000000-0000-0000-0000-000000000010', true);
  if pg_temp.coverage_row(public.admin_preview_rankedin_player_history(), '9007199254740993')->>'reviewToken' = verified->>'reviewToken' then
    raise exception 'A review token was accepted for a different session';
  end if;
  perform set_config('coverage_test.session_id', '00000000-0000-0000-0000-000000000002', true);
end $$;

do $$begin
  perform public.admin_preview_rankedin_player_history(null, 'wrong', 1, 25);
  raise exception 'Invalid filter was accepted';
exception when invalid_parameter_value then null;
end $$;
reset role;

savepoint optional_cache;
alter table public.player_matches rename to unused_cache;
set local role authenticated;
do $$declare report jsonb := public.admin_preview_rankedin_player_history(); begin
  if report->'evidence' is distinct from '{"verifiedWithMatches":1,"verifiedZero":1,"legacyOnly":0,
    "legacyFreshWithin7Days":0,"lastLegacyPastRefresh":null}'::jsonb
    or pg_temp.coverage_row(report, '8')->'legacyMatches' is distinct from 'null'::jsonb then
    raise exception 'The existing report must work without the optional cache table';
  end if;
end $$;
rollback to optional_cache;

savepoint malformed_cache;
update public.player_matches set past_matches='[]' where rankedin_id='R000000007';
update public.player_matches set past_matches='{"Info":{"EventName":"private-legacy-non-array"}}' where rankedin_id='R000000008';
update public.player_matches set past_matches='[{"Info":{"EventName":"\t \n"}}]' where rankedin_id='R000000009';
update public.player_matches set past_matches_updated_at=now() + interval '1 minute' where rankedin_id='R000000012';
set local role authenticated;
do $$declare report jsonb := public.admin_preview_rankedin_player_history(); begin
  if report->'evidence' is distinct from '{"verifiedWithMatches":1,"verifiedZero":1,"legacyOnly":1,
    "legacyFreshWithin7Days":0,"lastLegacyPastRefresh":null}'::jsonb
    or pg_temp.coverage_row(report, '7')->'legacyMatches' is distinct from 'null'::jsonb
    or pg_temp.coverage_row(report, '8')->'legacyMatches' is distinct from 'null'::jsonb
    or pg_temp.coverage_row(report, '9')->'legacyMatches' is distinct from 'null'::jsonb
    or pg_temp.coverage_row(report, '12')->'legacyMatches' is distinct from '1'::jsonb
    or pg_temp.coverage_row(report, '12')->'legacyPastUpdatedAt' is distinct from 'null'::jsonb then
    raise exception 'Invalid cache shapes or a future refresh produced past-match evidence';
  end if;
end $$;
rollback to malformed_cache;

update private.rankedin_history_jobs
set lease_id = gen_random_uuid(), lease_until = now() + interval '5 minutes'
where job_key = 'player_matches:R000000001:101';
set local role authenticated;
do $$declare row jsonb := pg_temp.coverage_row(public.admin_preview_rankedin_player_history(), '9007199254740993'); begin
  if row->>'captureStatus' is distinct from 'running'
    or row->>'reviewToken' is distinct from current_setting('coverage_test.original_review_token') then
    raise exception 'The active lease was missed or invalidated the identity review token';
  end if;
end $$;
reset role;
update private.rankedin_history_records
set data = jsonb_set(data, '{publication,snapshotId}', '"fedcba98-0123-4123-8123-0123456789ab"'),
  last_seen_at = now()
where record_key = 'published-player-matches:R000000001:101';
set local role authenticated;
do $$declare row jsonb := pg_temp.coverage_row(public.admin_preview_rankedin_player_history(), '9007199254740993'); begin
  if row->>'reviewToken' = current_setting('coverage_test.original_review_token') then
    raise exception 'A replaced publication did not invalidate the review token';
  end if;
end $$;
rollback;
