-- Run from the repository root to load the shared synthetic Nationals generator.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_event_results_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth', 'private'))
    or exists (select from pg_class where relnamespace = 'public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_event_results_test database';
  end if;
end $$;

begin;
\ir rehearsal-nationals-draws.sql
-- This column already exists on staging and participates in timetable fingerprints.
alter table public.draw_matches add column is_featured boolean not null default false;
\ir ../../scripts/tournament-rehearsal/06-event-scheduling.sql
\ir rehearsal-nationals-schedule.sql

set local role authenticated;
select pg_temp.nationals_availability();
select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0));
reset role;
update public.calendar set is_visible = true where id = 9981;
set local role authenticated;
select pg_temp.publish_nationals_draws();
select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1));
reset role;

insert into auth.users (id,email) values (pg_temp.actor_id(5),'corrections@example.test');
insert into auth.sessions values (pg_temp.session_id(6),pg_temp.actor_id(5),null);
insert into public.tournament_access (event_id,user_id,capabilities) values (9981,pg_temp.actor_id(5),array['corrections']);

create function pg_temp.results_install_baseline() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'draws',(select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d),
    'matches',(select jsonb_agg(to_jsonb(m)-'is_featured' order by m.id) from public.draw_matches m),
    'sets',(select jsonb_agg(to_jsonb(s)-array['entry_one_tiebreak','entry_two_tiebreak','duration_minutes'] order by s.id)
      from public.draw_match_sets s),
    'standings',(select jsonb_agg(to_jsonb(s) order by s.id) from public.draw_standings s),
    'schedule',(select jsonb_agg(to_jsonb(s) order by s.event_id) from public.tournament_schedules s),
    'audit',(select jsonb_agg(to_jsonb(a) order by a.id) from public.tournament_audit a),
    'finalisations',(select jsonb_agg(to_jsonb(f) order by f.division_id) from public.tournament_finalisations f))
$$;
create temporary table results_install_before as select pg_temp.results_install_baseline() as payload;

savepoint results_without_attestation;
set local fourm.rehearsal_target = '';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/07-match-results.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to results_without_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Results installation without staging attestation');

\ir ../../scripts/tournament-rehearsal/07-match-results.sql
do $$
declare signature text;
begin
  assert (select payload from results_install_before) = pg_temp.results_install_baseline(), '07 changed pre-existing fixture rows';
  foreach signature in array array[
    'public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)',
    'public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)',
    'public.tm_record_result(bigint,uuid,timestamptz,jsonb)',
    'public.tm_finalise(bigint,uuid)',
    'public.tm_review_division_finalisation(bigint,uuid)',
    'public.tm_finalise_reviewed_division(bigint,uuid,text)',
    'public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)',
    'public.native_record_reviewed_plate_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)'
  ] loop
    assert has_function_privilege('authenticated',signature,'execute'), signature;
    assert not has_function_privilege('anon',signature,'execute') and not has_function_privilege('service_role',signature,'execute'), signature;
  end loop;
  assert not has_function_privilege('authenticated','private.tm_write_reviewed_fixed_pair_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb,boolean)','execute');
end $$;

savepoint results_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/07-match-results.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to results_overlap;
select pg_temp.expect_state(:'expected_failure','55000','Overlapping results installation');

create temporary table expected_results as
select (d.value->>'id')::uuid division_id, (r.value->>'matchId')::uuid match_id, r.value->'result' score,
  d.ordinality division_order, r.ordinality match_order
from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') with ordinality d(value, ordinality),
  jsonb_array_elements(d.value->'results') with ordinality r(value, ordinality);
create temporary table result_reviews (label text primary key, payload jsonb);
create temporary table result_receipts (match_id uuid primary key, actor_id uuid not null, receipt jsonb not null);
grant select on expected_results, result_reviews to authenticated;
grant select,insert on result_receipts to authenticated;
grant insert,update on result_reviews to authenticated;

create function pg_temp.match_review(match_id uuid, organiser boolean default false) returns jsonb language sql as $$
  with reviewed as materialized (select case when organiser then pg_temp.host_timetable('snapshot') else public.tm_snapshot(9981) end snapshot)
  select jsonb_build_object('draw',d,'match',m) from reviewed
    cross join lateral jsonb_array_elements(snapshot->'matches') m
    join lateral jsonb_array_elements(snapshot->'draws') d on d->>'id' = m->>'draw_id'
  where m->>'id' = match_id::text
