-- The Staging licence season columns and constraints, including closed sales.
create table public.license_seasons (
  year integer primary key check (year between 2026 and 2200),
  price numeric(10,2) not null check (price > 0),
  sales_open boolean not null default false,
  updated_at timestamptz not null default now(),
  renewal_price numeric not null check (renewal_price > 0),
  coverage_starts_on date not null
    check (coverage_starts_on between make_date(year - 1, 1, 1) and make_date(year, 12, 31)),
  archived_at timestamptz check (archived_at is null or not sales_open)
);
alter table public.license_seasons enable row level security;
alter table public.ranking_tiers enable row level security;
alter table public.ranking_points_table enable row level security;

-- Exercise adapter absence and presence. Here the bootstrap only checks catalog
-- entries, while staging-paid-full/replay.sh exercises the real adapters.
create schema private;
create table public.calendar (
  id bigint primary key,
  event_name text not null,
  payment_method text not null default 'platform',
  paystack_subaccount_checkout boolean not null default false
);
create table private.staging_fixed_pair_forward_events (event_id bigint primary key);
create table private.event_checkout_holds (id uuid primary key);
create table private.event_checkout_security_quotes (id uuid primary key);
create table private.native_checkout_references (reference text primary key);
create function public.tm_host_fixed_draw_preparation(uuid,bigint,text,jsonb) returns jsonb language sql as $$ select null::jsonb $$;
create function public.tm_host_fixed_court_schedule(uuid,bigint,text,jsonb) returns jsonb language sql as $$ select null::jsonb $$;
create function private.tm_staging_opt_in_scorer(bigint) returns boolean language sql as $$ select false $$;
create function private.tm_staging_scorer_public_event(bigint) returns boolean language sql as $$ select false $$;
create function public.tm_finish_reviewed_tournament(bigint,uuid,text) returns jsonb language sql as $$ select null::jsonb $$;
create function public.set_event_access_code(bigint,boolean,text) returns boolean language sql as $$ select false $$;
create function private.is_staging_paid_checkout_event(bigint) returns boolean language sql as $$ select false $$;
create function public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb)
returns jsonb language sql as $$ select null::jsonb $$;
create function public.payment_verification_context(text) returns jsonb language sql as $$ select null::jsonb $$;
create function public.finalize_paid_event_checkout(uuid) returns jsonb language sql as $$ select null::jsonb $$;

insert into public.calendar (id, event_name) values (514, 'Existing fictional tournament');
insert into public.license_seasons (year, price, renewal_price, coverage_starts_on, sales_open)
values (2026, 450, 325, '2025-10-01', true);
insert into public.ranking_tiers (code, name, max_points, display_order)
values ('bronze', 'Bronze', 300, 5);
insert into public.ranking_points_table (tier_id, category, round_code, round_label, points, display_order)
select id, 2, 'winner', 'Winner', 120, 1 from public.ranking_tiers where code = 'bronze';
