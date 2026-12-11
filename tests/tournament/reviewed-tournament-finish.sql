\set ON_ERROR_STOP on
set client_min_messages = warning;
begin;
\if :{?fixed_pair_release_compatibility}
set local test_fixture.allow_tcp = 'yes';
set local timezone = 'Africa/Johannesburg';
\endif
do $$ begin
  if current_database()<>'fourm_prod_finish_fixture' or (inet_server_addr() is not null and current_setting('test_fixture.allow_tcp',true) is distinct from 'yes')
    or to_regclass('public.calendar') is not null then
    raise exception 'Use only a fresh Unix-socket local fourm_prod_finish_fixture database';
  end if;
end $$;
\ir schema.sql
\ir ../../supabase/migrations/20260916110000_tournament_schedule.sql
\ir ../../supabase/migrations/20260916120000_tournament_operations.sql
\ir ../../supabase/migrations/20261019101901_native_match_result_scoring.sql
\ir ../../supabase/migrations/20261019104418_native_partial_set_validation.sql
grant execute on function public.tm_record_result(bigint,uuid,timestamptz,jsonb) to service_role;

alter table public.calendar rename column organization_id to organisation_id;
alter table public.calendar add column club_id uuid, add column organiser_email text, add column event_co_admins text[] default '{}',
  add column is_visible boolean not null default true, add column event_status text not null default 'active',
  add column cancelled_at timestamptz, add column registration_access text default 'public', add column sanction_status text default 'approved',
  add column is_weekly boolean default false, add column is_league boolean default false, add column is_quick_event boolean default false,
  add column sapa_status text, add column rankedin_id text, add column rankedin_url text;
alter table public.tournament_divisions add column cancelled_at timestamptz, add column format text;
alter table public.temporary_licenses add column revoked_at timestamptz;
create schema private;
grant usage on schema private to authenticated, service_role;
alter table auth.users add column raw_user_meta_data jsonb default '{}',
  add column deleted_at timestamptz, add column banned_until timestamptz, add column is_anonymous boolean not null default false;
create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users(id), not_after timestamptz);
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select nullif(current_setting('request.jwt.claims',true),'')::jsonb
$$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt()->>'sub','')::uuid
$$;
create or replace function auth.email() returns text language sql stable as $$ select auth.jwt()->>'email' $$;
create table public.admin_sidebar_permissions(email text not null, role text, allowed_tabs text[], module_permissions jsonb);
create table public.organisations(id uuid primary key, status text not null default 'approved', created_by bigint);
create table public.organisation_members(organisation_id uuid not null references public.organisations(id), user_email text not null, role text not null,
  primary key(organisation_id,user_email));
create table public.club_members(club_id uuid not null, user_email text not null, role text);
create table public.club_organisations(club_id uuid not null, organisation_id uuid not null);

-- Licensing is outside this fixture. Keep signatures for the production staff snapshot.
create function public.has_full_license(bigint,integer) returns boolean language sql stable as $$ select false $$;
create function public.player_license_eligibility(bigint,bigint) returns jsonb language sql stable as $$ select '{}'::jsonb $$;
-- Production predecessors derived from the existing tracked migration steps.
-- Load the actor enrichment migration after the legacy Tournament Manager.
\ir ../../supabase/migrations/20260916140000_tournament_activity_actors.sql

-- Apply only the snapshot substitutions from 20261015093222_annual_player_licenses.sql.
do $licence_snapshot$
declare definition text;
begin
  definition := pg_get_functiondef('public.tm_snapshot(bigint)'::regprocedure);
  definition:=replace(definition,'''license_type'',p.license_type','''license_type'',case when public.has_full_license(p.id,(select extract(year from start_date)::integer from public.calendar where id=p_event)) then ''full'' else ''none'' end');
  definition:=replace(definition,'''points'',to_jsonb(p)', '''event_license'',public.player_license_eligibility(p.id,p_event),''points'',to_jsonb(p)');
  definition:=replace(definition,'WHERE t.player_id=p.id','WHERE t.player_id=p.id and t.revoked_at is null');
  execute definition;
end;
$licence_snapshot$;

-- Active account/session helper from 20261110102648_permission_boundaries_for_legacy_admin_and_worker_access.sql.
create or replace function private.permission_actor_active()
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=auth.uid() and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<now())
      and not coalesce(u.is_anonymous,false)
      and lower(u.email)=lower(auth.jwt()->>'email')
      and s.id::text=auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after>now())
  )
