-- Event-wide plans use the organisation host identity, never a platform grant.
insert into calendar(id,event_name,start_date,end_date,organisation_id,is_manual,is_visible)
values(9916,'Organisation timetable fixture','2035-07-12','2035-07-12',pg_temp.host_id(10),true,false);
insert into tournament_divisions(id,event_id,name,is_active) values
    (pg_temp.host_id(501),9916,'Men’s Open',true),(pg_temp.host_id(502),9916,'Ladies Open',true),
    (pg_temp.host_id(503),9916,'Inactive division',false);
insert into event_play_days(event_id,play_date,start_time,end_time,courts_count,is_active,is_removed)
values(9916,'2035-07-12','08:00','17:00',4,false,true);
insert into tournament_workspace(event_id,settings,revision)
values(9916,'{"legacyPaymentOption":"keep","legacyInternalNote":"hide","divisionColors":{}}',5);
insert into draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
select pg_temp.host_id(n+10),9916,pg_temp.host_id(n),'main','knockout','draft','{"preparation_revision":1}'
from generate_series(501,503) n;
insert into tournament_confirmations(division_id,event_id,configuration,players_fingerprint,
    players_confirmed_at,seeds_confirmed_at,format_confirmed_at,revision)
select id,event_id,'{"format":"knockout"}',public.tm_player_fingerprint(id),now(),now(),now(),1
from tournament_divisions where event_id=9916;
insert into draw_entries(id,draw_id,team_name,player_one_name,player_two_name)
select pg_temp.host_id(n),pg_temp.host_id(511+(n-521)/2),'Pair '||n,'Player '||n,'Partner '||n
from generate_series(521,526) n;
insert into draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id)
select pg_temp.host_id(n),pg_temp.host_id(n-20),'knockout','r1','Final',1,1,pg_temp.host_id(521+(n-531)*2),pg_temp.host_id(522+(n-531)*2)
from generate_series(531,533) n;

create function pg_temp.host_timetable(action text,payload jsonb default '{}') returns jsonb language sql as $$
    select public.tm_host_schedule(pg_temp.host_id(10),9916,action,payload)
$$;
create function pg_temp.host_timetable_review(revision integer) returns jsonb language sql as $$
    select jsonb_build_object('p_expected',revision,'p_source',pg_temp.host_timetable('snapshot')->>'sourceFingerprint')
$$;
create function pg_temp.host_timetable_plan(revision integer) returns jsonb language sql as $$
    select pg_temp.host_timetable_review(revision)||jsonb_build_object('p_settings','{"duration":45,"rest":15}'::jsonb,
        'p_fixtures',jsonb_build_array(jsonb_build_object('id',pg_temp.host_id(531),'draw_id',pg_temp.host_id(511),'private_token','ignore')),
        'p_assignments',jsonb_build_object(
            pg_temp.host_id(531),'{"court_name":"Court 1","scheduled_start":"2035-07-12T07:00Z","scheduled_end":"2035-07-12T07:45Z","staff_note":"ignore"}'::jsonb,
            pg_temp.host_id(532),'{"court_name":"Court 2","scheduled_start":"2035-07-12T07:00Z","scheduled_end":"2035-07-12T07:45Z","pinned":true}'::jsonb))
$$;
create function pg_temp.host_court_hours(revision integer,courts integer) returns jsonb language sql as $$
    select pg_temp.host_timetable_review(revision)||jsonb_build_object(
        'p_settings',jsonb_build_object('duration',45,'rest',15,'centreCourt','Court 1',
            'divisionDurations',jsonb_build_object(pg_temp.host_id(502),45),
            'divisionFinalTimes',jsonb_build_object(pg_temp.host_id(502),'')),
        'p_days',jsonb_build_array(jsonb_build_object('event_id',9916,'play_date','2035-07-12',
            'start_time','09:00','end_time','18:00','courts_count',courts,'is_active',true)))
$$;
create function pg_temp.host_publish_timetable_draw(n integer) returns jsonb language sql as $$
    select public.tm_host_draw_preparation(pg_temp.host_id(10),9916,'publish_draw',jsonb_build_object(
        'p_draw',d->>'id','p_expected',d->>'updated_at','p_draw_token',d->>'_review_token'))
    from jsonb_array_elements(pg_temp.host_timetable('snapshot')->'draws') d where d->>'id'=pg_temp.host_id(n)::text
$$;

