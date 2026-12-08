-- Run from the repository root to load the staged readiness report.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_event_group_qualification_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or exists (select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_event_group_qualification_test database';
  end if;
end $$;

begin;
set local plpgsql.check_asserts = on;
\ir rehearsal-stage-schema.sql
alter table public.calendar add column cancelled_at timestamptz, add column registration_access text default 'public',
  add column sanction_status text default 'approved';
alter table public.tournament_divisions add column seeding_ranking_source text not null default 'active',
  alter column id set default gen_random_uuid();
alter table public.event_registrations alter column id set default gen_random_uuid();
alter table public.draw_matches add column is_featured boolean not null default false;
create table public.payment_refunds (id uuid primary key, reason text);
\ir ../../supabase/migrations/20260914160000_division_cancellation.sql
\ir ../../supabase/migrations/20260910180000_match_timing_constraints.sql
\ir ../../supabase/migrations/20260916090000_tournament_compatibility.sql
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
\ir ../../scripts/tournament-rehearsal/04-draw-preparation.sql
\ir ../../scripts/tournament-rehearsal/05-draw-publication.sql
\ir ../../scripts/tournament-rehearsal/06-event-scheduling.sql
\ir ../../scripts/tournament-rehearsal/07-match-results.sql

create function pg_temp.fixture_id(case_number integer, slot integer) returns uuid language sql immutable strict
as $$ select ('40800000-0000-4000-8000-' || lpad((case_number*100+slot)::text,12,'0'))::uuid $$;
create function pg_temp.fixture_event(case_number integer) returns bigint language sql immutable strict
as $$ select 10400 + case_number $$;
create function pg_temp.expect_rejection(statement text, expected_state text, expected_message text default null)
returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate=expected_state and (expected_message is null or sqlerrm ilike '%'||expected_message||'%') then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE % (%): %',expected_state,expected_message,statement;
end $$;

insert into auth.users(id,email) values (pg_temp.actor_id(1),'organiser@example.test'),
  (pg_temp.actor_id(2),'foreign-organiser@example.test'), (pg_temp.actor_id(3),'draws@example.test'),
  (pg_temp.actor_id(4),'scorer@example.test');
insert into auth.sessions values (pg_temp.session_id(1),pg_temp.actor_id(1),null),
  (pg_temp.session_id(2),pg_temp.actor_id(2),null), (pg_temp.session_id(3),pg_temp.actor_id(3),null),
  (pg_temp.session_id(4),pg_temp.actor_id(4),null), (pg_temp.session_id(5),pg_temp.actor_id(1),now()-interval '1 minute');
insert into public.organisations values (pg_temp.fixture_id(0,10),'approved'),(pg_temp.fixture_id(0,20),'approved');
insert into public.organisation_members values (pg_temp.fixture_id(0,10),'organiser@example.test','owner'),
  (pg_temp.fixture_id(0,20),'foreign-organiser@example.test','owner');
insert into public.calendar(id,event_name,slug,start_date,end_date,venue,is_manual,is_visible,event_status,organisation_id)
select pg_temp.fixture_event(n),'Fictional group qualification '||n,'fictional-group-qualification-'||n,
  '2035-09-07','2035-09-07','Fictional courts',true,true,'active',pg_temp.fixture_id(0,case when n=3 then 20 else 10 end)
from generate_series(1,3) n;
insert into public.tournament_access(event_id,user_id,capabilities) values
  (10401,pg_temp.actor_id(3),array['draws']), (10401,pg_temp.actor_id(4),array['results']);
insert into public.tournament_divisions(id,event_id,name,sort_order,is_active,entry_fee)
select pg_temp.fixture_id(n,1),pg_temp.fixture_event(n),'Fictional pairs',0,true,0 from generate_series(1,2) n;
insert into public.players(id,name,email,paid_registration,license_type,points)
select n*100+p,'Fictional player '||n||'-'||p,'player-'||n||'-'||p||'@example.test',false,'none',100-p
from generate_series(1,2) n cross join generate_series(1,8) p;
insert into public.temporary_licenses(player_id,event_id)
select id,pg_temp.fixture_event((id/100)::integer) from public.players;
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status)
select pg_temp.fixture_id(n,10+t),pg_temp.fixture_event(n),pg_temp.fixture_id(n,1),'Fictional pairs',
  player_one.name,player_one.email,player_two.name,player_two.email,'paid','registered'
