-- Run from the repository root to load the shared synthetic Nationals fixture.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_event_public_readback_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture',true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or exists (select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_event_public_readback_test database';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';
\ir rehearsal-nationals-seeded-draws.sql

-- Hosted public draw notice table and predecessor policies are installed before the staged reader.
create table public.native_draw_announcements (
  id uuid primary key,event_id bigint not null references public.calendar(id),
  division_id uuid references public.tournament_divisions(id),draw_id uuid references public.draws(id),
  is_active boolean not null default true,check (draw_id is null or division_id is not null)
);
alter table public.native_draw_announcements enable row level security;
create policy "Managers manage native draw announcements" on public.native_draw_announcements for all
using (public.can_manage_native_draw(event_id)) with check (public.can_manage_native_draw(event_id));
create policy "Public read native draw announcements" on public.native_draw_announcements for select
using (is_active and exists(select from public.draws d where d.event_id=native_draw_announcements.event_id
  and d.status in ('published','in_progress','completed')));
grant select on public.native_draw_announcements to anon,authenticated;
grant select (id,event_name,start_date,is_visible,event_status,cancelled_at,registration_access,sanction_status)
  on public.calendar to anon,authenticated;
grant select on public.tournament_divisions to anon,authenticated;

create temporary table public_readback_target as
select m.id match_id,d.id draw_id,d.division_id,e1.id entry_id,e1.player_one_id player_id,e2.player_one_id opponent_id,
  jsonb_build_array(e1.player_one_name,e1.player_two_name) team_one,jsonb_build_array(e2.player_one_name,e2.player_two_name) team_two,
  result.score
from expected_results result join public.draw_matches m on m.id=result.match_id join public.draws d on d.id=m.draw_id
join public.draw_entries e1 on e1.id=m.entry_one_id join public.draw_entries e2 on e2.id=m.entry_two_id
where result.division_order=3 and result.match_order=1;
grant select on public_readback_target to anon,authenticated;

-- An untouched archived competition predating the installation remains readable for the installed app.
update public.calendar set event_name='Fictional legacy archived result',is_manual=false,event_status='archived',
  rankedin_id='903100',start_date=start_date-interval '12 years',end_date=end_date-interval '12 years' where id=9982;
insert into public.tournament_divisions(id,event_id,name,sort_order,is_active,entry_fee,format,gender)
values (pg_temp.actor_id(901),9982,'Fictional legacy pairs',0,false,0,'doubles','Men');
insert into public.draws(id,event_id,division_id,draw_kind,format,status,completed_at)
values (pg_temp.actor_id(902),9982,pg_temp.actor_id(901),'main','knockout','completed','2024-09-08T18:00:00+02');
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_one_name,player_two_name,snapshot)
select pg_temp.actor_id(903),pg_temp.actor_id(902),'Fictional older side',opponent_id,team_two->>0,'Fictional legacy partner',
  '{"registration_email":"nonpublic-legacy@example.test","partner_email":"nonpublic-partner@example.test"}'::jsonb from public_readback_target
union all select pg_temp.actor_id(904),pg_temp.actor_id(902),'Fictional main side',player_id,team_one->>0,'Fictional archive partner',
  '{"registration_email":"nonpublic-archive@example.test"}'::jsonb from public_readback_target;
insert into public.draw_matches(id,draw_id,stage,round_number,round_code,round_label,entry_one_id,entry_two_id,winner_entry_id,
  loser_entry_id,status,result_type,result_summary)
values (pg_temp.actor_id(905),pg_temp.actor_id(902),'knockout',1,'F','Legacy final',pg_temp.actor_id(903),pg_temp.actor_id(904),
  pg_temp.actor_id(904),pg_temp.actor_id(903),'completed','played',array[0,2]::smallint[]);
insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games) values
  (pg_temp.actor_id(905),1,3,6),(pg_temp.actor_id(905),2,4,6);
insert into public.native_draw_announcements(id,event_id,division_id,draw_id) values
  (pg_temp.actor_id(906),9982,pg_temp.actor_id(901),pg_temp.actor_id(902));
insert into public.native_draw_announcements(id,event_id,division_id,draw_id)
select pg_temp.actor_id(907),9981,division_id,draw_id from public_readback_target;

