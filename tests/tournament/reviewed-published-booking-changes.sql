-- The surrounding composed fixture and its event times are disposable.
savepoint reviewed_published_booking_changes;

create function test_fixture.change_published_booking(p_event bigint,p_draw integer,p_match integer,p_revision integer,
  p_booking jsonb default null,p_scope integer default 101,p_stale text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.draws; m public.draw_matches;
begin
  select * into strict d from public.draws where id=test_fixture.court_object(p_draw);
  select * into strict m from public.draw_matches where id=test_fixture.court_object(p_match);
  if p_stale='match' then m.updated_at:=m.updated_at-interval '1 second'; end if;
  if p_stale='draw' then d.updated_at:=d.updated_at-interval '1 second'; end if;
  if p_booking is null then
    return public.native_remove_reviewed_match_booking(test_fixture.draw_object(p_scope),p_event,d.id,d.updated_at,m.id,m.updated_at,p_revision);
  end if;
  return public.native_rebook_reviewed_match_booking(test_fixture.draw_object(p_scope),p_event,d.id,d.updated_at,m.id,m.updated_at,p_revision,p_booking);
end $$;

update public.draw_matches set match_duration_minutes=45,not_before=test_fixture.court_time('09:00')
where id=test_fixture.court_object(501);
update public.tournament_schedules set
  assignments=assignments||jsonb_build_object(test_fixture.court_object(503)::text,
    test_fixture.court_booking(3,'11:00','11:45')||'{"pinned":true}'::jsonb),
  published_assignments=published_assignments||jsonb_build_object(test_fixture.court_object(503)::text,
    test_fixture.court_booking(3,'11:00','11:45')||'{"pinned":true}'::jsonb),
  source_fingerprint=public.tm_source_fingerprint(943001)
where event_id=943001;
create temporary table unrelated_bookings as select id,to_jsonb(m) as state from public.draw_matches m
  where id in (test_fixture.court_object(503),test_fixture.court_object(506));

set role authenticated;
select test_fixture.claims(7,7) as claims \gset
do $$ begin
  assert not public.native_can_remove_reviewed_match_booking(test_fixture.draw_object(101),943001);
  assert not public.native_can_remove_reviewed_match_booking(null,943001);
end $$;
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,8,null,null)$$,'42501');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,8)$$,'42501');
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert public.native_can_remove_reviewed_match_booking(test_fixture.draw_object(101),943001);
  assert not public.native_can_remove_reviewed_match_booking(test_fixture.draw_object(102),943001);
  assert not public.native_can_remove_reviewed_match_booking(test_fixture.draw_object(101),943002);
end $$;
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,7)$$,'40001');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,8,null,101,'match')$$,'40001');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,8,null,101,'draw')$$,'40001');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,506,8)$$,'40001');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943002,311,501,8)$$,'42501');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,504,8)$$,'40001');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,313,507,8)$$,'42501');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,505,8)$$,'40001');
reset role;

savepoint conflicting_private_booking;
update public.tournament_schedules set status='draft',assignments=jsonb_set(assignments,
  array[test_fixture.court_object(501)::text],test_fixture.court_booking(1,'10:00','10:45')||'{"pinned":true}'::jsonb)
where event_id=943001;
set role authenticated;
do $$ begin assert not public.native_can_remove_reviewed_match_booking(test_fixture.draw_object(101),943001); end $$;
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,8)$$,'40001');
reset role;
-- A conflicting pinned target is rejected even if old data labels the timetable published.
update public.tournament_schedules set status='published' where event_id=943001;
set role authenticated;
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,8)$$,'40001');
reset role;
rollback to savepoint conflicting_private_booking;
release savepoint conflicting_private_booking;

set role authenticated;
do $$ declare receipt jsonb:=test_fixture.change_published_booking(943001,311,501,8);
begin
  assert receipt @> jsonb_build_object('eventId','943001','drawId',test_fixture.court_object(311),
    'matchId',test_fixture.court_object(501),'status','removed','scheduleRevision',9,'publishedRevision',9);
