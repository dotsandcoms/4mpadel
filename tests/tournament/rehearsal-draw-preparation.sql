-- Run from the repository root so the fixture can load the real readiness query.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_rehearsal_draw_preparation_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth', 'private'))
    or exists (select from pg_class where relnamespace = 'public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_draw_preparation_test database';
  end if;
end $$;

begin;
\ir rehearsal-stage-schema.sql

alter table public.calendar add column cancelled_at timestamptz, add column registration_access text default 'public',
  add column sanction_status text default 'approved';
alter table public.tournament_divisions add column seeding_ranking_source text not null default 'active',
  alter column id set default gen_random_uuid();
alter table public.event_registrations alter column id set default gen_random_uuid();
create table public.payment_refunds (id uuid primary key, reason text);
\ir ../../supabase/migrations/20260914160000_division_cancellation.sql
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql

create function pg_temp.fixture_id(number integer) returns uuid language sql immutable strict
as $$ select ('30000000-0000-4000-8000-' || lpad(number::text, 12, '0'))::uuid $$;

insert into auth.users (id, email) values
  (pg_temp.actor_id(1), 'organiser@example.test'), (pg_temp.actor_id(2), 'foreign-organiser@example.test'),
  (pg_temp.actor_id(3), 'scorer@example.test');
insert into auth.sessions values
  (pg_temp.session_id(1), pg_temp.actor_id(1), null), (pg_temp.session_id(2), pg_temp.actor_id(2), null),
  (pg_temp.session_id(3), pg_temp.actor_id(1), now() - interval '1 minute'), (pg_temp.session_id(4), pg_temp.actor_id(3), null);
insert into public.organisations values (pg_temp.fixture_id(10), 'approved'), (pg_temp.fixture_id(11), 'approved');
insert into public.organisation_members values
  (pg_temp.fixture_id(10), ' Organiser@Example.Test ', 'owner'),
  (pg_temp.fixture_id(11), 'foreign-organiser@example.test', 'owner');
insert into public.calendar (id, event_name, start_date, end_date, venue, slug, is_manual, is_visible, event_status, organisation_id) values
  (10201, 'Synthetic draw rehearsal', '2027-02-07', '2027-02-08', 'Fictional Courts', 'synthetic-draw-rehearsal', true, true, 'published', pg_temp.fixture_id(10)),
  (10202, 'Foreign rehearsal', '2027-02-07', '2027-02-08', 'Other Fictional Courts', 'foreign-draw-rehearsal', true, true, 'published', pg_temp.fixture_id(11));
insert into public.tournament_divisions (id, event_id, name, sort_order, is_active, entry_fee) values
  (pg_temp.fixture_id(20), 10201, 'Reviewed Open', 0, true, 400),
  (pg_temp.fixture_id(21), 10201, 'Previously published pairs', 1, true, 400),
  (pg_temp.fixture_id(22), 10202, 'Foreign pairs', 0, true, 400),
  (pg_temp.fixture_id(23), 10201, 'Inactive pairs', 2, false, 400),
  (pg_temp.fixture_id(24), 10201, 'Cancelled pairs', 3, false, 400);
update public.tournament_divisions set cancelled_at = now() where id = pg_temp.fixture_id(24);

insert into public.players (id, name, email, paid_registration, license_type, points)
select i, 'Fictional player ' || i, 'player' || i || '@example.test', false, 'none', 1 from generate_series(31, 38) i;
insert into public.temporary_licenses (player_id, event_id) select i, 10201 from generate_series(31, 38) i;
insert into public.event_registrations (id, event_id, division_id, division, full_name, email, partner_name, partner_email, payment_status, status, pay_token)
select pg_temp.fixture_id(i), 10201, pg_temp.fixture_id(20), 'Reviewed Open', 'Fictional player ' || i,
  'player' || i || '@example.test', 'Fictional player ' || (i + 4), 'player' || (i + 4) || '@example.test', 'paid', 'registered',
  'synthetic-payment-token-' || i
from generate_series(31, 34) i;
insert into public.event_registrations (id, event_id, division_id, division, full_name, email, partner_name, partner_email, payment_status, status)
values (pg_temp.fixture_id(35), 10202, pg_temp.fixture_id(22), 'Foreign pairs', 'Foreign player',
  'foreign@example.test', 'Foreign partner', 'foreign-partner@example.test', 'paid', 'registered');

insert into public.draws (id, event_id, division_id, draw_kind, format, status, published_at) values
  (pg_temp.fixture_id(40), 10201, pg_temp.fixture_id(21), 'main', 'knockout', 'published', '2027-02-05 10:00+02'),
  (pg_temp.fixture_id(41), 10202, pg_temp.fixture_id(22), 'main', 'knockout', 'draft', null);
insert into public.draw_entries (id, draw_id, team_name, player_one_name, player_two_name) values
  (pg_temp.fixture_id(51), pg_temp.fixture_id(40), 'Existing team A', 'Existing player 1', 'Existing player 2'),
  (pg_temp.fixture_id(52), pg_temp.fixture_id(40), 'Existing team B', 'Existing player 3', 'Existing player 4');
insert into public.draw_matches (id, draw_id, stage, round_code, round_label, round_number, bracket_position, entry_one_id,
  entry_two_id, winner_entry_id, loser_entry_id, status, result_type, scheduled_start, court_name) values
  (pg_temp.fixture_id(60), pg_temp.fixture_id(40), 'knockout', 'F', 'Published final', 1, 1, pg_temp.fixture_id(51),
    pg_temp.fixture_id(52), pg_temp.fixture_id(51), pg_temp.fixture_id(52), 'completed', 'played', '2027-02-07 10:00+02', 'Existing Court 1'),
  (pg_temp.fixture_id(61), pg_temp.fixture_id(41), 'knockout', 'F', 'Foreign final', 1, 1, null, null, null, null, 'pending', null, null, null);
insert into public.draw_match_sets (match_id, set_number, entry_one_games, entry_two_games) values
  (pg_temp.fixture_id(60), 1, 6, 4), (pg_temp.fixture_id(60), 2, 6, 2);
insert into public.tournament_access (event_id, user_id, capabilities) values (10201, pg_temp.actor_id(3), array['results']);

create function pg_temp.assert_error(statement text, expected_state text, expected_text text default null)
returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlstate = expected_state and (expected_text is null or sqlerrm ilike '%' || expected_text || '%') then return; end if;
    raise;
  end;
  raise exception 'Expected % % when executing %', expected_state, expected_text, statement;
end $$;

-- Capture exact synthetic rows before any installation. A SELECT under anon separately verifies its RLS view.
create function pg_temp.rehearsal_rows() returns jsonb language plpgsql stable as $$
declare relation_name text; rows jsonb; result jsonb := '{}';
begin
  foreach relation_name in array array['auth.users','auth.sessions','public.organisations','public.organisation_members',
    'public.calendar','public.tournament_access','public.tournament_divisions','public.players','public.event_registrations',
    'public.temporary_licenses','public.draws','public.draw_groups','public.draw_entries','public.draw_matches','public.draw_match_sets',
    'public.draw_standings','public.tournament_confirmations','public.tournament_schedules','public.tournament_audit'] loop
    execute format('select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)), ''[]'') from %s t', relation_name) into rows;
    result := result || jsonb_build_object(relation_name, rows);
  end loop;
  return result;
end $$;

create function pg_temp.historical_draw() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'draw', (select to_jsonb(d) from public.draws d where id = pg_temp.fixture_id(40)),
    'entries', (select jsonb_agg(to_jsonb(e) order by id) from public.draw_entries e where draw_id = pg_temp.fixture_id(40)),
    'matches', (select jsonb_agg(to_jsonb(m) order by id) from public.draw_matches m where draw_id = pg_temp.fixture_id(40)),
    'sets', (select jsonb_agg(to_jsonb(s) order by set_number) from public.draw_match_sets s where match_id = pg_temp.fixture_id(60)))
