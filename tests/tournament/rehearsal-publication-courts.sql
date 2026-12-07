-- Included by the disposable draw preparation fixture after stages 04 and 05.
savepoint publication_courts;

-- The staging draw model already supports rotations. Extend the base draw model
-- used in this fixture with its installed format constraint for these cases.
alter table public.draws drop constraint draws_format_check;
alter table public.draws add constraint draws_format_check
  check (format in ('knockout','group_knockout','group_only','americano'));

insert into auth.users (id,email) values (pg_temp.actor_id(900),'platform@example.test');
insert into auth.sessions values (pg_temp.session_id(900),pg_temp.actor_id(900),null);
insert into public.calendar (id,event_name,start_date,end_date,slug,is_manual,is_visible,event_status,organisation_id) values
  (10203,'Synthetic private rotation courts','2027-02-08','2027-02-08','synthetic-rotation-courts',true,true,'active',pg_temp.fixture_id(10)),
  (10204,'Synthetic timetable fingerprint','2027-02-08','2027-02-08','synthetic-timetable-fingerprint',true,true,'active',null);
insert into public.tournament_divisions (id,event_id,name,sort_order,is_active,entry_fee) values
  (pg_temp.fixture_id(900),10203,'Rotation',0,true,0),
  (pg_temp.fixture_id(901),10203,'Other courts',1,true,0),
  (pg_temp.fixture_id(902),10204,'Fixed pairs',0,true,0);
insert into public.event_play_days (event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,
  minimum_break_minutes,is_active,is_removed) values
  (10203,'2027-02-08','08:00','12:00',2,30,10,true,false),
  (10204,'2027-02-08','08:00','12:00',2,30,10,true,false);
insert into public.tournament_confirmations (division_id,event_id,configuration,players_fingerprint,revision,
  players_confirmed_at,seeds_confirmed_at,format_confirmed_at) values
  (pg_temp.fixture_id(900),10203,'{"format":"team_americano"}',public.tm_player_fingerprint(pg_temp.fixture_id(900)),1,now(),null,now()),
  (pg_temp.fixture_id(902),10204,'{"format":"knockout"}',public.tm_player_fingerprint(pg_temp.fixture_id(902)),1,now(),now(),now());
insert into public.draws (id,event_id,division_id,format,status,scoring_rules) values
  (pg_temp.fixture_id(910),10203,pg_temp.fixture_id(900),'americano','draft',
    '{"preparation_revision":1,"americano":{"fixtures":[{"id":"rotation-1","round":1,"wave":1,"court":1,"one":[],"two":[]}]}}'),
  (pg_temp.fixture_id(911),10203,pg_temp.fixture_id(901),'knockout','published','{}'),
  (pg_temp.fixture_id(912),10204,pg_temp.fixture_id(902),'knockout','draft','{"preparation_revision":1}');
insert into public.draw_matches (id,draw_id,stage,round_code,round_label,round_number,bracket_position,americano_fixture_key) values
  (pg_temp.fixture_id(920),pg_temp.fixture_id(910),'group','r1','Rotation round',1,1,'rotation-1'),
  (pg_temp.fixture_id(921),pg_temp.fixture_id(911),'knockout','F','Other match',1,1,null),
  (pg_temp.fixture_id(922),pg_temp.fixture_id(912),'knockout','F','Planned final',1,1,null);
insert into private.host_rotation_draft_schedules (draw_id,organisation_id,match_versions,bookings,match_minutes,rest_minutes)
select m.draw_id,pg_temp.fixture_id(10),jsonb_build_object(m.id,m.updated_at),jsonb_build_array(jsonb_build_object(
  'matchId',m.id,'fixture',m.americano_fixture_key,'round',1,'wave',1,'court','Court 1',
  'starts','2027-02-08 09:00+02'::timestamptz,'finishes','2027-02-08 09:30+02'::timestamptz,'expected',m.updated_at)),30,10