select set_config('request.jwt.claim.sub','',false);
set role anon;
select pg_temp.expect_denied($$select public.tm_host_schedule(null,9916,'snapshot')$$);
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.host_id(2)::text,false);
select pg_temp.expect_denied($$select pg_temp.host_timetable('snapshot')$$);
select set_config('request.jwt.claim.sub',pg_temp.host_id(3)::text,false);
select pg_temp.expect_denied($$select pg_temp.host_timetable('snapshot')$$);
select set_config('request.jwt.claim.sub',pg_temp.host_id(1)::text,false);
select pg_temp.expect_denied($$select public.tm_host_schedule(pg_temp.host_id(10),9902,'snapshot')$$);
select pg_temp.expect_denied($$select public.tm_host_schedule(pg_temp.host_id(12),9903,'snapshot')$$);
select pg_temp.expect_denied($$select public.tm_host_schedule(pg_temp.host_id(10),9904,'snapshot')$$);
select pg_temp.expect_denied($$select public.tm_host_schedule(pg_temp.host_id(10),9905,'snapshot')$$);
select pg_temp.expect_denied($$select pg_temp.host_timetable('set_access')$$);
select pg_temp.expect_denied($$select public.tm_save_schedule(9916,0,'bad','{}','[]','{}')$$);
select pg_temp.expect_denied($$select public.tm_save_settings(9916,'{}','[]',5)$$);
select pg_temp.expect_denied($$select public.tm_publish_schedule(9916,1)$$);
select pg_temp.expect_denied($$select * from public.tournament_schedules$$);
do $$ declare snapshot jsonb:=pg_temp.host_timetable('snapshot'); begin
    if public.tm_capabilities(9916)<>'{}' or snapshot->>'organisationId'<>pg_temp.host_id(10)::text
        or snapshot->>'hostSchedule'<>'true' or snapshot->>'privateSchedulePlanning'<>'true'
        or snapshot->'privateScheduleBlockers'<>'[]'::jsonb or snapshot->'playDays'<>'[]'::jsonb
        or snapshot->>'settingsRevision'<>'5' or snapshot->'settings' ? 'legacyInternalNote'
        or snapshot->'capabilities'<>'["host_players_review","seeds","draws","schedule","host_schedule_settings"]'::jsonb
        or snapshot->'event'->>'end_date'<>'2035-07-12'
        or snapshot->'event'->'is_visible' is distinct from 'false'::jsonb
        or public.tm_host_draw_preparation(pg_temp.host_id(10),9916,'snapshot') ? 'hostSchedule' then
        raise exception 'Host timetable snapshot changed ordinary authority or exposed unrelated data';
    end if;
end $$;
select set_config('request.jwt.claim.sub',pg_temp.host_id(4)::text,false);
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_availability',pg_temp.host_court_hours(4,2))$$,'changed elsewhere');
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_availability',pg_temp.host_court_hours(5,2)||'{"p_source":"old"}')$$,'tournament changed');
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_availability',
    jsonb_set(pg_temp.host_court_hours(5,2),'{p_settings,legacyPaymentOption}','"replace"'))$$,'court settings');
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_availability',
    jsonb_set(pg_temp.host_court_hours(5,2),'{p_days,0,event_id}','9902'))$$,'playing date');
insert into host_review values('host-availability-receipt',pg_temp.host_timetable('save_availability',pg_temp.host_court_hours(5,2)));
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_schedule',jsonb_set(pg_temp.host_timetable_plan(0),
    array['p_assignments',pg_temp.host_id(242)::text],pg_temp.host_timetable_plan(0)->'p_assignments'->(pg_temp.host_id(531)::text)))$$,'active event');
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_schedule',jsonb_set(pg_temp.host_timetable_plan(0),
    array['p_assignments',pg_temp.host_id(533)::text],pg_temp.host_timetable_plan(0)->'p_assignments'->(pg_temp.host_id(531)::text)))$$,'active event');
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_schedule',jsonb_set(pg_temp.host_timetable_plan(0),
    array['p_assignments',pg_temp.host_id(532)::text,'court_name'],'"Court 1"'))$$,'court overlap');