$$;

-- Legacy TM capabilities depend on the platform administrator role. This
-- fixture models that role from synthetic permission rows using the same JWT.
create or replace function public.is_super_admin() returns boolean language sql stable as $$
  select coalesce(auth.jwt()->>'role','')='service_role' or exists (
    select from public.admin_sidebar_permissions p where lower(p.email)=lower(auth.jwt()->>'email') and p.role='super_admin'
  )
$$;

-- The scorer grant resolves platform owners by email and needs this overload.
create function public.is_super_admin(user_email text) returns boolean
language sql stable as $$
    select exists (select from public.admin_sidebar_permissions p
        where lower(p.email)=lower(user_email) and p.role='super_admin')
$$;

revoke all on function public.tm_snapshot(bigint),public.tm_capabilities(bigint) from public,anon;
grant execute on function public.tm_snapshot(bigint),public.tm_capabilities(bigint) to authenticated,service_role;
revoke all on function private.permission_actor_active() from public,anon;
grant execute on function private.permission_actor_active() to authenticated,service_role;

create schema test_fixture;
grant usage on schema test_fixture to authenticated;
create function test_fixture.actor(actor integer) returns uuid language sql immutable as $$
  select ('81000000-0000-4000-8000-'||lpad(actor::text,12,'0'))::uuid
$$;
create function test_fixture.session(session integer) returns uuid language sql immutable as $$
  select ('82000000-0000-4000-8000-'||lpad(session::text,12,'0'))::uuid
$$;
create function test_fixture.draw_object(object integer) returns uuid language sql immutable as $$
  select ('83000000-0000-4000-8000-'||lpad(object::text,12,'0'))::uuid
$$;
create function test_fixture.claims(actor integer,session integer) returns text language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub',test_fixture.actor(actor),
    'role','authenticated','email','operator-'||actor||'@example.invalid','session_id',test_fixture.session(session))::text,false)
$$;
create function test_fixture.expect_state(sql text, expected text) returns void language plpgsql as $$
begin
  begin execute sql;
  exception when others then
    if sqlstate is distinct from expected then raise; end if;
    return;
  end;
  raise exception 'Expected % from %',expected,sql;
end $$;
insert into auth.users(id,email,raw_user_meta_data)
select test_fixture.actor(id),'operator-'||id||'@example.invalid',jsonb_build_object('full_name','Operator '||id)
from generate_series(1,7) id;
-- 1 host owner, 2 foreign owner, 3 host staff, 4 delegated scorer,
-- 5 delegated corrections, 6 platform administrator, 7 unauthorised user.
insert into auth.sessions(id,user_id,not_after)
select test_fixture.session(id),test_fixture.actor(id),null from generate_series(1,7) id;
insert into auth.sessions values (test_fixture.session(8),test_fixture.actor(1),null),
  (test_fixture.session(9),test_fixture.actor(1),now()-interval '1 minute');
insert into public.organisations(id) values(test_fixture.draw_object(101)),(test_fixture.draw_object(102));
insert into public.organisation_members values
  (test_fixture.draw_object(101),'operator-1@example.invalid','owner'),
  (test_fixture.draw_object(102),'operator-2@example.invalid','owner'),
  (test_fixture.draw_object(101),'operator-3@example.invalid','staff');
