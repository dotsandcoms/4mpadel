\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_account_foundation_test'
    or exists (select from pg_namespace where nspname in ('auth', 'private'))
    or exists (select from pg_class where relnamespace = 'public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_account_foundation_test database';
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

-- Model the claims installed by PostgREST for synthetic, verified sessions.
create function auth.jwt() returns jsonb language sql stable
as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
create function auth.uid() returns uuid language sql stable
as $$ select nullif(auth.jwt()->>'sub', '')::uuid $$;
create function auth.email() returns text language sql stable
as $$ select auth.jwt()->>'email' $$;
create function public.is_super_admin(address text) returns boolean language sql stable
as $$ select lower(address) = 'platform@example.test' $$;

create table auth.users (
  id uuid primary key,
  email varchar(255),
  deleted_at timestamptz,
  banned_until timestamptz,
  is_anonymous boolean not null default false
);
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  not_after timestamptz
);
create table public.admin_sidebar_permissions (email text not null, role text, allowed_tabs text[]);
create table public.calendar (id bigint primary key, event_name text not null, start_date date not null);
create table public.players (id bigint primary key);
create table public.payments (id uuid primary key, created_at timestamptz not null);
create table public.temporary_licenses (player_id bigint, event_id bigint);
create table public.tournament_divisions (id uuid primary key, event_id bigint not null references public.calendar(id));
create table public.event_registrations (id uuid primary key, event_id bigint not null references public.calendar(id));
create table public.draws (id uuid primary key, event_id bigint not null references public.calendar(id));
alter table public.calendar enable row level security;
create policy existing_calendar_read on public.calendar for select to authenticated using (true);
grant select on public.calendar to authenticated;

insert into auth.users values
  ('10000000-0000-4000-8000-000000000001', 'organiser@example.test', null, null, false),
  ('10000000-0000-4000-8000-000000000002', 'player@example.test', null, null, false),
  ('10000000-0000-4000-8000-000000000003', 'banned@example.test', null, now() + interval '1 day', false),
  ('10000000-0000-4000-8000-000000000004', 'deleted@example.test', now(), null, false),
  ('10000000-0000-4000-8000-000000000005', 'guest@example.test', null, null, true),
  ('10000000-0000-4000-8000-000000000006', 'platform@example.test', null, null, false),
  ('10000000-0000-4000-8000-000000000007', 'module-admin@example.test', null, null, false);
insert into auth.sessions values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', now() + interval '1 day'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', null),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', null),
  ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', null),
  ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', null),
  ('20000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000006', null),
  ('20000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000007', null),
  ('20000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000001', now());
insert into public.admin_sidebar_permissions values
  ('Organiser@example.test', 'admin', array['calendar']),
  ('banned@example.test', 'super_admin', null),
  ('deleted@example.test', 'super_admin', null),
  ('guest@example.test', 'super_admin', null),
  ('module-admin@example.test', 'super_admin', null);
insert into public.calendar values (9007199254740995, 'Existing rehearsal fixture', '2027-01-04');
insert into public.tournament_divisions values ('30000000-0000-4000-8000-000000000001', 9007199254740995);
insert into public.event_registrations values ('40000000-0000-4000-8000-000000000001', 9007199254740995);
insert into public.draws values ('50000000-0000-4000-8000-000000000001', 9007199254740995);

-- Capture both the rows and existing policy/grant so the release cannot alter them.
create function pg_temp.foundation_baseline() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'calendar', (select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c),
    'divisions', (select jsonb_agg(to_jsonb(d) order by d.id) from public.tournament_divisions d),
    'registrations', (select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r),
    'draws', (select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d),
    'users', (select jsonb_agg(to_jsonb(u) order by u.id) from auth.users u),
    'sessions', (select jsonb_agg(to_jsonb(s) order by s.id) from auth.sessions s),
    'staff', (select jsonb_agg(to_jsonb(a) order by a.email) from public.admin_sidebar_permissions a),
    'policies', (select jsonb_agg(to_jsonb(p) order by p.tablename, p.policyname) from pg_policies p),
    'calendar_read', has_table_privilege('authenticated', 'public.calendar', 'select')
  )
$$;
create temporary table foundation_before as select pg_temp.foundation_baseline() as baseline;

