-- Included immediately after qualification in the disposable composed fixture.
do $$ begin
  assert to_regclass('pg_temp.published_qualifier_reservations') is not null;
  assert (select schedule.status='published' and schedule.revision=before_qualification.published_revision+1
    and schedule.published_revision=schedule.revision
    and schedule.published_assignments=before_qualification.assignments and schedule.assignments=schedule.published_assignments
    and schedule.source_fingerprint=public.tm_source_fingerprint(940051)
    from public.tournament_schedules schedule cross join published_qualifier_reservations before_qualification
    where schedule.event_id=940051), 'Qualification must materialise the reserved bookings and keep the published revision editable';
end $$;

savepoint booking_after_qualification;
create temp table qualified_booking_state as
select to_jsonb(s) timetable,to_jsonb(m) target,
  (select jsonb_agg(to_jsonb(other) order by other.id) from public.draw_matches other
    where other.draw_id=m.draw_id and other.id<>m.id) unrelated
from public.tournament_schedules s cross join public.draw_matches m
where s.event_id=940051 and m.id=test_fixture.draw_object(10203);

create function pg_temp.change_qualified_booking(p_revision integer,p_booking jsonb default null)
returns jsonb language plpgsql as $$
declare d public.draws; m public.draw_matches;
begin
  select * into strict m from public.draw_matches where id=test_fixture.draw_object(10203);
  select * into strict d from public.draws where id=m.draw_id and event_id=940051;
  if p_booking is null then
    return public.native_remove_reviewed_match_booking(test_fixture.draw_object(101),940051,d.id,d.updated_at,
      m.id,m.updated_at,p_revision);
  end if;
  return public.native_rebook_reviewed_match_booking(test_fixture.draw_object(101),940051,d.id,d.updated_at,
    m.id,m.updated_at,p_revision,p_booking);
end $$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert public.native_can_remove_reviewed_match_booking(test_fixture.draw_object(101),940051);
end $$;
select test_fixture.expect_state('select pg_temp.change_qualified_booking(1)','40001');
reset role;

do $$ begin
  assert (select original.timetable=to_jsonb(s) and original.target=to_jsonb(m)
    from qualified_booking_state original cross join public.tournament_schedules s cross join public.draw_matches m
    where s.event_id=940051 and m.id=test_fixture.draw_object(10203)), 'A stale revision must leave the booking untouched';
end $$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert pg_temp.change_qualified_booking(2) @> '{"status":"removed","scheduleRevision":3,"publishedRevision":3}';
end $$;
reset role;

do $$ begin
  assert (select m.status='pending' and m.court_name is null and m.scheduled_start is null and m.scheduled_end is null
    from public.draw_matches m where m.id=test_fixture.draw_object(10203));
  assert (select schedule.assignments=schedule.published_assignments
    and schedule.published_assignments=(original.timetable->'published_assignments')-test_fixture.draw_object(10203)::text
    from public.tournament_schedules schedule cross join qualified_booking_state original where schedule.event_id=940051);
end $$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert pg_temp.change_qualified_booking(3,jsonb_build_object('court_name','Court 2',
    'scheduled_start',current_date||'T10:10:00+02:00','scheduled_end',current_date||'T10:55:00+02:00'))
    @> '{"status":"rebooked","scheduleRevision":4,"publishedRevision":4}';
end $$;
reset role;

do $$ begin
  assert (select m.status='scheduled' and m.court_name='Court 2'
    and m.scheduled_start=(current_date||'T10:10:00+02:00')::timestamptz
    and m.scheduled_end=(current_date||'T10:55:00+02:00')::timestamptz
    and original.unrelated=(select jsonb_agg(to_jsonb(other) order by other.id) from public.draw_matches other
      where other.draw_id=m.draw_id and other.id<>m.id)
    from public.draw_matches m cross join qualified_booking_state original where m.id=test_fixture.draw_object(10203));
  assert (select schedule.status='published' and schedule.revision=4 and schedule.published_revision=4
    and schedule.assignments=schedule.published_assignments
    and schedule.published_assignments->(test_fixture.draw_object(10203)::text)->>'court_name'='Court 2'
    and schedule.published_assignments-test_fixture.draw_object(10203)::text
      =(original.timetable->'published_assignments')-test_fixture.draw_object(10203)::text
    and schedule.source_fingerprint=public.tm_source_fingerprint(940051)
    from public.tournament_schedules schedule cross join qualified_booking_state original where schedule.event_id=940051);
end $$;

rollback to savepoint booking_after_qualification;
\echo Qualified group scheduling passed, including immediate reviewed removal and rebooking of one published match.