insert into public.admin_sidebar_permissions values ('operator-6@example.invalid','super_admin',null,null);
insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
values (940031,'Local Production Finish Fixture',(now() at time zone 'Africa/Johannesburg')::date,
  (now() at time zone 'Africa/Johannesburg')::date,'Fixture Courts','local-production-finish-fixture',true,test_fixture.draw_object(101));
insert into public.tournament_access(event_id,user_id,capabilities) values
  (940031,test_fixture.actor(4),array['results']),
  (940031,test_fixture.actor(5),array['corrections']);
insert into public.tournament_divisions(id,event_id,name,format) values
  (test_fixture.draw_object(201),940031,'Fixture Open','doubles');
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
values(test_fixture.draw_object(301),940031,test_fixture.draw_object(201),'main','knockout','published','{"sets_to_win":2}');
insert into public.draw_entries(id,draw_id,team_name,player_one_name,player_two_name,snapshot) values
  (test_fixture.draw_object(401),test_fixture.draw_object(301),'Fixture Pair A','Player A1','Player A2','{"sentinel":"private"}'),
  (test_fixture.draw_object(402),test_fixture.draw_object(301),'Fixture Pair B','Player B1','Player B2','{"sentinel":"private"}');
insert into public.draw_matches(id,draw_id,round_code,round_label,round_number,bracket_position,stage,status,entry_one_id,entry_two_id)
values (test_fixture.draw_object(501),test_fixture.draw_object(301),'final','Final',1,1,'knockout','pending',
  test_fixture.draw_object(401),test_fixture.draw_object(402));
select test_fixture.claims(4,4) as claims \gset
set role authenticated;
select public.tm_record_result(940031,test_fixture.draw_object(501),
  (select updated_at from public.draw_matches where id=test_fixture.draw_object(501)),
  jsonb_build_object('kind','played','winner',test_fixture.draw_object(401),'sets',jsonb_build_array(jsonb_build_array(6,3),jsonb_build_array(6,4))));
select test_fixture.claims(5,5) as claims \gset
select public.tm_finalise(940031,test_fixture.draw_object(201));
reset role;

\if :{?fixed_pair_release_compatibility}
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
\endif
\if :{?composed_tournament_release}
\ir composed-tournament-prerequisites.sql
\ir composed-checkout-prerequisites.sql
\endif
create table test_fixture.baseline(actor integer primary key,snapshot jsonb not null);
grant select,insert on test_fixture.baseline to authenticated;
set role authenticated;
select test_fixture.claims(4,4) as claims \gset
insert into test_fixture.baseline values (4,public.tm_snapshot(940031));
select test_fixture.claims(5,5) as claims \gset
insert into test_fixture.baseline values (5,public.tm_snapshot(940031));
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select public.tm_snapshot(940031)','42501');
reset role;

