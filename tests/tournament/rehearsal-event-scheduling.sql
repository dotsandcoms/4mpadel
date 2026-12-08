-- Run from the repository root to load the shared synthetic Nationals generator.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_event_scheduling_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth', 'private'))
    or exists (select from pg_class where relnamespace = 'public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_event_scheduling_test database';
  end if;
end $$;

begin;
\ir rehearsal-stage-schema.sql
alter table public.calendar add column cancelled_at timestamptz, add column registration_access text default 'public',
  add column sanction_status text default 'approved';
alter table public.tournament_divisions add column seeding_ranking_source text not null default 'active',
  alter column id set default gen_random_uuid();
alter table public.event_registrations add column is_test boolean, alter column id set default gen_random_uuid();
create table public.payment_refunds (id uuid primary key, reason text);
\ir ../../supabase/migrations/20260914160000_division_cancellation.sql
\ir ../../supabase/migrations/20260910180000_match_timing_constraints.sql
\ir ../../supabase/migrations/20260916090000_tournament_compatibility.sql
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
\ir ../../scripts/tournament-rehearsal/04-draw-preparation.sql
\ir ../../scripts/tournament-rehearsal/05-draw-publication.sql

\set synthetic_nationals `node --input-type=module -e 'import { nationalsSchedulingFixture } from "./tests/tournament/nationals-scale.mjs"; console.log(JSON.stringify(nationalsSchedulingFixture()));'`
create temporary table nationals_scheduling_fixture as select :'synthetic_nationals'::jsonb as fixture;
create temporary table schedule_reviews (label text primary key, payload jsonb);
grant select on nationals_scheduling_fixture to authenticated;
grant select, insert, update on schedule_reviews to authenticated;

create function pg_temp.schedule_error(statement text, expected_state text, expected_text text default null)
returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlstate = expected_state and (expected_text is null or sqlerrm ilike '%' || expected_text || '%') then return; end if;
    raise;
  end;
  raise exception 'Expected % % when executing %', expected_state, expected_text, statement;
end $$;

insert into auth.users (id, email) values
  (pg_temp.actor_id(1), 'organiser@example.test'), (pg_temp.actor_id(2), 'foreign-owner@example.test'),
  (pg_temp.actor_id(3), 'scheduler@example.test'), (pg_temp.actor_id(4), 'scorer@example.test');
insert into auth.sessions values
  (pg_temp.session_id(1), pg_temp.actor_id(1), null), (pg_temp.session_id(2), pg_temp.actor_id(2), null),
  (pg_temp.session_id(3), pg_temp.actor_id(3), null), (pg_temp.session_id(4), pg_temp.actor_id(1), now() - interval '1 minute'),
  (pg_temp.session_id(5), pg_temp.actor_id(4), null);
insert into public.organisations values (pg_temp.actor_id(101), 'approved'), (pg_temp.actor_id(102), 'approved');
insert into public.organisation_members values
  (pg_temp.actor_id(101), 'organiser@example.test', 'owner'), (pg_temp.actor_id(102), 'foreign-owner@example.test', 'owner');

insert into public.calendar (id, event_name, start_date, end_date, venue, slug, is_manual, is_visible, event_status, organisation_id)
select e.id, e.event_name, e.start_date, e.end_date, e.venue, e.slug, e.is_manual, e.is_visible, e.event_status, pg_temp.actor_id(101)
from nationals_scheduling_fixture
cross join lateral jsonb_to_record(fixture->'event') e(id bigint,event_name text,start_date date,end_date date,
  venue text,slug text,is_manual boolean,is_visible boolean,event_status text);
insert into public.calendar (id, event_name, start_date, end_date, slug, is_manual, is_visible, event_status, organisation_id) values
  (9982, 'Foreign fictional event', '2035-09-07', '2035-09-08', 'foreign-fictional-courts', true, true, 'active', pg_temp.actor_id(102));
insert into public.tournament_access (event_id, user_id, capabilities) values
  (9981, pg_temp.actor_id(3), array['schedule']), (9981, pg_temp.actor_id(4), array['results']);
insert into public.tournament_divisions (id, event_id, name, sort_order, is_active, entry_fee)
select (d.value->>'id')::uuid, (d.value->>'event_id')::bigint, d.value->>'name', d.ord, true, 0
from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') with ordinality d(value, ord);
insert into public.players (id, name, email, paid_registration, license_type, points)
select p.id, p.name, p.email, false, 'none', p.points from nationals_scheduling_fixture,
  jsonb_to_recordset(fixture->'players') p(id bigint, name text, email text, points numeric);
insert into public.license_seasons (year, price, renewal_price, coverage_starts_on) values (2035, 100, 50, '2035-01-01');
insert into public.annual_licenses (player_id, season_year, source, valid_from)
select id, 2035, 'complimentary', '2035-01-01' from public.players;
insert into public.event_registrations (id, event_id, division_id, full_name, email, partner_name, partner_email, payment_status, status, is_test)
select r.id, r.event_id, r.division_id, r.full_name, r.email, r.partner_name, r.partner_email, r.payment_status, r.status, r.is_test
from nationals_scheduling_fixture, jsonb_to_recordset(fixture->'registrations') r(id uuid, event_id bigint, division_id uuid,
  full_name text, email text, partner_name text, partner_email text, payment_status text, status text, is_test boolean);

-- Use the existing organiser APIs to store the same topology as the full reference.
set local role authenticated;
select pg_temp.claims(1, 'organiser@example.test', 1) as auth_fixture \gset
do $$
declare division jsonb;
begin
  for division in select value from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') loop
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101), 9981, 'confirm', jsonb_build_object(
      'p_division', division->>'id', 'p_kind','players', 'p_expected',0, 'p_payload','{}'::jsonb));
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101), 9981, 'confirm', jsonb_build_object(
      'p_division', division->>'id', 'p_kind','format_and_seeds', 'p_expected',1,
      'p_payload',jsonb_build_object('configuration',division->'configuration','seeds',division->'seeds')));
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101), 9981, 'save_draw', jsonb_build_object(
      'p_division',division->>'id','p_expected',3,'p_draw',division->'draft'));
  end loop;
