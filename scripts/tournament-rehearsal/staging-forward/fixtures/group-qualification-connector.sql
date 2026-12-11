-- Run inside the checked Stage replay after the existing fixtures.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_rehearsal_finish_tournament_test' or inet_server_addr() is not null
    or to_regprocedure('pg_temp.forward_claims(integer,text,integer)') is null then
    raise exception 'Use the disposable staging-scoped tournament rehearsal';
  end if;
end $$;

create function pg_temp.connector_id(slot integer) returns uuid language sql immutable strict as $$
  select ('40800000-0000-4000-8000-'||lpad((200+slot)::text,12,'0'))::uuid
$$;
create function pg_temp.connector_draw(action text,payload jsonb default '{}') returns jsonb language sql as $$
  select public.tm_host_fixed_draw_preparation(pg_temp.actor_id(101),10402,action,payload)
$$;
create function pg_temp.connector_schedule(action text,payload jsonb default '{}') returns jsonb language sql as $$
  select public.tm_host_fixed_court_schedule(pg_temp.actor_id(101),10402,action,payload)
$$;
create function pg_temp.connector_qualify(payload jsonb) returns jsonb language sql as $$
  select public.tm_host_group_qualification(pg_temp.actor_id(101),10402,'qualify',payload)
$$;
create function pg_temp.connector_bracket() returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('id',pg_temp.connector_id(slot),'key',fixture_key,'stage','knockout',
    'round_code',round_code,'round_label',round_label,'round_number',round_number,'bracket_position',position,
    'entry_one_id',pg_temp.connector_id(entry_one),'entry_two_id',pg_temp.connector_id(entry_two),
    'winner_to_match_id',pg_temp.connector_id(winner_to),'winner_to_slot',winner_side) order by slot)
  from (values (51,'r1-m1','r2','Semifinals',1,1,21,24,53,1),(52,'r1-m2','r2','Semifinals',1,2,22,23,53,2),
    (53,'r2-m1','r1','Final',2,1,null,null,null,null))
    fixture(slot,fixture_key,round_code,round_label,round_number,position,entry_one,entry_two,winner_to,winner_side)
$$;
create function pg_temp.connector_plan(revision integer,draw_id uuid,final_time time default '13:00') returns jsonb language sql as $$
  select jsonb_build_object('p_expected',revision,'p_source',pg_temp.connector_schedule('snapshot')->>'sourceFingerprint',
    'p_settings','{"duration":60,"rest":20}'::jsonb,
    'p_assignments',jsonb_object_agg(id,jsonb_build_object('court_name',court,'scheduled_start',(current_date+starts) at time zone 'UTC',
      'scheduled_end',(current_date+starts+interval '1 hour') at time zone 'UTC')),
    'p_fixtures',jsonb_agg(jsonb_build_object('id',id,'draw_id',draw_id)))
  from (values (pg_temp.connector_id(41)::text,'Court 1','08:00'::time),(pg_temp.connector_id(42)::text,'Court 2','08:00'::time),
    (draw_id||':future:r1-m1','Court 1','10:00'::time),(draw_id||':future:r1-m2','Court 2','11:30'::time),
    (draw_id||':future:r2-m1','Court 3',final_time)) booking(id,court,starts)
$$;
create function pg_temp.connector_request() returns jsonb language sql as $$
  with reviewed as materialized (select pg_temp.connector_schedule('snapshot') snapshot), draw as (
    select (snapshot->'draws'->0->>'id')::uuid id,snapshot from reviewed
  ), matches as (
    select m.value row from draw,jsonb_array_elements(snapshot->'matches') m(value)
    where m.value->>'stage'='group'
  )
  select jsonb_build_object('p_draw',draw.id,'p_expected',draw.snapshot#>>'{draws,0,updated_at}',
    'p_matches',pg_temp.connector_bracket(),
    'p_group_versions',(select jsonb_object_agg(row->>'id',row->'updated_at') from matches),
    'p_group_results',(select jsonb_object_agg(row->>'id',jsonb_build_array(row->'group_id',row->'entry_one_id',
      row->'entry_two_id',row->'winner_entry_id',row->'status',row->'result_summary')) from matches),
    'p_group_sets',(select jsonb_object_agg((s->>'match_id')||':'||(s->>'set_number'),
      jsonb_build_array(s->'entry_one_games',s->'entry_two_games',s->'is_match_tiebreak'))
      from jsonb_array_elements(draw.snapshot->'sets') s where s->>'match_id' in (select row->>'id' from matches)),
    'p_group_booking_token',draw.snapshot->'groupPlacementReservations'->draw.id::text->'token')
  from draw
