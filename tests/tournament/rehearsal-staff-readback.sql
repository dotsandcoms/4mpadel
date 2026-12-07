\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_staff_readback_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth', 'private'))
    or exists (select from pg_class where relnamespace = 'public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_staff_readback_test database';
  end if;
end $$;

begin;
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
end $$;

create schema auth;
create schema private;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema private to authenticated, service_role;

create function auth.jwt() returns jsonb language sql stable
as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
create function auth.uid() returns uuid language sql stable
as $$ select nullif(auth.jwt()->>'sub', '')::uuid $$;
create function auth.email() returns text language sql stable
as $$ select auth.jwt()->>'email' $$;
create function public.is_super_admin(address text) returns boolean language sql stable
as $$ select lower(address) = 'platform@example.test' $$;
create function public.is_super_admin() returns boolean language sql stable
as $$ select public.is_super_admin(auth.email()) $$;
create function public.is_4m_admin() returns boolean language sql stable
as $$ select public.is_super_admin() $$;
create function public.is_org_admin(uuid) returns boolean language sql stable
as $$ select false $$;

create table auth.users (id uuid primary key, email varchar(255), raw_user_meta_data jsonb default '{}',
  deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean not null default false);
create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users(id), not_after timestamptz);
create table public.admin_sidebar_permissions (email text not null, role text, allowed_tabs text[]);
create table public.organisations (id uuid primary key, status text);
create table public.organisation_members (organisation_id uuid references public.organisations(id), user_email text, role text);
create table public.calendar (id bigint primary key, event_name text not null, start_date date not null, end_date date,
  venue text, slug text, is_manual boolean, is_visible boolean, event_status text, organisation_id uuid, organization_id uuid,
  organiser_interim_payments jsonb);
create table public.players (id bigint primary key, name text, email text, paid_registration boolean, license_type text, points numeric);
create table public.payments (id uuid primary key, created_at timestamptz not null);
create table public.temporary_licenses (id uuid primary key default gen_random_uuid(), player_id bigint, event_id bigint);
create table public.tournament_divisions (id uuid primary key, event_id bigint not null references public.calendar(id),
  name text, sort_order integer, is_active boolean, cancelled_at timestamptz, entry_fee numeric);
create table public.event_registrations (id uuid primary key, event_id bigint not null references public.calendar(id),
  division_id uuid references public.tournament_divisions(id), division text, full_name text, email text, partner_name text,
  partner_email text, payment_status text, status text, pay_token text);
create table public.event_play_days (id uuid primary key default gen_random_uuid(), event_id bigint references public.calendar(id),
  play_date date, start_time time, end_time time, courts_count integer, match_duration_minutes integer,
  minimum_break_minutes integer, is_active boolean, is_removed boolean not null default false, unique (event_id, play_date));
create table public.draw_player_reviews (division_id uuid primary key references public.tournament_divisions(id), event_id bigint, state jsonb);

\ir ../../supabase/migrations/20260819_native_draw_data_model.sql
alter table public.draw_matches add column court_name text, add column americano_fixture_key text, add column result_summary smallint[];

-- Supabase projects can inherit broad defaults. Only the exact staff readers should be callable.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema private grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public, private grant execute on functions to anon, authenticated, service_role;

set local fourm.rehearsal_target = 'isolated-staging';
\ir ../../scripts/tournament-rehearsal/01-account-and-tournament-foundation.sql
\ir ../../scripts/tournament-rehearsal/02-event-year-licensing.sql

create function pg_temp.actor_id(number integer) returns uuid language sql immutable
as $$ select ('10000000-0000-4000-8000-' || lpad(number::text, 12, '0'))::uuid $$;
create function pg_temp.session_id(number integer) returns uuid language sql immutable
as $$ select ('20000000-0000-4000-8000-' || lpad(number::text, 12, '0'))::uuid $$;
create function pg_temp.claims(actor integer, email text, session integer) returns text language sql
as $$ select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.actor_id(actor),
  'email', email, 'session_id', pg_temp.session_id(session))::text, true) $$;
create function pg_temp.expect_state(actual text, expected text, description text) returns void language plpgsql
as $$ begin assert actual = expected, description || ' returned ' || actual; end $$;

