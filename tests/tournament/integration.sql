\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_tournament_integration_test'
    or current_user <> 'postgres'
    or exists (select 1 from pg_namespace where nspname in ('auth','private'))
    or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public') then
    raise exception 'Use postgres on an empty disposable fourm_tournament_integration_test database';
  end if;
end $$;
SET client_min_messages TO warning;
BEGIN;
\ir schema.sql
\ir ../../supabase/migrations/20260916110000_tournament_schedule.sql
\ir ../../supabase/migrations/20260916120000_tournament_operations.sql
\ir ../../supabase/migrations/20260916130000_tournament_preparation.sql
\ir ../../supabase/migrations/20261019101901_native_match_result_scoring.sql
\ir ../../supabase/migrations/20261120071852_reconcile_hosted_tournament_event_year_licences.sql
\ir ../../supabase/migrations/20261120072537_scope_host_tournament_draw_preparation.sql
\ir ../../supabase/migrations/20261120074419_scope_host_tournament_rotation.sql
\ir ../../supabase/migrations/20261120075155_scope_host_fixed_group_qualification.sql
\ir ../../supabase/migrations/20261120080334_scope_host_americano_results.sql
\ir ../../supabase/migrations/20261120081256_scope_host_ranked_group_qualification.sql
\ir ../../supabase/migrations/20261120083443_scope_host_americano_court_schedule.sql
\ir ../../supabase/migrations/20261120083448_scope_host_best_placed_qualification_override.sql
\ir ../../supabase/migrations/20261120085840_publish_reviewed_private_rotation_schedules.sql
\ir ../../supabase/migrations/20261120085850_scope_host_group_placement_and_reservations.sql
\ir ../../supabase/migrations/20261120121020_preserve_linked_plate_score_sources.sql
\ir ../../supabase/migrations/20261120121030_reviewed_main_native_draw_results.sql
\ir ../../supabase/migrations/20261201125348_skip_automatic_placement_court_slots.sql
\ir ../../supabase/migrations/20261201130935_plan_tournament_courts_before_draw_publication.sql
\ir ../../supabase/migrations/20261201132336_scope_event_timetable_to_organisation_hosts.sql
\ir ../../supabase/migrations/20261201141818_edit_saved_knockout_opening_pairings.sql
\ir ../../supabase/migrations/20260903105500_division_seeding_ranking_source.sql
ALTER TABLE public.tournament_divisions ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS gender text, ADD COLUMN IF NOT EXISTS format text;
ALTER TABLE public.players ADD COLUMN approved boolean DEFAULT true,ADD COLUMN account_type text DEFAULT 'player',
  ADD COLUMN rankedin_id text;
CREATE VIEW public.players_public AS SELECT id,name,approved,account_type FROM public.players WHERE approved AND account_type='player';
\ir ../../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../../supabase/migrations/20261203082646_native_circuit_ranking_editions.sql
\ir ../../supabase/migrations/20261203074024_native_sapa_draw_seeding.sql
\ir ../../supabase/migrations/20261207053608_tournament_manager_reviewed_group_qualification.sql
CREATE FUNCTION pg_temp.expect_denied(query text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 BEGIN EXECUTE query; EXCEPTION WHEN insufficient_privilege THEN RETURN; END;
 RAISE EXCEPTION 'Expected permission denial: %',query;
END $$;
\ir fixtures.generated.sql
\ir event-year-licences.sql
\ir host-draw-preparation.sql
\ir host-rotation-preparation.sql
\ir host-group-qualification.sql
\ir host-rotation-results.sql
\ir host-ranked-qualification.sql
\ir host-rotation-schedule.sql
\ir host-private-rotation-schedule.sql
\ir host-event-schedule.sql
\ir host-opening-pairing.sql
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
-- The Nationals scenario has no team league. Provide the unchanged public
-- directory and league-projection interfaces used by the schedule reader.
RESET ROLE;
ALTER TABLE public.calendar ADD COLUMN rankedin_id text,ADD COLUMN is_league boolean,
  ADD COLUMN registration_access text,ADD COLUMN sanction_status text,
  ADD COLUMN rankedin_url text,ADD COLUMN cancelled_at timestamptz,ADD COLUMN is_quick_event boolean,
  ADD COLUMN is_weekly boolean,ADD COLUMN sapa_status text,ADD COLUMN allow_payments boolean;
ALTER TABLE public.event_registrations ADD COLUMN is_test boolean;
CREATE TABLE private.native_team_leagues(event_id bigint PRIMARY KEY,state text,teams jsonb,pools jsonb);
CREATE FUNCTION public.get_public_native_team_league_with_pools(bigint) RETURNS jsonb
LANGUAGE sql STABLE AS $$ SELECT NULL::jsonb $$;
\ir ../../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../../mobile/supabase/migrations/20261201142649_preserve_published_event_points_award_labels.sql
\ir ../../supabase/migrations/20261203104104_native_player_ranking_breakdowns.sql
\ir ../../supabase/migrations/20261203110807_admin_native_ranking_award_planner.sql
\ir ../../supabase/migrations/20261203110833_admin_native_ranking_award_confirmation.sql
\ir ../../supabase/migrations/20261203113122_native_sapa_edition_from_awards_calculator.sql
\ir ../../supabase/migrations/20261203113136_publish_native_sapa_edition_from_awards.sql
-- Hosted organiser and Auth columns used by the transactional importer.
ALTER TABLE public.organisations ADD COLUMN slug text UNIQUE, ADD COLUMN name text, ADD COLUMN contact_email text;
ALTER TABLE auth.users ADD COLUMN email_confirmed_at timestamptz, ADD COLUMN deleted_at timestamptz,
  ADD COLUMN banned_until timestamptz, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.admin_sidebar_permissions(email text PRIMARY KEY);
\ir nationals.generated.sql
\ir public-native-draw-visibility.sql
\ir live-score.sql
\ir reviewed-fixed-pair-results.sql
ROLLBACK;