end $$;
reset role;

create function pg_temp.schedule_rows() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'calendar',(select jsonb_agg(to_jsonb(c) order by id) from public.calendar c),
    'days',(select jsonb_agg(to_jsonb(d) order by id) from public.event_play_days d),
    'workspace',(select jsonb_agg(to_jsonb(w) order by event_id) from public.tournament_workspace w),
    'schedule',(select jsonb_agg(to_jsonb(s) order by event_id) from public.tournament_schedules s),
    'draws',(select jsonb_agg(to_jsonb(d) order by id) from public.draws d),
    'matches',(select jsonb_agg(to_jsonb(m) order by id) from public.draw_matches m),
    'audit',(select jsonb_agg(to_jsonb(a) order by id) from public.tournament_audit a))
$$;
create temporary table before_scheduling as select pg_temp.schedule_rows() as baseline;

savepoint scheduling_without_attestation;
set local fourm.rehearsal_target = '';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/06-event-scheduling.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to scheduling_without_attestation;
select pg_temp.expect_state(:'expected_failure', '55000', 'Event scheduling without isolation attestation');

\ir ../../scripts/tournament-rehearsal/06-event-scheduling.sql
do $$
declare signature text;
begin
  assert (select baseline from before_scheduling) = pg_temp.schedule_rows(), '06 changed existing tournament rows';
  assert not has_table_privilege('authenticated','public.tournament_schedules','select, insert, update, delete');
  foreach signature in array array['public.tm_save_settings(bigint,jsonb,jsonb,integer)',
    'public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb)', 'public.tm_publish_schedule(bigint,integer)',
    'public.tm_host_schedule(uuid,bigint,text,jsonb)'] loop
    assert has_function_privilege('authenticated',signature,'execute'), signature;
    assert not has_function_privilege('anon',signature,'execute') and not has_function_privilege('service_role',signature,'execute'), signature;
  end loop;
  assert not has_function_privilege('authenticated','private.tm_lock_event_schedule(bigint)','execute');
end $$;

savepoint scheduling_replay;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/06-event-scheduling.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to scheduling_replay;
select pg_temp.expect_state(:'expected_failure', '55000', 'Overlapping event scheduling installation');

create function pg_temp.host_timetable(action text, payload jsonb default '{}', event_id bigint default 9981, organisation integer default 101)
returns jsonb language sql as $$ select public.tm_host_schedule(pg_temp.actor_id(organisation), event_id, action, payload) $$;
create function pg_temp.schedule_revision(revision integer) returns jsonb language sql as $$
  select jsonb_build_object('p_expected',revision,'p_source',pg_temp.host_timetable('snapshot')->>'sourceFingerprint')