from public.draw_matches m where m.id = pg_temp.fixture_id(920);
insert into public.tournament_schedules (event_id,source_fingerprint,assignments,fixtures) values
  (10204,public.tm_source_fingerprint(10204),jsonb_build_object(pg_temp.fixture_id(922),
    '{"court_name":"Court 1","scheduled_start":"2027-02-08T09:00:00+02","scheduled_end":"2027-02-08T09:30:00+02"}'::jsonb),'[]');

create function pg_temp.publish_court_draw(event bigint, draw_number integer) returns void language sql as $$
  select public.tm_publish_draw(event,d.id,d.updated_at) from public.draws d where d.id = pg_temp.fixture_id(draw_number)
$$;
select pg_temp.assert_error($$update public.draws set status = 'published' where id = pg_temp.fixture_id(910)$$,
  'P0001','Publish this private court plan');
set local role anon;
do $$ begin
  assert not exists (select from public.draws where id = pg_temp.fixture_id(910));
  assert not exists (select from public.draw_matches where id = pg_temp.fixture_id(920));
end $$;
reset role;

savepoint rotation_booking_conflict;
update public.draw_matches set court_name = 'Court 1', scheduled_start = '2027-02-08 09:00+02',
  scheduled_end = '2027-02-08 09:30+02', status = 'scheduled' where id = pg_temp.fixture_id(921);
set local role authenticated;
select pg_temp.claims(900,'platform@example.test',900) as publication_claims \gset
select pg_temp.assert_error($$select pg_temp.publish_court_draw(10203,910)$$,'P0001','no longer available');
reset role;
do $$ begin
  assert (select status = 'draft' from public.draws where id = pg_temp.fixture_id(910));
  assert (select scheduled_start is null from public.draw_matches where id = pg_temp.fixture_id(920));
  assert not exists (select from public.tournament_audit where event_id = 10203);
end $$;
rollback to rotation_booking_conflict;

savepoint outdated_timetable;
update public.tournament_schedules set source_fingerprint = 'outdated fixture plan' where event_id = 10204;
set local role authenticated;
select pg_temp.claims(900,'platform@example.test',900) as publication_claims \gset
select pg_temp.publish_court_draw(10204,912);
reset role;
do $$ begin
  assert (select source_fingerprint = 'outdated fixture plan' from public.tournament_schedules where event_id = 10204);
end $$;
rollback to outdated_timetable;

set local role authenticated;
select pg_temp.claims(900,'platform@example.test',900) as publication_claims \gset
select pg_temp.publish_court_draw(10203,910);
select pg_temp.publish_court_draw(10204,912);
reset role;
do $$ begin
  assert not exists (select from private.host_rotation_draft_schedules where draw_id = pg_temp.fixture_id(910));
  assert (select status = 'scheduled' and court_name = 'Court 1'
    and scheduled_end - scheduled_start = interval '30 minutes' from public.draw_matches where id = pg_temp.fixture_id(920));
  assert (select (d.scoring_rules#>>'{americano,fixtures,0,scheduled_start}')::timestamptz = m.scheduled_start
    from public.draws d join public.draw_matches m on m.draw_id = d.id where m.id = pg_temp.fixture_id(920));
  assert (select array_agg(action order by id) from public.tournament_audit where event_id = 10203)
    = array['rotation.draft_courts_published','draw.published'];
  assert (select s.source_fingerprint = public.tm_source_fingerprint(10204) and s.revision = 1 and s.status = 'draft'
    and (s.assignments -> pg_temp.fixture_id(922)::text ->> 'court_name') = 'Court 1'
    from public.tournament_schedules s where s.event_id = 10204);
end $$;
set local role anon;
do $$ begin
  assert (select status = 'published' from public.draws where id = pg_temp.fixture_id(910));
  assert (select court_name = 'Court 1' and scheduled_start is not null from public.draw_matches where id = pg_temp.fixture_id(920));
  assert (select status = 'published' from public.draws where id = pg_temp.fixture_id(912));
  assert (select scheduled_start is null from public.draw_matches where id = pg_temp.fixture_id(922));
end $$;
reset role;
rollback to publication_courts;
\echo 'Reviewed rotation courts and unchanged tournament timetable evidence passed.'