from generate_series(1,2) n cross join generate_series(1,4) t
join public.players player_one on player_one.id=n*100+(t*2-1)
join public.players player_two on player_two.id=n*100+t*2;

savepoint qualification_without_attestation;
set local fourm.rehearsal_target = '';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/08-group-qualification.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to qualification_without_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Qualification without staging attestation');

\ir ../../scripts/tournament-rehearsal/08-group-qualification.sql
do $$
declare signature text;
begin
  foreach signature in array array['public.tm_qualify_reviewed(bigint,jsonb)','public.tm_qualify(bigint,uuid,timestamptz,jsonb)',
    'public.tm_host_group_qualification(uuid,bigint,text,jsonb)'] loop
    assert has_function_privilege('authenticated',signature,'execute'),signature;
    assert not has_function_privilege('anon',signature,'execute') and not has_function_privilege('service_role',signature,'execute'),signature;
  end loop;
  assert not has_function_privilege('authenticated','private.tm_reviewed_group_qualification(uuid,bigint,text,jsonb)','execute');
  assert not exists (select from public.draws) and not exists (select from public.tournament_schedules);
  assert (select count(*) from public.event_registrations)=8;
end $$;

savepoint qualification_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/08-group-qualification.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to qualification_overlap;
select pg_temp.expect_state(:'expected_failure','55000','Overlapping group qualification installation');

create temporary table group_reviews (label text primary key,payload jsonb not null);
grant select,insert,update on group_reviews to authenticated;

create function pg_temp.host_draw(case_number integer, action text, payload jsonb default '{}') returns jsonb language sql as $$
  select public.tm_host_draw_preparation(pg_temp.fixture_id(0,10),pg_temp.fixture_event(case_number),action,payload)
$$;
create function pg_temp.host_schedule(case_number integer, action text, payload jsonb default '{}') returns jsonb language sql as $$
  select public.tm_host_schedule(pg_temp.fixture_id(0,10),pg_temp.fixture_event(case_number),action,payload)
$$;
create function pg_temp.host_qualify(case_number integer, payload jsonb) returns jsonb language sql as $$
  select public.tm_host_group_qualification(pg_temp.fixture_id(0,10),pg_temp.fixture_event(case_number),'qualify',payload)
$$;
create function pg_temp.group_draft(case_number integer) returns jsonb language sql as $$
  select jsonb_build_object('format','group_knockout','groups',(
    select jsonb_agg(jsonb_build_object('id',pg_temp.fixture_id(case_number,30+g),'name',chr(64+g),'display_order',g) order by g)
    from generate_series(1,2) g),'entries',(
    select jsonb_agg(jsonb_build_object('id',pg_temp.fixture_id(case_number,20+t),'source_registration_id',pg_temp.fixture_id(case_number,10+t),
      'group_id',pg_temp.fixture_id(case_number,30+(t+1)/2)) order by t) from generate_series(1,4) t),'matches',(
    select jsonb_agg(jsonb_build_object('id',pg_temp.fixture_id(case_number,40+g),'group_id',pg_temp.fixture_id(case_number,30+g),
      'stage','group','round_number',1,'round_code','group_r1','round_label','Group round 1','bracket_position',g,
      'entry_one_id',pg_temp.fixture_id(case_number,19+g*2),'entry_two_id',pg_temp.fixture_id(case_number,20+g*2)) order by g)
    from generate_series(1,2) g))
$$;