$$;
create function pg_temp.reviewed_staff_result(review jsonb, score jsonb, target_event bigint default 9981) returns jsonb language sql as $$
  select public.tm_record_reviewed_result(target_event,(review#>>'{draw,id}')::uuid,(review#>>'{match,id}')::uuid,
    (review#>>'{draw,updated_at}')::timestamptz,(review#>>'{match,updated_at}')::timestamptz,score)
$$;
create function pg_temp.reviewed_host_result(review jsonb, score jsonb, target_event bigint default 9981) returns jsonb language sql as $$
  select public.native_record_reviewed_main_result(pg_temp.actor_id(101),target_event,(review#>>'{draw,id}')::uuid,
    (review#>>'{draw,updated_at}')::timestamptz,(review#>>'{match,id}')::uuid,(review#>>'{match,updated_at}')::timestamptz,score)
$$;
create function pg_temp.reviewed_live_result(review jsonb, score jsonb) returns jsonb language sql as $$
  select public.tm_record_live_score(9981,(review#>>'{draw,id}')::uuid,(review#>>'{match,id}')::uuid,
    (review#>>'{draw,updated_at}')::timestamptz,(review#>>'{match,updated_at}')::timestamptz,score)
$$;

set local role authenticated;
select pg_temp.claims(4,'scorer@example.test',5) as fixture_claims \gset
insert into result_reviews
select 'opening',pg_temp.match_review(match_id)||jsonb_build_object('score',score)
from expected_results where division_order=1 and match_order=1;
reset role;

-- Temporary sibling draft with genuine children proves all child collections honour the staff draw projection.
savepoint private_score_read;
update public.calendar set organiser_interim_payments = '[{"reference":"private-billing-marker"}]' where id=9981;
insert into public.draws(id,event_id,division_id,draw_kind,format,status)
select pg_temp.actor_id(901),9981,division_id,'silver','group_only','draft'
from expected_results where division_order=1 and match_order=1;
insert into public.draw_groups(id,draw_id,name) values (pg_temp.actor_id(902),pg_temp.actor_id(901),'Private draft group');
insert into public.draw_entries(id,draw_id,team_name,player_one_name,group_id,snapshot)
values (pg_temp.actor_id(903),pg_temp.actor_id(901),'Private team','Private name',pg_temp.actor_id(902),'{"email":"private@example.test"}');
insert into public.draw_matches(id,draw_id,stage,group_id,entry_one_id,round_code,round_label,court_name)
values (pg_temp.actor_id(904),pg_temp.actor_id(901),'group',pg_temp.actor_id(902),pg_temp.actor_id(903),'group','Private match','Private Court');
insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games) values (pg_temp.actor_id(904),1,6,2);
insert into public.draw_standings(draw_id,group_id,entry_id,position)
values (pg_temp.actor_id(901),pg_temp.actor_id(902),pg_temp.actor_id(903),1);
set local role authenticated;
do $$
declare snapshot jsonb := public.tm_snapshot(9981);
begin
  assert snapshot->'capabilities'='["results"]'::jsonb and snapshot#>>'{event,is_visible}'='true';
  assert not (snapshot ? 'canCorrectCompletedResults');
  assert jsonb_array_length(snapshot->'draws')=4 and jsonb_array_length(snapshot->'entries')=101;
  assert snapshot->'registrations'='[]'::jsonb and snapshot->'players'='[]'::jsonb and snapshot->'access'='[]'::jsonb;
  assert snapshot->'schedule'='null'::jsonb and snapshot->'sets'='[]'::jsonb and snapshot->'standings'='[]'::jsonb;
  assert snapshot::text !~ 'Private Court|private-billing-marker|private@example.test';
end $$;
reset role;
rollback to private_score_read;

set local role anon;
select pg_temp.schedule_error($$select public.tm_record_reviewed_result(9981,null,null,null,null,'{}')$$,'42501');
reset role;

set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(payload,payload->'score',9982) from result_reviews where label='opening'$$,'42501');
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(jsonb_set(payload,'{draw,updated_at}','"2000-01-01T00:00:00Z"'),
  payload->'score') from result_reviews where label='opening'$$,'40001');
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(jsonb_set(payload,'{match,updated_at}','"2000-01-01T00:00:00Z"'),
  payload->'score') from result_reviews where label='opening'$$,'40001');
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(jsonb_set(payload,'{match,id}',
  (select to_jsonb(match_id) from expected_results where division_order=2 and match_order=1)),payload->'score')
  from result_reviews where label='opening'$$,'40001');
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(payload,payload->'score'||'{"sets":[{"games":[8,1]}]}'::jsonb)
  from result_reviews where label='opening'$$,'P0001','valid set score');
select pg_temp.schedule_error($$select public.tm_finalise(9981,(select division_id from expected_results where division_order=1 and match_order=1))$$,'42501');

select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(payload,payload->'score') from result_reviews where label='opening'$$,'42501');
select pg_temp.schedule_error($$select public.tm_finalise(9981,(select division_id from expected_results where division_order=1 and match_order=1))$$,'P0001');
select pg_temp.schedule_error($$select public.tm_review_division_finalisation(9981,division_id)
  from expected_results where division_order=1 and match_order=1$$,'P0001');
select pg_temp.claims(2,'foreign-owner@example.test',2) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.reviewed_host_result(payload,payload->'score') from result_reviews where label='opening'$$,'42501');
select pg_temp.claims(1,'organiser@example.test',4) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.reviewed_host_result(payload,payload->'score') from result_reviews where label='opening'$$,'42501');
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.reviewed_host_result(payload,payload->'score',9982) from result_reviews where label='opening'$$,'42501');
select pg_temp.claims(4,'scorer@example.test',5) as fixture_claims \gset