$$;
create function pg_temp.schedule_plan(revision integer, assignments jsonb default null) returns jsonb language sql as $$
  select pg_temp.schedule_revision(revision) || jsonb_build_object('p_settings',fixture->'settings',
    'p_fixtures','[]'::jsonb,'p_assignments',coalesce(assignments,fixture->'assignments')) from nationals_scheduling_fixture
$$;

set local role anon;
select pg_temp.schedule_error($$select pg_temp.host_timetable('snapshot')$$, '42501');
do $$ begin
  assert not exists (select from public.draws where event_id = 9981);
  assert not exists (select from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id = 9981);
end $$;
reset role;

set local role authenticated;
select pg_temp.claims(2, 'foreign-owner@example.test', 2) as auth_fixture \gset
select pg_temp.schedule_error($$select pg_temp.host_timetable('snapshot')$$, '42501');
select pg_temp.schedule_error($$select pg_temp.host_timetable('publish_schedule','{}',9981,102)$$, '42501');
select pg_temp.claims(4, 'scorer@example.test', 5) as auth_fixture \gset
select pg_temp.schedule_error($$select public.tm_publish_schedule(9981, 1)$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', 4) as auth_fixture \gset
select pg_temp.schedule_error($$select pg_temp.host_timetable('snapshot')$$, '42501');
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_schedule','{}')$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', 2) as auth_fixture \gset
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_availability','{}')$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', 1) as auth_fixture \gset
select pg_temp.schedule_error($$select pg_temp.host_timetable('snapshot','{}',9982)$$, '42501');
select pg_temp.schedule_error($$select public.tm_save_schedule(9981,0,'bad','{}','[]','{}')$$, '42501');
do $$
declare snapshot jsonb := pg_temp.host_timetable('snapshot');
begin
  assert public.tm_list_events() = '[]'::jsonb, 'Host unexpectedly has platform rights';
  assert snapshot->>'organisationId' = pg_temp.actor_id(101)::text and snapshot->>'hostSchedule' = 'true';
  assert snapshot->'privateScheduleBlockers' = '[]'::jsonb;
  assert jsonb_array_length(snapshot->'draws') = 4 and jsonb_array_length(snapshot->'registrations') = 201;
  assert jsonb_array_length(snapshot->'entries') = 101;
  assert (select coalesce(jsonb_agg(r.id order by r.id),'[]'::jsonb)
    from jsonb_object_keys(snapshot->'automaticPlacementRoutes') r(id)) = (
      select jsonb_agg(r.id order by r.id) from nationals_scheduling_fixture,
        jsonb_array_elements_text(fixture->'automatic') r(id)), 'Automatic placement routes differ from the Nationals generator';
end $$;

insert into schedule_reviews select 'availability', pg_temp.host_timetable('save_availability',
  pg_temp.schedule_revision(0) || jsonb_build_object('p_settings',fixture->'settings','p_days',fixture->'playDays'))
from nationals_scheduling_fixture;
do $$ begin
  assert (select payload @> '{"revision":1,"status":"saved"}'::jsonb from schedule_reviews where label = 'availability');
  assert jsonb_array_length(pg_temp.host_timetable('snapshot')->'playDays') = 4;
end $$;
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_schedule', pg_temp.schedule_plan(0)
  || '{"p_source":"stale-reviewed-fingerprint"}'::jsonb)$$, '40001');
reset role;

-- Choose actual opening matches so the clash tests do not rely on generated UUID order or bypass graph constraints.
create temporary table fixture_slots as
select a.key::uuid id, a.value assignment, a.value->>'court_name' court, (a.value->>'scheduled_start')::timestamptz starts,
  (a.value->>'scheduled_end')::timestamptz finishes, m.draw_id, m.round_number, public.tm_match_players(m.id) players
from nationals_scheduling_fixture, jsonb_each(fixture->'assignments') a
join public.draw_matches m on m.id::text = a.key;
do $$ begin
  assert (select count(*) from fixture_slots) = 113;
  assert (select jsonb_array_length(fixture->'automatic') from nationals_scheduling_fixture) = 13;
end $$;

insert into schedule_reviews
select 'court-conflict', jsonb_build_object('id',second.id,'assignment',second.assignment || jsonb_build_object('court_name',first.court))
from fixture_slots first join fixture_slots second on first.id < second.id and first.starts = second.starts
where first.round_number = 1 and second.round_number = 1 and first.court <> second.court
  and not (first.players && second.players)
order by first.starts,first.id,second.id limit 1;

