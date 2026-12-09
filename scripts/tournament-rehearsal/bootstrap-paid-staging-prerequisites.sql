\set ON_ERROR_STOP on
-- Run through the project-verified Staging CLI. This is fixture setup, not a migration.
begin isolation level read committed;
set local lock_timeout = '5s';
set local statement_timeout = '25s';
set local search_path = pg_catalog;

select coalesce((
    current_database() = 'postgres' and :'DBNAME' = 'postgres'
      and ((:'HOST' = 'db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER' = 'postgres')
        or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER' = 'postgres.cefmzkwabdqqoagxhekc'))
  ) or (
    current_database() = 'fourm_paid_staging_fixture_test'
      and inet_server_addr() is null and current_setting('fourm.disposable_fixture', true) = 'on'
  ), false) as verified_staging_target \gset
\if :verified_staging_target
\else
do $$ begin raise exception 'Use the verified isolated 4M Staging database.' using errcode = '55000'; end $$;
\endif

create temporary table paid_prerequisite_scope on commit drop as
select :'paid_run'::text as run, :'paid_day'::text as playing_day, null::jsonb as receipt;

-- The official Gold category 1 grid in 20260819_native_ranking_foundation.sql.
create temporary table paid_gold_rules on commit drop as
select * from (values
  ('winner', 'Winner', 1000, 1),
  ('finalist', 'Finals', 600, 2),
  ('semifinal', 'Semis', 360, 3),
  ('quarterfinal', 'Quarters', 180, 4),
  ('r16', 'R16', 90, 5),
  ('r32', 'R32', 45, 6)
) rules(round_code, round_label, points, display_order);

do $prerequisites$
declare
  run text;
  playing_day text;
  event_day date;
begin
  select s.run, s.playing_day into strict run, playing_day from pg_temp.paid_prerequisite_scope s;
  if run !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(run) > 24
    or playing_day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Choose a fictional run and playing day.' using errcode = '22023';
  end if;

  event_day := playing_day::date;
  if extract(year from event_day) not between 2026 and 2200
    or (event_day + time '07:00') at time zone 'Africa/Johannesburg' <= now() then
    raise exception 'Choose a fictional playing day with an open registration window.' using errcode = '22023';
  end if;

  if not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or current_setting('session_replication_role') <> 'origin'
    or to_regclass('public.license_seasons') is null
    or to_regclass('public.ranking_tiers') is null
    or to_regclass('public.ranking_points_table') is null
    or (select count(*) from pg_attribute where attrelid = to_regclass('public.calendar')
        and attname in ('payment_method', 'paystack_subaccount_checkout') and not attisdropped) <> 2
    or to_regclass('private.staging_fixed_pair_forward_events') is null
    or to_regclass('private.event_checkout_holds') is null
    or to_regclass('private.event_checkout_security_quotes') is null
    or to_regclass('private.native_checkout_references') is null
    or to_regprocedure('public.tm_host_fixed_draw_preparation(uuid,bigint,text,jsonb)') is null
    or to_regprocedure('public.tm_host_fixed_court_schedule(uuid,bigint,text,jsonb)') is null
    or to_regprocedure('private.tm_staging_opt_in_scorer(bigint)') is null
    or to_regprocedure('private.tm_staging_scorer_public_event(bigint)') is null
    or to_regprocedure('public.tm_finish_reviewed_tournament(bigint,uuid,text)') is null
    or to_regprocedure('public.set_event_access_code(bigint,boolean,text)') is null
    or to_regprocedure('private.is_staging_paid_checkout_event(bigint)') is null
    or to_regprocedure('public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb)') is null
    or to_regprocedure('public.payment_verification_context(text)') is null
    or to_regprocedure('public.finalize_paid_event_checkout(uuid)') is null then
    raise exception 'Install the checked draw, scorer, finish and paid checkout Staging adapters first.'
      using errcode = '55000';
  end if;
end
$prerequisites$;

lock table public.license_seasons, public.ranking_tiers, public.ranking_points_table
  in share row exclusive mode;

do $bootstrap$
declare
  season_year integer;
  season_start date;
  gold_tier_id uuid;
  created_season integer;
  created_tier boolean := false;
  created_rules integer;
  rules integer;
begin
  -- Reviewed Staging has plain tables without INSERT hooks. Refuse drift
  -- that could turn these fixture inserts into changes to existing records.
  if exists (
    select from pg_class c
    where c.oid in ('public.license_seasons'::regclass, 'public.ranking_tiers'::regclass,
                    'public.ranking_points_table'::regclass)
      and (c.relkind <> 'r'
        or exists (select from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal
                   and t.tgenabled <> 'D' and (t.tgtype & 4) <> 0)
        or exists (select from pg_rewrite r where r.ev_class = c.oid and r.ev_enabled <> 'D'
                   and r.ev_type = '3'))
  ) then
    raise exception 'Review the licence or points INSERT hooks before preparing the Staging rehearsal.'
      using errcode = '55000';
  end if;

  select extract(year from playing_day::date)::integer into strict season_year
  from pg_temp.paid_prerequisite_scope;
  season_start := make_date(season_year, 1, 1);

  if exists (
    select from public.license_seasons
    where year = season_year and (
      (price, renewal_price, coverage_starts_on, sales_open)
        is distinct from (250::numeric, 200::numeric, season_start, false)
      or archived_at is not null
    )
  ) then
    raise exception 'The existing Staging licence season conflicts with the rehearsal settings.' using errcode = '55000';
  end if;

  if exists (
    select from public.ranking_tiers
    where (code = 'gold' or display_order = 3)
      and (code, name, max_points, display_order, is_active) is distinct from ('gold', 'Gold', 1000, 3, true)
  ) then
    raise exception 'The existing Staging Gold tier conflicts with the official ranking settings.' using errcode = '55000';
  end if;
  select id into gold_tier_id from public.ranking_tiers where code = 'gold';

  if exists (
    select from public.ranking_points_table stored
    left join pg_temp.paid_gold_rules expected using (round_code)
    where stored.tier_id = gold_tier_id and stored.category = 1
      and (stored.round_label, stored.points, stored.display_order)
        is distinct from (expected.round_label, expected.points, expected.display_order)
  ) then
    raise exception 'The existing Staging Gold category 1 points conflict with the official rules.'
      using errcode = '55000';
  end if;

  -- Fictional prices from the paid rehearsal fixture, with sales closed.
  insert into public.license_seasons (year, price, renewal_price, coverage_starts_on, sales_open, archived_at)
  select season_year, 250, 200, season_start, false, null
  where not exists (select from public.license_seasons where year = season_year);
  get diagnostics created_season = row_count;

  if gold_tier_id is null then
    insert into public.ranking_tiers (code, name, max_points, display_order, is_active)
    values ('gold', 'Gold', 1000, 3, true)
    returning id into strict gold_tier_id;
    created_tier := true;
  end if;

  insert into public.ranking_points_table (tier_id, category, round_code, round_label, points, display_order)
  select gold_tier_id, 1, expected.round_code, expected.round_label, expected.points, expected.display_order
  from pg_temp.paid_gold_rules expected
  where not exists (
    select from public.ranking_points_table stored
    where stored.tier_id = gold_tier_id and stored.category = 1 and stored.round_code = expected.round_code
  );
  get diagnostics created_rules = row_count;

  select count(*) into rules from public.ranking_points_table where tier_id = gold_tier_id and category = 1;
  update pg_temp.paid_prerequisite_scope
  set receipt = jsonb_build_object('year', season_year, 'tier', 'gold', 'category', 1,
    'createdSeason', created_season = 1, 'createdTier', created_tier, 'createdRules', created_rules, 'rules', rules);
end
$bootstrap$;

select receipt from pg_temp.paid_prerequisite_scope \gset
commit;
select :'receipt'::jsonb;
