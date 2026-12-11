-- Include in the disposable scheduling fixture after its own checks.
-- From #73's worktree use:
-- psql -X -d fourm_host_schedule_test -v draw_preparation=/path/from/pr71.sql \
--   -v schedule_migration=/path/from/pr73.sql -v opening_pairing_migration=/path/to/migration.sql \
--   -v saved_opening_fixture=/path/to/this/file.sql -f tests/tournament/host-schedule.sql
\if :{?opening_pairing_migration}
\else
    do $$ begin raise exception 'Supply -v opening_pairing_migration=/path/to/reviewed_saved_opening_pairings.sql'; end $$;
\endif
do $$ begin
    if current_database()<>'fourm_host_schedule_test' or inet_server_addr() is not null
        or to_regclass('pg_temp.receipts') is null
        or to_regprocedure('test_fixture.booking(integer,text,text)') is null then
        raise exception 'Use the rolled-back local court scheduling fixture';
    end if;
end $$;
create temporary table opening_legacy_functions as
select oid,prosrc,proacl from pg_proc where oid in (
    'public.tm_snapshot(bigint)'::regprocedure,'public.tm_publish_schedule(bigint,integer)'::regprocedure,
    'public.tm_save_draw(bigint,uuid,integer,jsonb)'::regprocedure
);
\i :opening_pairing_migration

insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id,is_visible)
values(940047,'Fictional opening pairings','2035-01-22','2035-01-22','Fixture courts','fixture-early-pairings',true,
    test_fixture.draw_object(101),false);
insert into public.tournament_divisions(id,event_id,name,format)
values(test_fixture.draw_object(247),940047,'Fictional Open','doubles');
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status)
select test_fixture.draw_object(9200+i),940047,test_fixture.draw_object(247),'Fictional Open',
    'Fixture Player '||(2*i+3),'player-'||(2*i+3)||'@example.invalid',
    'Fixture Player '||(2*i+4),'player-'||(2*i+4)||'@example.invalid','paid','registered'
from generate_series(1,3) i;
insert into public.tournament_access(event_id,user_id,capabilities) values
    (940047,test_fixture.actor(4),array['results']),
    (940047,test_fixture.actor(5),array['draws']);

create function test_fixture.opening_bracket() returns jsonb stable language sql as $$
    select jsonb_build_object('format','knockout','groups','[]'::jsonb,
        'entries',(select jsonb_agg(jsonb_build_object('id',test_fixture.draw_object(9230+i),
            'source_registration_id',test_fixture.draw_object(9200+i))) from generate_series(1,3) i),
        'matches',(select jsonb_agg(jsonb_build_object(
            'id',test_fixture.draw_object(n),'stage','knockout','round_code',case when round=1 then 'SF' else 'F' end,
            'round_label',case when round=1 then 'Semifinal' else 'Final' end,'round_number',round,'bracket_position',position,
            'entry_one_id',test_fixture.draw_object(one),'entry_two_id',test_fixture.draw_object(two),
            'winner_entry_id',test_fixture.draw_object(bye),'result_type',case when bye is not null then 'walkover' end,
            'winner_to_match_id',case when round=1 then test_fixture.draw_object(9253) end,
            'winner_to_slot',case when round=1 then position end))
        from (values (9251,1,1,9231,null,9231),(9252,1,2,9232,9233,null),(9253,2,1,9231,null,null))
            m(n,round,position,one,two,bye)))