-- Give an alternate court to a cross-division pair, but leave only 19 minutes of player rest.
insert into schedule_reviews
select 'player-conflict', jsonb_build_object('id',earlier.id,'assignment', earlier.assignment || jsonb_build_object(
  'court_name','Court 9', 'scheduled_end',later.starts - interval '19 minutes',
  'scheduled_start',later.starts - interval '19 minutes' - (earlier.finishes - earlier.starts)))
from fixture_slots earlier join fixture_slots later on earlier.starts < later.starts and earlier.draw_id <> later.draw_id
  and earlier.players && later.players
join public.draw_matches match on match.id = earlier.id
where earlier.finishes + interval '20 minutes' <= later.starts
  and not exists (select from fixture_slots child where child.id in (match.winner_to_match_id,match.loser_to_match_id)
    and child.starts < later.starts + interval '1 minute')
order by earlier.starts,later.starts,earlier.id,later.id limit 1;
do $$ begin
  assert (select count(*) from schedule_reviews where label in ('court-conflict','player-conflict')) = 2,
    'Nationals topology lacks one of the two intended conflict candidates';
end $$;

set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_schedule', jsonb_set(pg_temp.schedule_plan(0),
  array['p_assignments',payload->>'id'],payload->'assignment')) from schedule_reviews where label = 'court-conflict'$$, 'P0001', 'Court overlap');
reset role;
savepoint spare_court;
update public.event_play_days set courts_count = 9 where event_id = 9981;
set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_schedule', jsonb_set(pg_temp.schedule_plan(0),
  array['p_assignments',payload->>'id'],payload->'assignment')) from schedule_reviews where label = 'player-conflict'$$, 'P0001', 'Player clash or insufficient rest');
reset role;
rollback to spare_court;
set local role authenticated;
insert into schedule_reviews values ('saved', pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0)));
do $$ begin
  assert (select payload @> '{"revision":1,"status":"draft"}'::jsonb from schedule_reviews where label = 'saved');
end $$;
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(0))$$, '40001');
select pg_temp.schedule_error($$select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1))$$, 'P0001', 'public');
select pg_temp.claims(3, 'scheduler@example.test', 3) as auth_fixture \gset
do $$ begin
  assert public.tm_snapshot(9981)->'capabilities' = '["schedule"]'::jsonb;
  assert public.tm_snapshot(9981)->'schedule' = 'null'::jsonb, 'Schedule-only staff can see a private draw plan';
end $$;
select pg_temp.schedule_error($$select public.tm_publish_schedule(9981,1)$$, 'P0001', 'public');
select pg_temp.schedule_error($$select public.tm_publish_schedule(9982,1)$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', 1) as auth_fixture \gset
reset role;

do $$ begin
  assert not exists (select from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id = 9981 and m.scheduled_start is not null), 'A draft schedule exposed court times';
end $$;
update public.calendar set is_visible = true where id = 9981;

set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1))$$,
  'P0001', 'Publish every active division draw');
do $$
declare draft jsonb;
begin
  for draft in select value from jsonb_array_elements(pg_temp.host_timetable('snapshot')->'draws') loop
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101),9981,'publish_draw',jsonb_build_object(
      'p_draw',draft->>'id','p_expected',draft->>'updated_at','p_draw_token',draft->>'_review_token'));
  end loop;
end $$;
reset role;

set local role anon;
do $$ begin
  assert (select count(*) from public.draws where event_id = 9981 and status = 'published') = 4;
  assert not exists (select from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id = 9981 and m.scheduled_start is not null), 'Publishing the draws exposed their private timetable';
end $$;
reset role;

set local role authenticated;
insert into schedule_reviews values ('published',pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1)));
do $$ begin
  assert (select payload @> '{"revision":1,"status":"published"}'::jsonb from schedule_reviews where label = 'published');
end $$;
reset role;

-- All booked slots match the exact planner output. Automatic placements remain courtless.
do $$ begin
  assert (select count(*) from fixture_slots f join public.draw_matches m using (id)
    where (m.court_name,m.scheduled_start,m.scheduled_end,m.status) = (f.court,f.starts,f.finishes,'scheduled')) = 113;
  assert (select count(*) from nationals_scheduling_fixture, jsonb_array_elements_text(fixture->'automatic') a(id)
    join public.draw_matches m on m.id::text=a.id where m.scheduled_start is null and m.court_name is null) = 13;
end $$;

set local role anon;
do $$ begin
  assert (select count(*) from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id = 9981 and m.scheduled_start is not null) = 113;
end $$;
reset role;

set local role authenticated;
insert into schedule_reviews values ('before-result-review',pg_temp.schedule_revision(1));
reset role;