$$;
create temporary table rehearsal_setup_before as select pg_temp.rehearsal_rows() as data;
create temporary table rehearsal_reviews (label text primary key, payload jsonb);
grant select, insert, update on rehearsal_reviews to anon, authenticated;
set local role anon;
insert into rehearsal_reviews values ('historic', pg_temp.historical_draw());
do $$ begin
  assert (select payload#>>'{draw,status}' from rehearsal_reviews where label = 'historic') = 'published';
  assert (select jsonb_array_length(payload->'sets') from rehearsal_reviews where label = 'historic') = 2;
end $$;
reset role;

savepoint publish_without_preparation;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/05-draw-publication.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to publish_without_preparation;
select pg_temp.expect_state(:'expected_failure', '55000', 'Draw publication without preparation');

savepoint prepare_unattested;
set local fourm.rehearsal_target = '';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/04-draw-preparation.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to prepare_unattested;
select pg_temp.expect_state(:'expected_failure', '55000', 'Draw preparation staging attestation');

savepoint prepare_overlap_fixture;
create function public.tm_host_draw_preparation(uuid,bigint,text,jsonb) returns jsonb language sql
as $$ select '{"existing":true}'::jsonb $$;
savepoint prepare_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/04-draw-preparation.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to prepare_overlap;
select pg_temp.expect_state(:'expected_failure', '55000', 'Existing host draw gateway overlap');
do $$ begin
  assert public.tm_host_draw_preparation(null, 10201, 'snapshot', '{}') = '{"existing":true}'::jsonb;
  assert (select data from rehearsal_setup_before) = pg_temp.rehearsal_rows();
end $$;
rollback to prepare_overlap_fixture;

\ir ../../scripts/tournament-rehearsal/04-draw-preparation.sql
do $$ begin
  assert (select data from rehearsal_setup_before) = pg_temp.rehearsal_rows(), '04 changed existing rows';
  assert to_regprocedure('public.tm_publish_draw(bigint,uuid,timestamptz)') is null;
end $$;

create function pg_temp.host_action(action text, payload jsonb default '{}', event bigint default 10201, organisation integer default 10)
returns jsonb language sql as $$ select public.tm_host_draw_preparation(pg_temp.fixture_id(organisation), event, action, payload) $$;
create function pg_temp.confirm(division integer, kind text, revision integer, details jsonb default '{}')
returns jsonb language sql as $$ select pg_temp.host_action('confirm', jsonb_build_object('p_division',pg_temp.fixture_id(division),
  'p_kind',kind,'p_expected',revision,'p_payload',details)) $$;
create function pg_temp.save_draw(division integer, revision integer, draw jsonb, review_token text default null)
returns jsonb language sql as $$ select pg_temp.host_action('save_draw', jsonb_build_object('p_division',pg_temp.fixture_id(division),
  'p_expected',revision,'p_draw',draw,'p_draw_token',review_token)) $$;
create function pg_temp.publish_draw(review jsonb)
returns jsonb language sql as $$ select pg_temp.host_action('publish_draw', jsonb_build_object('p_draw',review->>'id',
  'p_expected',review->>'updated_at','p_draw_token',review->>'_review_token')) $$;
create function pg_temp.review_open_draw() returns jsonb language sql as $$
  select draw from jsonb_array_elements(pg_temp.host_action('snapshot')->'draws') draw
  where draw->>'division_id' = pg_temp.fixture_id(20)::text and draw->>'draw_kind' = 'main'
$$;
create function pg_temp.match_fixture(id integer, round_no integer, bracket_slot integer, team_one integer, team_two integer,
  winner_destination integer default null, winner_slot integer default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('id',pg_temp.fixture_id(id),'stage','knockout','round_code','r'||round_no,'round_label','Round '||round_no,
    'round_number',round_no,'bracket_position',bracket_slot,'entry_one_id',pg_temp.fixture_id(team_one),
    'entry_two_id',pg_temp.fixture_id(team_two),'winner_to_match_id',pg_temp.fixture_id(winner_destination),'winner_to_slot',winner_slot)
$$;
insert into rehearsal_reviews values ('generated', jsonb_build_object('format','knockout','groups','[]'::jsonb,
  'entries',(select jsonb_agg(jsonb_build_object('id',pg_temp.fixture_id(i + 50),'source_registration_id',pg_temp.fixture_id(i)) order by i)
    from generate_series(31, 34) i),
  'matches',jsonb_build_array(pg_temp.match_fixture(101,1,1,81,84,103,1),
    pg_temp.match_fixture(102,1,2,82,83,103,2),pg_temp.match_fixture(103,2,1,null,null))));

set local role anon;
select pg_temp.assert_error($$select pg_temp.host_action('snapshot')$$, '42501');
reset role;

set local role authenticated;
select pg_temp.claims(1, 'organiser@example.test', 1) as fixture_claims \gset
do $$
declare snapshot jsonb := pg_temp.host_action('snapshot');
begin
  assert snapshot->>'organisationId' = pg_temp.fixture_id(10)::text and snapshot#>>'{event,id}' = '10201';
  assert snapshot->'capabilities' = '["host_players_review","seeds","draws"]'::jsonb;
  assert jsonb_array_length(snapshot->'registrations') = 4;
  assert not exists (select from jsonb_array_elements(snapshot->'registrations') r where r ?| array['pay_token','_revision']);
  assert snapshot->'access' = '[]'::jsonb and public.tm_list_events() = '[]'::jsonb;
end $$;
select pg_temp.assert_error($$select public.tm_snapshot(10201)$$, '42501');
select pg_temp.assert_error($$select public.tm_confirm(10201, pg_temp.fixture_id(20), 'players', '{}', 0)$$, '42501');
select pg_temp.assert_error($$select pg_temp.host_action('snapshot', '{}', 10202)$$, '42501');
select pg_temp.assert_error($$select pg_temp.host_action('snapshot', '{}', 10202, 11)$$, '42501');
select pg_temp.assert_error($$select pg_temp.confirm(21, 'players', 0)$$, 'P0001', 'Published preparation is locked');
select pg_temp.assert_error($$select pg_temp.confirm(22, 'players', 0)$$, '42501');
select pg_temp.assert_error($$select pg_temp.confirm(23, 'players', 0)$$, '42501');
select pg_temp.assert_error($$select pg_temp.confirm(24, 'players', 0)$$, '42501');
select pg_temp.assert_error($$select pg_temp.publish_draw(jsonb_build_object('id',pg_temp.fixture_id(41)))$$, '42501');

select pg_temp.claims(1, 'organiser@example.test', 3) as fixture_claims \gset
select pg_temp.assert_error($$select pg_temp.host_action('snapshot')$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', 2) as fixture_claims \gset
select pg_temp.assert_error($$select pg_temp.confirm(20, 'players', 0)$$, '42501');
select pg_temp.claims(1, 'foreign-organiser@example.test', 1) as fixture_claims \gset
select pg_temp.assert_error($$select pg_temp.host_action('snapshot')$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', null) as fixture_claims \gset
select pg_temp.assert_error($$select pg_temp.host_action('snapshot')$$, '42501');
select pg_temp.claims(2, 'foreign-organiser@example.test', 2) as fixture_claims \gset
select pg_temp.assert_error($$select pg_temp.host_action('snapshot')$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', 1) as fixture_claims \gset
reset role;

savepoint revoked_membership;
delete from public.organisation_members where organisation_id = pg_temp.fixture_id(10);
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.confirm(20, 'players', 0)$$, '42501');
reset role;
rollback to revoked_membership;

savepoint foreign_registration;
insert into public.event_registrations (id, event_id, division_id, status) values
  (pg_temp.fixture_id(36), 10202, pg_temp.fixture_id(20), 'registered');
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.confirm(20, 'players', 0)$$, '42501');
reset role;
rollback to foreign_registration;

set local role authenticated;
select pg_temp.confirm(20, 'players', 0);
select pg_temp.assert_error($$select pg_temp.confirm(20, 'format', 0, '{"format":"knockout"}')$$, '40001');
select pg_temp.confirm(20, 'format_and_seeds', 1, jsonb_build_object('configuration','{"format":"knockout","sets_to_win":2}'::jsonb,
  'seeds',jsonb_build_array(pg_temp.fixture_id(31),pg_temp.fixture_id(32))));
select pg_temp.assert_error($$select pg_temp.save_draw(20, 2, payload) from rehearsal_reviews where label = 'generated'$$, '40001');
select pg_temp.assert_error($$select pg_temp.save_draw(20, 3,
  jsonb_set(payload, '{matches,0,winner_to_match_id}', to_jsonb(pg_temp.fixture_id(61))))
  from rehearsal_reviews where label = 'generated'$$, 'P0001', 'Feeder belongs to another draw');
do $$ begin assert pg_temp.review_open_draw() is null, 'Rejected bracket left a partial draft'; end $$;
select pg_temp.save_draw(20, 3, payload) from rehearsal_reviews where label = 'generated';
insert into rehearsal_reviews values ('draft', pg_temp.review_open_draw());
do $$
declare snapshot jsonb := pg_temp.host_action('snapshot');
begin
  assert snapshot#>>'{confirmations,0,revision}' = '3';
  assert snapshot#>>'{confirmations,0,players_valid}' = 'true' and snapshot#>>'{confirmations,0,seeds_valid}' = 'true';
  assert (select payload->>'status' from rehearsal_reviews where label = 'draft') = 'draft';
  assert (select length(payload->>'_review_token') from rehearsal_reviews where label = 'draft') >= 32;
end $$;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, '55000');
reset role;

set local role anon;
do $$ begin
  assert (select payload from rehearsal_reviews where label = 'historic') = pg_temp.historical_draw();
  assert not exists (select from public.draws where division_id = pg_temp.fixture_id(20));
  assert not exists (select from public.draw_matches where id = pg_temp.fixture_id(101));
end $$;
reset role;

-- The publish slice receives a successfully saved and still private draft.
update rehearsal_setup_before set data = pg_temp.rehearsal_rows();

savepoint publish_unattested;
set local fourm.rehearsal_target = '';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/05-draw-publication.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to publish_unattested;
select pg_temp.expect_state(:'expected_failure', '55000', 'Draw publication staging attestation');

savepoint publish_overlap_fixture;
create function public.tm_publish_draw(bigint,uuid,timestamptz) returns void language plpgsql as $$ begin null; end $$;
savepoint publish_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/05-draw-publication.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to publish_overlap;
select pg_temp.expect_state(:'expected_failure', '55000', 'Existing draw publication gateway overlap');
do $$ begin
  assert to_regprocedure('public.tm_publish_draw(bigint,uuid,timestamptz)') is not null;
  assert to_regprocedure('private.tm_review_publish_draw(bigint,uuid,timestamptz,uuid)') is null;
  assert (select data from rehearsal_setup_before) = pg_temp.rehearsal_rows();
end $$;
rollback to publish_overlap_fixture;

\ir ../../scripts/tournament-rehearsal/05-draw-publication.sql
do $$ begin
  assert (select data from rehearsal_setup_before) = pg_temp.rehearsal_rows(), '05 changed existing rows';
  assert not has_function_privilege('authenticated', 'private.tm_review_publish_draw(bigint,uuid,timestamptz,uuid)', 'execute');
  assert not has_function_privilege('authenticated', 'private.tm_prepare_event(bigint,uuid,boolean)', 'execute');
end $$;

\set readiness_query `cat scripts/check-tournament-rehearsal.sql`
create temporary view rehearsal_phase as :readiness_query
do $$ begin
  assert (select r.phase_ready and r.found = 16 and r.required = 16 from rehearsal_phase r where r.phase = 'Preparation and draws'),
    (select issues::text from rehearsal_phase where phase = 'Preparation and draws');
end $$;

set local role authenticated;
select pg_temp.claims(3, 'scorer@example.test', 4) as fixture_claims \gset
select pg_temp.assert_error($$select public.tm_publish_draw(10201, (payload->>'id')::uuid,
  (payload->>'updated_at')::timestamptz) from rehearsal_reviews where label = 'draft'$$, '42501');
select pg_temp.claims(1, 'organiser@example.test', 1) as fixture_claims \gset
select pg_temp.assert_error($$select public.tm_publish_draw(10201, (payload->>'id')::uuid,
  (payload->>'updated_at')::timestamptz) from rehearsal_reviews where label = 'draft'$$, '42501');
select pg_temp.assert_error($$select pg_temp.publish_draw(payload - 'updated_at') from rehearsal_reviews where label = 'draft'$$, '40001');
select pg_temp.assert_error($$select pg_temp.save_draw(20, 3, payload) from rehearsal_reviews where label = 'generated'$$, '40001');
reset role;

-- The review token protects children changed while the organiser reviewed the draw.
savepoint stale_match;
update public.draw_matches set round_label = 'Changed after review' where id = pg_temp.fixture_id(101);
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, '40001');
reset role;
rollback to stale_match;

savepoint stale_confirmation;
update public.tournament_confirmations set revision = revision + 1 where division_id = pg_temp.fixture_id(20);
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, '40001');
reset role;
rollback to stale_confirmation;

