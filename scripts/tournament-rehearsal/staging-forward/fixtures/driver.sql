-- Run from the repository root against an empty local PostgreSQL database.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_rehearsal_finish_tournament_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture',true) is distinct from 'on')
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_finish_tournament_test database';
  end if;
end $$;
begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';
\ir rehearsal-nationals-seeded-draws.sql

-- Mirror the existing hosted Calendar status constraint and Stage 10 dependencies.
alter table public.calendar add constraint calendar_event_status_check check(event_status in ('active','cancelled'));
create table public.native_draw_announcements (
  id uuid primary key,event_id bigint not null references public.calendar(id),
  division_id uuid references public.tournament_divisions(id),draw_id uuid references public.draws(id),
  is_active boolean not null default true,check(draw_id is null or division_id is not null)
);
alter table public.native_draw_announcements enable row level security;
create policy "Public read native draw announcements" on public.native_draw_announcements for select
using (is_active and exists(select from public.draws d where d.event_id=native_draw_announcements.event_id
  and d.status in ('published','in_progress','completed')));
grant select on public.native_draw_announcements to anon,authenticated;
grant select (id,event_name,start_date,is_visible,event_status,cancelled_at,registration_access,sanction_status)
  on public.calendar to anon,authenticated;
grant select on public.tournament_divisions to anon,authenticated;
\ir ../../scripts/tournament-rehearsal/10-public-tournament-readback.sql

savepoint no_finish_attestation;
set local fourm.rehearsal_target='';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/finish-tournament.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to no_finish_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Tournament completion without staging attestation');

create temp table finish_install_check as
select (select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c) calendar,
  (select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r) entries,
  (select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d) draws;
\ir ../../scripts/tournament-rehearsal/event-manager-licence-readback.sql
\ir ../../supabase/migrations/20261208074137_organiser_scoring_access.sql
\ir ../../scripts/tournament-rehearsal/finish-tournament.sql
do $$ begin
  assert not exists(select from private.tournament_finishes);
  assert (select calendar=(select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c)
    and entries=(select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r)
    and draws=(select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d) from finish_install_check);
  assert not has_table_privilege('authenticated','private.tournament_finishes','SELECT,INSERT,UPDATE,DELETE');
  assert not has_function_privilege('anon','public.tm_review_tournament_finish(bigint,uuid)','EXECUTE');
  assert not has_function_privilege('service_role','public.tm_finish_reviewed_tournament(bigint,uuid,text)','EXECUTE');
  assert has_function_privilege('authenticated','public.tm_host_scoring_access(uuid,bigint,text,jsonb)','EXECUTE');
  assert has_function_privilege('authenticated','public.event_license_status(bigint,bigint[])','EXECUTE');
end $$;
savepoint overlap_finish;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/finish-tournament.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to overlap_finish;
select pg_temp.expect_state(:'expected_failure','55000','Overlapping tournament completion');

update public.calendar set end_date=(now() at time zone 'Africa/Johannesburg')::date where id=9981;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.nationals_availability();
select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0)) is not null as draft_saved \gset
do $$ begin assert pg_temp.host_timetable('snapshot')->'tournamentFinish'='null'::jsonb; end $$;
reset role;
update public.calendar set is_visible=true where id=9981;
set local role authenticated;
select pg_temp.publish_nationals_draws();
select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1)) is not null as timetable_published \gset
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select public.tm_host_division_finalisation(pg_temp.actor_id(101),9981,
  (select division_id from expected_results limit 1))$$,'P0001','Resolve every match');
select pg_temp.score_nationals();
reset role;
select pg_temp.assert_nationals_results();

savepoint unfinished_rotation;
insert into public.tournament_divisions(id,event_id,name,sort_order,is_active,entry_fee,format)
values ('98100000-0000-4000-8000-000000000998',9981,'Fictional rotation',99,true,0,'americano');
insert into public.draws(id,event_id,division_id,draw_kind,format,status)
values ('98100000-0000-4000-8000-000000000999',9981,'98100000-0000-4000-8000-000000000998','main','americano','in_progress');
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select public.tm_host_division_finalisation(pg_temp.actor_id(101),9981,
  '98100000-0000-4000-8000-000000000998')$$,'P0001','Complete the rotation before finalising this division');
reset role;
rollback to unfinished_rotation;

create function pg_temp.finish_review() returns jsonb language sql as $$
  select public.tm_review_tournament_finish(9981,pg_temp.actor_id(101));
