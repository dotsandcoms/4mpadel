-- Run with the project-verified paid rehearsal command. Test setup only.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '25s';
set local log_parameter_max_length_on_error = 0;
\getenv paid_code FOURM_PAID_STAGING_ACCESS_CODE

select current_database() = 'postgres' and :'DBNAME' = 'postgres'
  and ((:'HOST' = 'db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER' = 'postgres')
    or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER' = 'postgres.cefmzkwabdqqoagxhekc'))
  or (current_database() = 'fourm_paid_staging_fixture_test' and inet_server_addr() is null
    and current_setting('fourm.disposable_fixture', true) = 'on') as paid_verified_target \gset

\if :paid_verified_target
\else
do $$ begin raise exception 'Choose the verified isolated Staging project.' using errcode = '55000'; end $$;
\endif

create temporary table paid_rehearsal_scope on commit drop as
select slug, rehearsal_day, namespace,
  800000000 + ((hashtextextended(slug,0) & 9223372036854775807) % 300000000) as event_id,
  gen_random_uuid() as organisation_id, gen_random_uuid() as division_id,
  null::uuid as payer_user, null::uuid as organiser_user, null::uuid as ranking_tier,
  null::date as coverage_start
from (
  select 'paid-rehearsal-' || namespace as slug, namespace, rehearsal_day
  from (select :'paid_run' || '-' || :'paid_day' as namespace, :'paid_day'::date as rehearsal_day) input
) fixture;

create temporary table paid_rehearsal_players on commit drop as
select 1200000000 + ((hashtextextended(s.slug,1) & 9223372036854775807) % 150000000) + player_no as player_id,
  'rehearsal-' || s.namespace || '-' || lpad(player_no::text, 3, '0') || '@example.test' as email,
  'Fictional paid rehearsal player ' || lpad(player_no::text, 3, '0') as name, player_no
from paid_rehearsal_scope s cross join generate_series(1, 8) player_no;

do $prepare$
declare
  scope paid_rehearsal_scope%rowtype;
  organiser_email text;
  payer_email text;
  season_start date;
  tier uuid;
  payer_id uuid;
  organiser_id uuid;
begin
  select * into strict scope from paid_rehearsal_scope;
  if scope.slug !~ '^paid-rehearsal-[a-z0-9]+(-[a-z0-9]+)*-[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or length(scope.namespace) > 35
    or scope.rehearsal_day < (now() at time zone 'Africa/Johannesburg')::date
    or (scope.rehearsal_day + time '07:00') at time zone 'Africa/Johannesburg' <= now() then
    raise exception 'Choose a fictional run and playing day with an open registration window.' using errcode = '22023';
  end if;

  if not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or (select count(*) from pg_attribute where attrelid = 'public.calendar'::regclass
        and attname in ('payment_method','paystack_subaccount_checkout') and not attisdropped) <> 2
    or to_regclass('private.staging_fixed_pair_forward_events') is null
    or to_regprocedure('public.set_event_access_code(bigint,boolean,text)') is null
    or to_regprocedure('public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb)') is null
    or to_regprocedure('public.finalize_paid_event_checkout(uuid)') is null then
    raise exception 'Install the checked registration and tournament staging prerequisites first.' using errcode = '55000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('paid-rehearsal:' || scope.event_id,0));
  organiser_email := 'rehearsal-' || scope.namespace || '-organiser@example.test';
  select email into strict payer_email from paid_rehearsal_players where player_no = 1;
  if exists (select from public.calendar where id = scope.event_id or slug = scope.slug)
    or exists (select from public.organisations where slug = scope.slug || '-host' or contact_email = organiser_email)
    or exists (select from paid_rehearsal_players f join public.players p
               on p.id = f.player_id or lower(btrim(p.email)) = f.email)
    or exists (select from public.event_registrations where event_id = scope.event_id)
    or exists (select from public.payments where event_id = scope.event_id) then
    raise exception 'This fictional namespace is already in use. Existing records were kept.' using errcode = '23505';
  end if;

  select id into payer_id from auth.users
    where email = payer_email and email_confirmed_at is not null and deleted_at is null
      and (banned_until is null or banned_until <= now()) and is_anonymous is not true for share;
  select id into organiser_id from auth.users
    where email = organiser_email and email_confirmed_at is not null and deleted_at is null
      and (banned_until is null or banned_until <= now()) and is_anonymous is not true for share;
  if payer_id is null or organiser_id is null or payer_id = organiser_id
    or public.is_super_admin(payer_email) is true or public.is_super_admin(organiser_email) is true
    or exists (select from public.admin_sidebar_permissions where lower(btrim(email)) in (payer_email, organiser_email))
    or exists (select from public.organisation_members where lower(btrim(user_email)) in (payer_email, organiser_email))
    or exists (select from public.tournament_access where user_id in (payer_id, organiser_id)) then
    raise exception 'Use the two dedicated, confirmed fictional staging accounts without existing grants.' using errcode = '42501';
  end if;

  select coverage_starts_on into season_start from public.license_seasons
    where year = extract(year from scope.rehearsal_day) and coverage_starts_on <= scope.rehearsal_day for share;
  select id into tier from public.ranking_tiers where code = 'gold' and is_active is true for share;
  if season_start is null or tier is null then
    raise exception 'The fictional event needs an existing event-year licence season and active Gold ranking rules.' using errcode = '55000';
  end if;
  update paid_rehearsal_scope set payer_user = payer_id, organiser_user = organiser_id, ranking_tier = tier, coverage_start = season_start;
end
$prepare$;

insert into public.organisations (id, slug, name, contact_email, status)
select organisation_id, slug || '-host', 'Fictional paid rehearsal organiser', 'rehearsal-' || namespace || '-organiser@example.test', 'approved'
from paid_rehearsal_scope;

insert into public.organisation_members (organisation_id, user_email, role)
select organisation_id, 'rehearsal-' || namespace || '-organiser@example.test', 'owner' from paid_rehearsal_scope;

insert into public.calendar (id, slug, event_name, city, venue, event_dates, start_date, end_date, start_time, end_time,
  courts_count, sapa_status, event_status, is_visible, is_manual, is_league, is_weekly, is_quick_event, licences_required,
  license_required_default, entry_fee, payment_method, allow_payments, allow_temporary_license, sanction_status,
  organisation_id, registration_access, weekly_payment_policy, registration_opens_at, registration_closes_at)
select event_id, slug, 'Fictional paid tournament rehearsal', 'Johannesburg', 'Fictional paid rehearsal courts',
  rehearsal_day::text, rehearsal_day, rehearsal_day, '08:00', '19:00', 2, 'Gold', 'active', true, true, false, false, false,
  true, true, 100, 'platform', true, false, 'approved', organisation_id, 'code', 'pay_now',
  now() - interval '5 minutes', (rehearsal_day + time '07:00') at time zone 'Africa/Johannesburg'
from paid_rehearsal_scope;

-- The installed partner lookup still returns legacy licence flags. Mirror
-- the complimentary coverage on these new fictional profiles only.
insert into public.players (id, name, email, gender, points, approved, account_type, contact_number, license_type, paid_registration)
select player_id, name, email, 'male', 0, true, 'player', '000000000' || player_no::text, 'full', true
from paid_rehearsal_players;

insert into public.annual_licenses (player_id, season_year, source, valid_from)
select player_id, extract(year from rehearsal_day), 'complimentary', greatest(make_date(extract(year from rehearsal_day)::integer, 1, 1), coverage_start)
from paid_rehearsal_scope cross join paid_rehearsal_players;

insert into public.tournament_divisions (id, event_id, name, gender, format, sort_order, is_active,
  entry_fee, entry_limit, license_required, ranking_tier_id, ranking_category)
select division_id, event_id, 'Men Open', 'Men', 'doubles', 1, true, 100, 4, true, ranking_tier, 1 from paid_rehearsal_scope;

insert into public.event_play_days (event_id, play_date, start_time, end_time, courts_count,
  minimum_break_minutes, match_duration_minutes, is_active, is_removed)
select event_id, rehearsal_day, '08:00', '19:00', 2, 15, 45, true, false from paid_rehearsal_scope;

insert into private.staging_fixed_pair_forward_events (event_id, organisation_id)
select event_id, organisation_id from paid_rehearsal_scope;

-- Use the existing scoped setter as the new fictional organiser. Bind the code
-- as a parameter so its value stays out of process arguments and SQL text.
select event_id as paid_event_id, set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', organiser_user, 'email', 'rehearsal-' || namespace || '-organiser@example.test')::text, true)
  as paid_claims from paid_rehearsal_scope \gset
set local role authenticated;
select public.set_event_access_code($1::bigint, true, $2::text) is null as paid_access_set
\bind :paid_event_id :paid_code
\gset
reset role;
select set_config('request.jwt.claims', '{}', true) as cleared_claims \gset

do $verify$
declare
  scope paid_rehearsal_scope%rowtype;
begin
  select * into strict scope from paid_rehearsal_scope;
  if not exists (
    select from public.calendar c join public.event_access_settings a on a.event_id = c.id
      join private.staging_fixed_pair_forward_events f on f.event_id = c.id and f.organisation_id = c.organisation_id
    where c.id = scope.event_id and c.slug = scope.slug and c.registration_access = 'code' and c.is_visible is true
      and c.allow_payments is true and c.payment_method = 'platform' and c.paystack_subaccount_checkout is false
      and c.sanction_status = 'approved' and a.updated_by = scope.organiser_user and length(a.code_hash) > 40
  ) or exists (select from public.event_registrations r where r.event_id = scope.event_id)
    or exists (select from public.payments p where p.event_id = scope.event_id) then
    raise exception 'The isolated fixture failed its access and clean-roster checks.' using errcode = '55000';
  end if;
end
$verify$;

select jsonb_build_object('eventId',event_id::text,'slug',slug,'payerAuthId',payer_user,'registrations',0)
  as paid_fixture_receipt from paid_rehearsal_scope \gset
commit;
select :'paid_fixture_receipt'::jsonb;