-- Supply the state a scorer would leave after a played match. This stage owns court writes only.
insert into schedule_reviews
select 'played', jsonb_build_object('id',f.id,'newFinish',f.finishes - interval '1 minute')
from fixture_slots f join public.draw_matches m on m.id = f.id
where f.round_number = 1 and m.entry_one_id is not null and m.entry_two_id is not null
order by f.starts,f.id limit 1;
do $$ begin
  assert (select count(*) from schedule_reviews where label = 'played') = 1;
end $$;

update public.draw_matches m set status = 'completed', result_type = 'played',
  winner_entry_id = m.entry_one_id, loser_entry_id = m.entry_two_id, result_summary = array[2,0]::smallint[],
  actual_start = m.scheduled_start + interval '1 minute', actual_finish = m.scheduled_end - interval '1 minute', updated_at = clock_timestamp()
from schedule_reviews r where r.label = 'played' and m.id::text = r.payload->>'id';
insert into public.draw_match_sets (match_id,set_number,entry_one_games,entry_two_games)
select (payload->>'id')::uuid, set_number, 6, 3 from schedule_reviews, generate_series(1,2) set_number where label = 'played';
insert into schedule_reviews
select 'played-row',to_jsonb(m) from public.draw_matches m join schedule_reviews r on r.payload->>'id' = m.id::text where r.label = 'played';

set local role authenticated;
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_schedule',pg_temp.schedule_plan(1) || payload)
  from schedule_reviews where label = 'before-result-review'$$, '40001');
select pg_temp.schedule_error($$select pg_temp.host_timetable('save_schedule',jsonb_set(pg_temp.schedule_plan(1),
  array['p_assignments',payload->>'id','scheduled_end'],payload->'newFinish')) from schedule_reviews where label = 'played'$$,
  'P0001', 'Started or resolved matches cannot be moved');
reset role;

insert into schedule_reviews
select 'shifted', jsonb_build_object('id',f.id,'originalCourt',f.court,'newCourt',court.name)
from fixture_slots f join public.draw_matches m on m.id = f.id
cross join lateral (select 'Court ' || n as name from generate_series(1,8) n) court
where m.status = 'scheduled' and court.name <> f.court
  and not exists (select from fixture_slots other where other.id <> f.id and other.court = court.name
    and other.starts < f.finishes and other.finishes > f.starts)
order by f.starts desc,f.id,court.name limit 1;
do $$ begin
  assert (select count(*) from schedule_reviews where label = 'shifted') = 1;
end $$;

set local role authenticated;
insert into schedule_reviews
select 'saved-shift',pg_temp.host_timetable('save_schedule',jsonb_set(pg_temp.schedule_plan(1),
  array['p_assignments',payload->>'id','court_name'],payload->'newCourt')) from schedule_reviews where label = 'shifted';
do $$ begin
  assert (select payload @> '{"revision":2,"status":"draft"}'::jsonb from schedule_reviews where label = 'saved-shift');
  assert (select pg_temp.host_timetable('snapshot')#>>array['schedule','published_assignments',payload->>'id','court_name']
    = payload->>'originalCourt' from schedule_reviews where label = 'shifted');
end $$;
select pg_temp.schedule_error($$select pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(1))$$, '40001');
insert into schedule_reviews values ('published-shift',pg_temp.host_timetable('publish_schedule',pg_temp.schedule_revision(2)));
do $$ begin
  assert (select payload @> '{"revision":2,"status":"published"}'::jsonb from schedule_reviews where label = 'published-shift');
end $$;
reset role;

do $$ begin
  assert (select to_jsonb(m) = r.payload from schedule_reviews r join public.draw_matches m on m.id::text = r.payload->>'id'
    where r.label = 'played-row'), 'The schedule changed an exact played-match record';
  assert (select count(*) from public.draw_match_sets s join schedule_reviews r on s.match_id::text = r.payload->>'id'
    where r.label = 'played' and s.entry_one_games = 6 and s.entry_two_games = 3) = 2;
  assert (select m.court_name = r.payload->>'newCourt' from schedule_reviews r join public.draw_matches m
    on m.id::text = r.payload->>'id' where r.label = 'shifted');
  assert (select (select count(*) from jsonb_object_keys(s.published_assignments)) = 113
    from public.tournament_schedules s where s.event_id = 9981);
  assert not exists (select from public.tournament_schedules where event_id = 9982);
end $$;

rollback;
\echo 'Staging event scheduling and Nationals fixture passed'
