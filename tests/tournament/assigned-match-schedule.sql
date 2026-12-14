-- Replays the new exact staff court controls in the local composed transaction.
do $$ begin
  assert current_database()='fourm_prod_finish_fixture' and to_regnamespace('test_fixture') is not null;
end $$;
\ir ../../supabase/migrations/20261210053303_reviewed_assigned_match_schedule.sql
\ir ../../supabase/migrations/20261210071849_reviewed_published_match_booking_changes.sql

do $$ declare signature text;
begin
  foreach signature in array array[
    'public.native_assigned_match_play_days(bigint,uuid)',
    'public.native_save_assigned_match_schedule(bigint,uuid,timestamptz,uuid,timestamptz,jsonb)',
    'public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)',
    'public.native_can_remove_reviewed_match_booking(uuid,bigint)',
    'public.native_remove_reviewed_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer)',
    'public.native_rebook_reviewed_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer,jsonb)'
  ] loop
    assert has_function_privilege('authenticated',signature,'EXECUTE');
    assert not has_function_privilege('anon',signature,'EXECUTE');
    assert not has_function_privilege('service_role',signature,'EXECUTE');
  end loop;
  assert not has_function_privilege('authenticated',
    'private.tm_save_reviewed_native_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean)','EXECUTE');
  assert not has_function_privilege('authenticated',
    'private.tm_change_reviewed_published_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer,jsonb)','EXECUTE');
end $$;

savepoint assigned_match_schedule_fixture;
create function test_fixture.court_object(p_value integer) returns uuid language sql immutable as $$
  select test_fixture.draw_object(22000+p_value)
$$;
create function test_fixture.court_time(p_time text,p_offset integer default 0) returns timestamptz
language sql stable as $$
  select (current_date+p_offset+p_time::time) at time zone 'Africa/Johannesburg'
$$;
create function test_fixture.court_booking(p_court integer,p_start text,p_end text,p_offset integer default 0) returns jsonb
language sql stable as $$
  select jsonb_build_object('court_name','Court '||p_court,
    'scheduled_start',test_fixture.court_time(p_start,p_offset),'scheduled_end',test_fixture.court_time(p_end,p_offset))
$$;

insert into public.calendar(id,event_name,start_date,end_date,is_manual,organisation_id)
values (943001,'Fictional assigned court test',current_date,current_date+2,true,test_fixture.draw_object(101)),
  (943002,'Fictional neighbouring court test',current_date,current_date,true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format)
values (test_fixture.court_object(211),943001,'Court test','doubles'),
  (test_fixture.court_object(212),943002,'Neighbour test','doubles'),
  (test_fixture.court_object(213),943001,'Private draft test','doubles');
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
values (test_fixture.court_object(311),943001,test_fixture.court_object(211),'main','knockout','published','{"sets_to_win":2}'),
  (test_fixture.court_object(312),943002,test_fixture.court_object(212),'main','knockout','published','{"sets_to_win":2}'),
  (test_fixture.court_object(313),943001,test_fixture.court_object(213),'main','knockout','draft','{"sets_to_win":2}');
insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,minimum_break_minutes,match_duration_minutes,is_active,is_removed)
values (943001,current_date,'08:00','18:00',3,15,45,true,false),
  (943001,current_date+1,'08:00','18:00',2,15,45,false,false),
  (943001,current_date+2,'10:00','14:00',7,15,45,true,true),
  (943002,current_date,'08:00','18:00',2,15,45,true,false);
insert into public.draw_entries(id,draw_id,team_name,player_one_name,player_two_name)
select test_fixture.court_object(400+2*n+side),test_fixture.court_object(
  case n when 6 then 312 when 7 then 313 else 311 end),
  'Fictional pair '||n||'-'||side,
  case when n in (1,2) and side=1 then 'One shared fixture player' else 'Fictional A '||n||'-'||side end,
  'Fictional B '||n||'-'||side
from generate_series(1,8) n cross join generate_series(1,2) side;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,status,court_name,scheduled_start,scheduled_end,actual_start)
select test_fixture.court_object(500+n),test_fixture.court_object(
  case n when 6 then 312 when 7 then 313 else 311 end),
  'knockout',case when n=8 then 'final' else 'r16' end,
  case when n=8 then 'Final' else 'Opening round' end,
  case when n=8 then 2 else 1 end,case when n=8 then 1 else n end,
  test_fixture.court_object(401+2*n),test_fixture.court_object(402+2*n),
  case when fixture.starts is null then 'pending' else 'scheduled' end,
  fixture.court,test_fixture.court_time(fixture.starts),test_fixture.court_time(fixture.finishes),
  case when n=4 then test_fixture.court_time('14:05') end
from (values (1,'Court 1','09:00','09:45'),(2,'Court 2','11:00','11:45'),(3,'Court 3','11:00','11:45'),
  (4,'Court 3','14:00','14:45'),(5,null,null,null),(6,'Court 1','09:00','09:45'),(7,null,null,null),(8,null,null,null))
