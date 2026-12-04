\set ON_ERROR_STOP on
do $$ begin
    if current_database() <> 'fourm_reviewed_match_schedule_test' or current_user <> 'postgres'
        or exists (select from pg_namespace where nspname in ('auth','private'))
        or exists (select from pg_class where relnamespace='public'::regnamespace) then
        raise exception 'Use postgres on an empty disposable fourm_reviewed_match_schedule_test database';
    end if;
end $$;
set client_min_messages=warning;
set timezone='UTC';

\ir schema.sql
\ir ../../supabase/migrations/20260916110000_tournament_schedule.sql
\ir ../../supabase/migrations/20261119112841_atomic_native_court_schedule.sql
\ir ../../supabase/migrations/20261201132336_scope_event_timetable_to_organisation_hosts.sql

create function public.is_super_admin(email text) returns boolean
language sql stable as $$ select public.is_super_admin() and email=auth.email() $$;
alter table public.calendar add column start_time time, add column end_time time, add column courts_count integer;
alter table public.draw_match_sets add column duration_minutes integer;

\ir ../../supabase/migrations/20261204094838_review_native_match_schedule.sql

create function public.fixture_schedule_id(n integer) returns uuid language sql immutable as $$ select md5('court-fixture:'||n)::uuid $$;
insert into auth.users(id,email,raw_user_meta_data) values
    ('00000000-0000-4000-8000-000000000001','platform@example.invalid','{}'),
    (fixture_schedule_id(1),'owner@example.invalid','{}'),
    (fixture_schedule_id(2),'admin@example.invalid','{}'),
    (fixture_schedule_id(3),'member@example.invalid','{}'),
    (fixture_schedule_id(4),'inactive@example.invalid','{"inactive":true}');
insert into public.organisations values (fixture_schedule_id(10),'approved'), (fixture_schedule_id(20),'approved');
insert into public.organisation_members values
    (fixture_schedule_id(10),'owner@example.invalid','owner'),
    (fixture_schedule_id(10),'admin@example.invalid','admin'),
    (fixture_schedule_id(10),'member@example.invalid','member'),
    (fixture_schedule_id(10),'inactive@example.invalid','owner');
insert into public.calendar(id,event_name,start_date,end_date,organisation_id,event_status,start_time,end_time,courts_count) values
    (7801,'Published draw','2035-06-16','2035-06-18',fixture_schedule_id(10),'active','08:00','18:00',2),
    (7802,'Other organisation','2035-06-16','2035-06-16',fixture_schedule_id(20),'active','08:00','18:00',2),
    (7803,'Private draw','2035-06-16','2035-06-16',fixture_schedule_id(10),'active','08:00','18:00',2);
insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes,is_active,is_removed) values
    (7801,'2035-06-16','08:00','18:00',2,60,10,true,false),
    (7801,'2035-06-17','08:00','18:00',2,60,10,false,false),
    (7801,'2035-06-18','08:00','18:00',2,60,10,false,true),
    (7802,'2035-06-16','08:00','18:00',2,60,10,true,false),
    (7803,'2035-06-16','08:00','18:00',2,60,10,true,false);
insert into public.tournament_divisions(id,event_id,name) values
    (fixture_schedule_id(21),7801,'A'), (fixture_schedule_id(22),7801,'B'),
    (fixture_schedule_id(23),7802,'Outside'), (fixture_schedule_id(24),7803,'Private');
insert into public.draws(id,event_id,division_id,format,status,updated_at) values
    (fixture_schedule_id(31),7801,fixture_schedule_id(21),'knockout','published','2035-06-01Z'),
    (fixture_schedule_id(32),7801,fixture_schedule_id(22),'group_knockout','published','2035-06-01Z'),
    (fixture_schedule_id(33),7802,fixture_schedule_id(23),'knockout','published','2035-06-01Z'),
    (fixture_schedule_id(34),7803,fixture_schedule_id(24),'knockout','draft','2035-06-01Z');
