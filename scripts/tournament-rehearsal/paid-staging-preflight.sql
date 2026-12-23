-- Read-only paid checkout evidence for one separate access-code-only paid rehearsal.
begin isolation level repeatable read read only;
set local statement_timeout = '8s';
set local search_path = pg_catalog;

select (select count(*) from pg_attribute where attrelid=to_regclass('public.calendar')
    and attname in ('payment_method','paystack_subaccount_checkout') and not attisdropped) = 2 as payment_columns
\gset

select :'payment_columns'::boolean and to_regclass('public.event_access_settings') is not null and exists (
    select 1 from pg_class c where c.oid = to_regclass('private.staging_fixed_pair_forward_events')
      and c.relkind = 'r' and c.relrowsecurity
      and not exists (select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role')
        and (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
          or has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')))
) as has_enrolment \gset
\if :has_enrolment
select exists (
    select 1 from private.staging_fixed_pair_forward_events f
    join public.calendar c on c.id = f.event_id and c.organisation_id = f.organisation_id
    join public.event_access_settings a on a.event_id = c.id
    join public.organisations o on o.id = f.organisation_id
    where f.event_id = :'event_id'::bigint and c.slug = :'event_slug'
      and c.id = 800000000 + ((hashtextextended(c.slug, 0) & 9223372036854775807) % 300000000)
      and c.is_manual is true and c.is_visible is true and c.allow_payments is true
      and c.payment_method = 'platform' and c.entry_fee > 0 and c.event_status = 'active'
      and c.sanction_status = 'approved' and c.registration_access = 'code' and length(a.code_hash) > 40
      and c.paystack_subaccount_checkout is false and c.weekly_payment_policy = 'pay_now'
      and not c.is_weekly and not c.is_quick_event and not coalesce(c.is_league, false) and c.series_id is null
      and o.slug = c.slug || '-host' and o.status = 'approved'
) as fixture_protected \gset
\else
\set fixture_protected false
\endif

select to_regclass('private.security_release_state') is not null as has_security_state \gset
\if :has_security_state
select coalesce((select integrity_enabled from private.security_release_state where id),false) as quote_capture_enabled \gset
\else
\set quote_capture_enabled false
\endif

with input as (
    select :'event_id'::bigint as event_id, :'payer_auth_id'::uuid as payer_auth_id,
      'rehearsal-' || substr(:'event_slug', length('paid-rehearsal-') + 1) || '-' as prefix
), payer as (
    select p.id from input i join auth.users u on u.id = i.payer_auth_id
    join public.players p on lower(p.email) = u.email
    where :'fixture_protected'::boolean and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
      and u.deleted_at is null and u.is_anonymous is not true
      and p.approved is true and p.contact_number is not null and p.email = u.email
      and u.email = i.prefix || '001@example.test'
), required_routines(signature, body_md5, worker_execute) as (
    -- Exact fixture-scoped definitions from staging-paid-checkout/assemble.py.
    values ('public.payment_verification_context(text)', '97308fb5964ecc8180c6f4ff3eaa61b7', true),
      ('public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb)', 'b94ac5f484024f247733e0539c865569', true),
      ('public.resolve_native_checkout_reference(text)', '7f945c46a62f213d62b18b45ebc4f70f', true),
      ('public.save_native_checkout_url(text,text)', '86dbbbe33e019cdb3ef94bd23bd9c145', true),
      ('private.finalize_standard_event_checkout(uuid)', '71bddfc0358377e26e0760851878864b', false),
      ('public.finalize_paid_event_checkout(uuid)', '5fbf254f09177489cb56846501819a62', true),
      ('private.is_staging_paid_checkout_event(bigint)', '1a094242abff5b603a11fbdeeeb494c1', false),
      ('private.require_staging_paid_checkout(bigint,bigint,boolean,jsonb)', '186f2782a098846d8ba25536e249ac86', false),
      ('private.require_staging_paid_checkout_open(bigint,jsonb)', '90b70d6a6f4ece9ccc2b85a3585a0ad8', false)
), checkout_tables(name) as (
    values ('private.event_checkout_holds'), ('private.event_checkout_security_quotes'),
      ('private.native_checkout_references'), ('private.event_checkout_policy'),
      ('private.security_release_state')
), checkout_triggers as (
    select n.nspname || '.' || c.relname as relation, t.tgname::text as trigger_name,
      t.tgenabled, md5(p.prosrc) as body_md5
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal and (
      (n.nspname = 'public' and c.relname in ('payments', 'event_registrations',
        'annual_licenses', 'temporary_licenses', 'license_audit_log', 'whatsapp_queue', 'push_outbox'))
      or n.nspname || '.' || c.relname in (select name from checkout_tables)
    )
), known_bodies(relation, trigger_name, body_md5) as (
    -- Current Staging definitions plus reviewed checkout changes. Active drift
    -- requires another review even when a routine keeps its old name.
    values ('public.annual_licenses', 'annual_license_start', 'ed77010dab4c643040e93df8753329bd'),
      ('public.event_registrations', 'enforce_division_team_capacity', '1712d1e9e97859eba88e4bb5c5ab61de'),
      ('public.event_registrations', 'enforce_registration_deadline', '3ae3f8a67b1ce0c29e83aaf24b70b121'),
      ('public.event_registrations', 'reject_cancelled_division_entry', '3c082020162ef46f9d890ef9fe0ca2cc'),
      ('public.event_registrations', 'trg_enforce_event_registration_access', '5b63bb604b59cf53f395109c62b2d2ad'),
      ('public.event_registrations', 'trg_enforce_quick_event_capacity', '19e509fd2cfb17eaa0b6caa0acdf1440'),
      ('public.event_registrations', 'trg_event_registration_activity', '9eae6260e9975c2ce0002f6e271268ea'),
      ('public.event_registrations', 'trg_manual_event_registration_pending', '069f1d77679901fb878da2aa1a20343d'),
      ('public.event_registrations', 'guard_registration_integrity', '207d88326d7031a99ebf6ae929840e2b'),
      ('public.event_registrations', 'sync_registration_partner_status', 'e5b39a4b398b61b882d5a14439a64ca7'),
      ('public.event_registrations', 'sync_verified_registration_participant', '9fc8633ff4019a2447e5a8964716aa2c'),
      ('public.event_registrations', 'require_paid_online_registration', '339074e70e6ccd3041a86622258eb825'),
      ('public.payments', 'enforce_payment_registration_deadline', '8cb8d93ed8aed04f25bdd22c4f1b1446'),
      ('public.payments', 'reserve_division_places_before_payment', '6aff6376b499d1a33f66c9997b9711a1'),
      ('public.payments', 'reserve_division_places_before_payment', '6e36781946edd5a5a177d5f564f0a0aa'),
      ('public.payments', 'staging_reserve_paid_checkout_holds', '8adf8b9d0ae8088217c9c78a3969a708'),
      ('public.payments', 'trg_event_payment_activity', '91c193290d0f7a069d8be6d95cebfb6c'),
      ('public.payments', 'guard_payment_integrity', '30482036f77019ef4bfeb9346c042ddc'),
      ('public.payments', 'guard_partner_checkout', 'f34b717390f9d0b062e9d2aea38c53db')
)
select jsonb_build_object(
    'paymentColumns', :'payment_columns'::boolean,
    'fixtureProtected', :'fixture_protected'::boolean,
    'payerConfirmed', (select count(*) = 1 from payer),
    'testOnlyRosterAndReceipts', :'fixture_protected'::boolean and (select count(*) = 1 from payer) and not exists (
        select 1 from public.event_registrations r join input i on i.event_id = r.event_id
        where r.is_test is distinct from true or not starts_with(r.email, i.prefix)
          or r.email is null or substr(r.email, length(i.prefix) + 1) !~ '^00[1-8]@example\.test$'
          or (r.partner_email is not null and (not starts_with(r.partner_email, i.prefix)
            or substr(r.partner_email, length(i.prefix) + 1) !~ '^00[1-8]@example\.test$'))
    ) and not exists (
        select 1 from public.payments p join input i on i.event_id = p.event_id
        where p.is_test is distinct from true or p.metadata->'is_test' is distinct from 'true'::jsonb
          or p.metadata->>'source' is distinct from 'manual_event'
          or p.player_id is distinct from (select min(id) from payer)
          or p.metadata->>'staging_payer_auth_id' is distinct from i.payer_auth_id::text
          or p.reference !~ '^MOBILE-[A-Z0-9][A-Z0-9-]{0,35}-[0-9]{23}$'
    ),
    'verifiedCheckoutRoutines', not exists (
        select 1 from required_routines r left join pg_proc p on p.oid = to_regprocedure(r.signature)
        where p.oid is null or md5(p.prosrc) <> r.body_md5 or not p.prosecdef
          or p.proconfig is distinct from array['search_path=""']
          or not (has_function_privilege('service_role', p.oid, 'EXECUTE') = r.worker_execute)
          or has_function_privilege('anon', p.oid, 'EXECUTE')
          or has_function_privilege('authenticated', p.oid, 'EXECUTE')
    ),
    'privateCheckoutTables', not exists (
        select 1 from checkout_tables r left join pg_class c on c.oid = to_regclass(r.name)
        where c.oid is null or c.relkind <> 'r' or not c.relrowsecurity
          or exists (
              select 1 from pg_roles role
              where role.rolname in ('anon', 'authenticated', 'service_role')
                and (has_any_column_privilege(role.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
                  or has_table_privilege(role.oid,c.oid,'DELETE,TRUNCATE,TRIGGER'))
          )
    ),
    'paymentIntegrityTrigger', exists (
        select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
        where t.tgrelid = 'public.payments'::regclass
          and t.tgname = 'guard_payment_integrity' and t.tgenabled in ('O','A') and t.tgtype = 23
          and t.tgqual is null and t.tgnargs = 0 and t.tgattr = ''::int2vector
          and t.tgfoid = to_regprocedure('private.guard_payment_integrity()')
          and md5(p.prosrc) = '30482036f77019ef4bfeb9346c042ddc'
    ),
    'privateHoldTriggerEnabled', (
      select count(*) = 2
      from pg_trigger t join pg_proc p on p.oid=t.tgfoid
      join (values
        ('reserve_division_places_before_payment', 'private.reserve_division_places_before_payment()', '6e36781946edd5a5a177d5f564f0a0aa'),
        ('staging_reserve_paid_checkout_holds', 'private.staging_reserve_paid_checkout_holds()', '8adf8b9d0ae8088217c9c78a3969a708')
      ) expected(name,signature,body_hash) on expected.name=t.tgname
      where t.tgrelid='public.payments'::regclass and t.tgenabled in ('O','A') and t.tgtype=7
        and t.tgqual is null and t.tgnargs=0 and t.tgattr=''::int2vector
        and t.tgfoid=to_regprocedure(expected.signature) and md5(p.prosrc)=expected.body_hash
    ),
    'quoteCaptureEnabled', :'quote_capture_enabled'::boolean,
    'legacyWhatsappDormant', not exists (
        select 1 from checkout_triggers t where t.relation = 'public.event_registrations'
          and t.trigger_name = 'trigger_enqueue_partner' and t.tgenabled <> 'D'
    ),
    'knownCheckoutTriggerBodies', not exists (
        select 1 from checkout_triggers t where t.tgenabled <> 'D'
          and not exists (select 1 from known_bodies b
            where (b.relation, b.trigger_name, b.body_md5) = (t.relation, t.trigger_name, t.body_md5))
    )
);
rollback;