$$;

insert into public.calendar(id,event_name,slug,start_date,end_date,venue,is_manual,is_visible,event_status,organisation_id,sapa_status)
values (10402,'Fictional Stage group qualifier','fictional-stage-group-qualifier',current_date,current_date,
  'Fictional courts',true,true,'active',pg_temp.actor_id(101),'Major');
insert into private.staging_fixed_pair_forward_events values (10402,pg_temp.actor_id(101));
select pg_temp.forward_claims(6,'platform@example.test',7) as connector_platform \gset
insert into public.tournament_divisions(id,event_id,name,format,sort_order,is_active,entry_fee,ranking_tier_id,ranking_category)
select pg_temp.connector_id(1),10402,'Fixture pairs','doubles',0,true,0,t.id,1
from public.ranking_tiers t where t.code='major';
insert into public.players(id,name,email,paid_registration,license_type,points)
select 1040200+p,'Fictional group player '||p,'stage-group-player-'||p||'@example.test',false,'none',100-p
from generate_series(1,8) p;
insert into public.temporary_licenses(player_id,event_id)
select 1040200+p,10402 from generate_series(1,8) p;
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status)
select pg_temp.connector_id(10+t),10402,pg_temp.connector_id(1),'Fixture pairs',a.name,a.email,b.name,b.email,'paid','registered'
from generate_series(1,4) t
join public.players a on a.id=1040200+(t*2-1)
join public.players b on b.id=1040200+t*2;

create temp table connector_requests(label text primary key,payload jsonb not null);
grant select,insert on connector_requests to authenticated;

set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as connector_owner \gset
do $prepare_connector_groups$
declare
  draw jsonb;
  match jsonb;
  format constant jsonb := '{"format":"group_knockout","groups":2,"sets_to_win":1,"advancers":2,"plate_mode":"none","playoff_mode":"none","qualification":{"mode":"fixed"}}';
