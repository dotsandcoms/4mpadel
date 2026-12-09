\set ON_ERROR_STOP on
begin read only;
set local statement_timeout='12s';
set local search_path=pg_catalog;

select current_database()='postgres' and :'DBNAME'='postgres'
  and ((:'HOST'='db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER'='postgres')
    or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER'='postgres.cefmzkwabdqqoagxhekc'))
  or (current_database()='fourm_paid_staging_fixture_test' and inet_server_addr() is null
    and current_setting('fourm.disposable_fixture',true)='on') as verified_target \gset
\if :verified_target
\else
do $$ begin raise exception 'Use the verified isolated Staging project.' using errcode='55000'; end $$;
\endif

with fixture as (
  select :'paid_day'::date as event_day, 'rehearsal-' || :'paid_run' || '-' || :'paid_day' as fixture_prefix
), confirmed_accounts as (
  select u.email from auth.users u cross join fixture f
  where u.email in (f.fixture_prefix||'-001@example.test', f.fixture_prefix||'-organiser@example.test')
    and u.email_confirmed_at is not null and u.deleted_at is null and u.is_anonymous is not true
    and (u.banned_until is null or u.banned_until <= now())
    and public.is_super_admin(u.email) is not true
    and not exists (select 1 from public.admin_sidebar_permissions a where lower(btrim(a.email))=u.email)
    and not exists (select 1 from public.organisation_members a where lower(btrim(a.user_email))=u.email)
    and not exists (select 1 from public.tournament_access a where a.user_id=u.id)
), gold_rules as (
  select r.round_code, r.points
  from public.ranking_tiers t join public.ranking_points_table r on r.tier_id=t.id
  where t.code='gold' and t.is_active is true and r.category=1
), expected_gold(round_code,points) as (
  values ('winner',1000),('finalist',600),('semifinal',360),('quarterfinal',180),('r16',90),('r32',45)
)
select jsonb_build_object(
  'registrationWindowOpen',(f.event_day+time '07:00') at time zone 'Africa/Johannesburg'>now(),
  'calendarPaymentSupport',(select count(*)=2 from pg_attribute where attrelid=to_regclass('public.calendar')
    and attname in ('payment_method','paystack_subaccount_checkout') and not attisdropped),
  'drawAndCourtAdapters',to_regclass('private.staging_fixed_pair_forward_events') is not null
    and to_regprocedure('public.tm_host_fixed_draw_preparation(uuid,bigint,text,jsonb)') is not null
    and to_regprocedure('public.tm_host_fixed_court_schedule(uuid,bigint,text,jsonb)') is not null,
  'scorerAdapter',to_regprocedure('private.tm_staging_opt_in_scorer(bigint)') is not null
    and to_regprocedure('private.tm_staging_scorer_public_event(bigint)') is not null
    and to_regprocedure('public.tm_finish_reviewed_tournament(bigint,uuid,text)') is not null,
  'checkoutSchema',to_regclass('private.event_checkout_holds') is not null
    and to_regclass('private.event_checkout_security_quotes') is not null
    and to_regclass('private.native_checkout_references') is not null,
  'checkoutRoutines',to_regprocedure('public.set_event_access_code(bigint,boolean,text)') is not null
    and to_regprocedure('public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb)') is not null
    and to_regprocedure('public.finalize_paid_event_checkout(uuid)') is not null
    and to_regprocedure('public.payment_verification_context(text)') is not null
    and to_regprocedure('private.is_staging_paid_checkout_event(bigint)') is not null,
  'licenceSeason',exists(select from public.license_seasons s where s.year=extract(year from f.event_day)
    and s.coverage_starts_on <= f.event_day and s.archived_at is null),
  'goldCategoryOne',(select count(*)=6 from gold_rules)
    and not exists (select * from expected_gold except select * from gold_rules),
  'payerConfirmed',exists(select from confirmed_accounts where email=f.fixture_prefix||'-001@example.test'),
  'organiserConfirmed',exists(select from confirmed_accounts where email=f.fixture_prefix||'-organiser@example.test')
) from fixture f;
rollback;