insert into public.players(id,name) values (501,'Shared player');
insert into public.draw_entries(id,draw_id,team_name,player_one_name,player_one_id)
select fixture_schedule_id(n),fixture_schedule_id(draw),format('Team %s',n),format('Player %s',n),
    case when n in (41,45) then 501 end
from (values (41,31),(42,31),(43,32),(44,32),(45,32),(46,32),(47,33),(48,33),(49,34),(50,34),(51,31),(52,31)) entries(n,draw);
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id,
    status,court_name,scheduled_start,scheduled_end,updated_at)
select fixture_schedule_id(n),fixture_schedule_id(draw),'knockout','qf','Quarterfinal',1,n,fixture_schedule_id(one),fixture_schedule_id(two),
    case when starts is null then 'pending' else 'scheduled' end,court,starts::timestamptz,finishes::timestamptz,'2035-06-01Z'
from (values
    (101,31,41,42,'Court 1','2035-06-16T09:00:00Z','2035-06-16T10:00:00Z'),
    (102,32,43,44,'Court 1','2035-06-16T11:00:00Z','2035-06-16T12:00:00Z'),
    (103,32,45,46,'Court 2','2035-06-16T13:00:00Z','2035-06-16T14:00:00Z'),
    (104,33,47,48,null,null,null), (105,34,49,50,null,null,null), (106,31,51,52,null,null,null)
) matches(n,draw,one,two,court,starts,finishes);
insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games)
values (fixture_schedule_id(106),1,6,4);

-- Keep an independent draft alongside the last published projection.
insert into public.tournament_schedules(event_id,revision,source_fingerprint,assignments,fixtures,settings,
    status,published_revision,published_assignments,updated_at)
select 7801,8,public.tm_source_fingerprint(7801),jsonb_object_agg(id,jsonb_build_object(
        'court_name',court_name,'scheduled_start',scheduled_start+interval '1 hour','scheduled_end',scheduled_end+interval '1 hour','pinned',false)),
    jsonb_agg(jsonb_build_object('id',id,'draw_id',draw_id)), '{"rest":10,"duration":60}', 'draft',7,
    jsonb_object_agg(id,jsonb_build_object('court_name',court_name,'scheduled_start',scheduled_start,
        'scheduled_end',scheduled_end,'pinned',true)), '2035-06-01Z'
from public.draw_matches where id in (fixture_schedule_id(101),fixture_schedule_id(102),fixture_schedule_id(103));
-- Group elimination has a published court reservation before its match row exists.
update public.tournament_schedules set published_assignments=published_assignments||jsonb_build_object(
    fixture_schedule_id(32)::text||':future:r1-m1',jsonb_build_object('court_name','Court 1',
        'scheduled_start','2035-06-16T14:15:00Z','scheduled_end','2035-06-16T15:15:00Z'))
where event_id=7801;
create temporary table prior_schedule as select * from public.tournament_schedules where event_id=7801;
select set_config('fixture_schedule.review_source',source_fingerprint,false) from prior_schedule;

create function public.fixture_save_match_schedule(p_organisation integer,p_event bigint,p_draw integer,p_match integer,
    p_changes jsonb,p_match_version timestamptz default '2035-06-01Z',p_draw_version timestamptz default '2035-06-01Z')
returns jsonb language sql as $$
    select public.native_save_reviewed_match_schedule(public.fixture_schedule_id(p_organisation),p_event,
        public.fixture_schedule_id(p_draw),p_draw_version,public.fixture_schedule_id(p_match),p_match_version,p_changes);
$$;

create function pg_temp.expect_match_schedule_failure(p_query text,p_message text,p_code text default null)
returns void language plpgsql as $$ begin
    begin
        execute p_query;
    exception when others then
        if (p_message is null or sqlerrm ilike p_message) and (p_code is null or sqlstate=p_code) then return; end if;
        raise;
    end;
    raise exception 'Expected a rejected timing edit for %',p_query;
end $$;

