-- Included by tests/tournament/host-schedule.sql after its existing checks.
-- psql -X -d fourm_host_schedule_test -v draw_preparation=/absolute/pr71.sql \
--   -v schedule_migration=/absolute/pr73.sql -v score_migration=/absolute/pr70-scoring.sql \
--   -v group_qualification_migration=/absolute/group.sql \
--   -v group_qualification_fixture=tests/tournament/host-group-advancement.sql -f tests/tournament/host-schedule.sql
\if :{?group_qualification_migration}
\else
    do $$ begin raise exception 'Supply -v group_qualification_migration=/absolute/path/to/organiser_group_advancement.sql'; end $$;
\endif
\if :{?score_migration}
\else
    do $$ begin raise exception 'Supply -v score_migration=/absolute/path/to/activate_reviewed_organiser_scoring.sql'; end $$;
\endif
do $$ begin
    if current_database()<>'fourm_host_schedule_test' or inet_server_addr() is not null
        or to_regclass('pg_temp.receipts') is null or to_regprocedure('test_fixture.group_plan(text,text,text)') is null
        or to_regprocedure('public.tm_host_group_qualification(uuid,bigint,text,jsonb)') is not null then
        raise exception 'Include group advancement only in the disposable scope of the scheduling fixture';
    end if;
end $$;

-- Carried by the deployed native scoring schema. The platform writer remains the tracked legacy implementation.
alter table public.draw_matches add column if not exists result_summary smallint[];

-- Load the three exact reviewed scorer functions used by advancement. The
-- fixture does not install the unrelated scorer-grant and finish integrations.
\lo_import :score_migration
\set score_fixture_oid :LASTOID
create temp table reviewed_score_migration as select convert_from(lo_get(:score_fixture_oid::oid),'UTF8') source;
\lo_unlink :score_fixture_oid
\unset score_fixture_oid
do $$
declare
    migration text:=(select source from reviewed_score_migration);
    helper text;
    start_at integer;
    definition text;
    body_delimiter text;
begin
    foreach helper in array array['tm_score_check_routes','tm_score_resolve_routes','tm_score_refresh_standings'] loop
        start_at:=strpos(lower(migration),'create function private.'||helper||'(');
        definition:=substr(migration,start_at);
        body_delimiter:=(regexp_match(definition,'(?i)\mas\s+(\$[a-z_]*\$)'))[1];
        if start_at=0 or body_delimiter is null or split_part(definition,body_delimiter,2)='' then
            raise exception 'Expected reviewed scorer migration function %',helper;
        end if;
        execute split_part(definition,body_delimiter,1)||body_delimiter||split_part(definition,body_delimiter,2)||body_delimiter||';';
        execute format('revoke all on function private.%I(uuid) from public,anon,authenticated,service_role',helper);
    end loop;
end $$;
drop table reviewed_score_migration;

create temp table pre_advancement_functions as
select p.oid,p.proacl,p.provolatile,p.prosecdef,p.proconfig,pg_get_functiondef(p.oid) definition
from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'tm\_%';
create temp table pre_advancement_rows as select test_fixture.timetable_rows() rows;
insert into receipts select 'legacy-draw-before-qualification',to_jsonb(d) from public.draws d where d.event_id=940043;
\i :group_qualification_migration

do $$ begin
    assert (select rows=test_fixture.timetable_rows() from pre_advancement_rows), 'Installing qualification changed tournament data';
    assert not exists(select from pre_advancement_functions b left join pg_proc p on p.oid=b.oid
        where (b.proacl,b.provolatile,b.prosecdef,b.proconfig,b.definition) is distinct from
        (p.proacl,p.provolatile,p.prosecdef,p.proconfig,pg_get_functiondef(p.oid))), 'A legacy RPC changed';
    assert has_function_privilege('authenticated','public.tm_host_group_qualification(uuid,bigint,text,jsonb)','execute');
    assert not has_function_privilege('anon','public.tm_host_group_qualification(uuid,bigint,text,jsonb)','execute');
    assert not has_function_privilege('service_role','public.tm_host_group_qualification(uuid,bigint,text,jsonb)','execute');
