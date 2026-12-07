-- Disposable staging shape for the staff readback and draw preparation fixtures.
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

