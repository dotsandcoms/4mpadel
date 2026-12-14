\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_staging_device_push_test' or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture', true) is distinct from 'on' then
    raise exception 'Use the disposable device push database.' using errcode = '55000';
  end if;
end $$;

create schema auth;
create schema private;
grant usage on schema auth, private to anon, authenticated, service_role;
create function auth.jwt() returns jsonb language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb
$$;
create table auth.users (
  id uuid primary key, email text not null unique, email_confirmed_at timestamptz,
  deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean not null default false
);
create table public.calendar (
  id bigint primary key, organisation_id uuid not null, slug text not null unique, is_manual boolean not null
);
create table public.players (id bigint primary key, email text not null unique, approved boolean not null);
create table private.staging_fixed_pair_forward_events (
  event_id bigint primary key references public.calendar, organisation_id uuid not null
);
alter table private.staging_fixed_pair_forward_events enable row level security;
revoke all on private.staging_fixed_pair_forward_events from public, anon, authenticated, service_role;

insert into public.calendar (id, organisation_id, slug, is_manual)
select 800000000 + ((hashtextextended(slug, 0) & 9223372036854775807) % 300000000),
  '33333333-3333-4333-8333-333333333333', slug, true
from (values ('paid-rehearsal-push-2199-05-08'), ('paid-rehearsal-other-2199-05-08')) fixtures(slug);
insert into private.staging_fixed_pair_forward_events select id, organisation_id from public.calendar;
insert into public.players (id, email, approved)
select 1200000001 + ((hashtextextended(slug, 1) & 9223372036854775807) % 150000000),
  'rehearsal-' || substr(slug, length('paid-rehearsal-') + 1) || '-001@example.test', true
from public.calendar;
insert into auth.users (id, email, email_confirmed_at) values
  ('11111111-1111-4111-8111-111111111111', 'rehearsal-push-2199-05-08-001@example.test', now()),
  ('22222222-2222-4222-8222-222222222222', 'rehearsal-other-2199-05-08-001@example.test', now());
