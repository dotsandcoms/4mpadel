-- Supply the pre-existing checkout schema around the authored migrations.
-- The shared tournament fixture owns the surrounding disposable transaction.
reset role;
select set_config('request.jwt.claims','{}',true) as claims \gset
create extension if not exists pgcrypto;
alter table public.calendar add column allow_payments boolean, add column payment_method text,
  add column registration_closes_at timestamptz, add column registration_opens_at timestamptz,
  add column entry_fee numeric, add column category_fees jsonb, add column early_bird_ends_at timestamptz,
  add column early_bird_fee numeric, add column series_id uuid, add column allow_temporary_license boolean,
  add column max_players integer, add column max_teams_capacity integer, add column license_required_default boolean;
alter table public.tournament_divisions add column license_required boolean,
  add column entry_limit integer, add column entries_close_at timestamptz;
alter table public.event_registrations add column payment_method text, add column partner_payment_status text default 'pending',
  add column registered_by text, add column phone text, add column tshirt_size text,
  add column tshirt_sponsor_name text, add column tshirt_logo_url text, add column access_grant_id uuid,
  add column is_test boolean default false, add column withdrawn_at timestamptz,
  add unique(event_id,email,division);
alter table public.players add column paid_registration boolean;
create table public.payments(
  id uuid primary key default gen_random_uuid(), player_id bigint, event_id bigint, amount numeric(10,2),
  currency text default 'ZAR', status text default 'pending', payment_type text, payment_method text default 'paystack',
  reference text unique, metadata jsonb default '{}', created_at timestamptz default now(), is_test boolean default false
);
create table public.commerce_config(id text primary key,event_fee_percent numeric,license_fee_percent numeric,
  temp_license_price numeric,temp_license_enabled boolean);
insert into public.commerce_config values ('default',5,0,120,true);

-- This event uses public registration and existing licence coverage.
create function public.can_manage_event(bigint) returns boolean language sql stable as $$
  select public.can_manage_native_draw($1)
$$;
create function public.can_manage_licenses() returns boolean language sql stable as $$
  select public.is_super_admin()
$$;
create function public.event_access_grant_valid(bigint,uuid) returns boolean language sql stable as $$ select false $$;
create function private.verified_email_change_context() returns boolean language sql stable as $$ select false $$;
create function private.managed_event_player_emails() returns setof text language sql stable as $$
  select r.email from public.event_registrations r where public.can_manage_event(r.event_id)
$$;
alter table public.payments enable row level security;
alter table public.event_registrations enable row level security;
alter table public.players enable row level security;
grant select,insert on public.payments to authenticated;
grant select,update on public.payments to service_role;
create policy self_checkout on public.payments for insert to authenticated with check(private.permission_actor_active());
create policy self_receipts on public.payments for select to authenticated using(true);
create policy legacy_registration_read on public.event_registrations for select to authenticated using(true);
create policy legacy_profile_read on public.players for select to authenticated using(true);

\ir ../../supabase/migrations/20261019050830_division_team_capacity.sql
\ir ../../supabase/migrations/20261019050836_registration_deadline_payment_access.sql
\ir ../../supabase/migrations/20261019054258_event_late_payment_setting.sql