create function pg_temp.readback_install_baseline() returns jsonb language sql stable as $$
  select jsonb_build_object('events',(select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c),
    'draws',(select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.draw_entries e),
    'matches',(select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m),
    'sets',(select jsonb_agg(to_jsonb(s) order by s.id) from public.draw_match_sets s),
    'notices',(select jsonb_agg(to_jsonb(n) order by n.id) from public.native_draw_announcements n),
    'schedules',(select jsonb_agg(to_jsonb(s) order by s.event_id) from public.tournament_schedules s),
    'awards',(select jsonb_agg(to_jsonb(a) order by a.id) from public.player_ranking_points a))
$$;
create temporary table public_rows_before as select pg_temp.readback_install_baseline() as payload;

savepoint readback_without_attestation;
set local fourm.rehearsal_target='';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/10-public-tournament-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to readback_without_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Public tournament readback without staging attestation');

savepoint existing_mobile_points_reader;
\ir ../../mobile/supabase/migrations/20261201142649_preserve_published_event_points_award_labels.sql
create temporary table original_points_reader as select 'public.get_event_points_sheet(bigint)'::regprocedure::oid as routine;
\ir ../../scripts/tournament-rehearsal/10-public-tournament-readback.sql
do $$ begin
  assert (select routine='public.get_event_points_sheet(bigint)'::regprocedure::oid from original_points_reader);
  assert has_function_privilege('anon','public.get_event_points_sheet(bigint)','execute');
  assert has_function_privilege('authenticated','public.get_event_points_sheet(bigint)','execute');
  assert has_function_privilege('service_role','public.get_event_points_sheet(bigint)','execute');
  assert (select payload from public_rows_before)=pg_temp.readback_install_baseline();
end $$;
rollback to existing_mobile_points_reader;

\ir ../../scripts/tournament-rehearsal/10-public-tournament-readback.sql
do $$
declare role_name text; signature text;
begin
  assert (select payload from public_rows_before)=pg_temp.readback_install_baseline(), 'Public reader installation changed populated tournament rows';
  foreach role_name in array array['anon','authenticated'] loop
    assert has_column_privilege(role_name,'public.draw_entries','player_one_name','SELECT');
    assert not has_column_privilege(role_name,'public.draw_entries','snapshot','SELECT');
    assert not has_table_privilege(role_name,'public.tournament_schedules','SELECT,INSERT,UPDATE,DELETE');
  end loop;
  foreach signature in array array['public.get_public_player_native_matches(bigint)','public.get_public_player_completed_matches(bigint)',
    'public.get_public_player_upcoming_fixtures(bigint)'] loop
    assert has_function_privilege('anon',signature,'execute') and has_function_privilege('authenticated',signature,'execute');
    assert not has_function_privilege('service_role',signature,'execute');
  end loop;
  assert has_function_privilege('authenticated','public.native_draw_manager_entries(bigint,uuid)','execute');
  assert not has_function_privilege('anon','public.native_draw_manager_entries(bigint,uuid)','execute');
  assert not (select p.prosecdef from pg_proc p where p.oid='public.get_public_player_native_matches(bigint)'::regprocedure);
  assert not (select p.prosecdef from pg_proc p where p.oid='public.get_public_player_completed_matches(bigint)'::regprocedure);
end $$;

savepoint readback_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/10-public-tournament-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to readback_overlap;
select pg_temp.expect_state(:'expected_failure','55000','Overlapping public tournament readback');

create function pg_temp.upcoming_match() returns jsonb language sql as $$
  select fixture from public_readback_target target
  cross join lateral jsonb_array_elements(public.get_public_player_upcoming_fixtures(target.player_id)->'fixtures') fixture
  where fixture->>'id'=target.match_id::text
$$;
create function pg_temp.completed_match(player_id bigint, match_id uuid) returns jsonb language sql as $$
  select item from jsonb_array_elements(public.get_public_player_completed_matches(player_id)->'matches') item
  where item->>'id'=match_id::text
$$;

set local role anon;
select pg_temp.schedule_error($$select snapshot from public.draw_entries$$,'42501');
select pg_temp.schedule_error($$select public.native_draw_manager_entries(9981,draw_id) from public_readback_target$$,'42501');
do $$
declare legacy jsonb:=(select pg_temp.completed_match(player_id,pg_temp.actor_id(905)) from public_readback_target);
begin
  assert not exists (select from public.draws where event_id=9981);
  assert not exists (select from public.native_draw_announcements where event_id=9981);
  assert pg_temp.upcoming_match() is null and public.get_event_points_sheet(9981) is null;
  assert legacy @> '{"eventId":"9982","playerTeam":2,"winnerTeam":2,"roundLabel":"Legacy final","sets":[[3,6],[4,6]]}'::jsonb;
  assert legacy->'teamTwo'->>1='Fictional archive partner';
  assert (select count(*) from public_readback_target target,
    public.get_public_player_native_matches(target.player_id) r where r.match_id=pg_temp.actor_id(905))=1;
  assert (select count(*) from public.native_draw_announcements where event_id=9982)=1;