end $$;

create function test_fixture.advancement_scope(target bigint) returns uuid language sql immutable as $$
    select test_fixture.draw_object(case when target=940042 then 102 else 101 end)
$$;
create function test_fixture.advancement_match(fixture integer, round integer, slot integer, one uuid, two uuid,
    next integer default null, feed integer default null, bye uuid default null) returns jsonb language sql immutable as $$
    select jsonb_strip_nulls(jsonb_build_object('id',test_fixture.draw_object(fixture),'stage','knockout',
        'key','r'||round||'-m'||slot,'round_number',round,'round_code',case when next is null then 'r1' else 'r2' end,
        'round_label',case when next is null then 'Final' else 'Semifinals' end,'bracket_position',slot,
        'entry_one_id',one,'entry_two_id',two,'winner_to_match_id',test_fixture.draw_object(next),'winner_to_slot',feed,
        'winner_entry_id',bye,'result_type',case when bye is not null then 'walkover' end))
$$;
create function test_fixture.advancement_packet(event_id bigint, bracket jsonb, ranked jsonb default null) returns jsonb language sql as $$
    with reviewed as (select public.tm_host_schedule(test_fixture.advancement_scope(event_id),event_id,'snapshot','{}') snapshot),
    draw as (select d from reviewed cross join lateral jsonb_array_elements(snapshot->'draws') d where d->>'draw_kind'='main'),
    matches as (select m from reviewed cross join lateral jsonb_array_elements(snapshot->'matches') m
        where m->>'draw_id'=(select d->>'id' from draw) and m->>'stage'='group')
    select jsonb_build_object('p_draw',d->'id','p_expected',d->'updated_at','p_matches',bracket,
        'p_group_versions',coalesce((select jsonb_object_agg(m->>'id',m->'updated_at') from matches),'{}'),
        'p_group_results',coalesce((select jsonb_object_agg(m->>'id',jsonb_build_array(
            m->'group_id',m->'entry_one_id',m->'entry_two_id',m->'winner_entry_id',m->'status',m->'result_summary')) from matches),'{}'),
        'p_group_sets',coalesce((select jsonb_object_agg((s->>'match_id')||':'||(s->>'set_number'),
            jsonb_build_array(s->'entry_one_games',s->'entry_two_games',s->'is_match_tiebreak'))
            from jsonb_array_elements(snapshot->'sets') s where s->>'match_id' in (select m->>'id' from matches)),'{}'))
        ||case when ranked is not null then jsonb_build_object('p_ranked_qualifiers',ranked) else '{}' end
        ||case when snapshot->'groupPlacementReservations'->(d->>'id') ? 'token'
            then jsonb_build_object('p_group_booking_token',snapshot->'groupPlacementReservations'->(d->>'id')->'token') else '{}' end
    from reviewed,draw
$$;
create function test_fixture.advance(event_id bigint,packet jsonb) returns jsonb language sql as $$
    select public.tm_host_group_qualification(test_fixture.advancement_scope(event_id),event_id,'qualify',packet)
$$;
create function test_fixture.score_group(event_id bigint, fixture uuid, games_against integer) returns void language sql as $$
    select public.tm_record_result(event_id,id,updated_at,jsonb_build_object('kind','played','winner',entry_one_id,
        'sets',jsonb_build_array(jsonb_build_array(6,games_against),jsonb_build_array(6,games_against))))
    from public.draw_matches where id=fixture
$$;

-- Fixed mode starts with the actual group and its published court booking from #73.
insert into receipts values ('fixed-bracket',jsonb_build_array(test_fixture.advancement_match(8001,1,1,
    test_fixture.draw_object(703),test_fixture.draw_object(704))));
set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.timetable_error($$select test_fixture.advance(940042,
    test_fixture.advancement_packet(940042,(select payload from receipts where label='fixed-bracket')))$$,
    array['P0001','40001'],'finish|review');