do $$ begin
    assert has_function_privilege('authenticated','public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)','EXECUTE');
    assert not has_function_privilege('anon','public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)','EXECUTE');
    assert not has_function_privilege('service_role','public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)','EXECUTE');
end $$;

set role authenticated;
do $$ declare actor integer;
begin
    foreach actor in array array[3,4] loop
        perform set_config('request.jwt.claim.sub',fixture_schedule_id(actor)::text,true);
        perform pg_temp.expect_match_schedule_failure($q$
            select fixture_save_match_schedule(10,7801,31,101,'{"match_duration_minutes":45}')
        $q$,null,'42501');
    end loop;
    perform set_config('request.jwt.claim.sub',fixture_schedule_id(1)::text,true);
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(null,7801,31,101,'{"match_duration_minutes":45}')
    $q$,null,'42501');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7802,33,104,'{"match_duration_minutes":45}')
    $q$,null,'42501');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7803,34,105,'{"match_duration_minutes":45}')
    $q$,'%draw changed%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,32,101,'{"match_duration_minutes":45}')
    $q$,'%match timing changed%');
end $$;

select set_config('request.jwt.claim.sub',fixture_schedule_id(1)::text,false);
do $$ begin
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"match_duration_minutes":45}','2035-05-01Z')
    $q$,'%changed%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"match_duration_minutes":45}','2035-06-01Z','2035-05-01Z')
    $q$,'%changed%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"match_duration_minutes":0}')
    $q$,'%positive duration%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"not_before":"2035-06-16T09:01:00Z"}')
    $q$,'%before%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"court_name":"Court 3"}')
    $q$,'%playing hours%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":"2035-06-17T09:00:00Z","scheduled_end":"2035-06-17T10:00:00Z"}')
    $q$,'%playing hours%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":"2035-06-18T09:00:00Z","scheduled_end":"2035-06-18T10:00:00Z"}')
    $q$,'%playing hours%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":"2035-06-16T15:45:00Z","scheduled_end":"2035-06-16T16:45:00Z"}')
    $q$,'%playing hours%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":null,"scheduled_end":null}')
    $q$,'%published match%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":"2035-06-16T10:01:00Z","scheduled_end":"2035-06-16T11:01:00Z"}')
    $q$,'%overlap%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":"2035-06-16T14:15:00Z","scheduled_end":"2035-06-16T15:15:00Z"}')
    $q$,'%overlap%');
    -- Court 1 is free, but a player has only five minutes between this match and Court 2.
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":"2035-06-16T12:00:00Z","scheduled_end":"2035-06-16T12:55:00Z","match_duration_minutes":55}')
    $q$,'%rest%');
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,106,'{"match_duration_minutes":45}')
    $q$,'%play has started%');
    assert (select updated_at='2035-06-01Z'::timestamptz and match_duration_minutes is null
        and not_before is null from public.draw_matches where id=fixture_schedule_id(101));
end $$;
reset role;

begin;
update public.event_play_days set match_duration_minutes=75 where event_id=7801 and play_date='2035-06-16';
set local role authenticated;
do $$ begin
    perform pg_temp.expect_match_schedule_failure($q$
        select fixture_save_match_schedule(10,7801,31,101,'{"scheduled_start":"2035-06-16T10:00:00Z","scheduled_end":"2035-06-16T11:00:00Z"}')
    $q$,'%duration%');
end $$;
rollback;

-- A new booking on a managed timetable stays private until the schedule is published.
begin;
delete from public.draw_match_sets where match_id=fixture_schedule_id(106);
set local role authenticated;
do $$ declare receipt jsonb; begin
    receipt:=fixture_save_match_schedule(10,7801,31,106,'{"court_name":"Court 2",
        "scheduled_start":"2035-06-16T14:30:00Z","scheduled_end":"2035-06-16T15:30:00Z"}');
    assert receipt->'needsSchedulePublication'='true'::jsonb;