end $$;
reset role;

set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select snapshot from public.draw_entries$$,'42501');
select pg_temp.schedule_error($$select public.native_draw_manager_entries(9982,pg_temp.actor_id(902))$$,'42501');
do $$ begin
  assert (select count(*) from public_readback_target t,
    public.native_draw_manager_entries(9981,t.draw_id) e where e.id=t.entry_id and e.snapshot is not null)=1;
end $$;
reset role;

-- Move the same 113 bookings into an upcoming window, then restore the original completed-event dates.
savepoint upcoming_readback_window;
update public.calendar set start_date=start_date+14,end_date=end_date+14 where id=9981;
update nationals_scheduling_fixture f set fixture=f.fixture || jsonb_build_object(
  'playDays',(select jsonb_agg(d.value || jsonb_build_object('play_date',(d.value->>'play_date')::date+14) order by d.n)
    from jsonb_array_elements(f.fixture->'playDays') with ordinality d(value,n)),
  'assignments',(select jsonb_object_agg(b.key,b.value || jsonb_build_object(
    'scheduled_start',(b.value->>'scheduled_start')::timestamptz+interval '14 days',
    'scheduled_end',(b.value->>'scheduled_end')::timestamptz+interval '14 days')) from jsonb_each(f.fixture->'assignments') b));
set local role authenticated;
select pg_temp.nationals_availability();
select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0)) is not null as upcoming_draft_saved \gset
reset role;
update public.calendar set is_visible=true where id=9981;
set local role authenticated;
select pg_temp.publish_nationals_draws();
reset role;
set local role anon;
do $$ begin
  assert (select count(*) from public.draws where event_id=9981)=4;
  assert (select count(*) from public.native_draw_announcements where event_id=9981)=1;
  assert (select count(*) from public.draw_entries e join public_readback_target t on t.entry_id=e.id and t.draw_id=e.draw_id
    where e.player_one_name=t.team_one->>0)=1;
  assert pg_temp.upcoming_match() is null, 'An unpublished timetable exposed an upcoming player booking';
end $$;
reset role;
set local role authenticated;
select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1)) is not null as upcoming_timetable_published \gset
reset role;

create temporary table upcoming_versions as
select t.match_id::text target_id,b.key other_id,s.published_assignments original,
  s.published_assignments->(t.match_id::text) old_slot,b.value other_slot
from public_readback_target t join public.tournament_schedules s on s.event_id=9981
cross join lateral jsonb_each(s.published_assignments) b
where b.key<>t.match_id::text
  and b.value->>'court_name'<>s.published_assignments#>>array[t.match_id::text,'court_name']
  and b.value->>'scheduled_start'=s.published_assignments#>>array[t.match_id::text,'scheduled_start']
  and b.value->>'scheduled_end'=s.published_assignments#>>array[t.match_id::text,'scheduled_end']
order by b.key limit 1;
grant select on upcoming_versions to authenticated,anon;
do $$ begin
  assert (select count(*) from upcoming_versions)=1, 'The Nationals booking sample requires two courts at the same time';
  assert (select count(*) from public.tournament_schedules s cross join lateral jsonb_each(s.published_assignments)
    where s.event_id=9981)=113;
end $$;
set local role authenticated;
select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(1,
  (select original || jsonb_build_object(target_id,old_slot || jsonb_build_object('court_name',other_slot->>'court_name'),
    other_id,other_slot || jsonb_build_object('court_name',old_slot->>'court_name')) from upcoming_versions))) is not null as unpublished_court_swap_saved \gset
reset role;
do $$ begin
  assert (select s.revision=2 and s.published_revision=1 and s.published_assignments=v.original
    and s.assignments#>>array[v.target_id,'court_name']=v.other_slot->>'court_name'
    from public.tournament_schedules s cross join upcoming_versions v where s.event_id=9981);
end $$;

