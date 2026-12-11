\set ON_ERROR_STOP on
-- Complete the legacy checkout shape of the pinned native rehearsal database.
-- Keep the loaded Stage 01/02 accounts, licences and native tournament data.
do $$ begin
  if current_database() <> 'fourm_staging_paid_checkout_test'
    or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture',true) is distinct from 'on'
    or to_regclass('private.staging_fixed_pair_forward_events') is not null
    or to_regclass('public.annual_licenses') is null
    or to_regclass('public.commerce_config') is not null then
    raise exception 'Use the loaded socket-only native rehearsal database.' using errcode='55000';
  end if;
end $$;

begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Present on Staging before bridge install and absent on the pinned fixture.
alter table public.event_play_days add column updated_at timestamptz not null default now();
alter table auth.users add column email_confirmed_at timestamptz;

alter table public.organisations add column slug text unique, add column name text, add column contact_email text;
alter table public.admin_sidebar_permissions add column module_permissions jsonb;
alter table public.players add column contact_number text;
alter table public.calendar
  add column club_id uuid,
  add column city text,
  add column event_dates text,
  add column start_time time,
  add column end_time time,
  add column courts_count integer default 4,
  add column licences_required boolean default false,
  add column license_required_default boolean default false,
  add column allow_temporary_license boolean default true,
  add column payment_method text not null default 'platform' check (payment_method in ('platform','eft','external','free')),
  add column weekly_payment_policy text not null default 'pay_now' check (weekly_payment_policy in ('pay_now','allow_reserve')),
  add column registration_opens_at timestamptz,
  add column registration_closes_at timestamptz,
  add column series_id uuid,
  add column entry_fee numeric(10,2) default 0,
  add column category_fees jsonb default '{}',
  add column early_bird_fee numeric(10,2),
  add column early_bird_ends_at timestamptz,
  add column max_players integer,
  add column max_teams_capacity integer default 16;

alter table public.tournament_divisions
  add column entry_limit integer,
  add column entries_close_at timestamptz,
  add column license_required boolean default false;

alter table public.event_registrations
  alter column created_at set default now(),
  alter column payment_status set default 'pending',
  alter column status set default 'registered',
  alter column is_test set default false,
  add column payment_method text,
  add column partner_payment_status text default 'pending',
  add column registered_by text,
  add column phone text,
  add column withdrawn_at timestamptz,
  add column refunded_at timestamptz,
  add column refund_amount numeric(10,2),
  add column whatsapp_added boolean default false,
  add column tshirt_size text,
  add column tshirt_sponsor_name text,
  add column tshirt_logo_url text,
  add column access_grant_id uuid,
  add constraint event_registrations_event_id_email_division_key unique (event_id,email,division);

alter table public.payments
  alter column id set default gen_random_uuid(),
  alter column created_at set default now(),
  add column player_id bigint references public.players(id) on delete set null,
  add column event_id bigint references public.calendar(id) on delete set null,
  add column amount numeric(10,2),
  add column currency text default 'ZAR',
  add column status text default 'pending',
  add column payment_type text,
  add column payment_method text default 'paystack',
  add column reference text unique,
  add column metadata jsonb default '{}',
  add column is_test boolean default false;
alter table public.payments enable row level security;
alter table public.event_registrations enable row level security;
revoke all on public.payments,public.event_registrations from public,anon;
grant select,insert,update,delete on public.payments,public.event_registrations to service_role;

create table public.commerce_config(
  id text primary key check(id='default'), event_fee_percent numeric(6,3) not null,
  license_fee_percent numeric(6,3) not null, temp_license_price numeric(10,2) not null,
  temp_license_enabled boolean not null
);
insert into public.commerce_config values ('default',5,0,120,true);
alter table public.commerce_config enable row level security;
revoke all on public.commerce_config from public,anon,authenticated,service_role;
grant select on public.commerce_config to service_role;