begin
  perform pg_temp.connector_draw('confirm',jsonb_build_object('p_division',pg_temp.connector_id(1),
    'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
  perform pg_temp.connector_draw('confirm',jsonb_build_object('p_division',pg_temp.connector_id(1),
    'p_kind','format_and_seeds','p_expected',1,'p_payload',jsonb_build_object('configuration',format,
      'seeds',jsonb_build_array(pg_temp.connector_id(11),pg_temp.connector_id(13),pg_temp.connector_id(12),pg_temp.connector_id(14)))));
  perform pg_temp.connector_draw('save_draw',jsonb_build_object('p_division',pg_temp.connector_id(1),'p_expected',3,
    'p_draw_token',null,'p_draw',jsonb_build_object('format','group_knockout',
      'groups',(select jsonb_agg(jsonb_build_object('id',pg_temp.connector_id(30+g),'name',chr(64+g),'display_order',g))
        from generate_series(1,2) g),
      'entries',(select jsonb_agg(jsonb_build_object('id',pg_temp.connector_id(20+t),'source_registration_id',pg_temp.connector_id(10+t),
        'group_id',pg_temp.connector_id(30+(t+1)/2))) from generate_series(1,4) t),
      'matches',(select jsonb_agg(jsonb_build_object('id',pg_temp.connector_id(40+g),'group_id',pg_temp.connector_id(30+g),
        'stage','group','round_number',1,'round_code','group_r1','round_label','Group round 1','bracket_position',g,
        'entry_one_id',pg_temp.connector_id(19+g*2),'entry_two_id',pg_temp.connector_id(20+g*2)))
        from generate_series(1,2) g))));
  draw:=pg_temp.connector_draw('snapshot')#>'{draws,0}';
  perform pg_temp.connector_schedule('save_availability',jsonb_build_object('p_expected',0,
    'p_source',pg_temp.connector_schedule('snapshot')->>'sourceFingerprint','p_settings','{"duration":60,"rest":20}'::jsonb,
    'p_days',jsonb_build_array(jsonb_build_object('play_date',current_date,'start_time','07:00',
      'end_time','19:00','courts_count',4,'is_active',true))));
  assert pg_temp.connector_schedule('save_schedule',pg_temp.connector_plan(0,(draw->>'id')::uuid)) @> '{"status":"draft","revision":1}';
  perform pg_temp.connector_draw('publish_draw',jsonb_build_object('p_draw',draw->>'id','p_expected',draw->>'updated_at',
    'p_draw_token',draw->>'_review_token'));
  assert pg_temp.connector_schedule('publish_schedule',jsonb_build_object('p_expected',1,
    'p_source',pg_temp.connector_schedule('snapshot')->>'sourceFingerprint')) @> '{"status":"published","revision":1}';

  for slot in 41..42 loop
    draw:=pg_temp.connector_draw('snapshot')#>'{draws,0}';
    select m into strict match from jsonb_array_elements(pg_temp.connector_draw('snapshot')->'matches') m
      where m->>'id'=pg_temp.connector_id(slot)::text;
    assert public.native_record_reviewed_main_result(pg_temp.actor_id(101),10402,(draw->>'id')::uuid,
      (draw->>'updated_at')::timestamptz,pg_temp.connector_id(slot),(match->>'updated_at')::timestamptz,
      jsonb_build_object('kind','played','winner',match->>'entry_one_id','sets','[{"games":[6,1]}]'::jsonb))->>'status'='completed';
  end loop;
end
$prepare_connector_groups$;
reset role;

-- Model the scheduled playing clock independently of the time of the replay.
-- The live writer has already recorded both scores using the real Stage API.
update public.draw_matches set actual_start=scheduled_start,actual_finish=scheduled_end
where id in (pg_temp.connector_id(41),pg_temp.connector_id(42));
set local role authenticated;
insert into connector_requests values ('scoped',pg_temp.connector_request());
reset role;

create temp table connector_baseline as
select to_jsonb(s) schedule,
  (select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id=10402) matches,
  (select jsonb_agg(to_jsonb(a) order by a.id) from public.player_ranking_points a) awards
from public.tournament_schedules s where s.event_id=10402;

do $different_readers$
declare
  request jsonb:=(select payload from connector_requests where label='scoped');
  legacy jsonb:=private.tm_group_booking_review(10402,(request->>'p_draw')::uuid);
  scoped jsonb:=private.tm_fixed_group_booking_review(10402,(request->>'p_draw')::uuid);
begin
  assert legacy->'token' is distinct from scoped->'token' and legacy->'fixtures'=scoped->'fixtures';
  assert (select count(*) from jsonb_object_keys(scoped->'fixtures'))=3;
  assert request->'p_group_booking_token'=scoped->'token';
  insert into connector_requests values ('legacy',jsonb_set(request,'{p_group_booking_token}',legacy->'token'));
end
$different_readers$;

set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.connector_qualify(payload) from connector_requests where label='scoped'$$,
  '40001','The reserved court times changed');
reset role;
do $$ begin
  assert (select schedule from connector_baseline)=(select to_jsonb(s) from public.tournament_schedules s where s.event_id=10402);
  assert (select matches from connector_baseline)=(select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m
    join public.draws d on d.id=m.draw_id where d.event_id=10402);
end $$;

savepoint group_connector_without_attestation;
set local fourm.rehearsal_target='';
\set ON_ERROR_STOP off
\i ../reviewed/staging-group-qualification-body.sql
\set connector_target_error :SQLSTATE
\set ON_ERROR_STOP on
rollback to group_connector_without_attestation;
select pg_temp.expect_state(:'connector_target_error','55000','Qualification connector without Staging attestation');
\i ../reviewed/staging-group-qualification-body.sql

savepoint connector_legacy_unenrolled;
delete from private.staging_fixed_pair_forward_events where event_id=10402;
set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.connector_qualify(payload) from connector_requests where label='scoped'$$,
  '40001','The reserved court times changed');