$$;
-- The existing test UUID formatter concatenates its argument and is null on a missing team.
create function test_fixture.opening_plan(revision integer) returns jsonb stable language sql as $$
    select jsonb_build_object('p_expected',revision,'p_source',data->>'sourceFingerprint','p_settings',test_fixture.court_settings(),
        'p_assignments',jsonb_build_object(
          test_fixture.draw_object(9252)::text,test_fixture.booking(1,'09:00','09:45')||'{"pinned":true}',
          test_fixture.draw_object(9253)::text,test_fixture.booking(1,'10:05','10:50')),
        'p_fixtures',jsonb_build_array(
          jsonb_build_object('id',test_fixture.draw_object(9252),'draw_id',data#>>'{draws,0,id}'),
          jsonb_build_object('id',test_fixture.draw_object(9253),'draw_id',data#>>'{draws,0,id}')))
    from (select test_fixture.host_schedule('snapshot','{}',940047,101) data) s
$$;
create function test_fixture.opening_action(action_name text,payload jsonb default '{}',host_org integer default 101)
returns jsonb language sql as $$
    select public.tm_opening_pairing(940047,(select (r.payload->>'drawId')::uuid from pg_temp.receipts r where r.label='opening-draw'),
        action_name,payload,test_fixture.draw_object(host_org))
$$;
create function test_fixture.saved_swap() returns jsonb language sql as $$
    select jsonb_build_object('p_draw_token',r.payload->'drawToken',
       'first',r.payload#>'{slots,0}','second',r.payload#>'{slots,2}')
    from pg_temp.receipts r where r.label='opening-review'
$$;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940047,'confirm',jsonb_build_object(
    'p_division',test_fixture.draw_object(247),'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940047,'confirm',jsonb_build_object(
    'p_division',test_fixture.draw_object(247),'p_kind','format_and_seeds','p_expected',1,'p_payload',jsonb_build_object(
        'configuration','{"format":"knockout","ranking_source":"active","sets_to_win":2,"seeded_team_count":1,"plate_mode":"none"}'::jsonb,
        'seeds',(select jsonb_agg(test_fixture.draw_object(n) order by n) from generate_series(9201,9203) n))));
insert into receipts select 'opening-draw',public.tm_host_draw_preparation(test_fixture.draw_object(101),940047,'save_draw',jsonb_build_object(
    'p_division',test_fixture.draw_object(247),'p_expected',3,'p_draw_token',null,'p_draw',test_fixture.opening_bracket()));
select test_fixture.host_schedule('save_availability',
    jsonb_build_object('p_expected',0,'p_source',test_fixture.opening_plan(0)->>'p_source',
        'p_settings',test_fixture.court_settings(),'p_days',test_fixture.court_days()),940047,101);
select test_fixture.host_schedule('save_schedule',test_fixture.opening_plan(0),940047,101);
insert into receipts select 'opening-timetable',test_fixture.host_schedule('snapshot','{}',940047,101)->'schedule';
insert into receipts select 'opening-review',test_fixture.opening_action('review');

select test_fixture.expect_state($$select test_fixture.opening_action('review','{}',102)$$,'42501');
select test_fixture.expect_state($$select public.tm_opening_pairing(940042,
    (select (r.payload->>'drawId')::uuid from pg_temp.receipts r where r.label='opening-draw'),
    'review','{}',test_fixture.draw_object(101))$$,'42501');
select test_fixture.expect_state($$select test_fixture.opening_action('swap',
    jsonb_set(test_fixture.saved_swap(),'{first,entryId}','null'))$$,'40001');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state($$select test_fixture.opening_action('review')$$,'42501');
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state($$select test_fixture.opening_action('review')$$,'42501');
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state($$select test_fixture.opening_action('review','{}',null)$$,'42501');
select test_fixture.claims(5,5) as claims \gset
insert into receipts select 'opening-platform-review',test_fixture.opening_action('review','{}',null);
do $$ begin
    assert (select payload->'organisationId'='null'::jsonb
        and payload->>'drawToken'=(select payload->>'drawToken' from receipts where label='opening-review')
        from receipts where label='opening-platform-review');
end $$;

select test_fixture.claims(1,1) as claims \gset
insert into receipts select 'opening-swap',test_fixture.opening_action('swap',test_fixture.saved_swap());
select test_fixture.expect_state($$select test_fixture.opening_action('swap',test_fixture.saved_swap())$$,'40001');
do $$ declare
    snapshot jsonb:=test_fixture.host_schedule('snapshot','{}',940047,101);
    swap_receipt jsonb:=(select payload from receipts where label='opening-swap');
begin
    assert (select payload @> '{"scheduleNeedsReview":false}' from receipts where label='opening-review');
    assert swap_receipt @> '{"action":"swap","eventId":940047,"scheduleNeedsReview":true}';
    assert swap_receipt->>'drawToken'=snapshot#>>'{draws,0,_review_token}';
    assert swap_receipt->>'drawToken'<>(select payload->>'drawToken' from receipts where label='opening-review');
    assert swap_receipt#>>'{slots,0,entryId}'=test_fixture.draw_object(9232)::text;
    assert swap_receipt#>>'{slots,2,entryId}'=test_fixture.draw_object(9231)::text;
    assert snapshot->'schedule'=(select payload from receipts where label='opening-timetable');
    assert snapshot->>'sourceFingerprint' is distinct from snapshot#>>'{schedule,source_fingerprint}';
    assert (select status='walkover' and winner_entry_id=test_fixture.draw_object(9232)
        from public.draw_matches where id=test_fixture.draw_object(9251));
    assert (select entry_one_id=test_fixture.draw_object(9232) and entry_two_id is null
        from public.draw_matches where id=test_fixture.draw_object(9253));
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
    assert not exists (select from public.draw_matches where id='83000000-0000-4000-8000-000000009253');
    assert not has_function_privilege('anon','public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid)','EXECUTE');
end $$;
reset role;

-- Revalidate the retained pins against the revised draw before publication.
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.host_schedule('save_schedule',test_fixture.opening_plan(1),940047,101);
reset role;
update public.calendar set is_visible=true where id=940047;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select public.tm_host_draw_preparation(test_fixture.draw_object(101),940047,'publish_draw',jsonb_build_object(
    'p_draw',d->>'id','p_draw_token',d->>'_review_token','p_expected',d->>'updated_at'))
from jsonb_array_elements(test_fixture.host_schedule('snapshot','{}',940047,101)->'draws') d;
select test_fixture.host_schedule('publish_schedule',jsonb_build_object('p_expected',2,
    'p_source',test_fixture.opening_plan(2)->>'p_source'),940047,101);
select test_fixture.expect_state($$select test_fixture.opening_action('review')$$,'40001');
reset role;

do $$ begin
    assert (select status='scheduled' and court_name='Court 1' and entry_one_id=test_fixture.draw_object(9232)
        from public.draw_matches where id=test_fixture.draw_object(9253));
    assert (select jsonb_array_length(jsonb_agg(details))=1 from public.tournament_audit where event_id=940047
        and action='draw.opening_pair_swapped');
    assert not exists(select from opening_legacy_functions b left join pg_proc p using(oid)
        where (p.prosrc,p.proacl) is distinct from (b.prosrc,b.proacl));
    assert not has_function_privilege('service_role','public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid)','EXECUTE');
end $$;
\echo 'PASS: authorised saved opening swap, bye advancement and private court revalidation'