-- These opening slots are the deterministic four-slot bracket produced by the UI.
-- The ranked bracket has a bye and an automatic third-place match, so only two slots need courts.
create function pg_temp.elimination_fixtures(case_number integer, top_slot integer default 23) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('id',pg_temp.fixture_id(case_number,slot),'key',fixture_key,'stage',stage,
    'round_code',round_code,'round_label',round_label,'round_number',round_number,'bracket_position',position,
    'entry_one_id',pg_temp.fixture_id(case_number,entry_one),'entry_two_id',pg_temp.fixture_id(case_number,entry_two),
    'winner_entry_id',pg_temp.fixture_id(case_number,winner),'result_type',result_type,
    'winner_to_match_id',pg_temp.fixture_id(case_number,winner_to),'winner_to_slot',winner_side,
    'loser_to_match_id',pg_temp.fixture_id(case_number,loser_to),'loser_to_slot',loser_side) order by slot)
  from (values
    (1,51,'r1-m1','knockout','r2','Semifinals',1,1,21,null,21,'walkover',53,1,54,1),
    (1,52,'r1-m2','knockout','r2','Semifinals',1,2,24,23,null,null,53,2,54,2),
    (1,53,'r2-m1','knockout','r1','Final',2,1,21,null,null,null,null,null,null,null),
    (1,54,'placement-3-4','placement','3_4','3rd place playoff',2,2,null,null,null,null,null,null,null,null),
    (2,51,'r1-m1','knockout','r2','Semifinals',1,1,21,24,null,null,53,1,null,null),
    (2,52,'r1-m2','knockout','r2','Semifinals',1,2,22,23,null,null,53,2,null,null),
    (2,53,'r2-m1','knockout','r1','Final',2,1,null,null,null,null,null,null,null,null),
    (4,51,'r1-m1','knockout','r2','Semifinals',1,1,top_slot,null,top_slot,'walkover',53,1,null,null),
    (4,52,'r1-m2','knockout','r2','Semifinals',1,2,22,case when top_slot=21 then 23 else 21 end,null,null,53,2,null,null),
    (4,53,'r2-m1','knockout','r1','Final',2,1,top_slot,null,null,null,null,null,null,null)
  ) fixture(mode,slot,fixture_key,stage,round_code,round_label,round_number,position,entry_one,entry_two,winner,
    result_type,winner_to,winner_side,loser_to,loser_side) where mode=case_number
$$;
create function pg_temp.timetable_review(case_number integer, revision integer) returns jsonb language sql as $$
  select jsonb_build_object('p_expected',revision,'p_source',pg_temp.host_schedule(case_number,'snapshot')->>'sourceFingerprint')
$$;
create function pg_temp.group_booking_plan(case_number integer, draw_id uuid) returns jsonb language sql as $$
  select pg_temp.timetable_review(case_number,0)||jsonb_build_object('p_settings','{"duration":60,"rest":20}'::jsonb,
    'p_assignments',jsonb_object_agg(id,jsonb_build_object('court_name',court,'scheduled_start',(date '2035-09-07'+starts) at time zone 'UTC',
      'scheduled_end',(date '2035-09-07'+starts+interval '1 hour') at time zone 'UTC')),
    'p_fixtures',jsonb_agg(jsonb_build_object('id',id,'draw_id',draw_id)))
  from (values
    (pg_temp.fixture_id(case_number,41)::text,'Court 1','08:00'::time),
    (pg_temp.fixture_id(case_number,42)::text,'Court 2','08:00'::time),
    (case when case_number=2 then draw_id||':future:r1-m1' end,'Court 1','10:00'::time),
    (draw_id||':future:r1-m2','Court 2',case when case_number=1 then '10:00'::time else '11:30'::time end),
    (draw_id||':future:r2-m1','Court 3',case when case_number=1 then '11:30'::time else '13:00'::time end)
  ) booking(id,court,starts) where id is not null
$$;

set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
do $$
declare
  case_number integer;
  configuration jsonb;
  request jsonb;
  draw jsonb;