select test_fixture.claims(6,6) as claims \gset
select test_fixture.score_group(940042,test_fixture.draw_object(752),2);
select test_fixture.claims(2,2) as claims \gset
insert into receipts select 'fixed-before-draft',test_fixture.advancement_packet(940042,(select payload from receipts where label='fixed-bracket'));
do $$ begin
    assert (select payload->>'p_group_booking_token' is not null from receipts where label='fixed-before-draft');
end $$;
select test_fixture.host_schedule('save_schedule',test_fixture.group_plan('r1-m1','11:30','12:15')||
    '{"p_expected":1}'::jsonb,940042,102);
insert into receipts select 'fixed-reviewed',test_fixture.advancement_packet(940042,(select payload from receipts where label='fixed-bracket'));
do $$
declare snapshot jsonb:=test_fixture.host_schedule('snapshot','{}',940042,102);
    draw_id text:=snapshot#>>'{draws,0,id}';
begin
    assert (select payload->>'p_group_booking_token' from receipts where label='fixed-reviewed')
        <> (select payload->>'p_group_booking_token' from receipts where label='fixed-before-draft');
    assert snapshot->'groupPlacementReservations'->draw_id#>>'{fixtures,r1-m1,published}'='true';
    assert (snapshot->'groupPlacementReservations'->draw_id#>>'{fixtures,r1-m1,scheduled_start}')::timestamptz
        ='2035-01-22T10:05:00+02:00'::timestamptz;
end $$;
reset role;

insert into receipts select 'fixed-schedule-exact',to_jsonb(t) from public.tournament_schedules t where event_id=940042;
insert into receipts select 'fixed-group-row',to_jsonb(m) from public.draw_matches m where id=test_fixture.draw_object(752);
insert into public.tournament_access(event_id,user_id,capabilities) values (940042,test_fixture.actor(4),array['results']);

savepoint private_fixed_event;
update public.calendar set is_visible=false where id=940042;
set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state($$select test_fixture.advance(940042,payload) from receipts where label='fixed-reviewed'$$,'42501');
reset role;
rollback to private_fixed_event;

savepoint late_group_result;
update public.draw_matches set actual_finish='2035-01-22T09:49:00+02:00',updated_at=clock_timestamp()
where id=test_fixture.draw_object(752);
set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.timetable_error($$select test_fixture.advance(940042,
    test_fixture.advancement_packet(940042,payload)) from receipts where label='fixed-bracket'$$,
    array['P0001','22023'],'group match finished too late');
reset role;
rollback to late_group_result;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.advance(940042,payload) from receipts where label='fixed-reviewed'$$,'42501');
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state($$select test_fixture.advance(940042,payload) from receipts where label='fixed-reviewed'$$,'42501');
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state($$select test_fixture.advance(940042,payload) from receipts where label='fixed-reviewed'$$,'42501');
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state($$select public.tm_host_group_qualification(test_fixture.advancement_scope(940042),940043,'qualify',payload)
    from receipts where label='fixed-reviewed'$$,'42501');
select test_fixture.expect_state($$select test_fixture.advance(940042,payload) from receipts where label='fixed-before-draft'$$,'40001');
select test_fixture.expect_state($$select test_fixture.advance(940042,payload-'p_group_booking_token') from receipts where label='fixed-reviewed'$$,'40001');
select test_fixture.expect_state($$select test_fixture.advance(940042,payload||'{"p_group_versions":{}}') from receipts where label='fixed-reviewed'$$,'40001');
select test_fixture.expect_state($$select test_fixture.advance(940042,payload||'{"p_group_sets":{}}') from receipts where label='fixed-reviewed'$$,'40001');
select test_fixture.expect_state($$select test_fixture.advance(940042,payload||'{"p_group_results":{}}') from receipts where label='fixed-reviewed'$$,'40001');
reset role;
do $$ begin
    assert (select to_jsonb(t) from public.tournament_schedules t where event_id=940042)
        =(select payload from receipts where label='fixed-schedule-exact');
    assert not exists(select from public.draw_matches where id=test_fixture.draw_object(8001));