savepoint private_event;
update public.calendar set is_visible = false where id = 10201;
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, 'P0001', 'public');
reset role;
rollback to private_event;

savepoint draft_event;
update public.calendar set event_status = 'draft' where id = 10201;
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, 'P0001', 'public');
reset role;
rollback to draft_event;

savepoint cancelled_event;
update public.calendar set event_status = 'cancelled', cancelled_at = now() where id = 10201;
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, '42501');
reset role;
rollback to cancelled_event;

savepoint private_registration;
update public.calendar set registration_access = 'private' where id = 10201;
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, 'P0001', 'public');
reset role;
rollback to private_registration;

savepoint unapproved_event;
update public.calendar set sanction_status = 'pending' where id = 10201;
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, 'P0001', 'sanction');
reset role;
rollback to unapproved_event;

savepoint inactive_division;
update public.tournament_divisions set is_active = false where id = pg_temp.fixture_id(20);
set local role authenticated;
select pg_temp.assert_error($$select pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft'$$, '42501');
reset role;
rollback to inactive_division;

do $$ begin
  assert (select data from rehearsal_setup_before) = pg_temp.rehearsal_rows(), 'Rejected publication changed existing rows';
end $$;
set local role anon;
do $$ begin
  assert (select payload from rehearsal_reviews where label = 'historic') = pg_temp.historical_draw();
  assert not exists (select from public.draws where division_id = pg_temp.fixture_id(20));
end $$;
reset role;

set local role authenticated;
insert into rehearsal_reviews select 'publication', pg_temp.publish_draw(payload) from rehearsal_reviews where label = 'draft';
do $$ begin
  assert pg_temp.review_open_draw()->>'status' = 'published';
  assert (select payload->>'drawId' from rehearsal_reviews where label = 'publication')
    = (select payload->>'id' from rehearsal_reviews where label = 'draft');
end $$;
reset role;

set local role anon;
do $$
declare draw_id_fixture uuid := (select (payload->>'id')::uuid from rehearsal_reviews where label = 'draft');
begin
  assert (select payload from rehearsal_reviews where label = 'historic') = pg_temp.historical_draw(), 'Existing public draw changed';
  assert (select status = 'published' and published_at is not null from public.draws where id = draw_id_fixture);
  assert (select count(*) from public.draw_entries where draw_id = draw_id_fixture) = 4;
  assert (select count(*) from public.draw_matches where draw_id = draw_id_fixture) = 3;
  assert (select round_label = 'Round 1' and winner_to_match_id = pg_temp.fixture_id(103) and winner_to_slot = 1
    from public.draw_matches where id = pg_temp.fixture_id(101));
  assert (select seed_number = 1 and player_one_id = 31 from public.draw_entries where id = pg_temp.fixture_id(81));
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.tournament_audit where event_id = 10201 and action = 'draw.published'
    and actor = pg_temp.actor_id(1)) = 1;
end $$;
\ir rehearsal-publication-courts.sql
rollback;
\echo 'Staging draw preparation and publication fixture passed'