-- Match rows can temporarily differ after a private review. The official player receipt uses the published plan.
update public.draw_matches m set court_name='Fictional private court' from public_readback_target t where m.id=t.match_id;
set local role anon;
do $$
declare upcoming jsonb:=pg_temp.upcoming_match(); opposite jsonb;
begin
  select item into opposite from public_readback_target t,
    jsonb_array_elements(public.get_public_player_upcoming_fixtures(t.opponent_id)->'fixtures') item where item->>'id'=t.match_id::text;
  assert upcoming @> '{"kind":"tournament","eventId":"9981","playerTeam":1}'::jsonb;
  assert (select upcoming->>'court'=old_slot->>'court_name'
    and (upcoming->>'startsAt')::timestamptz=(old_slot->>'scheduled_start')::timestamptz from upcoming_versions);
  assert (select upcoming->'teamOne'=team_one and upcoming->'teamTwo'=team_two from public_readback_target);
  assert opposite->>'playerTeam'='2' and opposite->>'court'=upcoming->>'court';
  assert not upcoming ?| array['snapshot','email','assignments','registrationId'];
  assert not exists(select from public_readback_target t where pg_temp.completed_match(t.player_id,t.match_id) is not null);
end $$;
reset role;

savepoint cancel_upcoming;
update public.calendar set cancelled_at=now() where id=9981;
set local role anon;
do $$ begin
  assert pg_temp.upcoming_match() is null;
  assert not exists(select from public.draws where event_id=9981);
  assert not exists(select from public.native_draw_announcements where event_id=9981);
end $$;
reset role;
rollback to cancel_upcoming;
rollback to upcoming_readback_window;

do $$ begin
  assert not exists(select from public.tournament_schedules where event_id=9981);
  assert (select count(*) from public.draws where event_id=9981 and status='draft')=4;
  assert (select is_visible=false from public.calendar where id=9981);
end $$;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.nationals_availability();
select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0)) is not null as draft_saved \gset
reset role;
update public.calendar set is_visible=true where id=9981;
set local role authenticated;
select pg_temp.publish_nationals_draws();
select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1)) is not null as timetable_published \gset
select pg_temp.score_nationals();
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.finalise_nationals();
reset role;
select pg_temp.assert_nationals_results();
update public.calendar set event_status='finished' where id=9981;
\ir rehearsal-nationals-native-awards.sql