end $$;

set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
insert into receipts select 'fixed-advanced',test_fixture.advance(940042,payload) from receipts where label='fixed-reviewed';
do $$
declare snapshot jsonb:=test_fixture.host_schedule('snapshot','{}',940042,102);
begin
    assert (select payload @> jsonb_build_object('organisationId',test_fixture.draw_object(102),'eventId',940042,'action','qualify',
        'divisionId',test_fixture.draw_object(212),'drawId',snapshot#>>'{draws,0,id}') from receipts where label='fixed-advanced');
    assert not (coalesce(snapshot->'groupPlacementReservations','{}') ? (snapshot#>>'{draws,0,id}'));
end $$;
select test_fixture.expect_state($$select test_fixture.advance(940042,payload) from receipts where label='fixed-reviewed'$$,'40001');
reset role;
do $$
declare schedule public.tournament_schedules;
    prior jsonb:=(select payload from receipts where label='fixed-schedule-exact');
    real_key text:=test_fixture.draw_object(8001)::text;
begin
    select * into schedule from public.tournament_schedules where event_id=940042;
    assert schedule.published_revision=(prior->>'published_revision')::integer and schedule.revision>(prior->>'revision')::integer;
    assert schedule.status='draft' and schedule.source_fingerprint=public.tm_source_fingerprint(940042);
    assert (schedule.assignments->real_key->>'scheduled_start')::timestamptz='2035-01-22T11:30:00+02:00'::timestamptz;
    assert (schedule.published_assignments->real_key->>'scheduled_start')::timestamptz='2035-01-22T10:05:00+02:00'::timestamptz;
    assert not exists(select from jsonb_object_keys(schedule.assignments||schedule.published_assignments) k where k like '%:future:%');
    assert (select to_jsonb(m) from public.draw_matches m where id=test_fixture.draw_object(752))=(select payload from receipts where label='fixed-group-row');
    assert exists(select from public.tournament_audit where event_id=940042 and action='groups.qualified' and actor=test_fixture.actor(2));
end $$;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
    assert (select status='scheduled' and scheduled_start='2035-01-22T10:05:00+02:00'::timestamptz and court_name='Court 2'
        from public.draw_matches where id=test_fixture.draw_object(8001));
end $$;
reset role;

-- A small complete round robin for All and Best-placed. The score variation
-- produces a definite extra pair instead of settling a tie by a seeded lot.
insert into public.annual_licenses(player_id,season_year) values (4,2035);
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
values (940044,'Fictional All qualifier','2035-01-21','2035-01-22','Fixture Courts','fixture-all-qualification',true,test_fixture.draw_object(101)),
       (940045,'Fictional Best-placed qualifier','2035-01-21','2035-01-22','Fixture Courts','fixture-best-qualification',true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format) values
  (test_fixture.draw_object(244),940044,'All teams','doubles'),(test_fixture.draw_object(245),940045,'Best-placed teams','doubles');
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status,pay_token)
select test_fixture.draw_object(base+100+pair),event_id,test_fixture.draw_object(division_id),division,
    'Fixture Player '||(pair*2-1),'player-'||(pair*2-1)||'@example.invalid',
    'Fixture Player '||(pair*2),'player-'||(pair*2)||'@example.invalid',
    'paid','registered',test_fixture.draw_object(base+500+pair)
from (values (940044,244,2000,4,'All teams'),(940045,245,3000,6,'Best-placed teams')) v(event_id,division_id,base,pairs,division)
cross join lateral generate_series(1,pairs) pair;

create function test_fixture.prepare_ranked_group(event_id bigint,division_id uuid,base integer,teams_per_group integer,mode text)
returns void language plpgsql as $$
declare
    organisation uuid:=test_fixture.advancement_scope(event_id);
    draft jsonb;
    saved jsonb;
    registrations jsonb;
begin
    select jsonb_agg(test_fixture.draw_object(base+100+i) order by i) into registrations from generate_series(1,teams_per_group*2) i;
    perform public.tm_host_draw_preparation(organisation,event_id,'confirm',jsonb_build_object(
        'p_division',division_id,'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
    perform public.tm_host_draw_preparation(organisation,event_id,'confirm',jsonb_build_object(
        'p_division',division_id,'p_kind','format_and_seeds','p_expected',1,
        'p_payload',jsonb_build_object('configuration',jsonb_build_object('format','group_knockout','groups',2,
            'advancers',1,'ranking_source','active','sets_to_win',2,'seeded_team_count',0,'plate_mode','none',
            'playoff_mode',case when mode='all' then 'top4' else 'none' end,
            'qualification',jsonb_build_object('mode',mode,'extras',case when mode='best_placed' then 1 else 0 end)),
            'seeds',registrations)));
    with teams as (
        select i,(i-1)/teams_per_group+1 group_number from generate_series(1,teams_per_group*2) i
    ), pairings as (
        select a.i one,b.i two,a.group_number, row_number() over (order by a.i,b.i)::integer fixture
        from teams a join teams b on b.group_number=a.group_number and a.i<b.i
    )
    select jsonb_build_object('format','group_knockout','groups',jsonb_build_array(
        jsonb_build_object('id',test_fixture.draw_object(base+201),'name','Group A','display_order',1),
        jsonb_build_object('id',test_fixture.draw_object(base+202),'name','Group B','display_order',2)),
        'entries',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(base+i),
            'group_id',test_fixture.draw_object(base+200+group_number),'source_registration_id',test_fixture.draw_object(base+100+i)) order by i)
            from teams),
        'matches',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(base+300+fixture),'stage','group',
            'group_id',test_fixture.draw_object(base+200+group_number),'round_number',1,'round_code','G1','round_label','Groups',
            'bracket_position',fixture,'entry_one_id',test_fixture.draw_object(base+one),'entry_two_id',test_fixture.draw_object(base+two)) order by fixture)
            from pairings)) into draft;
    perform public.tm_host_draw_preparation(organisation,event_id,'save_draw',jsonb_build_object(
        'p_division',division_id,'p_expected',3,'p_draw_token',null,'p_draw',draft));
    saved:=test_fixture.host_schedule('snapshot','{}',event_id,101)#>'{draws,0}';
    perform public.tm_host_draw_preparation(organisation,event_id,'publish_draw',jsonb_build_object(
        'p_draw',saved->'id','p_expected',saved->'updated_at','p_draw_token',saved->'_review_token'));