$$;
create function pg_temp.finish_confirm(token text) returns jsonb language sql as $$
  select public.tm_finish_reviewed_tournament(9981,pg_temp.actor_id(101),token);
$$;
create temp table finish_evidence(label text primary key,review jsonb);
grant select,insert on finish_evidence to authenticated;

set local role authenticated;
select pg_temp.claims(2,'foreign-owner@example.test',2) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.finish_review()$$,'42501');
select pg_temp.schedule_error($$select public.tm_review_tournament_finish(9981,pg_temp.actor_id(102))$$,'42501');
select pg_temp.claims(4,'scorer@example.test',5) as fixture_claims \gset
select pg_temp.schedule_error($$select public.tm_review_tournament_finish(9981)$$,'42501');
do $$ begin assert not (public.tm_snapshot(9981) ? 'tournamentFinish'); end $$;
select pg_temp.claims(1,'organiser@example.test',4) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.finish_review()$$,'42501');
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
do $$
declare
  division uuid;
  reviewed jsonb;
begin
  assert pg_temp.finish_review()->>'state'='needs-finalisation';
  assert pg_temp.host_timetable('snapshot')->'tournamentFinish'='{"finishedAt":null}'::jsonb;
  for division in select distinct division_id from expected_results order by division_id loop
    reviewed:=public.tm_host_division_finalisation(pg_temp.actor_id(101),9981,division);
    assert reviewed->>'divisionId'=division::text and reviewed->>'eventId'='9981';
    assert public.tm_host_division_finalisation(pg_temp.actor_id(101),9981,division,reviewed->>'fingerprint')=reviewed;
  end loop;
  assert jsonb_array_length(pg_temp.host_timetable('snapshot')->'finalisations')=4;
  assert pg_temp.finish_review()->>'state'='ready';
  assert jsonb_array_length(pg_temp.finish_review()->'divisions')=4;
end $$;
insert into finish_evidence values ('organiser',pg_temp.finish_review());
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
insert into finish_evidence values ('staff',public.tm_review_tournament_finish(9981));
reset role;

savepoint stale_finish;
set local role authenticated;
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.reviewed_staff_result(pg_temp.match_review(r.match_id),r.score||jsonb_build_object(
  'reason','Cross-check the signed scorecard','sets',jsonb_set(r.score->'sets','{1,games}',
    case when r.score#>>'{sets,0,games,0}'='6' then '[6,2]'::jsonb else '[2,6]'::jsonb end)))
from expected_results r order by division_order,match_order limit 1;
select pg_temp.finalise_nationals();
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.finish_confirm(review->>'reviewToken') from finish_evidence
  where label='organiser'$$,'40001','changed');
reset role;
rollback to stale_finish;

savepoint cancelled_finish;
update public.calendar set event_status='cancelled',cancelled_at=now() where id=9981;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.finish_confirm(review->>'reviewToken') from finish_evidence
  where label='organiser'$$,'42501');
reset role;
rollback to cancelled_finish;

set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',4) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.finish_confirm(review->>'reviewToken') from finish_evidence
  where label='organiser'$$,'42501');
reset role;

-- Award on the actual final day. Before the explicit finish, both public and
-- edition gates must withhold awards even though every score and point is saved.
create temp table award_scope as
select d.event_id,d.division_id,d.id draw_id,fixture->'awardReference' reference
from nationals_scheduling_fixture join public.draws d on d.division_id=(fixture#>>'{awardReference,divisionId}')::uuid and d.draw_kind='main';
grant select on award_scope to authenticated;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select public.review_admin_native_ranking_awards(event_id,division_id,draw_id,reference->'overrides')
  from award_scope$$,'42501');
select pg_temp.claims(6,'platform@example.test',7) as fixture_claims \gset
insert into finish_evidence select 'awards',public.review_admin_native_ranking_awards(event_id,division_id,draw_id,reference->'overrides') from award_scope;
insert into finish_evidence select 'awarded',public.confirm_admin_native_ranking_awards(
  event_id,division_id,draw_id,(review->>'reviewToken')::uuid) from award_scope,finish_evidence where label='awards';
reset role;
do $$ begin
  assert (select review->>'awardCount'='94' from finish_evidence where label='awarded');
  assert not exists(select from private.tournament_finishes);
  assert (select private.native_breakdown_event(event_id,division_id::text,(now() at time zone 'Africa/Johannesburg')::date) is null from award_scope);
