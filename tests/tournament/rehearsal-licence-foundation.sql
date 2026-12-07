\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_licence_foundation_test'
    or exists (select from pg_namespace where nspname in ('auth', 'private'))
    or exists (select from pg_class where relnamespace = 'public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_licence_foundation_test database';
  end if;
end $$;

begin;
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
end $$;

create schema private;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public, private grant execute on functions to anon, authenticated, service_role;
create function private.admin_module(module text) returns boolean language sql stable
  as $$ select coalesce(current_setting('fixture.staff_module', true) = module, false) $$;

create table public.calendar (id bigint primary key, start_date date not null);
create table public.players (id bigint primary key, paid_registration boolean, license_type text);
create table public.payments (id uuid primary key, created_at timestamptz not null);
create table public.temporary_licenses (id uuid primary key default gen_random_uuid(), player_id bigint not null,
    event_id bigint, event_date timestamptz);
alter table public.temporary_licenses enable row level security;
create policy legacy_temporary_read on public.temporary_licenses for select to authenticated using (false);
revoke all on public.temporary_licenses from anon, authenticated;
grant select on public.temporary_licenses to authenticated;

insert into public.calendar values (1, '2026-06-06'), (2, '2027-06-05'), (3, '2028-06-03');
insert into public.players values (1, true, 'legacy'), (2, false, null), (3, false, null), (4, false, null);
insert into public.payments values ('10000000-0000-4000-8000-000000000001', '2027-01-04 23:00:00+00');
insert into public.temporary_licenses (player_id, event_id, event_date) values (3, 2, '2027-06-05 08:00:00+02');

create function pg_temp.licence_baseline() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'events', (select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c),
    'players', (select jsonb_agg(to_jsonb(p) order by p.id) from public.players p),
    'payments', (select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p),
    'temporary', (select jsonb_agg(to_jsonb(t) - 'revoked_at' order by t.id) from public.temporary_licenses t),
    'temporary_policy', (select to_jsonb(p) from pg_policies p where policyname = 'legacy_temporary_read'),
    'temporary_grants', (select to_jsonb(relacl) from pg_class where oid = 'public.temporary_licenses'::regclass)
  )
$$;
create temporary table licence_before as select pg_temp.licence_baseline() as contract;

savepoint no_attestation;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/02-event-year-licensing.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to no_attestation;
select :'expected_failure' = '55000' as no_attestation_rejected \gset
\if :no_attestation_rejected
\else
  do $$ begin raise exception 'Expected isolation check to reject the release'; end $$;
\endif

set local fourm.rehearsal_target = 'isolated-staging';
savepoint duplicate_temporary_entries;
insert into public.temporary_licenses (player_id, event_id) values (3, 2);
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/02-event-year-licensing.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to duplicate_temporary_entries;
select :'expected_failure' = '55000' as duplicates_rejected \gset
\if :duplicates_rejected
\else
  do $$ begin raise exception 'Expected duplicate temporary entries to reject the release'; end $$;
\endif

\ir ../../scripts/tournament-rehearsal/02-event-year-licensing.sql

savepoint installed_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/02-event-year-licensing.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to installed_overlap;
select :'expected_failure' = '55000' as replay_rejected \gset
\if :replay_rejected
\else
  do $$ begin raise exception 'Expected the installed schema to reject replay'; end $$;
\endif