do $$ begin
  assert (select md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='04ace81c76843843ee7a94422214dd42'
    from pg_proc where oid='public.tm_snapshot(bigint)'::regprocedure);
  assert (select snapshot#>>'{audit,0,actor_name}'='Operator 5' from test_fixture.baseline where actor=5);
  assert (select snapshot#>>'{finalisations,0,valid}'='true' from test_fixture.baseline where actor=5);
  assert (select snapshot#>'{entries,0,snapshot}' is null from test_fixture.baseline where actor=4);
end $$;

alter table auth.users add column email_confirmed_at timestamptz default now();
alter table public.players add column approved boolean not null default true;
\if :{?fixed_pair_release_compatibility}
\i :fixed_pair_predecessors
\else
create table public.ranking_points_table(id bigint primary key, round_label text, display_order integer);
create table public.player_ranking_points(
    id bigint primary key, event_id bigint not null, division_id uuid not null, player_id bigint not null,
    points_table_id bigint, points numeric not null, round_code text, reversal_of bigint
);
\endif
\ir ../../mobile/supabase/migrations/20261116090531_published_event_points_sheet.sql
update public.calendar set sapa_status = 'Gold' where id = 940031;
insert into public.calendar(id,event_name,start_date,end_date,venue,is_manual,organisation_id,sapa_status)
select 940032,'Fictional historical tournament',start_date-1,end_date-1,venue,true,organisation_id,'Gold'
from public.calendar where id=940031;
insert into public.tournament_divisions(id,event_id,name,format,is_active,cancelled_at)
values (test_fixture.draw_object(202),940032,'Historical Open','doubles',false,now());
insert into public.draws(id,event_id,division_id,draw_kind,format,status,completed_at)
values (test_fixture.draw_object(302),940032,test_fixture.draw_object(202),'main','knockout','completed',now()-interval '1 day');
\if :{?fixed_pair_release_compatibility}
\ir fixed-pair-privacy-history.sql
\endif
insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by)
select test_fixture.draw_object(202),940032,public.tm_result_fingerprint(test_fixture.draw_object(202)),test_fixture.actor(5);
insert into public.players(id,name) values (1122,'Fictional points recipient');
\if :{?fixed_pair_release_compatibility}
insert into public.player_ranking_points(event_id,division_id,player_id,points_table_id,points,round_code,event_date)
  select d.event_id,d.id,1122,p.id,case when d.event_id=940031 then 250 else 100 end,'winner',c.start_date
  from public.tournament_divisions d join public.calendar c on c.id=d.event_id
  cross join public.ranking_points_table p join public.ranking_tiers t on t.id=p.tier_id
  where t.code='gold' and p.round_code='winner' and p.category=1 and d.event_id in (940031,940032);
\else
insert into public.ranking_points_table values (10,'Winner',1);
insert into public.player_ranking_points values
    (1,940031,test_fixture.draw_object(201),1122,10,250,'winner',null),
    (2,940032,test_fixture.draw_object(202),1122,10,100,'winner',null);
\endif

create temp table baseline_points as select public.get_event_points_sheet(940032) as sheet;
create temp table baseline_points_api as
select p.oid,p.proowner,p.proacl from pg_proc p where p.oid='public.get_event_points_sheet(bigint)'::regprocedure;
do $$ begin
  assert (select sheet is not null from baseline_points);
  assert public.get_event_points_sheet(940031) is null;
end $$;

\if :{?tournament_live_release_order}
select set_config('request.jwt.claims','{}',true) as claims \gset
\i :checkout_integrity
update private.security_release_state set integrity_enabled=true;
\ir ../../supabase/migrations/20261117101743_paid_registration_checkout_holds.sql
\ir ../../supabase/migrations/20261130053942_verified_checkout_partner_entries.sql
\ir ../../supabase/migrations/20261130130840_pay_for_registered_partner.sql

create function pg_temp.live_order_existing_records() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'calendar',(select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c),
    'divisions',(select jsonb_agg(to_jsonb(d) order by d.id) from public.tournament_divisions d),
    'licences',(select jsonb_agg(to_jsonb(l) order by l.id) from public.annual_licenses l),
    'registrations',(select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r),
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p),
    'draws',(select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.draw_entries e),
    'schedules',(select jsonb_agg(to_jsonb(s) order by s.event_id) from public.tournament_schedules s),
    'finalisations',(select jsonb_agg(to_jsonb(f) order by f.division_id) from public.tournament_finalisations f),
    'matches',(select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m),
    'sets',(select jsonb_agg(to_jsonb(s) order by s.match_id,s.set_number) from public.draw_match_sets s),
    'awards',(select jsonb_agg(to_jsonb(p) order by p.id) from public.player_ranking_points p)
  )
$$;
create temp table live_order_before as select pg_temp.live_order_existing_records() as evidence;
\i :tournament_live_release_order