create table public.event_access_settings(
  event_id bigint primary key references public.calendar(id) on delete cascade,
  code_hash text not null, updated_at timestamptz not null default now(), updated_by uuid references auth.users(id)
);
create table public.event_access_attempts(
  id uuid primary key default gen_random_uuid(), event_id bigint not null references public.calendar(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  success boolean not null, attempted_at timestamptz not null default now()
);
create table public.event_access_grants(
  id uuid primary key default gen_random_uuid(), event_id bigint not null references public.calendar(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null default (now()+interval '1 day')
);
alter table public.event_access_settings enable row level security;
alter table public.event_access_attempts enable row level security;
alter table public.event_access_grants enable row level security;
revoke all on public.event_access_settings,public.event_access_attempts,public.event_access_grants
  from public,anon,authenticated,service_role;

-- The pinned native fixture has organisation ownership and no club grants.
-- Model that existing Calendar authority for the exact Stage access routines.
create function public.can_manage_calendar_event(p_organisation uuid, p_club uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select public.is_super_admin() or exists (
    select from public.organisation_members m
    where m.organisation_id=p_organisation and lower(m.user_email)=lower(auth.email())
      and m.role in ('owner','admin')
  )
$$;
create function public.can_manage_event(p_event bigint) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from public.calendar c where c.id=p_event
    and public.can_manage_calendar_event(c.organisation_id,c.club_id))
$$;
revoke all on function public.can_manage_calendar_event(uuid,uuid),public.can_manage_event(bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.can_manage_calendar_event(uuid,uuid),public.can_manage_event(bigint)
  to authenticated,service_role;

-- The routine bodies below are the reviewed installed 4M Staging definitions.
create function public.event_access_grant_valid(p_event_id bigint, p_grant_id uuid)
returns boolean language sql stable security definer set search_path = public as $stage$
    SELECT EXISTS (
        SELECT 1
        FROM public.event_access_grants
        WHERE id = p_grant_id
          AND event_id = p_event_id
          AND user_id = auth.uid()
          AND expires_at > now()
    );
$stage$;

create function public.enforce_event_registration_access()
returns trigger language plpgsql security definer set search_path = public as $stage$
DECLARE
    target_event public.calendar%ROWTYPE;
BEGIN
    SELECT * INTO target_event FROM public.calendar WHERE id = NEW.event_id;

    IF target_event.registration_access <> 'code' THEN
        RETURN NEW;
    END IF;

    -- Payment webhooks run with the service-role JWT. They may complete a
    -- protected registration only when the checkout carried an unexpired
    -- grant belonging to the player who created the entry.
    IF current_setting('request.jwt.claim.role', true) = 'service_role' THEN
        IF EXISTS (
            SELECT 1
            FROM public.event_access_grants grant_row
            JOIN auth.users grant_user ON grant_user.id = grant_row.user_id
            WHERE grant_row.id = NEW.access_grant_id
              AND grant_row.event_id = NEW.event_id
              AND grant_row.expires_at > now()
              AND lower(COALESCE(grant_user.email, '')) = lower(COALESCE(NEW.registered_by, ''))
        ) THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'A valid event access grant is required for this payment registration';
    END IF;

    IF public.is_super_admin()
       OR public.can_manage_calendar_event(target_event.organisation_id, target_event.club_id) THEN
        RETURN NEW;
    END IF;

    IF auth.uid() IS NULL
       OR NEW.access_grant_id IS NULL
       OR NOT public.event_access_grant_valid(NEW.event_id, NEW.access_grant_id) THEN
        RAISE EXCEPTION 'Unlock this event with its access code before registering';
    END IF;

    RETURN NEW;
END;
$stage$;

create function public.set_event_access_code(p_event_id bigint, p_enabled boolean, p_code text)
returns void language plpgsql security definer set search_path = public, extensions as $stage$
DECLARE
    target_event public.calendar%ROWTYPE;
    clean_code TEXT := btrim(COALESCE(p_code, ''));
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to manage event access';
    END IF;

    SELECT * INTO target_event
    FROM public.calendar
    WHERE id = p_event_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Event not found';
    END IF;

    IF NOT (
        public.is_super_admin()
        OR public.can_manage_calendar_event(target_event.organisation_id, target_event.club_id)
    ) THEN
        RAISE EXCEPTION 'You do not have permission to manage this event';
    END IF;

    IF NOT p_enabled THEN
        DELETE FROM public.event_access_settings WHERE event_id = p_event_id;
        DELETE FROM public.event_access_grants WHERE event_id = p_event_id;
        UPDATE public.calendar SET registration_access = 'public' WHERE id = p_event_id;
        RETURN;
    END IF;

    IF char_length(clean_code) < 6 OR char_length(clean_code) > 64 THEN
        RAISE EXCEPTION 'Choose an access code between 6 and 64 characters';
    END IF;

    INSERT INTO public.event_access_settings(event_id, code_hash, updated_at, updated_by)
    VALUES (p_event_id, crypt(clean_code, gen_salt('bf', 11)), now(), auth.uid())
    ON CONFLICT (event_id) DO UPDATE
    SET code_hash = EXCLUDED.code_hash,
        updated_at = now(),
        updated_by = auth.uid();

    DELETE FROM public.event_access_grants WHERE event_id = p_event_id;
    UPDATE public.calendar SET registration_access = 'code' WHERE id = p_event_id;
END;
$stage$;

create function public.unlock_event_registration(p_event_id bigint, p_code text)
returns uuid language plpgsql security definer set search_path = public, extensions as $stage$
DECLARE
    stored_hash TEXT;
    recent_failures INTEGER;
    grant_id UUID;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to unlock registration';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.calendar
        WHERE id = p_event_id AND registration_access = 'code'
    ) THEN
        RAISE EXCEPTION 'This event does not require an access code';
    END IF;

    SELECT count(*) INTO recent_failures
    FROM public.event_access_attempts
    WHERE event_id = p_event_id
      AND user_id = auth.uid()
      AND success = false
      AND attempted_at > now() - interval '15 minutes';

    IF recent_failures >= 10 THEN
        RAISE EXCEPTION 'Too many incorrect attempts. Try again in 15 minutes';
    END IF;

    SELECT code_hash INTO stored_hash
    FROM public.event_access_settings
    WHERE event_id = p_event_id;

    IF stored_hash IS NULL OR crypt(btrim(COALESCE(p_code, '')), stored_hash) <> stored_hash THEN
        INSERT INTO public.event_access_attempts(event_id, user_id, success)
        VALUES (p_event_id, auth.uid(), false);
        RAISE EXCEPTION 'Incorrect access code';
    END IF;

    INSERT INTO public.event_access_attempts(event_id, user_id, success)
    VALUES (p_event_id, auth.uid(), true);

    DELETE FROM public.event_access_grants
    WHERE event_id = p_event_id AND user_id = auth.uid();

    INSERT INTO public.event_access_grants(event_id, user_id)
    VALUES (p_event_id, auth.uid())
    RETURNING id INTO grant_id;

    RETURN grant_id;
END;
$stage$;

create function public.set_manual_event_registration_pending()
returns trigger language plpgsql security invoker set search_path = public as $stage$
DECLARE
    event_payment_method TEXT;
BEGIN
    SELECT payment_method
    INTO event_payment_method
    FROM public.calendar
    WHERE id = NEW.event_id;

    IF event_payment_method IN ('eft', 'external') THEN
        NEW.payment_method := event_payment_method;
        NEW.payment_status := 'pending';
    END IF;

    RETURN NEW;
END;
$stage$;

revoke all on function public.event_access_grant_valid(bigint,uuid),public.enforce_event_registration_access(),
  public.set_event_access_code(bigint,boolean,text),public.unlock_event_registration(bigint,text),
  public.set_manual_event_registration_pending() from public,anon,authenticated,service_role;
grant execute on function public.event_access_grant_valid(bigint,uuid) to authenticated,service_role;
grant execute on function public.set_event_access_code(bigint,boolean,text),public.unlock_event_registration(bigint,text) to authenticated;

create trigger trg_enforce_event_registration_access before insert on public.event_registrations
  for each row execute function public.enforce_event_registration_access();
create trigger trg_manual_event_registration_pending before insert on public.event_registrations
  for each row execute function public.set_manual_event_registration_pending();

-- Replay only the exact installed capacity/deadline definitions. These
-- migrations do not backfill or touch the native fixture registrations.
\ir ../../../supabase/migrations/20261019050830_division_team_capacity.sql
\ir ../../../supabase/migrations/20261019050836_registration_deadline_payment_access.sql
\ir ../../../supabase/migrations/20261019054258_event_late_payment_setting.sql
revoke all on function private.count_registration_places(jsonb),private.enforce_division_team_capacity(),
  private.reserve_division_places_before_payment(),private.assert_registration_deadline(bigint,uuid,text,text),
  private.enforce_registration_deadline(),private.enforce_payment_registration_deadline()
  from public,anon,authenticated,service_role;

do $$ begin
  assert (select md5(prosrc)='bb5831c2df8676782b91d9100ef158a1' from pg_proc
    where oid='public.set_event_access_code(bigint,boolean,text)'::regprocedure);
  assert (select md5(prosrc)='e952af83046d4121715803b2017d879a' from pg_proc
    where oid='public.unlock_event_registration(bigint,text)'::regprocedure);
  assert (select md5(prosrc)='5b63bb604b59cf53f395109c62b2d2ad' from pg_proc
    where oid='public.enforce_event_registration_access()'::regprocedure);
  assert (select md5(prosrc)='6aff6376b499d1a33f66c9997b9711a1' from pg_proc
    where oid='private.reserve_division_places_before_payment()'::regprocedure);
end $$;
commit;