do $$ begin
  assert (select pg_temp.connector_qualify(payload)->>'action' from connector_requests where label='legacy')='qualify';
end $$;
reset role;
do $$ begin
  assert (select revision=2 and published_revision=1 from public.tournament_schedules where event_id=10402);
end $$;
rollback to connector_legacy_unenrolled;

savepoint connector_different_draft;
set local role authenticated;
do $qualify_with_draft$
declare
  request jsonb:=(select payload from connector_requests where label='scoped');
begin
  assert pg_temp.connector_schedule('save_schedule',pg_temp.connector_plan(1,(request->>'p_draw')::uuid,'13:30'))
    @> '{"status":"draft","revision":2}';
  assert pg_temp.connector_qualify(pg_temp.connector_request())->>'action'='qualify';
end
$qualify_with_draft$;
reset role;
do $$ begin
  assert (select status='draft' and revision=3 and published_revision=1
    and (assignments->pg_temp.connector_id(53)::text->>'scheduled_start')::timestamptz
      =(published_assignments->pg_temp.connector_id(53)::text->>'scheduled_start')::timestamptz+interval '30 minutes'
    from public.tournament_schedules where event_id=10402);
end $$;
rollback to connector_different_draft;

savepoint connector_changed_availability;
update public.event_play_days set end_time='18:00' where event_id=10402;
set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.connector_qualify(payload) from connector_requests where label='scoped'$$,
  '40001','The reserved court times changed');
reset role;
rollback to connector_changed_availability;

set local role authenticated;
select pg_temp.forward_claims(2,'foreign-owner@example.test',2) as connector_foreign \gset
select pg_temp.schedule_error($$select pg_temp.connector_qualify(payload) from connector_requests where label='scoped'$$,'42501');
select pg_temp.forward_claims(1,'organiser@example.test',1) as connector_owner \gset
select pg_temp.schedule_error($$select pg_temp.connector_qualify(payload-'p_group_booking_token')
  from connector_requests where label='scoped'$$,'40001','The reserved court times changed');
do $$ begin
  assert (select pg_temp.connector_qualify(payload)->>'action' from connector_requests where label='scoped')='qualify';
end $$;
reset role;
do $check_published_remap$
declare
  original jsonb:=(select schedule->'published_assignments' from connector_baseline);
  event_draw uuid:=(select (payload->>'p_draw')::uuid from connector_requests where label='scoped');
  remapped jsonb;
begin
  select jsonb_object_agg(j->>'id',original->(event_draw::text||':future:'||(j->>'key'))) into remapped
  from jsonb_array_elements(pg_temp.connector_bracket()) j;
  remapped:=remapped||jsonb_build_object(pg_temp.connector_id(41)::text,original->pg_temp.connector_id(41)::text,
    pg_temp.connector_id(42)::text,original->pg_temp.connector_id(42)::text);
  assert (select revision=2 and published_revision=2 and published_assignments=remapped and status='published'
    from public.tournament_schedules where event_id=10402);
  assert (select count(*) from public.draw_matches m where m.draw_id=event_draw and m.stage='knockout' and m.scheduled_start is not null)=3;
  assert (select awards from connector_baseline)=(select jsonb_agg(to_jsonb(a) order by a.id) from public.player_ranking_points a);
end
$check_published_remap$;
\echo PASS: Stage group qualification accepted the exact enrolled token and kept all bookings, old routes and draft revisions intact


\if :{?staging_group_ties_fixture}
\i :staging_group_ties_fixture
\endif
\if :{?staging_group_reopening_migration}
\i :staging_group_reopening_migration
\i :staging_group_reopening_fixture
\endif

-- Continue the same qualified draw through the deployed Stage scorer and award routes.
set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as connector_owner \gset
do $grant_connector_scorer$
declare review jsonb;
begin
  review:=public.tm_host_scoring_access(pg_temp.actor_id(101),10402,'review_grant',
    '{"email":"bridge-scorer@example.test"}');
  assert public.tm_host_scoring_access(pg_temp.actor_id(101),10402,'grant',
    jsonb_build_object('email','bridge-scorer@example.test','reviewToken',review->>'reviewToken'))->>'status'='granted';
end
$grant_connector_scorer$;