end $$;

create function test_fixture.ranked_group_schedule(event_id bigint,base integer) returns jsonb language sql as $$
    with reviewed as (select test_fixture.host_schedule('snapshot','{}',event_id,101) snapshot),
    schedule as (select snapshot#>>'{draws,0,id}' draw_id,snapshot->>'sourceFingerprint' source from reviewed),
    bookings as (select s.draw_id,s.source,fixture_id,booking from schedule s cross join lateral (values
        (test_fixture.draw_object(base+301)::text,test_fixture.booking(1,'09:00','09:45')),
        (test_fixture.draw_object(base+302)::text,test_fixture.booking(2,'09:00','09:45')),
        (s.draw_id||':future:r1-m1',test_fixture.booking(1,'11:00','11:45')),
        (s.draw_id||':future:r1-m2',test_fixture.booking(2,'12:15','13:00')),
        (s.draw_id||':future:r2-m1',test_fixture.booking(2,'13:30','14:15')),
        (s.draw_id||':future:placement-3-4',test_fixture.booking(3,'14:45','15:30'))) v(fixture_id,booking))
    select jsonb_build_object('p_expected',0,'p_source',source,'p_settings',test_fixture.court_settings(),
        'p_assignments',jsonb_object_agg(fixture_id,booking),
        'p_fixtures',jsonb_agg(jsonb_build_object('id',fixture_id,'draw_id',draw_id) order by fixture_id))
    from bookings group by source
$$;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.prepare_ranked_group(940044,test_fixture.draw_object(244),2000,2,'all');
select test_fixture.prepare_ranked_group(940045,test_fixture.draw_object(245),3000,3,'best_placed');

select test_fixture.host_schedule('save_availability',jsonb_build_object('p_expected',0,
    'p_source',test_fixture.host_schedule('snapshot','{}',940044,101)->>'sourceFingerprint',
    'p_settings',test_fixture.court_settings(),'p_days',test_fixture.court_days()),940044,101);
select test_fixture.host_schedule('save_schedule',test_fixture.ranked_group_schedule(940044,2000),940044,101);
select test_fixture.claims(6,6) as claims \gset
select test_fixture.score_group(940044,test_fixture.draw_object(2301),4);
select test_fixture.score_group(940044,test_fixture.draw_object(2302),3);
select test_fixture.score_group(940045,test_fixture.draw_object(3301),4);
select test_fixture.score_group(940045,test_fixture.draw_object(3302),0);
select test_fixture.score_group(940045,test_fixture.draw_object(3303),0);
select test_fixture.score_group(940045,test_fixture.draw_object(3304),3);
select test_fixture.score_group(940045,test_fixture.draw_object(3305),3);
select test_fixture.score_group(940045,test_fixture.draw_object(3306),3);

select test_fixture.claims(1,1) as claims \gset
insert into receipts values ('all-qualifiers',to_jsonb(array[test_fixture.draw_object(2003),test_fixture.draw_object(2001),
    test_fixture.draw_object(2002),test_fixture.draw_object(2004)]));
insert into receipts values ('best-qualifiers',to_jsonb(array[test_fixture.draw_object(3001),test_fixture.draw_object(3004),test_fixture.draw_object(3002)]));
insert into receipts values ('all-bracket',jsonb_build_array(
        test_fixture.advancement_match(8011,1,1,test_fixture.draw_object(2003),test_fixture.draw_object(2002),8013,1)
            ||jsonb_build_object('loser_to_match_id',test_fixture.draw_object(8014),'loser_to_slot',1),
        test_fixture.advancement_match(8012,1,2,test_fixture.draw_object(2004),test_fixture.draw_object(2001),8013,2)
            ||jsonb_build_object('loser_to_match_id',test_fixture.draw_object(8014),'loser_to_slot',2),
        test_fixture.advancement_match(8013,2,1,null,null),
        jsonb_build_object('id',test_fixture.draw_object(8014),'key','placement-3-4','stage','placement',
            'round_number',2,'bracket_position',2,'round_code','3_4','round_label','3rd place playoff')));
insert into receipts values ('best-bracket',jsonb_build_array(
        test_fixture.advancement_match(8021,1,1,test_fixture.draw_object(3001),null,8023,1,test_fixture.draw_object(3001)),
        test_fixture.advancement_match(8022,1,2,test_fixture.draw_object(3002),test_fixture.draw_object(3004),8023,2),
        test_fixture.advancement_match(8023,2,1,test_fixture.draw_object(3001),null)));
insert into receipts select 'all-packet',test_fixture.advancement_packet(940044,
    (select payload from receipts where label='all-bracket'),(select payload from receipts where label='all-qualifiers'));
insert into receipts select 'best-packet',test_fixture.advancement_packet(940045,
    (select payload from receipts where label='best-bracket'),(select payload from receipts where label='best-qualifiers'));

select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state($$select test_fixture.advance(940044,payload) from receipts where label='all-packet'$$,'42501');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state($$select test_fixture.advance(940044,payload) from receipts where label='all-packet'$$,'42501');
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.advance(940045,jsonb_set(payload,'{p_ranked_qualifiers,2}',to_jsonb(test_fixture.draw_object(3005))))
    from receipts where label='best-packet'$$,'40001');
