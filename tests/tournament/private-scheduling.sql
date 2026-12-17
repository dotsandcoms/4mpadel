-- Run with a real quick-event draft before the existing publication fixture.
savepoint private_planning;
reset role;
\ir ../../supabase/migrations/20261217113902_private_tournament_scheduling.sql
delete from public.tournament_schedules where event_id=947810;
update public.tournament_confirmations set configuration='{"format":"knockout"}' where event_id=947810;
insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes)
values(947810,current_date+1,'07:00','11:00',2,40,10);
select test_fixture.claims(6,6) as claims \gset
-- Reserve quarterfinals and semifinals on parallel courts without relaxing
-- the feeder, rest or court checks. Use the existing fixture's two real pairs.
savepoint future_slots;
update public.tournament_confirmations set configuration='{"format":"group_knockout"}' where event_id=947810;
update public.draws set format='group_knockout',group_count=2,advancers_per_group=4
  where id=test_fixture.draw_object(741);
insert into public.draw_groups(id,draw_id,name) values(test_fixture.draw_object(811),test_fixture.draw_object(741),'A');
update public.draw_matches set stage='group',group_id=test_fixture.draw_object(811),round_code='group_r1'
  where id=test_fixture.draw_object(771);
do $$
declare
  slots jsonb;
  prefix text:=test_fixture.draw_object(741)::text||':future:';
  final_id text:=prefix||'r3-m1';
begin
  select jsonb_object_agg(coalesce(prefix||slot,test_fixture.draw_object(771)::text),
      jsonb_build_object('court_name','Court '||court,
        'scheduled_start',(current_date+1)::text||'T'||opens||':00+02:00',
        'scheduled_end',(current_date+1)::text||'T'||closes||':00+02:00'))
    into slots from (values
      (null,1,'08:15','08:30'),
      ('r1-m1',1,'08:40','09:00'),('r1-m2',2,'08:40','09:00'),
      ('r1-m3',1,'09:00','09:20'),('r1-m4',2,'09:00','09:20'),
      ('r2-m1',1,'09:30','10:05'),('r2-m2',2,'09:30','10:05'),
      ('r3-m1',1,'10:15','10:55')
    ) t(slot,court,opens,closes);
  perform private.tm_fixed_schedule_validate(947810,slots,'{"rest":10}',true);
  assert private.tm_fixed_schedule_settings(947810,jsonb_build_object('backToBackGroups',true,
    'groupCourts',jsonb_build_object(test_fixture.draw_object(811)::text,'Court 1'))) ?& array['backToBackGroups','groupCourts'];
  begin
    perform private.tm_fixed_schedule_validate(947810,slots,jsonb_build_object(
      'groupCourts',jsonb_build_object(test_fixture.draw_object(811)::text,'Court 2')),true);
    raise exception 'Group moved to the wrong court';
  exception when raise_exception then assert sqlerrm like 'Keep each group%'; end;
  begin
    perform private.tm_fixed_schedule_validate(947810,
      jsonb_set(slots,array[prefix||'r2-m1','court_name'],'"Court 2"'),'{"rest":10}',true);
    raise exception 'Double booked a court';
  exception when raise_exception then assert sqlerrm='Court overlap'; end;
  begin
    perform private.tm_fixed_schedule_validate(947810,
      jsonb_set(slots,array[final_id,'scheduled_start'],to_jsonb((current_date+1)::text||'T10:10:00+02:00')),'{"rest":10,"backToBackGroups":true}',true);
    raise exception 'Skipped rest after the semifinal';
  exception when raise_exception then assert sqlerrm like 'A predecessor%'; end;
  insert into public.draw_matches(id,draw_id,group_id,round_code,round_label,round_number,bracket_position,stage,status,entry_one_id,entry_two_id)
    values(test_fixture.draw_object(772),test_fixture.draw_object(741),test_fixture.draw_object(811),
      'group_r2','Round 2',2,1,'group','pending',test_fixture.draw_object(761),test_fixture.draw_object(763));
  slots:=slots||jsonb_build_object(test_fixture.draw_object(772)::text,jsonb_build_object('court_name','Court 1',
      'scheduled_start',(current_date+1)::text||'T08:00:00+02:00','scheduled_end',(current_date+1)::text||'T08:15:00+02:00'));
  begin
    perform private.tm_fixed_schedule_validate(947810,slots,'{"rest":10}',true);
    raise exception 'Allowed unapproved back-to-back play';
  exception when raise_exception then assert sqlerrm like 'Player clash%'; end;
  perform private.tm_fixed_schedule_validate(947810,slots,'{"rest":10,"backToBackGroups":true}',true);
end $$;
rollback to savepoint future_slots;
do $$
declare
  e bigint:=947810;
  snapshot jsonb:=public.tm_snapshot(e);
  review jsonb:=public.tm_draw_publication(e,null);
  booking jsonb:=jsonb_build_object(test_fixture.draw_object(771)::text,jsonb_build_object(
    'court_name','Court 1','scheduled_start',(current_date+1)::text||'T07:00:00+02:00',
    'scheduled_end',(current_date+1)::text||'T07:40:00+02:00'));
  saved jsonb;
begin
  assert not has_function_privilege('authenticated','private.tm_schedule_review_ready(bigint)','execute');
  assert snapshot->>'privateSchedulePlanning'='true' and snapshot->'privateScheduleBlockers'='[]';
  assert review->>'scheduleRequired'='true' and review->>'scheduleReady'='false';
  begin
    perform public.tm_draw_publication(e,null,test_fixture.draw_object(741),review#>>'{draws,0,review}',false);
    raise exception 'Released the draw without a private plan';
  exception when serialization_failure then null; end;
  saved:=public.tm_save_schedule(e,0,public.tm_source_fingerprint(e),booking,'[]',
    '{"stageDurations":{"r1":40},"rest":10,"duration":60}');
  assert saved->>'status'='draft' and saved#>>'{settings,stageDurations,r1}'='40';
  assert not exists(select from public.draw_matches where draw_id=test_fixture.draw_object(741) and scheduled_start is not null);
  assert not exists(select from private.draw_player_alerts where draw_id=test_fixture.draw_object(741));
  begin
    perform public.tm_publish_schedule(e,1);
    raise exception 'Released schedule before publishing the draw';
  exception when raise_exception then
    assert sqlerrm like 'Publish every active division%';
  end;
  review:=public.tm_draw_publication(e,null);
  assert review->>'scheduleReady'='true' and review->>'scheduleRevision'='1';
  begin
    update public.event_play_days set end_time='10:00' where event_id=e;
    assert not private.tm_schedule_review_ready(e);
    perform public.tm_draw_publication(e,null,test_fixture.draw_object(741),review#>>'{draws,0,review}',false);
    raise exception 'Stale schedule accepted';
  exception when serialization_failure then null; end;
  perform public.tm_draw_publication(e,null,test_fixture.draw_object(741),review#>>'{draws,0,review}',false);
  assert private.tm_schedule_review_ready(e) and (select status='draft' from public.tournament_schedules where event_id=e);
  perform public.tm_publish_schedule(e,1);
  assert (select status='published' from public.tournament_schedules where event_id=e);
end $$;
rollback to savepoint private_planning;
