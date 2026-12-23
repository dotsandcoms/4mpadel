\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_paid_staging_fixture_test' or inet_server_addr() is not null
    or exists (select from pg_namespace where nspname in ('auth','private')) then
    raise exception 'Use an empty local paid fixture database.';
  end if;
end $$;

create extension pgcrypto;
create schema auth;
create schema private;
create role anon;
create role authenticated;
create role service_role;
create table auth.users(id uuid primary key,email text unique,email_confirmed_at timestamptz,
  deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
create function auth.uid() returns uuid language sql stable as $$
  select (current_setting('request.jwt.claims',true)::jsonb ->> 'sub')::uuid
$$;
create table public.organisations(id uuid primary key,slug text unique,name text,contact_email text,status text);
create table public.organisation_members(organisation_id uuid references public.organisations,user_email text,role text);
create table public.admin_sidebar_permissions(email text);
create table public.tournament_access(user_id uuid);
create function public.is_super_admin(text) returns boolean language sql stable as $$select false$$;

create table public.calendar(id bigint primary key,slug text unique,event_name text,city text,venue text,event_dates text,
  start_date date,end_date date,start_time time,end_time time,courts_count integer,sapa_status text,event_status text,
  is_visible boolean,is_manual boolean,is_league boolean,is_weekly boolean,is_quick_event boolean,licences_required boolean,
  license_required_default boolean,entry_fee numeric,payment_method text,allow_payments boolean,allow_temporary_license boolean,
  sanction_status text,organisation_id uuid references public.organisations,registration_access text,weekly_payment_policy text,
  registration_opens_at timestamptz,registration_closes_at timestamptz,paystack_subaccount_checkout boolean default false,series_id uuid);
create table public.players(id bigint primary key,name text,email text unique,gender text,points integer,
  approved boolean,account_type text,contact_number text,license_type text,paid_registration boolean);
create table public.license_seasons(year integer primary key,coverage_starts_on date);
create table public.annual_licenses(player_id bigint references public.players,season_year integer references public.license_seasons,
  source text,valid_from date);
create table public.ranking_tiers(id uuid primary key,code text unique,is_active boolean);
create table public.tournament_divisions(id uuid primary key,event_id bigint references public.calendar,name text,gender text,
  format text,sort_order integer,is_active boolean,entry_fee numeric,entry_limit integer,license_required boolean,
  ranking_tier_id uuid references public.ranking_tiers,ranking_category smallint);
create table public.event_play_days(event_id bigint references public.calendar,play_date date,start_time time,end_time time,
  courts_count integer,minimum_break_minutes integer,match_duration_minutes integer,is_active boolean,is_removed boolean);
create table public.event_registrations(event_id bigint references public.calendar,email text,partner_email text,is_test boolean);
create table public.payments(event_id bigint references public.calendar,is_test boolean,player_id bigint,metadata jsonb,reference text);
create table private.staging_fixed_pair_forward_events(event_id bigint primary key references public.calendar,
  organisation_id uuid not null references public.organisations);
alter table private.staging_fixed_pair_forward_events enable row level security;
create table public.event_access_settings(event_id bigint primary key references public.calendar,code_hash text,updated_by uuid);

-- Model the installed staging setter and its organisation scope. The payment
-- prerequisite contract tests validate the actual checkout RPC bodies separately.
create function public.set_event_access_code(event_id bigint,enabled boolean,code text) returns void
language plpgsql security definer set search_path=public,auth as $$
begin
  if not enabled or not exists(select from calendar c join organisation_members m on m.organisation_id=c.organisation_id
    join auth.users u on u.email=m.user_email where c.id=set_event_access_code.event_id and m.role='owner' and u.id=auth.uid()) then
    raise exception 'The fixture code setter requires the scoped authenticated organiser.' using errcode='42501';
  end if;
  insert into public.event_access_settings values(event_id,crypt(code,gen_salt('bf')),auth.uid());
end $$;
create function public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb) returns jsonb
language sql as $$select '{}'::jsonb$$;
create function public.finalize_paid_event_checkout(uuid) returns jsonb language sql as $$select '{}'::jsonb$$;

insert into auth.users(id,email,email_confirmed_at) values
  ('11111111-1111-4111-8111-111111111111','rehearsal-fixture-' || :'paid_day' || '-001@example.test',now()),
  ('22222222-2222-4222-8222-222222222222','rehearsal-fixture-' || :'paid_day' || '-organiser@example.test',now());
insert into public.license_seasons values (extract(year from :'paid_day'::date),make_date(extract(year from :'paid_day'::date)::integer,1,1));
insert into public.ranking_tiers values ('33333333-3333-4333-8333-333333333333','gold',true);
insert into public.calendar(id,slug,event_name,is_visible,allow_payments,registration_access) values
  (514,'existing-event','Existing event',true,true,'public'),
  (515,'nationals-rehearsal-fixture-2031-01-01','Existing free rehearsal',false,false,'public');
insert into public.players(id,name,email) values(42,'Existing player','existing@example.invalid');
insert into public.event_registrations values(514,'existing@example.invalid',null,false);
insert into public.payments values(514,false,42,'{}','existing-payment');