select test_fixture.timetable_error($$select test_fixture.advance(940044,jsonb_set(payload,'{p_matches,0,loser_to_slot}','2'))
    from receipts where label='all-packet'$$,array['P0001','22023'],'finishing-place route');

-- A lead can replace the automatic best-placed pair only with a fresh eligible
-- alternative and a reason. Use a savepoint to exercise automatic selection too.
savepoint best_override;
insert into receipts select 'reviewed-override',jsonb_set(jsonb_set(payload,
    '{p_ranked_qualifiers,2}',to_jsonb(test_fixture.draw_object(3005))),
    '{p_matches,1,entry_one_id}',to_jsonb(test_fixture.draw_object(3005)))||jsonb_build_object('p_ranked_override',jsonb_build_object(
      'candidate_ids',jsonb_build_array(test_fixture.draw_object(3002),test_fixture.draw_object(3005)),
      'entry_ids',jsonb_build_array(test_fixture.draw_object(3005)),'reason','Fictional review reason'))
from receipts where label='best-packet';
select test_fixture.expect_state($$select test_fixture.advance(940045,jsonb_set(payload,'{p_ranked_override,candidate_ids}',
    jsonb_build_array(test_fixture.draw_object(3005)))) from receipts where label='reviewed-override'$$,'40001');