do $$ begin
  assert (select evidence=pg_temp.live_order_existing_records() from live_order_before),
    'Installing the fixed-pair wave changed existing tournament or finance records';
  assert (select sheet=public.get_event_points_sheet(940032) from baseline_points);
  assert exists(select from baseline_points_api b join pg_proc p using (oid)
    where p.proowner=b.proowner and p.proacl is not distinct from b.proacl);
  assert to_regclass('private.americano_saved_rosters') is null,
    'The Americano roster backfill is a separately reviewed release';
  assert to_regprocedure('private.registration_alignment_payment_metadata(jsonb)') is null,
    'Paid entrant name alignment ships with its finance readers';
  assert to_regprocedure('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)') is not null;
  assert to_regprocedure('public.tm_host_schedule(uuid,bigint,text,jsonb)') is not null;
  assert to_regprocedure('public.tm_host_scoring_access(uuid,bigint,text,jsonb)') is not null;
  assert to_regprocedure('public.tm_finish_reviewed_tournament(bigint,uuid,text)') is not null;
  assert to_regprocedure('public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)') is not null;
  assert to_regprocedure('public.tm_review_unstarted_draw_reopening(bigint,uuid,uuid)') is not null;
end $$;
\echo Pending Live tournament migrations installed in order and preserved existing tournament and finance records.
\else
\if :{?fixed_pair_release_compatibility}
\if :privacy_first
\ir ../../supabase/migrations/20261208152547_native_americano_roster_privacy.sql
\endif
\endif
\ir ../../supabase/migrations/20261208074137_organiser_scoring_access.sql
\ir ../../supabase/migrations/20261208112435_reviewed_tournament_finish.sql
\if :{?composed_tournament_release}
\ir ../../supabase/migrations/20261208115254_scoped_organiser_fixed_pair_draw_preparation.sql
\endif

do $$ begin
  assert (select sheet = public.get_event_points_sheet(940032) from baseline_points);
  assert exists(select from baseline_points_api b join pg_proc p using (oid)
    where p.proowner=b.proowner and p.proacl is not distinct from b.proacl);
  assert not has_table_privilege('anon','private.tournament_finishes','SELECT');
  assert not has_table_privilege('authenticated','private.tournament_finishes','INSERT');
  assert not has_table_privilege('service_role','private.tournament_finishes','UPDATE');
  assert not has_function_privilege('anon','public.tm_review_tournament_finish(bigint,uuid)','EXECUTE');
  assert not has_function_privilege('service_role','public.tm_finish_reviewed_tournament(bigint,uuid,text)','EXECUTE');
  assert has_function_privilege('authenticated','public.tm_finish_reviewed_tournament(bigint,uuid,text)','EXECUTE');
end $$;

set role authenticated;
select test_fixture.claims(4,4) as claims \gset
do $$ begin
  assert (select snapshot=public.tm_snapshot(940031) from test_fixture.baseline where actor=4);
end $$;
select test_fixture.expect_state('select public.tm_review_tournament_finish(940031,null)','42501');

select test_fixture.claims(5,5) as claims \gset
do $$ begin
  assert (select snapshot=public.tm_snapshot(940031)-'tournamentFinish' from test_fixture.baseline where actor=5);
  assert public.tm_snapshot(940031)->'tournamentFinish'='{"finishedAt":null}'::jsonb;
end $$;

select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state(
  'select public.tm_review_tournament_finish(940031,test_fixture.draw_object(102))','42501');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state(
  'select public.tm_review_tournament_finish(940031,test_fixture.draw_object(101))','42501');
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select public.tm_review_tournament_finish(940031,null)','42501');
select test_fixture.expect_state('select public.tm_snapshot(940031)','42501');

-- This fixture only installs scorer assignment and tournament finish. New
-- grants must stay off until the reviewed score writers and read scope ship.
do $$ begin
  assert public.tm_host_scoring_access(test_fixture.draw_object(101),940031,'list')->'scorers'='[]'::jsonb;
end $$;
select test_fixture.expect_state(
  $query$select public.tm_host_scoring_access(test_fixture.draw_object(101),940031,'review_grant',
    '{"email":"operator-7@example.invalid"}')$query$,'55000');