-- Verify a clean installation against empty account, tournament and licence foundations first.
savepoint empty_install;
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
set local role authenticated;
do $$ begin
  assert public.tm_list_events() = '[]'::jsonb, 'An empty workspace must list no events';
  begin
    perform public.tm_snapshot(10101);
    raise exception 'An unauthorised empty workspace returned a snapshot';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback to empty_install;

insert into auth.users (id, email) values
  (pg_temp.actor_id(1), 'organiser@example.test'), (pg_temp.actor_id(2), 'scorer@example.test'),
  (pg_temp.actor_id(3), 'player@example.test'), (pg_temp.actor_id(4), 'finance@example.test'),
  (pg_temp.actor_id(5), 'scheduler@example.test'), (pg_temp.actor_id(6), 'platform@example.test'),
  (pg_temp.actor_id(7), 'club-owner@example.test'), (pg_temp.actor_id(8), 'foreign-scorer@example.test');
insert into auth.sessions values
  (pg_temp.session_id(1), pg_temp.actor_id(1), null), (pg_temp.session_id(2), pg_temp.actor_id(2), null),
  (pg_temp.session_id(3), pg_temp.actor_id(3), null), (pg_temp.session_id(4), pg_temp.actor_id(4), null),
  (pg_temp.session_id(5), pg_temp.actor_id(5), null), (pg_temp.session_id(6), pg_temp.actor_id(6), null),
  (pg_temp.session_id(7), pg_temp.actor_id(1), now() - interval '1 minute'),
  (pg_temp.session_id(8), pg_temp.actor_id(6), now() - interval '1 minute'),
  (pg_temp.session_id(9), pg_temp.actor_id(7), null), (pg_temp.session_id(10), pg_temp.actor_id(8), null);
insert into public.organisations values ('a0000000-0000-4000-8000-000000000001', 'approved');
insert into public.organisation_members values ('a0000000-0000-4000-8000-000000000001', 'club-owner@example.test', 'owner');
insert into public.admin_sidebar_permissions values ('club-owner@example.test', 'admin', array['calendar']);

insert into public.calendar (id, event_name, start_date, end_date, venue, slug, is_manual, is_visible,
  event_status, organisation_id, organiser_interim_payments) values
  (10101, 'Synthetic Staff Open', '2027-01-04', '2027-01-05', 'Fictional Courts', 'synthetic-staff-open', true, true,
    'published', 'a0000000-0000-4000-8000-000000000001', '[{"reference":"fixture-private-billing"}]'),
  (10102, 'Foreign synthetic tournament', '2027-01-06', '2027-01-06', null, 'foreign-synthetic', true, false, 'draft', null, null),
  (10103, 'Provider-managed synthetic event', '2027-01-07', '2027-01-07', null, 'provider-synthetic', false, true, 'published', null, null);
insert into public.tournament_access (event_id, user_id, capabilities) values
  (10101, pg_temp.actor_id(1), array['settings','players','seeds','draws','schedule','results']),
  (10101, pg_temp.actor_id(2), array['results']), (10101, pg_temp.actor_id(4), array['finance']),
  (10101, pg_temp.actor_id(5), array['schedule']), (10103, pg_temp.actor_id(1), array['results']),
  (10102, pg_temp.actor_id(8), array['results']);

insert into public.tournament_divisions values
  ('30000000-0000-4000-8000-000000000001', 10101, 'Synthetic open division', 0, true, null, 450),
  ('30000000-0000-4000-8000-000000000002', 10101, 'Synthetic draft division', 1, true, null, 300),
  ('30000000-0000-4000-8000-000000000003', 10102, 'Foreign synthetic division', 0, true, null, 300);
insert into public.players values (12301, 'Fictional player', 'registered-player@example.test', true, 'none', 42);
insert into public.event_registrations values
  ('40000000-0000-4000-8000-000000000001', 10101, '30000000-0000-4000-8000-000000000001', 'Open', 'Fictional player',
    'registered-player@example.test', 'Fictional partner', 'partner@example.test', 'paid', 'registered', 'fixture-private-payment');
insert into public.temporary_licenses (player_id, event_id) values (12301, 10101);

