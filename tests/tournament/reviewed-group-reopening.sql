-- Included after official qualification in the disposable composed tournament fixture.
\if :{?group_reopening_migration}
\else
  \set group_reopening_migration supabase/migrations/20261210092136_reopen_unstarted_group_qualification.sql
\endif
do $$ begin
  if current_database()<>'fourm_prod_finish_fixture'
    or to_regclass('pg_temp.group_tie_fixture_receipts') is null
    or to_regprocedure('pg_temp.group_tie_fixture_qualify(integer,integer)') is null then
    raise exception 'Include this only inside the disposable composed group tournament fixture';
  end if;
end $$;
\i :group_reopening_migration

do $$ begin
  assert has_function_privilege('authenticated','public.tm_review_group_reopening(bigint,uuid,uuid)','execute');
  assert has_function_privilege('authenticated','public.tm_reopen_group_qualification(bigint,uuid,uuid,text,text)','execute');
  assert not has_function_privilege('anon','public.tm_review_group_reopening(bigint,uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.tm_reopen_group_qualification(bigint,uuid,uuid,text,text)','execute');
end $$;

savepoint reopening_scenario;
update public.calendar set end_date=(now() at time zone 'Africa/Johannesburg')::date+1 where id=940053;
insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,
  match_duration_minutes,minimum_break_minutes,is_active)
values (940053,(now() at time zone 'Africa/Johannesburg')::date+1,'08:00','18:00',3,45,10,true);

-- Represent the materialised public booking and a separate unpublished move.
create temp view current_group_reopening_bookings as
select test_fixture.draw_object(21407)::text match_key,test_fixture.draw_object(21401)::text group_key,
  test_fixture.draw_object(21100)::text||':future:r1-m1' virtual_key,
  jsonb_build_object('court_name','Court 2','pinned',true,
    'scheduled_start',play_date||'T10:05:00+02:00','scheduled_end',play_date||'T10:50:00+02:00') published,
  jsonb_build_object('court_name','Court 3','pinned',false,
    'scheduled_start',play_date||'T11:30:00+02:00','scheduled_end',play_date||'T12:15:00+02:00') draft,
  jsonb_build_object('court_name','Court 1','pinned',false,
    'scheduled_start',event.start_date||'T08:00:00+02:00','scheduled_end',event.start_date||'T08:45:00+02:00') group_booking
from public.event_play_days day join public.calendar event on event.id=day.event_id where event.id=940053;

update public.draw_matches m set status='scheduled',court_name=booking.published->>'court_name',
  scheduled_start=(booking.published->>'scheduled_start')::timestamptz,
  scheduled_end=(booking.published->>'scheduled_end')::timestamptz
from current_group_reopening_bookings booking where m.id::text=booking.match_key;
update public.draw_matches m set court_name=booking.group_booking->>'court_name',
  scheduled_start=(booking.group_booking->>'scheduled_start')::timestamptz,
  scheduled_end=(booking.group_booking->>'scheduled_end')::timestamptz
from current_group_reopening_bookings booking where m.id::text=booking.group_key;
insert into public.tournament_schedules(event_id,revision,source_fingerprint,assignments,fixtures,settings,status,
  published_assignments,published_revision)
select 940053,2,public.tm_source_fingerprint(940053),jsonb_build_object(match_key,draft,group_key,group_booking),
  jsonb_build_array(jsonb_build_object('id',match_key,'draw_id',test_fixture.draw_object(21100)),
    jsonb_build_object('id',group_key,'draw_id',test_fixture.draw_object(21100))),
  '{"rest":10}'::jsonb,'draft',jsonb_build_object(match_key,published,group_key,group_booking),1
from current_group_reopening_bookings;

insert into group_tie_fixture_receipts
select 'groups-before-reopen',jsonb_agg(to_jsonb(m) order by m.id)
from public.draw_matches m where m.draw_id=test_fixture.draw_object(21100) and m.stage='group';

create function pg_temp.group_reopening_review(p_organisation uuid default test_fixture.draw_object(101))
returns jsonb language sql as $$
  select public.tm_review_group_reopening(940053,test_fixture.draw_object(21100),p_organisation)