end $$;
reset role;
do $$ begin
    assert (select not (published_assignments ? fixture_schedule_id(106)::text)
        and assignments->fixture_schedule_id(106)::text->'pinned'='true'::jsonb
        and (assignments->fixture_schedule_id(106)::text->>'scheduled_start')::timestamptz='2035-06-16T14:30:00Z'
        and source_fingerprint is distinct from public.tm_source_fingerprint(7801)
        from public.tournament_schedules where event_id=7801);
end $$;
rollback;

do $$ begin
    assert (select to_jsonb(s) from public.tournament_schedules s where event_id=7801)
        = (select to_jsonb(p) from prior_schedule p), 'A rejected edit changed the timetable';
end $$;

set role authenticated;
select fixture_save_match_schedule(10,7801,31,101,
    '{"match_duration_minutes":45,"not_before":"2035-06-16T08:45:00Z","scheduled_end":"2035-06-16T09:45:00Z"}') as edited \gset
select set_config('fixture_schedule.edited_receipt',:'edited',false);
do $$ begin
    perform pg_temp.expect_match_schedule_failure($q$
        select public.tm_host_schedule(fixture_schedule_id(10),7801,'publish_schedule',
            jsonb_build_object('p_expected',8,'p_source',current_setting('fixture_schedule.review_source')))
    $q$,'%tournament changed%');
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
select fixture_save_match_schedule(null,7803,34,105,'{"match_duration_minutes":55,"not_before":"2035-06-16T08:00:00Z"}') as private_edited \gset
reset role;

do $$ declare receipt jsonb:=current_setting('fixture_schedule.edited_receipt')::jsonb;
    edited public.draw_matches;
    timetable public.tournament_schedules;
    baseline public.tournament_schedules;
    published jsonb;
begin
    select * into edited from public.draw_matches where id=fixture_schedule_id(101);
    select * into timetable from public.tournament_schedules where event_id=7801;
    select * into baseline from prior_schedule;
    published:=timetable.published_assignments->edited.id::text;
    assert receipt->>'eventId'='7801' and receipt->>'drawId'=edited.draw_id::text
        and receipt->>'matchId'=edited.id::text and (receipt->>'updatedAt')::timestamptz=edited.updated_at;
    assert edited.match_duration_minutes=45 and edited.not_before='2035-06-16T08:45:00Z'::timestamptz
        and edited.scheduled_start='2035-06-16T09:00:00Z'::timestamptz
        and edited.scheduled_end='2035-06-16T09:45:00Z'::timestamptz and edited.status='scheduled';
    assert (published->>'scheduled_start')::timestamptz=edited.scheduled_start
        and (published->>'scheduled_end')::timestamptz=edited.scheduled_end and published->>'court_name'=edited.court_name
        and published->'pinned'='true'::jsonb;
    assert timetable.published_assignments-edited.id::text=baseline.published_assignments-edited.id::text;
    assert timetable.status='draft' and timetable.assignments=baseline.assignments and timetable.fixtures=baseline.fixtures
        and timetable.settings=baseline.settings and timetable.published_revision=baseline.published_revision
        and timetable.source_fingerprint<>public.tm_source_fingerprint(7801), 'Saved timing invalidates a previously reviewed draft';
    assert (select match_duration_minutes=55 and scheduled_start is null and scheduled_end is null
        and not_before='2035-06-16T08:00:00Z'::timestamptz from public.draw_matches where id=fixture_schedule_id(105));
    assert not exists (select from public.tournament_schedules where event_id=7803);
end $$;

-- The two sessions review different neighboring matches. Either move fits the
-- original timeline alone, so checking only the target version cannot stop a clash.
create extension dblink;
do $$ declare
    conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
        split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
    first_pid integer;
    second_pid integer;
    first_version timestamptz;
    first_receipt jsonb;
    deadline timestamptz;
    changes jsonb:='{"scheduled_start":"2035-06-16T10:00:00Z","scheduled_end":"2035-06-16T11:00:00Z","match_duration_minutes":60}';