select test_fixture.expect_state(
  $query$select public.tm_host_scoring_access(test_fixture.draw_object(101),940031,'grant',
    jsonb_build_object('email','operator-7@example.invalid','reviewToken',repeat('a',64)))$query$,'55000');
select test_fixture.claims(7,7) as claims \gset
do $$ begin assert public.tm_capabilities(940031)='{}'::text[]; end $$;
select test_fixture.expect_state('select public.tm_review_tournament_finish(940031,null)','42501');
reset role;

-- Force review of a current division, leaving the historical fixture untouched.
update public.draws set status='in_progress',completed_at=null where id=test_fixture.draw_object(301);
delete from public.tournament_finalisations where division_id=test_fixture.draw_object(201);
-- A withdrawn side draw must not block the active main or become completed.
insert into public.draws(id,event_id,division_id,draw_kind,format,status)
values(test_fixture.draw_object(303),940031,test_fixture.draw_object(201),'silver','knockout','archived');
insert into public.draw_matches(id,draw_id,round_code,round_label,round_number,bracket_position,stage,status)
values(test_fixture.draw_object(502),test_fixture.draw_object(303),'F','Final',1,1,'knockout','pending');
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
    assert public.tm_review_tournament_finish(940031,test_fixture.draw_object(101))->>'state'='needs-finalisation';
    assert public.get_event_points_sheet(940031) is null;
end $$;
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940031,test_fixture.draw_object(201))->>'fingerprint' as division_review \gset
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940031,test_fixture.draw_object(201),:'division_review')->>'divisionId' as finalised \gset
select public.tm_review_tournament_finish(940031,test_fixture.draw_object(101))->>'reviewToken' as original_review \gset
reset role;

-- Score evidence can change between receipt review and commit.
update public.draw_match_sets set entry_one_games=7
where match_id=test_fixture.draw_object(501) and set_number=1;
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state(format(
  'select public.tm_finish_reviewed_tournament(940031,test_fixture.draw_object(101),%L)',:'original_review'),'40001');
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940031,test_fixture.draw_object(201))->>'fingerprint' as division_review \gset
select public.tm_host_division_finalisation(test_fixture.draw_object(101),940031,test_fixture.draw_object(201),:'division_review')->>'divisionId' as finalised \gset

select public.tm_review_tournament_finish(940031,test_fixture.draw_object(101))->>'reviewToken' as finish_review \gset
select test_fixture.claims(1,8) as claims \gset
select test_fixture.expect_state(format(
  'select public.tm_finish_reviewed_tournament(940031,test_fixture.draw_object(101),%L)',:'finish_review'),'40001');
select test_fixture.claims(1,1) as claims \gset
select public.tm_finish_reviewed_tournament(940031,test_fixture.draw_object(101),:'finish_review')->>'finishedAt' as first_finish \gset
select public.tm_finish_reviewed_tournament(940031,test_fixture.draw_object(101),:'finish_review')->>'finishedAt' as second_finish \gset
select (:'first_finish'=:'second_finish') as retried_same \gset
\if :retried_same
\else
select 1/0;
\endif

select test_fixture.claims(5,5) as claims \gset
do $$ begin
  assert public.tm_snapshot(940031)#>>'{tournamentFinish,finishedAt}' is not null;
end $$;
set role anon;
do $$ begin
  assert public.get_event_points_sheet(940031)#>>'{divisions,0,rows,0,players,0}'='Fictional points recipient';
  assert public.get_event_points_sheet(940031)#>>'{divisions,0,rows,0,points}'='250';
end $$;
reset role;

do $$ begin
  assert (select count(*)=1 from private.tournament_finishes);
  assert (select status='archived' and completed_at is null from public.draws where id=test_fixture.draw_object(303));
  assert (select status='pending' from public.draw_matches where id=test_fixture.draw_object(502));
  assert (select count(*)=1 from public.tournament_audit where event_id=940031 and action='tournament.finished');
  assert (select count(*)=2 from public.player_ranking_points);
  assert (select sheet = public.get_event_points_sheet(940032) from baseline_points);
  assert (select event_status='active' from public.calendar where id=940031);