$$;
create function pg_temp.group_reopening_confirm(p_organisation uuid default test_fixture.draw_object(101))
returns jsonb language sql as $$
  select public.tm_reopen_group_qualification(940053,test_fixture.draw_object(21100),p_organisation,
    payload->>'reviewToken','Group score corrected against the signed scorecard')
  from group_tie_fixture_receipts where label='reopening-review'
$$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($q$
  select pg_temp.group_tie_fixture_score(2,1,'[{"games":[6,4]},{"games":[6,3]}]','Signed scorecard had the opposite winner')
$q$,'P0001');
insert into group_tie_fixture_receipts values ('reopening-review',pg_temp.group_reopening_review());
do $$ begin
  assert (select payload->>'eventId'='940053' and payload->>'drawId'=test_fixture.draw_object(21100)::text
    and payload->>'matchCount'='1' and payload->>'publishedBookingCount'='1'
    and nullif(payload->>'reviewToken','') is not null from group_tie_fixture_receipts where label='reopening-review');
end $$;

select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_review()','42501');
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','42501');
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_review()','42501');
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_review(null)','42501');
select test_fixture.expect_state('select pg_temp.group_reopening_confirm(null)','42501');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_review()','42501');
select test_fixture.claims(5,5) as claims \gset
do $$ begin assert nullif(pg_temp.group_reopening_review(null)->>'reviewToken','') is not null; end $$;
reset role;

savepoint platform_reopen;
set local role authenticated;
select test_fixture.claims(5,5) as claims \gset
do $$
declare review jsonb:=pg_temp.group_reopening_review(null);
begin
  assert public.tm_reopen_group_qualification(940053,test_fixture.draw_object(21100),null,
    review->>'reviewToken','Platform scorecard correction')->'reopened'='true'::jsonb;
end $$;
reset role;
rollback to savepoint platform_reopen;

savepoint changed_reopen_booking;
update public.tournament_schedules set revision=revision+1 where event_id=940053;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','40001');
reset role;
rollback to savepoint changed_reopen_booking;

savepoint custom_elimination_settings;
update public.draw_matches set notes='Organiser court briefing' where id=test_fixture.draw_object(21407);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_review()','40001');
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','40001');
reset role;
rollback to savepoint custom_elimination_settings;
update public.draw_matches set is_featured=true where id=test_fixture.draw_object(21407);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_review()','40001');
reset role;
rollback to savepoint custom_elimination_settings;

savepoint fully_published_timetable;
update public.tournament_schedules set status='published',published_revision=revision,assignments=published_assignments
where event_id=940053;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_reopen_group_qualification(940053,test_fixture.draw_object(21100),test_fixture.draw_object(101),
  pg_temp.group_reopening_review()->>'reviewToken','Repair the qualifier on the fully published timetable');
reset role;
do $$ begin
  assert (select schedule.status='published' and schedule.revision=3 and schedule.published_revision=schedule.revision
    and schedule.assignments=schedule.published_assignments
    and schedule.published_assignments=jsonb_build_object(b.virtual_key,b.published,b.group_key,b.group_booking)
    from public.tournament_schedules schedule cross join current_group_reopening_bookings b where schedule.event_id=940053);
end $$;
rollback to savepoint fully_published_timetable;

savepoint already_playing;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.native_manage_organisation_draw(test_fixture.draw_object(101),940053,d.id,d.updated_at,'live',m.id,m.updated_at)
from public.draw_matches m join public.draws d on d.id=m.draw_id where m.id=test_fixture.draw_object(21407);
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','40001');
select public.native_manage_organisation_draw(test_fixture.draw_object(101),940053,d.id,d.updated_at,'live',m.id,m.updated_at)
from public.draw_matches m join public.draws d on d.id=m.draw_id where m.id=test_fixture.draw_object(21407);
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','40001');
reset role;
rollback to savepoint already_playing;

savepoint score_or_outside_route;
insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games)
values(test_fixture.draw_object(21407),1,1,0);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','40001');
reset role;
rollback to savepoint score_or_outside_route;
update public.draw_matches set winner_to_match_id=test_fixture.draw_object(21407),winner_to_slot=1
where id=test_fixture.draw_object(21401);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','40001');
reset role;
rollback to savepoint score_or_outside_route;