insert into host_review values('host-timetable-receipt',pg_temp.host_timetable('save_schedule',pg_temp.host_timetable_plan(0)));
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_schedule',pg_temp.host_timetable_plan(0))$$,'tournament changed');
select pg_temp.host_expect_error($$select pg_temp.host_timetable('publish_schedule',pg_temp.host_timetable_review(1))$$,'make the event public');
do $$ declare snapshot jsonb:=pg_temp.host_timetable('snapshot'); begin
    if (select payload from host_review where fixture='host-availability-receipt') is distinct from jsonb_build_object(
            'organisationId',pg_temp.host_id(10),'eventId',9916,'action','save_availability','revision',6,'status','saved')
        or (select payload from host_review where fixture='host-timetable-receipt') is distinct from jsonb_build_object(
            'organisationId',pg_temp.host_id(10),'eventId',9916,'action','save_schedule','revision',1,'status','draft')
        or snapshot->'schedule'->'assignments'->(pg_temp.host_id(531)::text) ? 'staff_note'
        or snapshot->'schedule' ? 'fixtures' or snapshot->'schedule' ? 'updated_by'
        or snapshot->'playDays'->0->>'courts_count'<>'2' then raise exception 'Host timetable receipt or redaction failed'; end if;
end $$;
insert into host_review values('host-private-timetable',pg_temp.host_timetable('snapshot')->'schedule'->'assignments');
reset role;
do $$ begin
    if not exists(select 1 from tournament_workspace where event_id=9916 and settings->>'legacyPaymentOption'='keep' and revision=6)
        or exists(select 1 from tournament_schedules where event_id=9916 and fixtures->0 ? 'private_token')
        or exists(select 1 from draw_matches m join draws d on d.id=m.draw_id where d.event_id=9916 and m.scheduled_start is not null) then
        raise exception 'The host changed unrelated settings or exposed the private court plan';
    end if;
end $$;
update calendar set is_visible=true where id=9916;
set role authenticated;
do $$ begin
    if pg_temp.host_timetable('snapshot')->'event'->'is_visible' is distinct from 'true'::jsonb then
        raise exception 'The host snapshot did not report that its event is now public';
    end if;
end $$;
select pg_temp.host_expect_error($$select pg_temp.host_timetable('publish_schedule',pg_temp.host_timetable_review(1))$$,'publish every active division draw');
select pg_temp.host_publish_timetable_draw(511);
select pg_temp.host_expect_error($$select pg_temp.host_timetable('publish_schedule',pg_temp.host_timetable_review(1))$$,'publish every active division draw');
select pg_temp.host_publish_timetable_draw(512);
do $$ declare snapshot jsonb:=pg_temp.host_timetable('snapshot'); begin
    if snapshot->'schedule'->>'status'<>'draft' or snapshot->'schedule'->>'revision'<>'1'
        or snapshot->'schedule'->>'source_fingerprint' is distinct from snapshot->>'sourceFingerprint'
        or snapshot->'schedule'->'assignments' is distinct from (select payload from host_review where fixture='host-private-timetable')
        or exists(select 1 from jsonb_array_elements(snapshot->'matches') m where m->>'scheduled_start' is not null) then
        raise exception 'Publishing the draws changed the private timetable';
    end if;
end $$;
select pg_temp.host_expect_error($$select pg_temp.host_timetable('publish_schedule',pg_temp.host_timetable_review(1)||'{"p_source":"stale"}')$$,'tournament changed');
select pg_temp.host_timetable('publish_schedule',pg_temp.host_timetable_review(1));
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_availability',pg_temp.host_court_hours(6,1))$$,'published match needs');
savepoint move_published_booking;
select pg_temp.host_timetable('save_schedule',jsonb_set(jsonb_set(pg_temp.host_timetable_plan(1),
    array['p_assignments',pg_temp.host_id(532)::text,'scheduled_start'],'"2035-07-12T08:00Z"'),
    array['p_assignments',pg_temp.host_id(532)::text,'scheduled_end'],'"2035-07-12T08:45Z"'));
do $$ declare snapshot jsonb:=pg_temp.host_timetable('snapshot'); begin
    if snapshot->'schedule'->>'revision'<>'2' or snapshot->'schedule'->>'published_revision'<>'1'
        or snapshot->'schedule'->>'status'<>'draft'
        or (select m->>'scheduled_start' from jsonb_array_elements(snapshot->'matches') m
            where m->>'id'=pg_temp.host_id(532)::text)::timestamptz is distinct from '2035-07-12T07:00Z'::timestamptz then
        raise exception 'Editing a new draft changed the published match';
    end if;