fixture(n,court,starts,finishes);
update public.draw_matches set winner_to_match_id=test_fixture.court_object(508),winner_to_slot=1
where id=test_fixture.court_object(505);
insert into public.tournament_schedules(event_id,status,source_fingerprint,revision,published_revision,assignments,published_assignments,fixtures,settings,updated_by)
select 943001,'published',public.tm_source_fingerprint(943001),7,7,slots,slots,'[]','{"rest":15}',test_fixture.actor(1)
from (select jsonb_build_object(test_fixture.court_object(501)::text,
  test_fixture.court_booking(1,'09:00','09:45')||'{"pinned":true}'::jsonb) slots) reviewed;
insert into public.admin_sidebar_permissions(email,role,allowed_tabs,module_permissions) values
 ('operator-7@example.invalid','custom','{}','{"event-mgmt":{"allowedEvents":[943001,"943002"]}}');

-- The test driver uses stored draw/match revisions, including drafts that are
-- invisible to the caller. The production RPC itself must reject bad scopes.
create function test_fixture.save_court(p_event bigint,p_draw integer,p_match integer,p_changes jsonb,
  p_stale text default null,p_existing text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.draws; m public.draw_matches;
begin
  select * into strict d from public.draws where id=test_fixture.court_object(p_draw);
  select * into strict m from public.draw_matches where id=test_fixture.court_object(p_match);
  if p_stale='draw' then d.updated_at:=d.updated_at-interval '1 second'; end if;
  if p_stale='match' then m.updated_at:=m.updated_at-interval '1 second'; end if;
  if p_existing is not null then
    return public.native_save_reviewed_match_schedule(case when p_existing='host' then test_fixture.draw_object(101) end,
      p_event,d.id,d.updated_at,m.id,m.updated_at,p_changes);
  end if;
  return public.native_save_assigned_match_schedule(p_event,d.id,d.updated_at,m.id,m.updated_at,p_changes);
end $$;

create function test_fixture.expect_court_error(p_sql text,p_expected text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlerrm<>p_expected then raise; end if;
    return;
  end;
  raise exception 'Expected % from %',p_expected,p_sql;
end $$;

set role authenticated;
select test_fixture.claims(7,7) as claims \gset
do $$ declare receipt jsonb:=public.native_assigned_match_play_days(943001,test_fixture.court_object(311));
begin
  assert receipt->>'eventId'='943001' and receipt->>'drawId'=test_fixture.court_object(311)::text;
  assert jsonb_array_length(receipt->'playDays')=1;
  assert receipt->'pinnedBookings'='[]'::jsonb;
  assert receipt#>>'{playDays,0,play_date}'=current_date::text;
  assert receipt#>'{playDays,0}' @> '{"courts_count":3,"match_duration_minutes":45,"minimum_break_minutes":15,"is_active":true,"is_removed":false}';
  assert not (receipt#>'{playDays,0}' ?| array['id','event_id','created_at','updated_at']);
end $$;
select test_fixture.expect_state($$select public.native_assigned_match_play_days(943002,test_fixture.court_object(312))$$,'42501');
select test_fixture.expect_state($$select public.native_assigned_match_play_days(943001,test_fixture.court_object(312))$$,'42501');
select test_fixture.expect_state($$select public.native_assigned_match_play_days(943001,test_fixture.court_object(313))$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943002,312,506,test_fixture.court_booking(2,'10:05','10:50'))$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943001,312,506,test_fixture.court_booking(2,'10:05','10:50'))$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,506,test_fixture.court_booking(2,'10:05','10:50'))$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943001,313,507,test_fixture.court_booking(2,'10:05','10:50'))$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'10:05','10:50'),'draw')$$,'40001');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'10:05','10:50'),'match')$$,'40001');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,504,test_fixture.court_booking(2,'12:05','12:50'))$$,'40001');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,'{"winner_entry_id":null}')$$,'22023');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,'{"match_duration_minutes":1.5}')$$,'22023');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,'{"scheduled_start":"2020-10-01T11:00:00"}')$$,'22023');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(1,'10:05','10:50'),null,'platform')$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(1,'10:05','10:50'),null,'host')$$,'42501');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(1,'10:05','10:50'))$$,
  'Player clash or insufficient rest');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,505,test_fixture.court_booking(3,'11:15','12:00'))$$,
  'Court overlap with another booking');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,508,test_fixture.court_booking(1,'13:00','13:45'))$$,
  'A preceding match must finish and leave enough rest');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(4,'09:00','09:45'))$$,
  'Choose a court and time within the active playing hours');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'09:00','09:45',1))$$,
  'Choose a court and time within the active playing hours');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'10:00','10:45',2))$$,
  'Choose a court and time within the active playing hours');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'09:15','09:30'))$$,
  'The reviewed end no longer matches the play-day duration');
select test_fixture.expect_court_error($$select test_fixture.save_court(943001,311,501,'{"court_name":null,"scheduled_start":null,"scheduled_end":null}')$$,
  'Keep a court and time for this published match');
select test_fixture.claims(7,5) as claims \gset
select test_fixture.expect_state($$select public.native_assigned_match_play_days(943001,test_fixture.court_object(311))$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'09:50','10:35'))$$,'42501');