do $$ begin
  assert (select contract from licence_before) = pg_temp.licence_baseline();
  assert (select revoked_at is null from public.temporary_licenses);
  assert not exists (select from public.license_seasons);
  assert not exists (select from public.annual_licenses);
  assert (select bool_and(relrowsecurity) from pg_class where oid in ('public.license_seasons'::regclass,
    'public.annual_licenses'::regclass));
  assert has_table_privilege('anon', 'public.license_seasons', 'select');
  assert has_table_privilege('authenticated', 'public.license_seasons', 'select');
  assert not has_table_privilege('anon', 'public.license_seasons', 'insert, update, delete, truncate, references, trigger');
  assert not has_table_privilege('authenticated', 'public.license_seasons', 'insert, update, delete, truncate, references, trigger');
  assert not has_table_privilege('anon', 'public.annual_licenses', 'select, insert, update, delete, truncate, references, trigger');
  assert not has_table_privilege('authenticated', 'public.annual_licenses', 'select, insert, update, delete, truncate, references, trigger');
  assert has_table_privilege('service_role', 'public.annual_licenses', 'insert');
  assert not has_table_privilege('service_role', 'public.annual_licenses', 'truncate, references, trigger');
  assert not has_table_privilege('service_role', 'public.license_seasons', 'truncate, references, trigger');
  assert not has_function_privilege('anon', 'public.can_manage_licenses()', 'execute');
  assert not has_function_privilege('authenticated', 'private.full_license_price(bigint,integer)', 'execute');
  assert not has_function_privilege('service_role', 'private.full_license_renewal(bigint,integer)', 'execute');
  assert has_function_privilege('anon', 'public.player_license_eligibility(bigint,bigint)', 'execute');
end $$;

-- All writes below are test data. The bootstrap itself leaves the new tables empty.
insert into public.license_seasons (year, price, renewal_price, coverage_starts_on, sales_open, archived_at) values
  (2026, 650, 500, '2026-01-01', false, now()),
  (2027, 650, 500, '2026-12-01', true, null),
  (2028, 700, 550, '2028-01-01', true, null);
insert into public.annual_licenses (player_id, season_year, source, payment_id, valid_from, revoked_at) values
  (1, 2026, 'legacy', null, '2026-01-01', null),
  (2, 2027, 'payment', '10000000-0000-4000-8000-000000000001', null, null),
  (3, 2027, 'complimentary', null, '2026-12-04', null),
  (4, 2027, 'complimentary', null, '2027-01-01', now());

do $$ begin
  assert (select valid_from = date '2027-01-05' from public.annual_licenses where player_id = 2);
  assert public.has_full_license(1, 2026) and not public.has_full_license(1, 2027);
  assert not public.has_full_license(2, 2026) and public.has_full_license(2, 2027);
  assert public.has_full_license(3, 2026) and public.has_full_license(3, 2027);
  assert (public.player_license_eligibility(3, 1)->>'full')::boolean;
  assert public.player_license_eligibility(3, 1)->>'purchase_year' is null;
  assert not public.has_full_license(4, 2027);
  assert (public.player_license_eligibility(3, 2)->>'temporary')::boolean;
  assert not (public.player_license_eligibility(3, 3)->>'temporary')::boolean;
  assert public.player_license_eligibility(3, 0) is null;
  assert (public.full_license_quote(1, 2027)->>'price')::numeric = 500;
  assert (public.full_license_quote(2, 2027)->>'price')::numeric = 650;
  assert (public.full_license_quote(4, 2028)->>'price')::numeric = 700;
  begin
    insert into public.temporary_licenses (player_id, event_id) values (3, 2);
    raise exception 'Expected the active temporary licence to be unique per event';
  exception when unique_violation then null;
  end;
end $$;

update public.temporary_licenses set revoked_at = now() where player_id = 3;
do $$ begin
  assert not (public.player_license_eligibility(3, 2)->>'temporary')::boolean;
end $$;
insert into public.temporary_licenses (player_id, event_id) values (3, 2);

set local role anon;
do $$ begin
  assert (select count(*) from public.license_seasons) = 2;
  assert public.has_full_license(1, 2026);
  assert (public.player_license_eligibility(3, 2)->>'temporary')::boolean;
end $$;
set local role authenticated;
do $$ begin
  assert not public.can_manage_licenses();
  assert (select count(*) from public.license_seasons) = 2;
end $$;
set local fixture.staff_module = 'licenses';
do $$ begin
  assert public.can_manage_licenses();
  assert (select count(*) from public.license_seasons) = 3;
end $$;
reset role;
rollback;