begin
  for case_number in 1..2 loop
    configuration:=jsonb_build_object('format','group_knockout','groups',2,'sets_to_win',1,
      'advancers',case when case_number=1 then 1 else 2 end,'plate_mode','none',
      'playoff_mode',case when case_number=1 then 'top4' else 'none' end,
      'qualification',case when case_number=1 then '{"mode":"best_placed","extras":1}'::jsonb else '{"mode":"fixed"}'::jsonb end);
    perform pg_temp.host_draw(case_number,'confirm',jsonb_build_object('p_division',pg_temp.fixture_id(case_number,1),
      'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
    perform pg_temp.host_draw(case_number,'confirm',jsonb_build_object('p_division',pg_temp.fixture_id(case_number,1),
      'p_kind','format_and_seeds','p_expected',1,'p_payload',jsonb_build_object('configuration',configuration,
        'seeds',(select jsonb_agg(pg_temp.fixture_id(case_number,10+n) order by rank) from unnest(array[1,3,2,4]) with ordinality seed(n,rank)))));
    perform pg_temp.host_draw(case_number,'save_draw',jsonb_build_object('p_division',pg_temp.fixture_id(case_number,1),
      'p_expected',3,'p_draw',pg_temp.group_draft(case_number)));
    draw:=pg_temp.host_draw(case_number,'snapshot')#>'{draws,0}';
    assert draw->'scoring_rules'->'qualification'=configuration->'qualification';
    perform pg_temp.host_schedule(case_number,'save_availability',pg_temp.timetable_review(case_number,0)||jsonb_build_object(
      'p_settings','{"duration":60,"rest":20}'::jsonb,'p_days','[{"play_date":"2035-09-07","start_time":"07:00","end_time":"19:00","courts_count":4,"is_active":true}]'::jsonb));
    request:=pg_temp.group_booking_plan(case_number,(draw->>'id')::uuid);
    assert pg_temp.host_schedule(case_number,'save_schedule',request) @> '{"revision":1,"status":"draft"}'::jsonb;
    perform pg_temp.host_draw(case_number,'publish_draw',jsonb_build_object('p_draw',draw->>'id','p_expected',draw->>'updated_at',
      'p_draw_token',draw->>'_review_token'));
    if case_number=1 then
      assert pg_temp.host_schedule(case_number,'publish_schedule',pg_temp.timetable_review(case_number,1)) @> '{"revision":1,"status":"published"}'::jsonb;
    end if;
  end loop;
end $$;
reset role;

create function pg_temp.group_result(case_number integer, group_number integer, games jsonb, correction_reason text default null)
returns jsonb language sql as $$
  with data as materialized (select pg_temp.host_draw(case_number,'snapshot') snapshot)
  select public.native_record_reviewed_main_result(pg_temp.fixture_id(0,10),pg_temp.fixture_event(case_number),
    (draw->>'id')::uuid,(draw->>'updated_at')::timestamptz,(match->>'id')::uuid,(match->>'updated_at')::timestamptz,
    jsonb_strip_nulls(jsonb_build_object('kind','played','winner',match->>'entry_one_id',
      'sets',jsonb_build_array(jsonb_build_object('games',games)),'reason',correction_reason)))
  from data cross join lateral jsonb_array_elements(snapshot->'matches') match
  join lateral jsonb_array_elements(snapshot->'draws') draw on draw->>'id'=match->>'draw_id'
  where match->>'id'=pg_temp.fixture_id(case_number,40+group_number)::text
$$;

-- Same witness fields as New Admin's rpcClient qualify action, built from the returned workspace snapshot.
-- The singleton and the other group winner tie after group-size adjustment. The UI breaks that tie using FNV-1a.
create function pg_temp.ui_lot(lot_key text) returns bigint language sql immutable as $$
  with recursive hash(position,value) as (
    values (1,2166136261::bigint)
    union all select position+1,((value # ascii(substr(lot_key,position,1)))*16777619) % 4294967296
    from hash where position<=length(lot_key)
  ) select value from hash where position=length(lot_key)+1
$$;
create function pg_temp.qualification_request(case_number integer, platform boolean default false) returns jsonb language sql as $$
  with reviewed as materialized (
    select case when platform then public.tm_snapshot(pg_temp.fixture_event(case_number))
      else pg_temp.host_schedule(case_number,'snapshot') end snapshot
  ), draw as (
    select d.value,(d.value->>'id')::uuid id,snapshot from reviewed,jsonb_array_elements(snapshot->'draws') d(value)
    where d.value->>'division_id'=pg_temp.fixture_id(case_number,1)::text and d.value->>'draw_kind'='main'
  ), matches as (
    select m.value row from draw,jsonb_array_elements(snapshot->'matches') m(value)
    where m.value->>'stage'='group' and m.value->>'draw_id'=draw.id::text
  ), all_order as (
    select case when pg_temp.ui_lot(draw.id||':'||pg_temp.fixture_id(4,21))<=pg_temp.ui_lot(draw.id||':'||pg_temp.fixture_id(4,23))
      then 21 else 23 end top_slot from draw
  )
  select jsonb_strip_nulls(jsonb_build_object('p_draw',draw.id,'p_expected',draw.value->>'updated_at',
    'p_matches',pg_temp.elimination_fixtures(case_number,all_order.top_slot),
    'p_group_versions',(select jsonb_object_agg(row->>'id',row->'updated_at') from matches),
    'p_group_sets',(select coalesce(jsonb_object_agg((s->>'match_id')||':'||(s->>'set_number'),
      jsonb_build_array(s->'entry_one_games',s->'entry_two_games',s->'is_match_tiebreak')),'{}')
      from jsonb_array_elements(draw.snapshot->'sets') s where s->>'match_id' in (select row->>'id' from matches)),
    'p_group_booking_token',draw.snapshot->'groupPlacementReservations'->draw.id::text->'token',
    'p_ranked_qualifiers',case case_number
      when 1 then jsonb_build_array(pg_temp.fixture_id(1,21),pg_temp.fixture_id(1,23),pg_temp.fixture_id(1,24))
      when 4 then jsonb_build_array(pg_temp.fixture_id(4,all_order.top_slot),
        pg_temp.fixture_id(4,case when all_order.top_slot=21 then 23 else 21 end),pg_temp.fixture_id(4,22)) end,
    'p_group_results',case when case_number in (1,4) then (
      select jsonb_object_agg(row->>'id',jsonb_build_array(row->'group_id',row->'entry_one_id',row->'entry_two_id',
        row->'winner_entry_id',row->'status',row->'result_summary')) from matches) end))
  from draw cross join all_order
$$;

set local role authenticated;
select pg_temp.expect_rejection($$select pg_temp.host_qualify(1,pg_temp.qualification_request(1))$$,'P0001');
do $$
declare
  case_number integer;
  receipt jsonb;
begin
  for case_number in 1..2 loop
    receipt:=pg_temp.group_result(case_number,1,'[6,1]');
    assert receipt->>'match_id'=pg_temp.fixture_id(case_number,41)::text and receipt->>'status'='completed';
    receipt:=pg_temp.group_result(case_number,2,'[7,5]');
    assert receipt->>'match_id'=pg_temp.fixture_id(case_number,42)::text and receipt->>'status'='completed';
  end loop;
end $$;
insert into group_reviews values ('ranked-stale-score',pg_temp.qualification_request(1));
select pg_temp.group_result(1,1,'[6,2]','Correct the games from the signed group scorecard');
insert into group_reviews values ('ranked-current',pg_temp.qualification_request(1)),('fixed-current',pg_temp.qualification_request(2));
do $$ begin
  assert (select payload->>'p_group_booking_token' is not null from group_reviews where label='ranked-current');
  assert (select payload->>'p_group_booking_token' is not null from group_reviews where label='fixed-current');
end $$;
reset role;

create temporary table group_plan_before as
select event_id,to_jsonb(s) payload from public.tournament_schedules s where event_id in (10401,10402);
create function pg_temp.group_scores() returns jsonb language sql stable as $$
  select jsonb_build_object('groupMatches',(select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m
    join public.draws d on d.id=m.draw_id where d.event_id in (10401,10402) and m.stage='group'),
    'setScores',(select jsonb_agg(to_jsonb(s) order by s.match_id,s.set_number) from public.draw_match_sets s
      join public.draw_matches m on m.id=s.match_id join public.draws d on d.id=m.draw_id
      where d.event_id in (10401,10402) and m.stage='group'))
$$;
create temporary table group_scores_before as select pg_temp.group_scores() as payload;

set local role authenticated;
select pg_temp.expect_rejection($$select pg_temp.host_qualify(1,payload) from group_reviews where label='ranked-stale-score'$$,'40001');
select pg_temp.expect_rejection($$select pg_temp.host_qualify(1,jsonb_set(payload,'{p_ranked_qualifiers,2}',to_jsonb(pg_temp.fixture_id(1,22))))
  from group_reviews where label='ranked-current'$$,'40001');
select pg_temp.expect_rejection($$select pg_temp.host_qualify(1,payload||'{"p_group_booking_token":"stale-reservation"}'::jsonb)
  from group_reviews where label='ranked-current'$$,'40001');
select pg_temp.expect_rejection($$select pg_temp.host_qualify(2,payload-'p_group_booking_token')
  from group_reviews where label='fixed-current'$$,'40001');
select pg_temp.expect_rejection($$select public.tm_qualify_reviewed(10401,payload) from group_reviews where label='ranked-current'$$,'42501');
select pg_temp.expect_rejection($$select pg_temp.host_qualify(3,payload) from group_reviews where label='ranked-current'$$,'42501');
select pg_temp.claims(1,'organiser@example.test',5) as fixture_claims \gset
select pg_temp.expect_rejection($$select pg_temp.host_qualify(1,payload) from group_reviews where label='ranked-current'$$,'42501');
select pg_temp.claims(2,'foreign-organiser@example.test',2) as fixture_claims \gset
select pg_temp.expect_rejection($$select pg_temp.host_qualify(1,payload) from group_reviews where label='ranked-current'$$,'42501');
select pg_temp.claims(4,'scorer@example.test',4) as fixture_claims \gset
select pg_temp.expect_rejection($$select public.tm_qualify_reviewed(10401,payload) from group_reviews where label='ranked-current'$$,'42501');
do $$
declare snapshot jsonb:=public.tm_snapshot(10401);
begin
  assert snapshot->'capabilities'='["results"]'::jsonb and snapshot->'schedule'='null'::jsonb;
  assert coalesce(snapshot->'groupPlacementReservations','null'::jsonb) in ('null'::jsonb,'{}'::jsonb),
    'Results-only actor received qualification reservations';
  assert jsonb_array_length(snapshot->'sets')=2 and jsonb_array_length(snapshot->'standings')=4;
end $$;
reset role;

set local role anon;
select pg_temp.expect_rejection($$select public.tm_host_group_qualification(null,10401,'qualify','{}')$$,'42501');
reset role;

do $$ begin
  assert not exists (select from public.draw_matches where stage in ('knockout','placement'));
  assert (select count(*) from public.tournament_schedules s join group_plan_before before on before.event_id=s.event_id
    where s.revision=1 and before.payload=to_jsonb(s))=2, 'Rejected qualification changed a timetable';
  assert (select payload from group_scores_before)=pg_temp.group_scores(), 'Rejected qualification changed a group score';
  assert not exists (select from public.tournament_audit where action='groups.qualified');
end $$;

-- Verify the all-workspaces entry point against the same reviewed payload, then restore the synthetic rows.
savepoint exact_staff_qualification;
set local role authenticated;
select pg_temp.claims(3,'draws@example.test',3) as fixture_claims \gset
select pg_temp.expect_rejection($$select public.tm_qualify_reviewed(10402,payload) from group_reviews where label='fixed-current'$$,'42501');
select pg_temp.expect_rejection($$select public.tm_qualify(10401,(payload->>'p_draw')::uuid,(payload->>'p_expected')::timestamptz,payload->'p_matches')
  from group_reviews where label='ranked-current'$$,'P0001');
do $$
declare request jsonb:=pg_temp.qualification_request(1,true); receipt jsonb;
begin
  assert request->'p_group_booking_token'=(select payload->'p_group_booking_token' from group_reviews where label='ranked-current');
  receipt:=public.tm_qualify_reviewed(10401,request);
  assert receipt->'organisationId'='null'::jsonb and receipt->>'eventId'='10401'
    and receipt->>'divisionId'=pg_temp.fixture_id(1,1)::text and receipt->>'drawId'=request->>'p_draw';
end $$;
reset role;
rollback to exact_staff_qualification;

set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
insert into group_reviews select 'ranked-receipt',pg_temp.host_qualify(1,payload) from group_reviews where label='ranked-current';
insert into group_reviews select 'fixed-receipt',pg_temp.host_qualify(2,payload) from group_reviews where label='fixed-current';
select pg_temp.expect_rejection($$select pg_temp.host_qualify(1,payload) from group_reviews where label='ranked-current'$$,'40001');
do $$
declare case_number integer; fixture_label text; receipt jsonb; request jsonb;
begin
  for case_number in 1..2 loop
    fixture_label:=case when case_number=1 then 'ranked' else 'fixed' end;
    select payload into strict receipt from group_reviews where label=fixture_label||'-receipt';
    select payload into strict request from group_reviews where label=fixture_label||'-current';
    assert receipt->>'organisationId'=pg_temp.fixture_id(0,10)::text and receipt->>'eventId'=pg_temp.fixture_event(case_number)::text
      and receipt->>'drawId'=request->>'p_draw' and receipt->>'divisionId'=pg_temp.fixture_id(case_number,1)::text
      and receipt->>'action'='qualify';
    assert jsonb_array_length(pg_temp.host_schedule(case_number,'snapshot')->'sets')=2;
    assert not (coalesce(pg_temp.host_schedule(case_number,'snapshot')->'groupPlacementReservations','{}') ? (request->>'p_draw'));
  end loop;
end $$;
reset role;

do $$
declare
  ranked public.tournament_schedules;
  fixed public.tournament_schedules;
  ranked_before jsonb;
  fixed_before jsonb;
  draw_ranked text;
  draw_fixed text;
begin
  select * into strict ranked from public.tournament_schedules where event_id=10401;
  select * into strict fixed from public.tournament_schedules where event_id=10402;
  select payload into strict ranked_before from group_plan_before where event_id=10401;
  select payload into strict fixed_before from group_plan_before where event_id=10402;
  select payload->>'p_draw' into strict draw_ranked from group_reviews where label='ranked-current';
  select payload->>'p_draw' into strict draw_fixed from group_reviews where label='fixed-current';
  assert ranked.revision=2 and ranked.status='published' and ranked.published_revision=(ranked_before->>'published_revision')::integer;
  assert ranked.assignments=ranked.published_assignments;
  assert ranked.assignments->pg_temp.fixture_id(1,52)::text=ranked_before->'assignments'->(draw_ranked||':future:r1-m2');
  assert ranked.assignments->pg_temp.fixture_id(1,53)::text=ranked_before->'assignments'->(draw_ranked||':future:r2-m1');
  assert ranked.assignments->pg_temp.fixture_id(1,41)::text=ranked_before->'assignments'->pg_temp.fixture_id(1,41)::text;
  assert not (ranked.assignments ?| array[pg_temp.fixture_id(1,51)::text,pg_temp.fixture_id(1,54)::text]);
  assert (select coalesce(array_agg(key order by key),'{}'::text[]) from jsonb_object_keys(ranked.assignments) key)
    = array[pg_temp.fixture_id(1,41),pg_temp.fixture_id(1,42),pg_temp.fixture_id(1,52),pg_temp.fixture_id(1,53)]::text[];
  assert (select status='walkover' and winner_entry_id=pg_temp.fixture_id(1,21) and scheduled_start is null
    from public.draw_matches where id=pg_temp.fixture_id(1,51));
  assert (select status='scheduled' and entry_one_id=pg_temp.fixture_id(1,24) and entry_two_id=pg_temp.fixture_id(1,23)
    and scheduled_start='2035-09-07T10:00Z'::timestamptz and court_name='Court 2'
    from public.draw_matches where id=pg_temp.fixture_id(1,52));
  assert (select status='scheduled' and entry_one_id=pg_temp.fixture_id(1,21) and scheduled_start='2035-09-07T11:30Z'::timestamptz
    and court_name='Court 3' from public.draw_matches where id=pg_temp.fixture_id(1,53));
  assert (select scheduled_start is null from public.draw_matches where id=pg_temp.fixture_id(1,54));

  assert fixed.revision=2 and fixed.status='draft' and fixed.published_revision is null;
  assert coalesce(fixed.published_assignments,'{}')='{}'::jsonb;
  assert fixed.assignments->pg_temp.fixture_id(2,51)::text=fixed_before->'assignments'->(draw_fixed||':future:r1-m1');
  assert fixed.assignments->pg_temp.fixture_id(2,52)::text=fixed_before->'assignments'->(draw_fixed||':future:r1-m2');
  assert fixed.assignments->pg_temp.fixture_id(2,53)::text=fixed_before->'assignments'->(draw_fixed||':future:r2-m1');
  assert fixed.assignments->pg_temp.fixture_id(2,41)::text=fixed_before->'assignments'->pg_temp.fixture_id(2,41)::text;
  assert (select count(*) from public.draw_matches where draw_id=draw_fixed::uuid and stage='knockout'
    and status='pending' and court_name is null and scheduled_start is null)=3;
  assert ranked.fixtures::text not like '%:future:%' and fixed.fixtures::text not like '%:future:%';
  assert ranked.source_fingerprint=public.tm_source_fingerprint(10401) and fixed.source_fingerprint=public.tm_source_fingerprint(10402);
  assert (select payload from group_scores_before)=pg_temp.group_scores(), 'Qualification changed the reviewed group results';
  assert (select count(*) from public.tournament_audit where action='groups.qualified' and actor=pg_temp.actor_id(1))=2;
  assert not exists (select from public.tournament_schedules where event_id=10403);
end $$;

set local role anon;
do $$ begin
  assert (select count(*) from public.draw_match_sets where match_id in
    (pg_temp.fixture_id(1,41),pg_temp.fixture_id(1,42),pg_temp.fixture_id(2,41),pg_temp.fixture_id(2,42)))=4;
  assert (select count(*) from public.draw_matches where id in (pg_temp.fixture_id(1,52),pg_temp.fixture_id(1,53))
    and scheduled_start is not null)=2;
  assert (select count(*) from public.draw_matches where id in (pg_temp.fixture_id(2,51),pg_temp.fixture_id(2,52),pg_temp.fixture_id(2,53))
    and court_name is null and scheduled_start is null)=3;
end $$;
reset role;

-- All may contain a one-team group. That team advances without a group fixture.
insert into public.calendar(id,event_name,slug,start_date,end_date,venue,is_manual,is_visible,event_status,organisation_id)
values (10404,'Fictional singleton group','fictional-singleton-group','2035-09-07','2035-09-07','Fictional courts',
  true,true,'active',pg_temp.fixture_id(0,10));
insert into public.tournament_divisions(id,event_id,name,sort_order,is_active,entry_fee)
values (pg_temp.fixture_id(4,1),10404,'Fictional singleton pairs',0,true,0);
insert into public.temporary_licenses(player_id,event_id) select id,10404 from public.players where id between 101 and 106;
insert into public.event_registrations(id,event_id,division_id,full_name,email,partner_name,partner_email,payment_status,status)
select pg_temp.fixture_id(4,n),10404,pg_temp.fixture_id(4,1),r.full_name,r.email,r.partner_name,r.partner_email,r.payment_status,r.status
from generate_series(11,13) n join public.event_registrations r on r.id=pg_temp.fixture_id(1,n);

set local role authenticated;
do $$
declare
  draft jsonb:=pg_temp.group_draft(4)#-'{entries,3}'#-'{matches,1}';
  configuration jsonb:='{"format":"group_knockout","groups":2,"sets_to_win":1,"advancers":1,"plate_mode":"none",
    "playoff_mode":"none","qualification":{"mode":"fixed"}}';
  seeds jsonb:=jsonb_build_array(pg_temp.fixture_id(4,11),pg_temp.fixture_id(4,13),pg_temp.fixture_id(4,12));
  draw jsonb;
  request jsonb;
begin
  perform pg_temp.host_draw(4,'confirm',jsonb_build_object('p_division',pg_temp.fixture_id(4,1),
    'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
  perform pg_temp.host_draw(4,'confirm',jsonb_build_object('p_division',pg_temp.fixture_id(4,1),
    'p_kind','format_and_seeds','p_expected',1,'p_payload',jsonb_build_object('configuration',configuration,'seeds',seeds)));
  perform pg_temp.expect_rejection(format('select pg_temp.host_draw(4,''save_draw'',%L::jsonb)',
    jsonb_build_object('p_division',pg_temp.fixture_id(4,1),'p_expected',3,'p_draw',draft)),'P0001');
  configuration:=jsonb_set(configuration,'{qualification,mode}','"all"');
  perform pg_temp.host_draw(4,'confirm',jsonb_build_object('p_division',pg_temp.fixture_id(4,1),
    'p_kind','format_and_seeds','p_expected',3,'p_payload',jsonb_build_object('configuration',configuration,'seeds',seeds)));
  perform pg_temp.host_draw(4,'save_draw',jsonb_build_object('p_division',pg_temp.fixture_id(4,1),'p_expected',5,'p_draw',draft));
  draw:=pg_temp.host_draw(4,'snapshot')#>'{draws,0}';
  assert draw#>>'{scoring_rules,qualification,mode}'='all';
  perform pg_temp.host_draw(4,'publish_draw',jsonb_build_object('p_draw',draw->>'id','p_expected',draw->>'updated_at',
    'p_draw_token',draw->>'_review_token'));
  assert pg_temp.group_result(4,1,'[6,1]')->>'status'='completed';
  request:=pg_temp.qualification_request(4);
  insert into group_reviews values ('singleton-review',request);
  assert pg_temp.host_qualify(4,request)->>'drawId'=draw->>'id';
end $$;
reset role;
do $$ begin
  assert (select m.status='walkover' and m.winner_entry_id::text=r.payload#>>'{p_ranked_qualifiers,0}' and m.scheduled_start is null
    from public.draw_matches m cross join group_reviews r where m.id=pg_temp.fixture_id(4,51) and r.label='singleton-review');
  assert exists (select from public.draw_matches where id in (pg_temp.fixture_id(4,51),pg_temp.fixture_id(4,52))
    and pg_temp.fixture_id(4,23) in (entry_one_id,entry_two_id));
  assert not exists (select from public.tournament_schedules where event_id=10404);
end $$;

\set readiness_query `cat scripts/check-tournament-rehearsal.sql`
create temporary view group_qualification_readiness as :readiness_query
do $$ begin
  assert (select r.found=21 and r.required=21 and r.phase_ready from group_qualification_readiness r
    where r.phase='Court bookings and results'),
    (select r.issues::text from group_qualification_readiness r where r.phase='Court bookings and results');
end $$;

rollback;
\echo 'Staging Best Placed, Fixed and All group qualification fixture passed'