begin
    select updated_at into first_version from public.draw_matches where id=fixture_schedule_id(101);
    perform dblink_connect('schedule_leader',conn);
    perform dblink_connect('schedule_follower',conn);
    select pid into first_pid from dblink('schedule_leader','select pg_backend_pid()') session(pid integer);
    select pid into second_pid from dblink('schedule_follower','select pg_backend_pid()') session(pid integer);
    perform dblink_exec('schedule_leader','begin');
    perform dblink_exec('schedule_leader','set local role authenticated');
    perform dblink_exec('schedule_leader','set local request.jwt.claim.sub=''00000000-0000-4000-8000-000000000001''');
    select receipt into first_receipt from dblink('schedule_leader',format(
        'select public.fixture_save_match_schedule(null,7801,31,101,%L,%L)',changes,first_version)) result(receipt jsonb);
    assert first_receipt->>'matchId'=fixture_schedule_id(101)::text;

    perform dblink_exec('schedule_follower','set statement_timeout=''12s''');
    perform dblink_exec('schedule_follower','set role authenticated');
    perform dblink_exec('schedule_follower',format('set request.jwt.claim.sub=%L',fixture_schedule_id(2)));
    assert dblink_send_query('schedule_follower',format(
        'select public.fixture_save_match_schedule(10,7801,32,102,%L)',changes))=1;
    deadline:=clock_timestamp()+interval '5 seconds';
    loop
        exit when first_pid=any(pg_blocking_pids(second_pid))
            and exists (select from pg_locks where pid=second_pid and locktype='advisory' and not granted);
        if clock_timestamp()>deadline or dblink_is_busy('schedule_follower')=0 then
            raise exception 'The competing edit did not wait for the shared event schedule lock';
        end if;
        perform pg_sleep(.01);
    end loop;

    perform dblink_exec('schedule_leader','commit');
    assert not exists (select from dblink_get_result('schedule_follower',false) result(receipt jsonb));
    assert dblink_error_message('schedule_follower') ilike '%overlap%';
    perform dblink_disconnect('schedule_leader');
    perform dblink_disconnect('schedule_follower');
end $$;

do $$ begin
    assert (select scheduled_start='2035-06-16T10:00:00Z'::timestamptz and scheduled_end='2035-06-16T11:00:00Z'::timestamptz
        from public.draw_matches where id=fixture_schedule_id(101));
    assert (select scheduled_start='2035-06-16T11:00:00Z'::timestamptz and updated_at='2035-06-01Z'::timestamptz
        from public.draw_matches where id=fixture_schedule_id(102));
    assert (select (published_assignments->fixture_schedule_id(101)::text->>'scheduled_start')::timestamptz='2035-06-16T10:00:00Z'::timestamptz
        and (published_assignments->fixture_schedule_id(102)::text->>'scheduled_start')::timestamptz='2035-06-16T11:00:00Z'::timestamptz
        from public.tournament_schedules where event_id=7801);
end $$;

-- With no private draft, the released slot and the saved timetable agree.
update public.tournament_schedules set status='published',assignments=published_assignments,
    published_revision=revision,source_fingerprint=public.tm_source_fingerprint(event_id) where event_id=7801;
select updated_at as match_version from public.draw_matches where id=fixture_schedule_id(101) \gset
set role authenticated;
select fixture_save_match_schedule(null,7801,31,101,'{"match_duration_minutes":50,"scheduled_end":"2035-06-16T10:50:00Z"}',
    :'match_version') as published_change \gset
reset role;
do $$ begin
    assert (select status='published' and published_revision=revision and assignments=published_assignments
        and (published_assignments->fixture_schedule_id(101)::text->>'scheduled_end')::timestamptz='2035-06-16T10:50:00Z'::timestamptz
        and source_fingerprint=public.tm_source_fingerprint(event_id) from public.tournament_schedules where event_id=7801);
end $$;
select 'Reviewed match timing, public projection and concurrent court booking checks passed' as result;