savepoint already_finalised;
insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by)
values(test_fixture.draw_object(253),940053,public.tm_result_fingerprint(test_fixture.draw_object(253)),test_fixture.actor(5));
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select pg_temp.group_reopening_confirm()','40001');
reset role;
rollback to savepoint already_finalised;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
insert into group_tie_fixture_receipts values ('reopened',pg_temp.group_reopening_confirm());
reset role;

do $$ begin
  assert (select payload->>'eventId'='940053' and payload->>'drawId'=test_fixture.draw_object(21100)::text
    and payload->'reopened'='true'::jsonb and payload->>'matchCount'='1'
    from group_tie_fixture_receipts where label='reopened');
  assert not exists(select from public.draw_matches where id=test_fixture.draw_object(21407));
  assert (select payload=(select jsonb_agg(to_jsonb(m) order by m.id)
    from public.draw_matches m where m.draw_id=test_fixture.draw_object(21100) and m.stage='group')
    from group_tie_fixture_receipts where label='groups-before-reopen');
  assert (select schedule.assignments=jsonb_build_object(b.virtual_key,b.draft,b.group_key,b.group_booking)
    and schedule.published_assignments=jsonb_build_object(b.virtual_key,b.published,b.group_key,b.group_booking)
    and schedule.published_revision=1 and schedule.status='draft'
    and schedule.fixtures @> jsonb_build_array(jsonb_build_object('id',b.virtual_key,'draw_id',test_fixture.draw_object(21100)))
    and not schedule.fixtures @> jsonb_build_array(jsonb_build_object('id',b.match_key))
    from public.tournament_schedules schedule cross join current_group_reopening_bookings b where schedule.event_id=940053);
  assert exists(select from public.tournament_audit where event_id=940053 and actor=test_fixture.actor(1)
    and details->>'reason'='Group score corrected against the signed scorecard');
end $$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select pg_temp.group_tie_fixture_score(2,1,'[{"games":[6,4]},{"games":[6,3]}]','Signed scorecard had the opposite winner');
select pg_temp.group_tie_fixture_qualify(1,8);
do $$ begin
  assert not public.native_can_remove_reviewed_match_booking(test_fixture.draw_object(101),940053);
end $$;
reset role;

do $$ begin
  assert (select m.status='scheduled' and m.entry_one_id=test_fixture.draw_object(21301)
    and m.entry_two_id=test_fixture.draw_object(21304) and m.court_name='Court 2'
    and m.scheduled_start=(b.published->>'scheduled_start')::timestamptz
    from public.draw_matches m cross join current_group_reopening_bookings b where m.id=test_fixture.draw_object(21408));
  assert (select schedule.assignments=jsonb_build_object(test_fixture.draw_object(21408)::text,b.draft,b.group_key,b.group_booking)
    and schedule.published_assignments=jsonb_build_object(test_fixture.draw_object(21408)::text,b.published,b.group_key,b.group_booking)
    and schedule.status='draft' and schedule.revision=4 and schedule.published_revision=1
    from public.tournament_schedules schedule cross join current_group_reopening_bookings b where schedule.event_id=940053);
end $$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$
declare
  organisation constant uuid:=test_fixture.draw_object(101);
  division constant uuid:=test_fixture.draw_object(253);
  proof jsonb;
  finish_review jsonb;
begin
  assert pg_temp.group_tie_fixture_score(8,1,'[{"games":[6,4]},{"games":[7,5]}]')->>'winner_entry_id'
    =test_fixture.draw_object(21301)::text;
  proof:=public.tm_host_division_finalisation(organisation,940053,division);
  assert nullif(proof->>'fingerprint','') is not null;
  assert public.tm_host_division_finalisation(organisation,940053,division,proof->>'fingerprint')=proof;
  finish_review:=public.tm_review_tournament_finish(940053,organisation);
  assert finish_review#>'{divisions,0,finalised}'='true'::jsonb;
  assert finish_review->>'state'='before-end-date';
end $$;
reset role;

rollback to savepoint reopening_scenario;
\echo Reviewed group qualification reopened, corrected, rebuilt with both bookings preserved, and finalised.