select test_fixture.advance(940045,payload) from receipts where label='reviewed-override';
reset role;
do $$ begin
    assert exists(select from public.draw_matches where id=test_fixture.draw_object(8022) and entry_one_id=test_fixture.draw_object(3005));
    assert exists(select from public.tournament_audit where event_id=940045 and action='groups.qualified'
        and details->>'override_reason'='Fictional review reason'
        and details->'override_entry_ids'=jsonb_build_array(test_fixture.draw_object(3005))
        and details->'automatic_entry_ids'=jsonb_build_array(test_fixture.draw_object(3002)));
end $$;
rollback to best_override;
select test_fixture.claims(1,1) as claims \gset
insert into receipts select 'all-advanced',test_fixture.advance(940044,payload) from receipts where label='all-packet';
insert into receipts select 'best-advanced',test_fixture.advance(940045,payload) from receipts where label='best-packet';
reset role;
do $$ begin
    assert (select payload @> '{"eventId":940044,"action":"qualify"}' from receipts where label='all-advanced');
    assert (select payload @> '{"eventId":940045,"action":"qualify"}' from receipts where label='best-advanced');
    assert (select status='draft' and published_revision is null and published_assignments='{}' and
        (assignments->test_fixture.draw_object(8011)::text->>'scheduled_start')::timestamptz='2035-01-22T11:00:00+02:00'::timestamptz
        and assignments->test_fixture.draw_object(8014)::text->>'court_name'='Court 3'
        and not exists(select from jsonb_object_keys(assignments) k where k like '%:future:%')
        from public.tournament_schedules where event_id=940044);
    assert (select count(*)=3 from public.draw_matches where id in(test_fixture.draw_object(8021),test_fixture.draw_object(8022),test_fixture.draw_object(8023)));
    assert (select entry_one_id=test_fixture.draw_object(3002) and entry_two_id=test_fixture.draw_object(3004)
        from public.draw_matches where id=test_fixture.draw_object(8022));
    assert (select status='walkover' and winner_entry_id=test_fixture.draw_object(3001)
        from public.draw_matches where id=test_fixture.draw_object(8021));
    assert (select array_agg(m.loser_to_slot order by m.loser_to_slot)=array[1,2]::smallint[]
        from public.draw_matches m where m.loser_to_match_id=test_fixture.draw_object(8014));
    assert (select to_jsonb(d) from public.draws d where d.event_id=940043)=(select payload from receipts where label='legacy-draw-before-qualification');
end $$;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
    assert (select count(*)=4 and bool_and(status='pending' and scheduled_start is null and scheduled_end is null and court_name is null)
        from public.draw_matches where id in(test_fixture.draw_object(8011),test_fixture.draw_object(8012),
            test_fixture.draw_object(8013),test_fixture.draw_object(8014)));
end $$;
reset role;
\echo 'PASS: organiser group qualification, fixed/All/Best-placed modes, third-place court transfer, and legacy API preservation'