create function pg_temp.assert_public_awards() returns void language plpgsql as $$
declare sheet jsonb:=public.get_event_points_sheet(9981);
begin
  assert jsonb_array_length(sheet->'divisions')=1 and jsonb_array_length(sheet#>'{divisions,0,rows}')=94;
  assert (select count(*) from jsonb_array_elements(sheet#>'{divisions,0,rows}') award
    where award->>'position'='Winner (1st)' and award->>'points'='2600')=2;
  assert (select bool_and((select count(*) from jsonb_object_keys(award))=3 and award ?& array['position','players','points'])
    from jsonb_array_elements(sheet#>'{divisions,0,rows}') award);
  assert public.get_event_points_sheet(9982) is null;
end $$;

set local role anon;
select pg_temp.assert_public_awards();
do $$
declare target public_readback_target%rowtype; actual jsonb; other jsonb; expected_sets jsonb;
  expected_summary jsonb; expected_winner integer;
begin
  select * into strict target from public_readback_target;
  actual:=pg_temp.completed_match(target.player_id,target.match_id);
  other:=pg_temp.completed_match(target.opponent_id,target.match_id);
  select jsonb_agg(score.value->'games' order by score.n),jsonb_build_array(
    count(*) filter (where (score.value#>>'{games,0}')::int>(score.value#>>'{games,1}')::int),
    count(*) filter (where (score.value#>>'{games,1}')::int>(score.value#>>'{games,0}')::int)) into expected_sets,expected_summary
    from jsonb_array_elements(target.score->'sets') with ordinality score(value,n);
  expected_winner:=case when target.score->>'winner'=target.entry_id::text then 1 else 2 end;
  assert actual @> jsonb_build_object('eventId','9981','teamOne',target.team_one,'teamTwo',target.team_two,
    'playerTeam',1,'winnerTeam',expected_winner,'sets',expected_sets,'resultSummary',expected_summary,'retired',false),
    'The current player API did not return the reviewed match summary and score';
  assert (select count(*) from jsonb_object_keys(actual))=13;
  assert (select (actual->>'playedAt')::timestamptz=m.scheduled_start from public.draw_matches m where m.id=target.match_id);
  assert other @> (actual || '{"playerTeam":2}'::jsonb);
  assert (select count(*) from public.get_public_player_native_matches(target.player_id) m
    where m.match_id=target.match_id and m.sets=expected_sets and m.winner_slot=expected_winner
    and m.match_date=(actual->>'playedAt')::timestamptz and to_jsonb(m.team_one)=target.team_one and to_jsonb(m.team_two)=target.team_two)=1;
  assert (select pg_temp.completed_match(player_id,pg_temp.actor_id(905))->>'eventId'='9982' from public_readback_target);
  assert pg_temp.upcoming_match() is null;
end $$;
reset role;

-- A non-organiser signed in as a result operator gets the safe public projection and no private entry snapshot.
set local role authenticated;
select pg_temp.claims(4,'scorer@example.test',5) as fixture_claims \gset
select pg_temp.schedule_error($$select public.native_draw_manager_entries(9981,draw_id) from public_readback_target$$,'42501');
select pg_temp.assert_public_awards();
do $$ begin
  assert (select pg_temp.completed_match(player_id,match_id)->>'eventId'='9981' from public_readback_target);
end $$;
reset role;

-- A reviewed correction updates the public result but withholds the points sheet until awards are reviewed again.
savepoint published_points_correction;
set local role authenticated;
select pg_temp.claims(5,'corrections@example.test',6) as fixture_claims \gset
select pg_temp.reviewed_staff_result(pg_temp.match_review(t.match_id),t.score || jsonb_build_object(
  'reason','Fictional scorecard correction','sets',jsonb_set(t.score->'sets','{1,games}',
  case when t.score#>>'{sets,1,games,0}'='6' then '[6,2]'::jsonb else '[2,6]'::jsonb end))) is not null as corrected_public_score
from public_readback_target t \gset
reset role;
set local role anon;
do $$ begin
  assert public.get_event_points_sheet(9981) is null;
  assert (select pg_temp.completed_match(t.player_id,t.match_id)#>'{sets,1}' is distinct from t.score#>'{sets,1,games}'
    and pg_temp.completed_match(t.player_id,t.match_id)->>'winnerTeam'=
      case when t.score->>'winner'=t.entry_id::text then '1' else '2' end
    from public_readback_target t);
  assert (select pg_temp.completed_match(player_id,pg_temp.actor_id(905))->>'eventId'='9982' from public_readback_target);
end $$;
reset role;
rollback to published_points_correction;

savepoint cancelled_award_division;
update public.tournament_divisions v set cancelled_at=now(),is_active=false from public_readback_target t where v.id=t.division_id;
set local role anon;
do $$ begin
  assert (select pg_temp.completed_match(t.player_id,t.match_id) is null from public_readback_target t);
  assert (select count(*) from public.draws where event_id=9981)=3;
  assert not exists (select from public.native_draw_announcements where event_id=9981);
  assert public.get_event_points_sheet(9981) is null;
end $$;
reset role;
rollback to cancelled_award_division;

savepoint cancelled_award_event;
update public.calendar set cancelled_at=now() where id=9981;
set local role anon;
do $$ begin
  assert (select pg_temp.completed_match(t.player_id,t.match_id) is null from public_readback_target t);
  assert (select count(*) from public_readback_target t,public.get_public_player_native_matches(t.player_id) r where r.match_id=t.match_id)=0;
  assert (select pg_temp.completed_match(player_id,pg_temp.actor_id(905))->>'eventId'='9982' from public_readback_target);
  assert pg_temp.upcoming_match() is null and public.get_event_points_sheet(9981) is null;
  assert not exists(select from public.draws where event_id=9981);
end $$;
reset role;
rollback to cancelled_award_event;

set local role anon;
select pg_temp.assert_public_awards();
reset role;

\set readiness_query `cat scripts/check-tournament-rehearsal.sql`
create temporary view public_readback_readiness as :readiness_query
do $$ begin
  assert (select bool_and(r.phase_ready) from public_readback_readiness r where r.phase<>'Player readback');
  assert (select r.found=16 and r.required=19 and not r.phase_ready and not r.rehearsal_ready
    and r.issues @> '[{"interface":"private.native_team_leagues.pools","status":"missing"},
      {"interface":"public.get_public_native_team_league_with_pools(bigint)","status":"missing"},
      {"interface":"public.get_public_player_competition_results(bigint)","status":"missing"}]'::jsonb
    from public_readback_readiness r where r.phase='Player readback'),
    (select r.issues::text from public_readback_readiness r where r.phase='Player readback');
end $$;
\ir rehearsal-americano-roster-privacy.sql
rollback;
\echo 'Staging Nationals public fixtures, completed results and points readback fixture passed'