-- Reproduce a project with broad default Data API grants.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public, private grant execute on functions to anon, authenticated, service_role;

savepoint no_attestation;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/01-account-and-tournament-foundation.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to no_attestation;
select :'expected_failure' = '55000' as no_attestation_rejected \gset
\if :no_attestation_rejected
\else
  do $$ begin raise exception 'Expected isolation check to reject the release'; end $$;
\endif

set local fourm.rehearsal_target = 'isolated-staging';
savepoint incompatible_schema;
alter table auth.sessions alter column not_after type date using not_after::date;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/01-account-and-tournament-foundation.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to incompatible_schema;
select :'expected_failure' = '55000' as incompatible_schema_rejected \gset
\if :incompatible_schema_rejected
\else
  do $$ begin raise exception 'Expected incompatible Auth schema to reject the release'; end $$;
\endif

create function public.tm_snapshot(bigint) returns jsonb language sql stable as $$ select '{"fixture":true}'::jsonb $$;
savepoint legacy_rpc;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/01-account-and-tournament-foundation.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to legacy_rpc;
select :'expected_failure' = '55000' as legacy_rpc_rejected \gset
\if :legacy_rpc_rejected
\else
  do $$ begin raise exception 'Expected the release to reject a legacy Tournament Manager RPC'; end $$;
\endif
do $$ begin assert public.tm_snapshot(1) = '{"fixture":true}'; end $$;
drop function public.tm_snapshot(bigint);

\ir ../../scripts/tournament-rehearsal/01-account-and-tournament-foundation.sql

do $$
declare
  target text;
  privilege text;
  no_rows boolean;
begin
  assert (select baseline from foundation_before) = pg_temp.foundation_baseline();
  assert not exists (select from pg_proc where pronamespace = 'public'::regnamespace and left(proname, 3) = 'tm_');
  foreach target in array array[
    'public.tournament_access', 'public.tournament_workspace', 'public.tournament_confirmations',
    'public.tournament_schedules', 'public.tournament_finalisations', 'public.tournament_audit'
  ] loop
    assert (select relrowsecurity from pg_class where oid = target::regclass), target || ' enables RLS';
    execute format('select not exists (select from %s)', target::regclass) into no_rows;
    assert no_rows, target || ' starts empty';
    assert not has_table_privilege('anon', target, 'select, insert, update, delete, truncate, references, trigger');
    assert not has_table_privilege('authenticated', target, 'select, insert, update, delete, truncate, references, trigger');
    assert not has_table_privilege('service_role', target, 'truncate, references, trigger');
    foreach privilege in array array['select', 'insert', 'update', 'delete'] loop
      assert has_table_privilege('service_role', target, privilege);
    end loop;
  end loop;
  assert has_sequence_privilege('service_role', 'public.tournament_audit_id_seq', 'usage');
  assert not has_sequence_privilege('service_role', 'public.tournament_audit_id_seq', 'select, update');
  assert not has_sequence_privilege('anon', 'public.tournament_audit_id_seq', 'usage, select, update');
  assert not has_sequence_privilege('authenticated', 'public.tournament_audit_id_seq', 'usage, select, update');
  foreach target in array array['public.account_is_active()', 'private.permission_actor_active()', 'private.admin_module(text)'] loop
    assert (select prosecdef and provolatile = 's' and proconfig = array['search_path=""']
      from pg_proc where oid = target::regprocedure);
    assert not has_function_privilege('anon', target, 'execute');
    assert has_function_privilege('authenticated', target, 'execute');
    assert has_function_privilege('service_role', target, 'execute');
  end loop;
end $$;

create function pg_temp.expect_actor(actor uuid, email text, session_id uuid,
  account_active boolean, actor_active boolean, calendar_access boolean, rankings_access boolean)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'email', email, 'session_id', session_id)::text, true);
  assert public.account_is_active() is not distinct from account_active, 'account state for ' || email;
  assert private.permission_actor_active() is not distinct from actor_active, 'session state for ' || email;
  assert private.admin_module('calendar') is not distinct from calendar_access, 'Calendar permission for ' || email;
  assert private.admin_module('rankings') is not distinct from rankings_access, 'rankings permission for ' || email;
end $$;