-- Use the same legacy Start and reviewed live/final action boundaries as the Results tab.
select public.tm_record_result(9981,(payload#>>'{match,id}')::uuid,(payload#>>'{match,updated_at}')::timestamptz,'{"kind":"live"}')
from result_reviews where label='opening';
insert into result_reviews select 'started',pg_temp.match_review((payload#>>'{match,id}')::uuid) from result_reviews where label='opening';
do $$
declare
  reviewed jsonb := (select payload from result_reviews where label='started');
  receipt jsonb;
begin
  receipt:=pg_temp.reviewed_live_result(reviewed,'{"kind":"live","sets":[{"games":[3,2]}]}');
  assert receipt @> jsonb_build_object('eventId','9981','drawId',reviewed#>>'{draw,id}',
    'matchId',reviewed#>>'{match,id}','status','in_progress') and receipt->>'updatedAt' is not null;
end $$;
select pg_temp.schedule_error($$select pg_temp.reviewed_live_result(payload,'{"kind":"live","sets":[]}')
  from result_reviews where label='started'$$,'40001');
reset role;

set local role authenticated;
do $$
declare
  fixture record;
  reviewed jsonb;
  receipt jsonb;
  organiser boolean;
begin
  for fixture in select * from expected_results order by division_order,match_order loop
    organiser:=fixture.match_order%2=0;
    if organiser then
      perform pg_temp.claims(1,'organiser@example.test',1);
      reviewed:=pg_temp.match_review(fixture.match_id,true);
      receipt:=pg_temp.reviewed_host_result(reviewed,fixture.score);
      assert receipt->>'organisation_id'=pg_temp.actor_id(101)::text
        and receipt->>'event_id'='9981' and receipt->>'draw_id'=reviewed#>>'{draw,id}'
        and receipt->>'match_id'=fixture.match_id::text and receipt->>'status'='completed'
        and receipt->>'winner_entry_id'=fixture.score->>'winner' and receipt->>'updated_at' is not null,
        'Organiser result receipt changed for ' || fixture.match_id;
    else
      perform pg_temp.claims(4,'scorer@example.test',5);
      reviewed:=pg_temp.match_review(fixture.match_id);
      receipt:=pg_temp.reviewed_staff_result(reviewed,fixture.score);
      assert receipt->>'eventId'='9981' and receipt->>'drawId'=reviewed#>>'{draw,id}'
        and receipt->>'matchId'=fixture.match_id::text and receipt->>'status'='completed'
        and receipt->>'winnerEntryId'=fixture.score->>'winner' and receipt->>'updatedAt' is not null,
        'Staff result receipt changed for ' || fixture.match_id;
    end if;
    insert into result_receipts values (fixture.match_id,auth.uid(),receipt);
  end loop;
end $$;
reset role;

do $$ begin
  assert (select count(*) from result_receipts)=113 and (select count(distinct actor_id) from result_receipts)=2;
  assert (select count(*) from result_receipts r join public.draw_matches m on m.id=r.match_id
    where m.status='completed' and m.actual_finish is not null)=113;
  assert (select count(*) from public.tournament_schedules s cross join lateral jsonb_each(s.published_assignments) booking
    join public.draw_matches m on m.id::text=booking.key where s.event_id=9981
    and (m.court_name,m.scheduled_start,m.scheduled_end)=(booking.value->>'court_name',
      (booking.value->>'scheduled_start')::timestamptz,(booking.value->>'scheduled_end')::timestamptz))=113;
  assert (select count(*) from nationals_scheduling_fixture,
    jsonb_array_elements_text(fixture->'automatic') automatic(id) join public.draw_matches m on m.id::text=automatic.id
    where m.status in ('walkover','cancelled') and m.scheduled_start is null)=13;
  assert (select count(*) from public.draw_match_sets s join expected_results r on r.match_id=s.match_id)=226;
  assert not exists (
    select from expected_results r cross join lateral jsonb_array_elements(r.score->'sets') with ordinality expected(value,n)
    left join public.draw_match_sets actual on actual.set_number=expected.n and actual.match_id=r.match_id
    where jsonb_build_array(actual.entry_one_games,actual.entry_two_games) is distinct from expected.value->'games'
  );
  assert not exists (
    select from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') division,
      jsonb_to_recordset(division->'expected') expected(id uuid,status text,winner_entry_id uuid,loser_entry_id uuid)
      left join public.draw_matches m on m.id=expected.id
    where (m.status,m.winner_entry_id,m.loser_entry_id) is distinct from (expected.status,expected.winner_entry_id,expected.loser_entry_id)
  ), 'The reviewed RPCs did not store every expected winner and loser route';
  assert (select count(*) from public.draw_match_audit a join result_receipts r on r.match_id=a.match_id and a.action='score_recorded'
    join auth.users u on u.id=r.actor_id where lower(a.actor_email)=lower(u.email))=113;
end $$;

-- A correction-only delegate can fix an existing set with a reason and cannot replay scores from stale review.
savepoint delegated_correction;
insert into result_reviews select 'opening-finished',to_jsonb(m) from public.draw_matches m
  join expected_results f on f.match_id=m.id where f.division_order=1 and f.match_order=1;
set local role authenticated;
select pg_temp.claims(4,'scorer@example.test',5) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(pg_temp.match_review(match_id),score||'{"reason":"Scorecard corrected"}'::jsonb)
  from expected_results where division_order=1 and match_order=1$$,'42501');
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.schedule_error($$select pg_temp.reviewed_staff_result(pg_temp.match_review(match_id),score)
  from expected_results where division_order=1 and match_order=1$$,'P0001','correction reason');
insert into result_reviews
select 'correction',pg_temp.reviewed_staff_result(pg_temp.match_review(match_id),score||jsonb_build_object(
  'reason','Scorecard corrected', 'sets', case when score#>>'{sets,0,games,0}'='6'
    then '[{"games":[7,6],"tiebreak":[7,5],"duration":45},{"games":[6,4]}]'::jsonb
    else '[{"games":[6,7],"tiebreak":[5,7],"duration":45},{"games":[4,6]}]'::jsonb end))
from expected_results where division_order=1 and match_order=1;
reset role;
do $$ begin
  assert (select m.actual_finish is not distinct from (f.payload->>'actual_finish')::timestamptz
      and m.winner_entry_id::text=f.payload->>'winner_entry_id'
    from result_reviews f join public.draw_matches m on m.id::text=f.payload->>'id' where f.label='opening-finished');
  assert (select s.duration_minutes=45 and greatest(s.entry_one_tiebreak,s.entry_two_tiebreak)=7
    from result_reviews f join public.draw_match_sets s on s.match_id::text=f.payload->>'matchId'
    where f.label='correction' and s.set_number=1);
  assert exists (select from result_reviews f join public.draw_match_audit a on a.match_id::text=f.payload->>'matchId'
    where f.label='correction' and a.action='score_corrected' and a.actor_email='corrections@example.test'
    and a.after_state->>'reason'='Scorecard corrected');
end $$;
rollback to delegated_correction;

-- The organiser completes the exact reviewed match list. The corrections role controls division finalisation.
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
do $$
declare
  snapshot jsonb:=pg_temp.host_timetable('snapshot');
  selected jsonb;
  reviewed jsonb;
  receipt jsonb;
begin
  select d into strict selected from jsonb_array_elements(snapshot->'draws') d
  where (d->>'division_id')::uuid=(select division_id from expected_results where division_order=1 and match_order=1);
  select jsonb_object_agg(m->>'id',jsonb_build_array(m->>'status',m->>'updated_at')) into reviewed
  from jsonb_array_elements(snapshot->'matches') m where m->>'draw_id'=selected->>'id';
  receipt:=public.native_manage_organisation_draw(pg_temp.actor_id(101),9981,(selected->>'id')::uuid,
    (selected->>'updated_at')::timestamptz,'complete',null,null,reviewed);
  assert receipt @> jsonb_build_object('event_id',9981,'draw_id',selected->>'id','action','complete','status','completed');
end $$;

select pg_temp.schedule_error($$select public.tm_review_division_finalisation(9981,division_id)
  from expected_results where division_order=1 and match_order=1$$,'42501');
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.schedule_error($$select public.tm_finalise_reviewed_division(9981,division_id,'previous-reviewed-results')
  from expected_results where division_order=1 and match_order=1$$,'40001');
do $$
declare
  division uuid;
  review jsonb;
  receipt jsonb;
begin
  for division in select distinct division_id from expected_results order by division_id loop
    review:=public.tm_review_division_finalisation(9981,division);
    assert review->>'eventId'='9981' and review->>'divisionId'=division::text and length(review->>'fingerprint')>=32;
    receipt:=public.tm_finalise_reviewed_division(9981,division,review->>'fingerprint');
    assert receipt=review;
    assert public.tm_finalise_reviewed_division(9981,division,review->>'fingerprint')=receipt;
  end loop;
  assert (select count(*) from jsonb_array_elements(public.tm_snapshot(9981)->'finalisations') f where f->>'valid'='true')=4;
end $$;
reset role;

-- A change in the set summary alone invalidates finalisation before the points handoff.
savepoint summary_only_invalidation;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
insert into result_reviews
select 'summary-baseline',pg_temp.reviewed_host_result(pg_temp.match_review(match_id,true),jsonb_build_object(
  'kind','played','winner',score->>'winner','sets','[]'::jsonb,'reason','Confirm the signed set totals',
  'summary',case when score#>>'{sets,0,games,0}'='6' then '[2,0]'::jsonb else '[0,2]'::jsonb end))
from expected_results where division_order=1 and match_order=1;
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
insert into result_reviews
select 'finalised-summary',public.tm_finalise_reviewed_division(9981,division_id,
  public.tm_review_division_finalisation(9981,division_id)->>'fingerprint')
from expected_results where division_order=1 and match_order=1;
do $$ begin
  assert public.tm_snapshot(9981)->>'canCorrectCompletedResults'='true';
end $$;
select pg_temp.reviewed_staff_result(pg_temp.match_review(match_id),jsonb_build_object(
  'kind','played','winner',score->>'winner','sets','[]'::jsonb,'reason','Record the opponent set from the scorecard',
  'summary',case when score#>>'{sets,0,games,0}'='6' then '[2,1]'::jsonb else '[1,2]'::jsonb end))
from expected_results where division_order=1 and match_order=1;
do $$ begin
  assert (select count(*) from jsonb_array_elements(public.tm_snapshot(9981)->'finalisations') f where f->>'valid'='false')=1;
end $$;
select pg_temp.schedule_error($$select public.tm_finalise_reviewed_division(9981,(payload->>'divisionId')::uuid,payload->>'fingerprint')
  from result_reviews where label='finalised-summary'$$,'40001');
reset role;
do $$ begin
  assert (select m.status='completed' and m.winner_entry_id::text=r.payload->>'winner_entry_id'
    and m.result_summary in (array[2,1]::smallint[],array[1,2]::smallint[])
    from result_reviews r join public.draw_matches m on m.id::text=r.payload->>'match_id' where r.label='summary-baseline');
  assert not exists (select from result_reviews r join public.draw_match_sets s on s.match_id::text=r.payload->>'match_id'
    where r.label='summary-baseline');
end $$;
rollback to summary_only_invalidation;

set local role anon;
do $$ begin
  assert (select count(*) from public.draws where event_id=9981 and status='completed')=4;
  assert (select count(*) from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id=9981 and m.status='completed' and m.scheduled_start is not null)=113;
  assert (select count(*) from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
    join public.draws d on d.id=m.draw_id where d.event_id=9981)=226;
end $$;
reset role;
\set readiness_query `cat scripts/check-tournament-rehearsal.sql`
create temporary view results_readiness as :readiness_query
do $$ begin
  assert (select r.found=19 and r.required=21 and not r.phase_ready and r.issues @> '[
      {"interface":"public.tm_qualify_reviewed(bigint,jsonb)","status":"missing"},
      {"interface":"public.tm_host_group_qualification(uuid,bigint,text,jsonb)","status":"missing"}
    ]'::jsonb from results_readiness r where r.phase='Court bookings and results'),
    (select issues::text from results_readiness where phase='Court bookings and results');
  assert (select count(*) from public.tournament_finalisations f where f.event_id=9981 and f.finalised_by=pg_temp.actor_id(5)
    and f.fingerprint=public.tm_result_fingerprint(f.division_id))=4;
  assert (select count(*) from public.tournament_audit where event_id=9981 and action='division.finalised')=4;
  assert not exists (select from public.tournament_audit where event_id=9982);
end $$;
rollback;
\echo 'Staging Nationals reviewed results and division finalisation fixture passed'
