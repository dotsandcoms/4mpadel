-- Run from the repository root to load the synthetic Nationals and readiness reports.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_event_awards_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or exists (select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_event_awards_test database';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
\ir rehearsal-nationals-seeded-draws.sql

set local role authenticated;
select pg_temp.nationals_availability();
select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0));
reset role;
update public.calendar set is_visible=true where id=9981;
set local role authenticated;
select pg_temp.publish_nationals_draws();
select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1));
select pg_temp.score_nationals();
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.finalise_nationals();
reset role;
select pg_temp.assert_nationals_results();
update public.calendar set event_status='finished' where id=9981;

\ir rehearsal-nationals-native-awards.sql

-- Separate public points-sheet prerequisite for the next release, applied only to this disposable fixture.
\ir ../../mobile/supabase/migrations/20261201142649_preserve_published_event_points_award_labels.sql
set local role anon;
do $$
declare sheet jsonb:=public.get_event_points_sheet(9981);
begin
  assert jsonb_array_length(sheet->'divisions')=1 and jsonb_array_length(sheet#>'{divisions,0,rows}')=94;
  assert (select count(*) from jsonb_array_elements(sheet#>'{divisions,0,rows}') award
    where award->>'position'='Winner (1st)' and award->>'points'='2600')=2;
end $$;
reset role;

\set readiness_query `cat scripts/check-tournament-rehearsal.sql`
create temporary view awards_readiness as :readiness_query
do $$ begin
  assert (select r.found=10 and r.required=10 and r.phase_ready from awards_readiness r where r.phase='Seeding and awards'),
    (select r.issues::text from awards_readiness r where r.phase='Seeding and awards');
  assert (select count(*) from public.draws where event_id=9981 and scoring_rules#>>'{native_seed_edition,editionRevision}'='1')=4;
  assert (select count(*) from public.tournament_finalisations f where f.event_id=9981
    and f.fingerprint=public.tm_result_fingerprint(f.division_id))=4;
end $$;
rollback;
\echo 'Staging Nationals seeding, scores, awards and native ranking publication fixture passed'