select pg_temp.forward_claims(21,'bridge-scorer@example.test',21) as connector_scorer \gset
do $score_connector_knockout$
declare
  snapshot jsonb;
  draw jsonb;
  target jsonb;
  receipt jsonb;
begin
  for slot in 51..53 loop
    snapshot:=public.tm_snapshot(10402);
    assert snapshot->'capabilities'='["results"]'::jsonb and snapshot->'registrations'='[]'::jsonb;
    select m into strict target from jsonb_array_elements(snapshot->'matches') m
      where m->>'id'=pg_temp.connector_id(slot)::text;
    assert target->>'entry_one_id' is not null and target->>'entry_two_id' is not null;
    perform public.tm_record_result(10402,pg_temp.connector_id(slot),(target->>'updated_at')::timestamptz,'{"kind":"live"}');
    snapshot:=public.tm_snapshot(10402);
    draw:=snapshot->'draws'->0;
    select m into strict target from jsonb_array_elements(snapshot->'matches') m
      where m->>'id'=pg_temp.connector_id(slot)::text;
    assert target->>'status'='in_progress';
    receipt:=public.tm_record_reviewed_result(10402,(draw->>'id')::uuid,pg_temp.connector_id(slot),
      (draw->>'updated_at')::timestamptz,(target->>'updated_at')::timestamptz,
      jsonb_build_object('kind','played','winner',target->>'entry_one_id','sets','[{"games":[6,3]}]'::jsonb));
    assert receipt->>'status'='completed' and receipt->>'winnerEntryId'=target->>'entry_one_id';
  end loop;
end
$score_connector_knockout$;

select pg_temp.forward_claims(1,'organiser@example.test',1) as connector_owner \gset
do $finish_connector_tournament$
declare review jsonb; receipt jsonb;
begin
  review:=public.tm_host_division_finalisation(pg_temp.actor_id(101),10402,pg_temp.connector_id(1));
  receipt:=public.tm_host_division_finalisation(pg_temp.actor_id(101),10402,pg_temp.connector_id(1),review->>'fingerprint');
  assert receipt->>'fingerprint'=review->>'fingerprint';
  review:=public.tm_review_tournament_finish(10402,pg_temp.actor_id(101));
  assert review->>'state'='ready';
  receipt:=public.tm_finish_reviewed_tournament(10402,pg_temp.actor_id(101),review->>'reviewToken');
  assert receipt @> '{"state":"finished","eventId":"10402"}';
end
$finish_connector_tournament$;
reset role;

set local role anon;
do $$ begin
  assert public.get_event_points_sheet(10402) is null;
end $$;
reset role;

set local role authenticated;
select pg_temp.forward_claims(6,'platform@example.test',7) as connector_platform \gset
do $publish_connector_awards$
declare
  draw_id uuid:=(select (payload->>'p_draw')::uuid from connector_requests where label='scoped');
  review jsonb;
  receipt jsonb;
begin
  review:=public.review_admin_native_ranking_awards(10402,pg_temp.connector_id(1),draw_id,'{}');
  assert review->>'state'='ready',review::text;
  receipt:=public.confirm_admin_native_ranking_awards(10402,pg_temp.connector_id(1),draw_id,(review->>'reviewToken')::uuid);
  assert receipt->>'awardCount'='8',receipt::text;
  assert receipt=public.confirm_admin_native_ranking_awards(10402,pg_temp.connector_id(1),draw_id,(review->>'reviewToken')::uuid);
end
$publish_connector_awards$;
reset role;

set local role anon;
do $$ begin
  assert (select array_agg((r->>'points')::integer order by (r->>'points')::integer desc)
    from jsonb_array_elements(public.get_event_points_sheet(10402)#>'{divisions,0,rows}') r)
      =array[2600,2600,1560,1560,936,936,936,936];
  assert (select same_day_points from forward_before)=public.get_event_points_sheet(9981);
end $$;
reset role;
do $$ begin
  assert (select awards from connector_baseline)=(select jsonb_agg(to_jsonb(a) order by a.id)
    from public.player_ranking_points a where a.event_id<>10402);
end $$;
\echo PASS: Stage group scoring, reviewed finish and eight signed-out awards preserved the Nationals results and points
