\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';
set local search_path = pg_catalog;

select coalesce((
    current_database() = 'postgres' and :'DBNAME' = 'postgres'
      and ((:'HOST' = 'db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER' = 'postgres')
        or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER' = 'postgres.cefmzkwabdqqoagxhekc'))
  ) or (
    current_database() = 'fourm_staging_paid_checkout_test'
      and inet_server_addr() is null and current_setting('fourm.disposable_fixture', true) = 'on'
  ), false) as staging_checkout_verified_target \gset
\if :staging_checkout_verified_target
\else
do $$ begin raise exception 'Use the verified isolated 4M Staging database.' using errcode = '55000'; end $$;
\endif

do $guard$
declare
  predecessor oid := to_regprocedure('private.reserve_division_places_before_payment()');
begin
  if not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or to_regclass('private.staging_fixed_pair_forward_events') is null
    or to_regprocedure('public.event_access_grant_valid(bigint,uuid)') is null
    or to_regprocedure('private.permission_actor_active()') is null
    or to_regprocedure('public.assert_event_registration_payments_open(jsonb)') is null
    or not exists (select from pg_attribute where attrelid = 'public.calendar'::regclass
      and attname = 'payment_method' and not attisdropped)
    or exists (select from pg_attribute where attrelid = 'public.calendar'::regclass
      and attname = 'paystack_subaccount_checkout' and not attisdropped)
    or to_regclass('private.event_checkout_holds') is not null
    or to_regclass('private.event_checkout_security_quotes') is not null
    or to_regclass('private.native_checkout_references') is not null
    or to_regprocedure('public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb)') is not null
    or not exists (select from pg_proc where oid = predecessor
      and md5(prosrc) = '6aff6376b499d1a33f66c9997b9711a1' and not prosecdef)
    or not exists (
      select from pg_trigger where tgrelid = 'public.payments'::regclass and tgfoid = predecessor
        and tgname = 'reserve_division_places_before_payment' and tgenabled in ('O','A') and tgtype = 7
        and not tgisinternal and tgqual is null and tgnargs = 0
    ) then
    raise exception 'The isolated paid checkout predecessor needs review.' using errcode = '55000';
  end if;
end
$guard$;

-- Keep the locked predecessor rows available for post-install comparison.
lock table public.calendar, public.payments, public.event_registrations, public.players
  in share row exclusive mode;

create function pg_temp.staging_checkout_existing_data() returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'calendar', (select sha256(convert_to(coalesce(jsonb_agg(to_jsonb(c) - 'paystack_subaccount_checkout' order by c.id)::text,'[]'), 'UTF8')) from public.calendar c),
    'payments', (select sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) order by p.id)::text,'[]'), 'UTF8')) from public.payments p),
    'registrations', (select sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) order by r.id)::text,'[]'), 'UTF8')) from public.event_registrations r),
    'players', (select sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) order by p.id)::text,'[]'), 'UTF8')) from public.players p)
  )
$$;
select pg_temp.staging_checkout_existing_data() as staging_checkout_before \gset