set local role authenticated;
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000001', 'ORGANISER@example.test', '20000000-0000-4000-8000-000000000001', true, true, true, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000002', 'player@example.test', '20000000-0000-4000-8000-000000000002', true, true, false, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000003', 'banned@example.test', '20000000-0000-4000-8000-000000000003', true, false, false, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000004', 'deleted@example.test', '20000000-0000-4000-8000-000000000004', false, false, false, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000005', 'guest@example.test', '20000000-0000-4000-8000-000000000005', true, false, false, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000006', 'platform@example.test', '20000000-0000-4000-8000-000000000006', true, true, true, true);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000007', 'module-admin@example.test', '20000000-0000-4000-8000-000000000007', true, true, true, true);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000001', 'organiser@example.test', '20000000-0000-4000-8000-000000000008', true, false, false, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000001', 'organiser@example.test', '20000000-0000-4000-8000-000000000002', true, false, false, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000001', 'platform@example.test', '20000000-0000-4000-8000-000000000001', true, false, false, false);
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000001', 'organiser@example.test', null, true, false, false, false);
select pg_temp.expect_actor(null, 'platform@example.test', null, false, false, false, false);

do $$ begin
  begin
    perform from public.tournament_access;
    raise exception 'The authenticated role could read the access ledger';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

set local role service_role;
insert into public.tournament_workspace(event_id) values (9007199254740995);
insert into public.tournament_access(event_id, user_id, capabilities)
values (9007199254740995, '10000000-0000-4000-8000-000000000001', array['draws']);
insert into public.tournament_confirmations(division_id, event_id)
values ('30000000-0000-4000-8000-000000000001', 9007199254740995);
insert into public.tournament_schedules(event_id, source_fingerprint) values (9007199254740995, 'fixture');
insert into public.tournament_finalisations(division_id, event_id, fingerprint, finalised_by)
values ('30000000-0000-4000-8000-000000000001', 9007199254740995, 'fixture', '10000000-0000-4000-8000-000000000001');
insert into public.tournament_audit(event_id, action) values (9007199254740995, 'fixture.check');
do $$ begin
  assert (select settings = '{}' and revision = 0 from public.tournament_workspace);
  assert (select configuration->>'format' = 'knockout' and review->'excluded' = '[]' from public.tournament_confirmations);
  assert (select status = 'draft' and revision = 1 from public.tournament_schedules);
  assert (select id > 0 and details = '{}' from public.tournament_audit);
  begin
    insert into public.tournament_audit(event_id, action) values (1, 'invalid.event');
    raise exception 'The audit ledger accepted a nonexistent event';
  exception when foreign_key_violation then null; end;
  begin
    update public.tournament_access set capabilities = array['unknown'];
    raise exception 'The access ledger accepted an unknown capability';
  exception when check_violation then null; end;
end $$;
reset role;

savepoint repeated_release;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/01-account-and-tournament-foundation.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to repeated_release;
select :'expected_failure' = '55000' as replay_rejected \gset
\if :replay_rejected
\else
  do $$ begin raise exception 'Expected the release to reject installed target objects'; end $$;
\endif

do $$ begin
  assert (select baseline from foundation_before) = pg_temp.foundation_baseline();
  assert (select count(*) from public.tournament_access) = 1;
  assert (select count(*) from public.tournament_audit) = 1;
end $$;

\ir ../../scripts/tournament-rehearsal/02-event-year-licensing.sql
insert into public.license_seasons (year, price, renewal_price, coverage_starts_on, archived_at)
values (2027, 650, 500, '2027-01-01', now());

set local role authenticated;
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000001', 'organiser@example.test', '20000000-0000-4000-8000-000000000001', true, true, true, false);
do $$ begin
  assert not public.can_manage_licenses();
  assert not exists (select from public.license_seasons);
end $$;
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000007', 'module-admin@example.test', '20000000-0000-4000-8000-000000000007', true, true, true, true);
do $$ begin
  assert public.can_manage_licenses();
  assert (select count(*) from public.license_seasons) = 1;
end $$;
select pg_temp.expect_actor('10000000-0000-4000-8000-000000000003', 'banned@example.test', '20000000-0000-4000-8000-000000000003', true, false, false, false);
do $$ begin
  assert not public.can_manage_licenses();
  assert not exists (select from public.license_seasons);
end $$;
reset role;
rollback;