end $$;
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,9)$$,'40001');
reset role;
do $$ begin
  assert (select status='pending' and court_name is null and scheduled_start is null and scheduled_end is null
    and match_duration_minutes=45 and not_before=test_fixture.court_time('09:00')
    from public.draw_matches where id=test_fixture.court_object(501));
  assert not exists (select from unrelated_bookings u join public.draw_matches m using(id) where u.state is distinct from to_jsonb(m));
  assert (select not (assignments ? test_fixture.court_object(501)::text)
    and not (published_assignments ? test_fixture.court_object(501)::text)
    and published_assignments->test_fixture.court_object(503)::text=test_fixture.court_booking(3,'11:00','11:45')||'{"pinned":true}'::jsonb
    and source_fingerprint=public.tm_source_fingerprint(943001) and status='published' and revision=9 and published_revision=9
    from public.tournament_schedules where event_id=943001);
  assert exists (select from public.tournament_audit where event_id=943001 and actor=test_fixture.actor(1)
    and action='schedule.booking_removed' and details->>'matchId'=test_fixture.court_object(501)::text);
end $$;

set role authenticated;
select test_fixture.claims(6,6) as claims \gset
do $$ begin
  assert public.native_can_remove_reviewed_match_booking(null,943001);
  assert test_fixture.change_published_booking(943001,311,503,9,null,null)
    @> '{"status":"removed","scheduleRevision":10,"publishedRevision":10}';
end $$;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,9,test_fixture.court_booking(2,'09:50','10:35'))$$,'40001');
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,10,'{"court_name":"Court 2"}')$$,'22023');
select test_fixture.expect_court_error($$select test_fixture.change_published_booking(943001,311,501,10,test_fixture.court_booking(1,'10:05','10:50'))$$,
  'Player clash or insufficient rest');
select test_fixture.expect_court_error($$select test_fixture.change_published_booking(943001,311,501,10,test_fixture.court_booking(2,'11:05','11:50'))$$,
  'Court overlap with another booking');
select test_fixture.expect_court_error($$select test_fixture.change_published_booking(943001,311,501,10,test_fixture.court_booking(4,'09:50','10:35'))$$,
  'Choose a court and time within the active playing hours');
do $$ begin
  assert test_fixture.change_published_booking(943001,311,501,10,test_fixture.court_booking(2,'09:50','10:35'))
    @> '{"status":"rebooked","scheduleRevision":11,"publishedRevision":11}';
end $$;
select test_fixture.expect_state($$select test_fixture.change_published_booking(943001,311,501,11,test_fixture.court_booking(1,'09:50','10:35'))$$,'40001');
reset role;
do $$ begin
  assert (select status='scheduled' and court_name='Court 2' and scheduled_start=test_fixture.court_time('09:50')
    and scheduled_end=test_fixture.court_time('10:35') from public.draw_matches where id=test_fixture.court_object(501));
  assert (select status='pending' and court_name is null and scheduled_start is null and scheduled_end is null
    from public.draw_matches where id=test_fixture.court_object(503));
  assert (select status='published' and revision=11 and published_revision=11
    and assignments=published_assignments and (select count(*) from jsonb_object_keys(published_assignments))=1
    and published_assignments->test_fixture.court_object(501)::text->>'court_name'='Court 2'
    and source_fingerprint=public.tm_source_fingerprint(943001) from public.tournament_schedules where event_id=943001);
  assert (select count(*)=1 from public.tournament_audit where event_id=943001 and actor=test_fixture.actor(1)
    and action='schedule.booking_rebooked');
end $$;
update public.draw_matches set winner_to_match_id=test_fixture.court_object(503),winner_to_slot=1
where id=test_fixture.court_object(502);
set role authenticated;
select test_fixture.expect_court_error($$select test_fixture.change_published_booking(943001,311,503,11,test_fixture.court_booking(1,'08:00','08:45'))$$,
  'A preceding match must finish and leave enough rest');
reset role;
rollback to savepoint reviewed_published_booking_changes;
release savepoint reviewed_published_booking_changes;
select test_fixture.claims(7,7) as claims \gset
\echo Reviewed published booking removal and single-match rebooking passed.