end $$;
rollback to savepoint move_published_booking;
reset role;
do $$ begin
    if (select count(*) from draw_matches m join draws d on d.id=m.draw_id where d.event_id=9916 and m.status='scheduled')<>2
        or (select status from draw_matches where id=pg_temp.host_id(533))<>'pending'
        or (select revision from tournament_workspace where event_id=9916)<>6 then
        raise exception 'Host schedule publication changed an inactive fixture or failed to preserve court hours';
    end if;
end $$;
savepoint shift_after_a_result;
set role authenticated;
do $$ declare
    snapshot jsonb := pg_temp.host_timetable('snapshot');
    scored jsonb;
    shifted jsonb;
    first_match text := pg_temp.host_id(531)::text;
    next_match text := pg_temp.host_id(532)::text;
begin
    select public.native_record_reviewed_main_result(pg_temp.host_id(10),9916,(d->>'id')::uuid,
        (d->>'updated_at')::timestamptz,(m->>'id')::uuid,(m->>'updated_at')::timestamptz,
        '{"kind":"played","sets":[{"games":[6,2]},{"games":[6,3]}]}') into scored
    from jsonb_array_elements(snapshot->'draws') d
    join jsonb_array_elements(snapshot->'matches') m on m->>'draw_id'=d->>'id'
    where m->>'id'=first_match;
    assert scored->>'status'='completed';
    assert snapshot->>'sourceFingerprint'<>pg_temp.host_timetable('snapshot')->>'sourceFingerprint';

    shifted:=jsonb_set(jsonb_set(pg_temp.host_timetable_plan(1),
        array['p_assignments',next_match,'scheduled_start'],'"2035-07-12T08:00Z"'),
        array['p_assignments',next_match,'scheduled_end'],'"2035-07-12T08:45Z"');
    perform pg_temp.host_expect_error(format('select pg_temp.host_timetable(''save_schedule'',%L)',
        shifted||jsonb_build_object('p_source',snapshot->>'sourceFingerprint')),'tournament changed');
    perform pg_temp.host_expect_error(format('select pg_temp.host_timetable(''save_schedule'',%L)',
        jsonb_set(shifted,array['p_assignments',first_match,'court_name'],'"Court 2"')),'started or resolved matches cannot be moved');
    assert pg_temp.host_timetable('save_schedule',shifted) @> '{"status":"draft","revision":2}';
    assert pg_temp.host_timetable('snapshot')->'schedule'->'published_assignments'=snapshot->'schedule'->'published_assignments';

    perform pg_temp.host_timetable('publish_schedule',pg_temp.host_timetable_review(2));
    snapshot:=pg_temp.host_timetable('snapshot');
    assert (select m->>'status'='completed' and (m->>'scheduled_start')::timestamptz='2035-07-12T07:00Z'
        from jsonb_array_elements(snapshot->'matches') m where m->>'id'=first_match);
    assert (select (m->>'scheduled_start')::timestamptz='2035-07-12T08:00Z'
        from jsonb_array_elements(snapshot->'matches') m where m->>'id'=next_match);
end $$;
rollback to savepoint shift_after_a_result;
reset role;
-- A reserved group final still needs its court before its fixture is materialised.
savepoint reserved_group_final;
insert into tournament_divisions(id,event_id,name) values(pg_temp.host_id(504),9916,'Group final');
insert into draws(id,event_id,division_id,draw_kind,format,status)
values(pg_temp.host_id(514),9916,pg_temp.host_id(504),'main','group_knockout','published');
update event_play_days set courts_count=3 where event_id=9916;
update tournament_schedules set published_assignments=published_assignments||jsonb_build_object(
    pg_temp.host_id(514)::text||':future:r1-m1',
    '{"court_name":"Court 3","scheduled_start":"2035-07-12T08:00Z","scheduled_end":"2035-07-12T08:45Z"}'::jsonb) where event_id=9916;
set role authenticated;
select pg_temp.host_expect_error($$select pg_temp.host_timetable('save_availability',pg_temp.host_court_hours(6,2))$$,'published match needs');
rollback to savepoint reserved_group_final;
-- Transfer revokes this host's private plan immediately without changing ordinary grants.
update calendar set organisation_id=pg_temp.host_id(11) where id=9916;
set role authenticated;
select pg_temp.expect_denied($$select pg_temp.host_timetable('snapshot')$$);
select pg_temp.expect_denied($$select pg_temp.host_timetable('save_schedule','{}')$$);
reset role;
select 'Organisation host event-wide schedule assertions passed' as result;