insert into public.draws (id, event_id, division_id, format, status, scoring_rules, created_by) values
  ('50000000-0000-4000-8000-000000000001', 10101, '30000000-0000-4000-8000-000000000001', 'group_knockout', 'published',
    '{"sets_to_win":2,"match_tiebreak":true,"private_notes":"fixture-private-rule"}', 'draw-operator@example.test'),
  ('50000000-0000-4000-8000-000000000002', 10101, '30000000-0000-4000-8000-000000000002', 'group_knockout', 'draft',
    '{"sets_to_win":2}', 'draw-operator@example.test'),
  ('50000000-0000-4000-8000-000000000003', 10102, '30000000-0000-4000-8000-000000000003', 'group_only', 'published',
    '{"sets_to_win":2}', 'foreign-operator@example.test');
insert into public.draw_groups (id, draw_id, name) values
  ('80000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'Published group'),
  ('80000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000002', 'Draft group'),
  ('80000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000003', 'Foreign group');
insert into public.draw_entries (id, draw_id, source_registration_id, player_one_id, team_name, player_one_name, group_id, snapshot) values
  ('60000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
    12301, 'Public team', 'Fictional player', '80000000-0000-4000-8000-000000000001', '{"email":"fixture-private-entry@example.test"}'),
  ('60000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000002', null, null, 'Draft team', 'Draft player',
    '80000000-0000-4000-8000-000000000002', '{}'),
  ('60000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000003', null, null, 'Foreign team', 'Foreign player',
    '80000000-0000-4000-8000-000000000003', '{}');
insert into public.draw_matches (id, draw_id, stage, round_code, round_label, court_name, scheduled_start, scheduled_end, status) values
  ('70000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'knockout', 'F', 'Final',
    'Public Court 1', '2027-01-04 10:00+02', '2027-01-04 11:00+02', 'completed'),
  ('70000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000002', 'knockout', 'F', 'Final',
    'fixture-private-draft-court', '2027-01-04 12:00+02', '2027-01-04 13:00+02', 'scheduled'),
  ('70000000-0000-4000-8000-000000000003', '50000000-0000-4000-8000-000000000003', 'group', 'G', 'Group',
    'Foreign Court', '2027-01-06 08:00+02', '2027-01-06 09:00+02', 'completed');
insert into public.draw_match_sets (match_id, set_number, entry_one_games, entry_two_games) values
  ('70000000-0000-4000-8000-000000000001', 1, 6, 4), ('70000000-0000-4000-8000-000000000001', 2, 7, 5),
  ('70000000-0000-4000-8000-000000000002', 1, 6, 1), ('70000000-0000-4000-8000-000000000003', 1, 1, 6);
insert into public.draw_standings (draw_id, group_id, entry_id, position) values
  ('50000000-0000-4000-8000-000000000001', '80000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', 1),
  ('50000000-0000-4000-8000-000000000002', '80000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000002', 1),
  ('50000000-0000-4000-8000-000000000003', '80000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000003', 1);
insert into public.event_play_days (event_id, play_date, start_time, end_time, courts_count, match_duration_minutes, minimum_break_minutes, is_active, is_removed) values
  (10101, '2027-01-04', '08:00', '17:00', 4, 60, 15, true, false),
  (10101, '2027-01-05', '08:00', '17:00', 9, 60, 15, false, true);
insert into public.tournament_workspace (event_id, revision, settings) values (10101, 2, '{"duration":60,"rest":15}');
insert into public.tournament_confirmations (event_id, division_id) values (10101, '30000000-0000-4000-8000-000000000001');
insert into public.tournament_schedules (event_id, source_fingerprint, settings, assignments, fixtures) values
  (10101, 'prior-schedule-fingerprint', '{}', '{"70000000-0000-4000-8000-000000000002":{"court":"fixture-private-draft-court"}}',
    '[{"id":"70000000-0000-4000-8000-000000000002","draw_id":"50000000-0000-4000-8000-000000000002"}]');
insert into public.tournament_audit (event_id, action, details, actor) values
  (10101, 'access.granted', '{"email":"hidden-in-access-audit@example.test"}', pg_temp.actor_id(1));

-- Compare all seeded relation rows from before the package with the rows after every read and guard check.
create function pg_temp.staff_data() returns jsonb language plpgsql stable as $$
declare relation_name text; rows jsonb; result jsonb := '{}';
begin
  foreach relation_name in array array['auth.users','auth.sessions','public.organisation_members','public.calendar',
    'public.tournament_access','public.tournament_divisions','public.players','public.event_registrations',
    'public.temporary_licenses','public.draws','public.draw_groups','public.draw_entries','public.draw_matches','public.draw_match_sets','public.draw_standings',
    'public.event_play_days','public.tournament_workspace','public.tournament_confirmations','public.tournament_schedules',
    'public.tournament_audit'] loop
    execute format('select coalesce(jsonb_agg(payload order by payload), ''[]'') from
      (select to_jsonb(t) - array[''actual_start'',''actual_finish''] as payload from %s t) rows', relation_name) into rows;
    result := result || jsonb_build_object(relation_name, rows);
  end loop;
  return result;
end $$;
create temporary table staff_before as select pg_temp.staff_data() as data;

savepoint no_attestation;
set local fourm.rehearsal_target = '';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to no_attestation;
select pg_temp.expect_state(:'expected_failure', '55000', 'Missing isolation attestation');

savepoint overlap;
alter table public.draw_matches add column actual_finish timestamptz;
update public.draw_matches set actual_finish = '2027-01-04 11:01+02' where id = '70000000-0000-4000-8000-000000000001';
savepoint attempt_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
-- Recover from the test statement without rolling back the pre-existing column until after verifying it.
rollback to attempt_overlap;
select pg_temp.expect_state(:'expected_failure', '55000', 'Installed timing column overlap');
do $$ begin
  assert (select actual_finish from public.draw_matches where id = '70000000-0000-4000-8000-000000000001')
    = '2027-01-04 11:01+02'::timestamptz, 'Existing booked match data changed';
  assert not exists (select from pg_attribute where attrelid = 'public.draw_matches'::regclass
    and attname = 'actual_start' and not attisdropped), 'Overlap left a partial timing contract';
  assert to_regprocedure('public.tm_snapshot(bigint)') is null and to_regclass('private.host_rotation_draft_schedules') is null;
  assert (select data from staff_before) = pg_temp.staff_data(), 'Overlap changed existing rows';
end $$;
rollback to overlap;

savepoint legacy_rpc;
create function public.tm_record_reviewed_result(bigint, uuid, uuid, timestamptz, timestamptz, jsonb)
returns jsonb language sql volatile as $$ select '{"disposable_legacy_rpc":true}'::jsonb $$;
savepoint attempt_legacy_rpc;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to attempt_legacy_rpc;
select pg_temp.expect_state(:'expected_failure', '55000', 'Legacy write RPC overlap');
do $$ begin
  assert to_regprocedure('public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)') is not null;
  assert to_regprocedure('public.tm_list_events()') is null and to_regprocedure('public.tm_snapshot(bigint)') is null;
end $$;
rollback to legacy_rpc;

\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql

-- The only client-accessible Tournament Manager routines are the two stable readers.
do $$
declare routine record; role_name text;
begin
  assert (select count(*) from pg_attribute where attrelid = 'public.draw_matches'::regclass
    and attname in ('actual_start', 'actual_finish') and not attisdropped and not attnotnull
    and atttypid = 'timestamptz'::regtype) = 2;
  assert not exists (select from public.draw_matches where actual_start is not null or actual_finish is not null);
  assert (select relrowsecurity from pg_class where oid = 'private.host_rotation_draft_schedules'::regclass);
  assert not exists (select from private.host_rotation_draft_schedules);
  assert (select count(*) from pg_proc where oid in ('public.tm_list_events()'::regprocedure,
    'public.tm_snapshot(bigint)'::regprocedure)
    and prosecdef and provolatile = 's' and proconfig = array['search_path=""']) = 2;
  for routine in select oid, oid::regprocedure::text signature, provolatile from pg_proc
    where pronamespace in ('public'::regnamespace, 'private'::regnamespace) and left(proname, 3) = 'tm_'
  loop
    assert routine.provolatile = 's', 'Write routine installed: ' || routine.signature;
    assert has_function_privilege('authenticated', routine.oid, 'execute') is not distinct from
      (routine.oid in ('public.tm_list_events()'::regprocedure, 'public.tm_snapshot(bigint)'::regprocedure)), routine.signature;
    assert not has_function_privilege('anon', routine.oid, 'execute'), routine.signature;
    assert not has_function_privilege('service_role', routine.oid, 'execute'), routine.signature;
  end loop;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(role_name, 'private.host_rotation_draft_schedules',
      'select, insert, update, delete, truncate, references, trigger'), role_name || ' can read or change draft court plans';
  end loop;
end $$;

create function pg_temp.expect_events(expected bigint[], description text) returns void language plpgsql as $$
begin
  assert (select coalesce(array_agg((event->>'id')::bigint order by (event->>'id')::bigint), '{}'::bigint[])
    from jsonb_array_elements(public.tm_list_events()) event) = expected, description;
end $$;
create function pg_temp.expect_denied(event_id bigint, description text) returns void language plpgsql as $$
begin
  perform public.tm_snapshot(event_id);
  raise exception 'Snapshot was returned for %', description;
exception when insufficient_privilege then null;
end $$;

set local role anon;
do $$ begin
  begin
    perform public.tm_list_events();
    raise exception 'The anonymous role could call the staff event list';
  exception when insufficient_privilege then null; end;
end $$;
select pg_temp.expect_denied(10101, 'anonymous role');
reset role;

set local role authenticated;
select pg_temp.claims(1, 'organiser@example.test', 1) as test_claims \gset
select pg_temp.expect_events(array[10101]::bigint[], 'Organiser sees only the exact native event');
select pg_temp.expect_denied(10102, 'foreign native event for organiser');
select pg_temp.expect_denied(10103, 'provider-managed event with a synthetic access row');
do $$
declare snapshot jsonb := public.tm_snapshot(10101);
begin
  assert snapshot->'capabilities' = '["settings","players","seeds","draws","schedule","results"]'::jsonb;
  assert snapshot#>>'{event,event_name}' = 'Synthetic Staff Open';
  assert jsonb_array_length(snapshot->'draws') = 2 and jsonb_array_length(snapshot->'matches') = 2;
  assert jsonb_array_length(snapshot->'sets') = 3 and jsonb_array_length(snapshot->'standings') = 2;
  assert snapshot#>>'{sets,2,match_id}' = '70000000-0000-4000-8000-000000000002';
  assert snapshot#>>'{standings,1,draw_id}' = '50000000-0000-4000-8000-000000000002';
  assert snapshot#>>'{registrations,0,payment_status}' = 'paid';
  assert snapshot#>>'{registrations,0,_revision}' ~ '^[a-f0-9]{32}$';
  assert not (snapshot#>'{registrations,0}' ? 'pay_token') and snapshot::text not like '%fixture-private-payment%';
  assert snapshot#>>'{players,0,event_license,temporary}' = 'true';
  assert jsonb_array_length(snapshot->'confirmations') = 1;
  assert snapshot#>>'{playDays,0,play_date}' = '2027-01-04' and jsonb_array_length(snapshot->'playDays') = 1;
  assert snapshot#>>'{schedule,assignments,70000000-0000-4000-8000-000000000002,court}' = 'fixture-private-draft-court';
  assert snapshot->>'privateSchedulePlanning' = 'true' and snapshot->>'sourceFingerprint' ~ '^[a-f0-9]{32}$';
  assert snapshot->'access' = '[]'::jsonb and snapshot#>'{audit,0,details}' = '{}'::jsonb;
end $$;

create function pg_temp.expect_published_scores(snapshot jsonb) returns void language plpgsql as $$
begin
  assert jsonb_array_length(snapshot->'sets') = 2 and jsonb_array_length(snapshot->'standings') = 1;
  assert snapshot->'sets' @> '[
    {"match_id":"70000000-0000-4000-8000-000000000001","set_number":1,"entry_one_games":6,"entry_two_games":4},
    {"match_id":"70000000-0000-4000-8000-000000000001","set_number":2,"entry_one_games":7,"entry_two_games":5}]'::jsonb;
  assert snapshot#>>'{standings,0,draw_id}' = '50000000-0000-4000-8000-000000000001';
end $$;

select pg_temp.claims(2, 'scorer@example.test', 2) as test_claims \gset
select pg_temp.expect_events(array[10101]::bigint[], 'Scorer sees only the assigned native event');
select pg_temp.expect_denied(10102, 'foreign native event for scorer');
do $$
declare snapshot jsonb := public.tm_snapshot(10101); field text;
begin
  assert snapshot->'capabilities' = '["results"]'::jsonb;
  assert snapshot#>>'{event,is_visible}' = 'true';
  assert not (snapshot->'event' ? 'organiser_interim_payments');
  assert jsonb_array_length(snapshot->'draws') = 1 and snapshot#>>'{draws,0,status}' = 'published';
  assert not (snapshot#>'{draws,0}' ?| array['created_by', 'seeding_method']);
  assert snapshot#>>'{draws,0,scoring_rules,sets_to_win}' = '2' and not (snapshot#>'{draws,0,scoring_rules}' ? 'private_notes');
  assert jsonb_array_length(snapshot->'matches') = 1 and snapshot#>>'{matches,0,court_name}' = 'Public Court 1';
  assert snapshot#>>'{matches,0,status}' = 'completed' and snapshot#>'{matches,0}' ?& array['actual_start','actual_finish'];
  perform pg_temp.expect_published_scores(snapshot);
  assert jsonb_array_length(snapshot->'entries') = 1 and snapshot#>>'{entries,0,team_name}' = 'Public team';
  assert not (snapshot#>'{entries,0}' ?| array['snapshot','source_registration_id','player_one_id']);
  foreach field in array array['registrations','players','confirmations','access'] loop
    assert snapshot->field = '[]'::jsonb, field || ' must be redacted for scorers';
  end loop;
  assert snapshot->'schedule' = 'null'::jsonb and snapshot->'sourceFingerprint' = 'null'::jsonb;
  assert snapshot#>'{audit,0,details}' = '{}'::jsonb;
  assert snapshot::text !~ 'fixture-private-(billing|payment|draft-court|entry|rule)|hidden-in-access-audit';
end $$;

select pg_temp.claims(4, 'finance@example.test', 4) as test_claims \gset
select pg_temp.expect_events(array[10101]::bigint[], 'Finance sees only the assigned native event');
do $$
declare snapshot jsonb := public.tm_snapshot(10101);
begin
  assert snapshot->'capabilities' = '["finance"]'::jsonb;
  assert snapshot#>>'{registrations,0,payment_status}' = 'paid';
  assert not (snapshot#>'{registrations,0}' ? 'pay_token') and snapshot::text not like '%fixture-private-payment%';
  assert snapshot->'players' = '[]'::jsonb and snapshot->'confirmations' = '[]'::jsonb;
end $$;

select pg_temp.claims(5, 'scheduler@example.test', 5) as test_claims \gset
do $$
declare snapshot jsonb := public.tm_snapshot(10101);
begin
  assert snapshot->'capabilities' = '["schedule"]'::jsonb;
  assert snapshot->'schedule' = 'null'::jsonb and snapshot::text not like '%fixture-private-draft-court%';
  assert snapshot->>'sourceFingerprint' ~ '^[a-f0-9]{32}$';
  perform pg_temp.expect_published_scores(snapshot);
end $$;

select pg_temp.claims(8, 'foreign-scorer@example.test', 10) as test_claims \gset
select pg_temp.expect_events(array[10102]::bigint[], 'Foreign scorer sees their own assigned event');
select pg_temp.expect_denied(10101, 'foreign scorer for the tested event');

select pg_temp.claims(6, 'platform@example.test', 6) as test_claims \gset
select pg_temp.expect_events(array[10101,10102]::bigint[], 'Verified platform admin sees both native events');
select pg_temp.expect_denied(10103, 'provider event for platform admin');

create function pg_temp.expect_no_workspace(actor integer, email text, session integer, description text) returns void
language plpgsql as $$ begin
  perform pg_temp.claims(actor, email, session);
  perform pg_temp.expect_events('{}'::bigint[], description);
  perform pg_temp.expect_denied(10101, description);
end $$;
select pg_temp.expect_no_workspace(3, 'player@example.test', 3, 'Authenticated ordinary user');
select pg_temp.expect_no_workspace(7, 'club-owner@example.test', 9, 'Organisation owner with Calendar permission but no event grant');
select pg_temp.expect_no_workspace(1, 'organiser@example.test', 7, 'Expired organiser session');
select pg_temp.expect_no_workspace(1, 'organiser@example.test', 2, 'Another user’s active session');
select pg_temp.expect_no_workspace(1, 'scorer@example.test', 1, 'Another user’s email in the claim');
select pg_temp.expect_no_workspace(6, 'platform@example.test', 8, 'Expired platform admin session');
reset role;

savepoint replay;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to replay;
select pg_temp.expect_state(:'expected_failure', '55000', 'Reapplying the staff reader');
do $$ begin
  assert (select data from staff_before) = pg_temp.staff_data(), 'Staff installation, reads or replay changed existing rows';
end $$;
rollback;
\echo 'Staff tournament readback fixture passed'
