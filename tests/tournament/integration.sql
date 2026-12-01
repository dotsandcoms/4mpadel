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
\ir nationals.generated.sql
ROLLBACK;