end $$;
set local role anon;
do $$ begin assert public.get_event_points_sheet(9981) is null; end $$;
reset role;

create temp table finish_calendar_before as select to_jsonb(c) payload from public.calendar c where c.id=9981;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.finish_confirm(review->>'reviewToken') from finish_evidence
  where label='staff'$$,'40001');
insert into finish_evidence select 'finished',pg_temp.finish_confirm(review->>'reviewToken') from finish_evidence where label='organiser';
do $$ begin
  assert (select review->>'state'='finished' and review->>'finishedAt' is not null from finish_evidence where label='finished');
  assert (select pg_temp.finish_confirm(review->>'reviewToken')=(select review from finish_evidence where label='finished')
    from finish_evidence where label='organiser');
  assert pg_temp.finish_review()->>'state'='finished';
  assert pg_temp.host_timetable('snapshot')#>>'{tournamentFinish,finishedAt}' is not null;
  assert jsonb_array_length(public.get_event_points_sheet(9981)#>'{divisions,0,rows}')=94;
end $$;
reset role;
do $$ begin
  assert (select to_jsonb(c)=(select payload from finish_calendar_before) from public.calendar c where c.id=9981);
  assert (select count(*) from public.tournament_audit where event_id=9981 and action='tournament.finished')=1;
  assert (select private.native_breakdown_event(event_id,division_id::text,(now() at time zone 'Africa/Johannesburg')::date)->>'source'='native' from award_scope);
end $$;
set local role anon;
do $$ begin assert jsonb_array_length(public.get_event_points_sheet(9981)#>'{divisions,0,rows}')=94; end $$;
reset role;

savepoint rescheduled_finish;
update public.calendar set end_date=(now() at time zone 'Africa/Johannesburg')::date+1 where id=9981;
do $$ begin
  assert (select private.native_breakdown_event(event_id,division_id::text,(now() at time zone 'Africa/Johannesburg')::date) is null from award_scope);
end $$;
set local role anon;
do $$ begin assert public.get_event_points_sheet(9981) is null; end $$;
reset role;
rollback to rescheduled_finish;

savepoint rechecked_finish;
set local role authenticated;
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.reviewed_staff_result(pg_temp.match_review(r.match_id),r.score||jsonb_build_object(
  'reason','Cross-check the signed scorecard','sets',jsonb_set(r.score->'sets','{1,games}',
    case when r.score#>>'{sets,0,games,0}'='6' then '[6,2]'::jsonb else '[2,6]'::jsonb end)))
from expected_results r join award_scope a on a.division_id=r.division_id order by r.match_order limit 1;
set local role anon;
do $$ begin assert public.get_event_points_sheet(9981) is null; end $$;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
do $$
declare division uuid:=(select division_id from award_scope);
begin
  assert pg_temp.finish_review()->>'state'='finished';
  assert public.get_event_points_sheet(9981) is null;
  perform public.tm_host_division_finalisation(pg_temp.actor_id(101),9981,division,
    public.tm_host_division_finalisation(pg_temp.actor_id(101),9981,division)->>'fingerprint');
  assert jsonb_array_length(public.get_event_points_sheet(9981)#>'{divisions,0,rows}')=94;
end $$;
set local role anon;
do $$ begin assert jsonb_array_length(public.get_event_points_sheet(9981)#>'{divisions,0,rows}')=94; end $$;
reset role;
do $$ begin
  assert (select count(*) from public.player_ranking_points where event_id=9981)=94;
  assert (select count(*) from public.tournament_audit where event_id=9981 and action='tournament.finished')=1;
end $$;
rollback to rechecked_finish;
\set forward_fixed_draw_migration ../reviewed/staging-fixed-draw-forward.sql
\i ../fixtures/same-day-draw-bridge-fixture.sql
\set staging_scorer_finish_migration ../reviewed/staging-scorer-finish.sql
\i ../fixtures/staging-scorer-finish-fixture.sql
\i ../fixtures/enrolled-public-points.sql
\set staging_group_ties_migration ../reviewed/staging-group-ties-body.sql
\set staging_group_ties_fixture ../fixtures/staging-group-ties.sql
\set staging_group_reopening_migration ../reviewed/staging-group-reopening-body.sql
\set staging_group_reopening_fixture ../fixtures/staging-group-reopening.sql
\i ../fixtures/group-qualification-connector.sql
rollback;
\echo 'Staging organiser finalisation and same-day public points fixture passed'