select test_fixture.claims(7,7) as claims \gset
do $$ declare receipt jsonb:=test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'09:50','10:35'));
begin
  assert receipt @> jsonb_build_object('eventId','943001','drawId',test_fixture.court_object(311),
    'matchId',test_fixture.court_object(501),'needsSchedulePublication',false);
  assert (receipt->>'updatedAt')::timestamptz is not null;
end $$;
reset role;
do $$ begin
  assert (select court_name='Court 2' and scheduled_start=test_fixture.court_time('09:50') and status='scheduled'
    from public.draw_matches where id=test_fixture.court_object(501));
  assert (select status='published' and revision=8 and published_revision=8
    and source_fingerprint=public.tm_source_fingerprint(943001)
    and published_assignments->test_fixture.court_object(501)::text=assignments->test_fixture.court_object(501)::text
    and (published_assignments->test_fixture.court_object(501)::text->>'scheduled_start')::timestamptz=test_fixture.court_time('09:50')
    from public.tournament_schedules where event_id=943001);
end $$;

\ir reviewed-published-booking-changes.sql

set role authenticated;
do $$ declare receipt jsonb:=test_fixture.save_court(943001,311,505,test_fixture.court_booking(3,'12:00','12:45'));
begin
  assert receipt @> jsonb_build_object('eventId','943001','drawId',test_fixture.court_object(311),
    'matchId',test_fixture.court_object(505),'needsSchedulePublication',true);
end $$;
reset role;
do $$ begin
  assert (select court_name is null and scheduled_start is null and scheduled_end is null and status='pending'
    from public.draw_matches where id=test_fixture.court_object(505));
  assert (select revision=9 and published_revision=8 and status='draft'
    and not published_assignments ? test_fixture.court_object(505)::text
    and assignments->test_fixture.court_object(505)::text @> '{"assigned_manual":true,"pinned":true,"court_name":"Court 3"}'
    from public.tournament_schedules where event_id=943001);
end $$;

-- A full private schedule can also hold ordinary pins and pins for other
-- draws. The exact staff reader must not reveal them.
update public.tournament_schedules set assignments=assignments||jsonb_build_object(
    test_fixture.court_object(503)::text,test_fixture.court_booking(3,'11:15','12:00')||'{"pinned":true}'::jsonb,
    test_fixture.court_object(507)::text,test_fixture.court_booking(1,'12:00','12:45')||'{"pinned":true,"assigned_manual":true}'::jsonb
) where event_id=943001;
set role authenticated;
do $$ declare receipt jsonb:=public.native_assigned_match_play_days(943001,test_fixture.court_object(311)); edited jsonb;
begin
  assert receipt->'pinnedBookings'=jsonb_build_array(jsonb_build_object('match_id',test_fixture.court_object(505))
    ||test_fixture.court_booking(3,'12:00','12:45'));
  edited:=test_fixture.save_court(943001,311,505,'{"court_name":"Court 2"}');
  assert edited @> '{"needsSchedulePublication":true}';
  assert test_fixture.save_court(943001,311,508,test_fixture.court_booking(1,'13:00','13:45'))
    @> '{"needsSchedulePublication":true}';
end $$;
reset role;
do $$ begin
  assert (select count(*)=2 from public.draw_matches where id in(test_fixture.court_object(505),test_fixture.court_object(508))
    and scheduled_start is null and scheduled_end is null and court_name is null);
  assert (select revision=11 and published_revision=8 and status='draft'
    and assignments->test_fixture.court_object(505)::text @> '{"pinned":true,"assigned_manual":true,"court_name":"Court 2"}'
    from public.tournament_schedules where event_id=943001);
  assert (select count(*)=4 from public.tournament_audit where event_id=943001 and actor=test_fixture.actor(7)
    and action='schedule.match_updated');
end $$;

-- The installed client contract keeps operating for host and platform, while
-- an ordinary event assignment does not inherit its broader privileges.
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
  assert test_fixture.save_court(943002,312,506,test_fixture.court_booking(2,'10:00','10:45'),null,'host')
    @> '{"eventId":"943002","needsSchedulePublication":false}';
end $$;
select test_fixture.claims(6,6) as claims \gset
do $$ begin
  assert test_fixture.save_court(943002,312,506,test_fixture.court_booking(1,'10:15','11:00'),null,'platform')
    @> '{"eventId":"943002","needsSchedulePublication":false}';
end $$;
reset role;

update public.admin_sidebar_permissions set module_permissions='{}' where email='operator-7@example.invalid';
set role authenticated;
select test_fixture.claims(7,7) as claims \gset
select test_fixture.expect_state($$select public.native_assigned_match_play_days(943001,test_fixture.court_object(311))$$,'42501');
select test_fixture.expect_state($$select test_fixture.save_court(943001,311,501,test_fixture.court_booking(2,'09:45','10:30'))$$,'42501');
reset role;
rollback to savepoint assigned_match_schedule_fixture;
release savepoint assigned_match_schedule_fixture;
\echo Exact assigned staff court scheduling, timetable privacy, and scope checks passed.