end $$;
set role authenticated;
select test_fixture.claims(4,4) as claims \gset
select public.tm_snapshot(940031)::text as existing_scorer_snapshot \gset
reset role;
\ir ../../supabase/migrations/20261208121701_activate_reviewed_organiser_scoring.sql
\if :{?composed_tournament_release}
\ir ../../supabase/migrations/20261208123022_scoped_organiser_fixed_pair_court_scheduling.sql
\ir ../../supabase/migrations/20261208123634_reviewed_native_ranking_awards.sql
\ir ../../supabase/migrations/20261208125112_scoped_organiser_group_advancement.sql
\ir ../../supabase/migrations/20261210095906_keep_published_timetable_current_after_group_qualification.sql
\ir ../../supabase/migrations/20261208125511_scoped_direct_organiser_scoring.sql
\ir ../../supabase/migrations/20261208132946_reviewed_saved_opening_pairings.sql
\ir ../../supabase/migrations/20261208133702_reviewed_organiser_linked_plates.sql
\ir ../../supabase/migrations/20261208134140_scoped_native_sapa_edition_source.sql
\ir ../../supabase/migrations/20261208134153_scoped_host_frozen_sapa_seeding.sql
\ir ../../supabase/migrations/20261208135745_reviewed_public_sapa_rankings.sql
\ir assigned-event-scoring.sql
\ir assigned-match-schedule.sql
\endif
set role authenticated;
select test_fixture.claims(4,4) as claims \gset
select public.tm_snapshot(940031)::text = :'existing_scorer_snapshot' as scorer_snapshot_unchanged \gset
\if :scorer_snapshot_unchanged
\else
select 1/0;
\endif
reset role;
do $$ begin
  assert not has_function_privilege('authenticated','private.tm_host_scorer_read_denied(bigint)','EXECUTE');
  assert not has_function_privilege('anon','public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','EXECUTE');
  assert not has_function_privilege('service_role','public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)','EXECUTE');
end $$;
\ir reviewed-organiser-scoring.sql

\if :{?direct_organiser_scoring_fixture}
\i :direct_organiser_scoring_fixture
\endif

\if :{?fixed_pair_release_compatibility}
\if :{?composed_tournament_release}
\else
\ir ../../supabase/migrations/20261208123634_reviewed_native_ranking_awards.sql
\endif
\if :privacy_first
\else
\ir ../../supabase/migrations/20261208152547_native_americano_roster_privacy.sql
\endif
\ir fixed-pair-privacy-compatibility.sql
\endif

\if :{?composed_tournament_release}
\if :{?licence_review_only}
\ir division-licence-review.sql
\else
select set_config('request.jwt.claims','{}',true) as claims \gset
\i :checkout_integrity
update private.security_release_state set integrity_enabled=true;
\ir ../../supabase/migrations/20261117101743_paid_registration_checkout_holds.sql
\ir ../../supabase/migrations/20261130053942_verified_checkout_partner_entries.sql
\ir ../../supabase/migrations/20261130130840_pay_for_registered_partner.sql
\ir ../../supabase/migrations/20261209064613_respect_tournament_division_licences.sql
\ir composed-tournament-workflow.sql
\ir ../../supabase/migrations/20261210102450_support_platform_frozen_sapa_seeding.sql
\ir composed-tournament-rankings.sql
\ir reviewed-platform-frozen-sapa-seeding.sql
\ir reviewed-group-tie-resolution.sql
do $$ begin
  assert (select public.tm_result_fingerprint(test_fixture.draw_object(202))=result_fingerprint
    and public.tm_source_fingerprint(940032)=source_fingerprint from historical_americano_baseline);
  assert (select sheet=public.get_event_points_sheet(940032) from baseline_points);
end $$;
\endif
\endif

\endif

rollback;
\echo Production-compatible scorer, finalisation, finish, and public points integration passed.
