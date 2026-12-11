-- Run from the repository root in a fresh local PostgreSQL database.
-- psql -X -d fourm_host_schedule_test -v draw_preparation=/absolute/path/to/pr71.sql \
--   -v schedule_migration=/absolute/path/to/schedule.sql -f tests/tournament/host-schedule.sql
-- This fixture uses fictional users, organisations, dates and entries. Existing public
-- schedule functions come from the tracked Tournament Manager migrations. Additional
-- schema is limited to the auth, event and licence contracts those migrations expect.
\set ON_ERROR_STOP on
\if :{?draw_preparation}
\else
    do $$ begin raise exception 'Supply -v draw_preparation=/absolute/path/to/scoped_organiser_fixed_pair_draw_preparation.sql'; end $$;
\endif
\if :{?schedule_migration}
\else
    do $$ begin raise exception 'Supply -v schedule_migration=/absolute/path/to/scoped_organiser_court_scheduling.sql'; end $$;
\endif
do $$ begin
    if current_database() <> 'fourm_host_schedule_test'
        or inet_server_addr() is not null
        or exists (select from pg_namespace where nspname in ('auth','private','test_fixture'))
        or exists (select from pg_class where relnamespace='public'::regnamespace) then
        raise exception 'Use the empty fourm_host_schedule_test database over its local Unix socket';
    end if;
end $$;
begin;
set local timezone='Africa/Johannesburg';
set local plpgsql.check_asserts=on;

\i tests/tournament/schema.sql
\i supabase/migrations/20260916120000_tournament_operations.sql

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
\i supabase/migrations/20260916140000_tournament_activity_actors.sql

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

-- Match the hosted host eligibility boundary and the deployed TM predecessors.
alter table public.calendar add constraint fixture_event_status check(event_status in ('active','cancelled')),
  add constraint fixture_registration_access check(registration_access in ('public','code')),
  add constraint fixture_sanction_status check(sanction_status in ('pending','approved','rejected'));
alter table public.tournament_divisions add column seeding_ranking_source text not null default 'active';
alter table public.event_registrations add column pay_token uuid,
  add column created_at timestamptz not null default now(),
  alter column full_name set not null;
alter table public.players add column approved boolean default true, add column account_type text not null default 'player';
alter table public.organisation_members add constraint fixture_org_member_role check(role in ('owner','admin','staff'));
create table public.annual_licenses(id uuid primary key default gen_random_uuid(),player_id bigint references public.players(id),
  season_year integer not null,revoked_at timestamptz);
-- Test model of the public annual licence RPCs used by the real draw functions.
create or replace function public.has_full_license(p_player_id bigint,p_year integer) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.annual_licenses where player_id=p_player_id and season_year=p_year and revoked_at is null)
$$;
-- Narrow eligibility endpoint: no license numbers, payment data or history are exposed.
create or replace function public.player_license_eligibility(p_player_id bigint,p_event_id bigint) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('year',extract(year from c.start_date)::integer,
 'full',public.has_full_license(p_player_id,extract(year from c.start_date)::integer),
 'temporary',exists(select 1 from public.temporary_licenses t where t.player_id=p_player_id and t.event_id=c.id and t.revoked_at is null))
 from public.calendar c where c.id=p_event_id
$$;

do $predecessors$
declare definition text;
begin
  -- These are the deployed annual licence migration's changes to old RPCs.
  definition := pg_get_functiondef('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure);
  definition := replace(definition,'lower(p.license_type)=''full''','public.has_full_license(p.id,(select extract(year from start_date)::integer from public.calendar where id=p_event))');
  definition := replace(definition,'t.event_id=p_event','t.event_id=p_event and t.revoked_at is null');
  execute definition;
  definition := pg_get_functiondef('public.tm_player_fingerprint(uuid)'::regprocedure);
  definition := replace(definition,'p.id,p.email,p.license_type','p.id,p.email,(select jsonb_agg(jsonb_build_array(a.season_year,a.revoked_at) order by a.season_year) from public.annual_licenses a where a.player_id=p.id)');
  definition := replace(definition,'WHERE t.player_id=p.id','WHERE t.player_id=p.id and t.revoked_at is null');
  execute definition;
end;
$predecessors$;
grant execute on function public.tm_confirm(bigint,uuid,text,jsonb,integer), public.tm_save_draw(bigint,uuid,integer,jsonb),
  public.tm_publish_draw(bigint,uuid,timestamptz), public.tm_player_fingerprint(uuid), public.tm_source_fingerprint(bigint),
  public.tm_require(bigint,text), public.tm_log(bigint,text,jsonb) to service_role;

-- Represent the role checks needed by the existing native draw RLS policies.
create or replace function public.is_org_admin(p_org_id uuid) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.organisation_members
    where organisation_id=p_org_id and lower(user_email)=lower(auth.jwt()->>'email') and role in ('owner','admin'))
$$;
create or replace function public.is_4m_admin() returns boolean language sql stable security definer set search_path='' as $$
  select coalesce(auth.jwt()->>'role','')='service_role' or exists (
    select from public.admin_sidebar_permissions p where lower(p.email)=lower(auth.jwt()->>'email')
  )
$$;
create or replace function public.can_manage_native_draw(p_event_id bigint) returns boolean language sql stable security definer set search_path='' as $$
  select public.is_4m_admin() or exists(select from public.calendar c where c.id=p_event_id
    and c.organisation_id is not null and public.is_org_admin(c.organisation_id))
$$;
grant usage on schema auth to anon, service_role;

insert into public.calendar(id,event_name,start_date,end_date,venue,slug,is_manual,organisation_id)
values (940041,'Exact Host Draw Fixture','2035-01-21','2035-01-22','Fixture Courts','fixture-host-prep',true,test_fixture.draw_object(101)),
       (940042,'Competing Host Fixture','2035-01-21','2035-01-22','Other Courts','fixture-foreign-prep',true,test_fixture.draw_object(102)),
       (940043,'Legacy Platform Draw Fixture','2035-01-21','2035-01-22','Legacy Courts','fixture-legacy-prep',true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format) values
  (test_fixture.draw_object(211),940041,'Host Open','doubles'),
  (test_fixture.draw_object(212),940042,'Foreign Open','doubles'),
  (test_fixture.draw_object(213),940043,'Legacy Open','doubles'),
  (test_fixture.draw_object(214),940041,'Cancelled Open','doubles');
update public.tournament_divisions set is_active=false,cancelled_at=now() where id=test_fixture.draw_object(214);
insert into public.tournament_access(event_id,user_id,capabilities) values
  (940041,test_fixture.actor(4),array['results']);
insert into public.players(id,name,email,license_type,points) select p,'Fixture Player '||p,
  'player-'||p||'@example.invalid','none',1000-p from generate_series(1,12) p;
insert into public.annual_licenses(player_id,season_year) select p,2035 from generate_series(1,12) p where p<>4;
insert into public.temporary_licenses(player_id,event_id) values (4,940041);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status,pay_token)
select test_fixture.draw_object(600+i),940041+(i-1)/2,test_fixture.draw_object(211+(i-1)/2),'Fixture Open',
  'Fixture Player '||(i*2-1),'player-'||(i*2-1)||'@example.invalid','Fixture Player '||(i*2),
  'player-'||(i*2)||'@example.invalid','paid','registered',test_fixture.draw_object(900+i)
from generate_series(1,6) i;

create function test_fixture.draft(event_number integer, format text default 'knockout') returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'format',format,
    'groups',case when format='knockout' then '[]'::jsonb else jsonb_build_array(
       jsonb_build_object('id',test_fixture.draw_object(650+event_number),'name','Group A','display_order',1)) end,
    'entries', jsonb_build_array(
       jsonb_build_object('id',test_fixture.draw_object(700+event_number*2-1),
         'source_registration_id',test_fixture.draw_object(600+event_number*2-1),'group_id',
          case when format<>'knockout' then test_fixture.draw_object(650+event_number) end),
       jsonb_build_object('id',test_fixture.draw_object(700+event_number*2),
         'source_registration_id',test_fixture.draw_object(600+event_number*2),'group_id',
          case when format<>'knockout' then test_fixture.draw_object(650+event_number) end)),
    'matches',jsonb_build_array(jsonb_build_object(
       'id',test_fixture.draw_object(750+event_number),'stage',case when format='knockout' then 'knockout' else 'group' end,
       'group_id',case when format<>'knockout' then test_fixture.draw_object(650+event_number) end,
       'round_code',case when format='knockout' then 'F' else 'G1' end,
       'round_label',case when format='knockout' then 'Final' else 'Group 1' end,'round_number',1,'bracket_position',1,
       'entry_one_id',test_fixture.draw_object(700+event_number*2-1),'entry_two_id',test_fixture.draw_object(700+event_number*2))))
$$;
create function test_fixture.seed_order(event_number integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(test_fixture.draw_object(600+event_number*2-1),test_fixture.draw_object(600+event_number*2))
$$;

do $$ begin
  assert (select md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='6ea986adfb6f8ab44044d5699360338c'
    from pg_proc where oid='public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure), 'confirm differs from production';
  assert (select md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='176f4a1abe7b7a668ca6dda650fd6d9c'
    from pg_proc where oid='public.tm_player_fingerprint(uuid)'::regprocedure), 'player fingerprint differs from production';
  assert (select md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='94a0cf4801f1c53c201ffe370e0d8397'
    from pg_proc where oid='public.tm_save_draw(bigint,uuid,integer,jsonb)'::regprocedure), 'save differs from production';
  assert (select md5(regexp_replace(prosrc,'[[:space:]]+','','g'))='87439086cf6fd14e455e931b6d8f146b'
    from pg_proc where oid='public.tm_publish_draw(bigint,uuid,timestamptz)'::regprocedure), 'publish differs from production';
  assert has_table_privilege('anon','public.draw_entries','SELECT'), 'anonymously visible draw fields must be modelled';
end $$;

\i supabase/migrations/20260916110000_tournament_schedule.sql
grant execute on function public.tm_save_settings(bigint,jsonb,jsonb,integer),
  public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb), public.tm_publish_schedule(bigint,integer),
  public.tm_validate_schedule(bigint,jsonb,jsonb,jsonb), public.tm_source_fingerprint(bigint), public.tm_match_players(uuid)
to service_role;
\i :draw_preparation

do $$
declare expected record;
begin
  for expected in select * from (values
    ('public.tm_save_settings(bigint,jsonb,jsonb,integer)','6a3595ab6a8fa56ec849a902433dea47'),
    ('public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb)','a9a0eaea47f156137ecfbec968df77d1'),
    ('public.tm_publish_schedule(bigint,integer)','cfd457b8dae4041412e6a74a6a1681f2'),
    ('public.tm_validate_schedule(bigint,jsonb,jsonb,jsonb)','d0b1c1bb68d42215380ba801df0977ec'),
    ('public.tm_match_players(uuid)','d3dddf906c49baee5c4424520fc39adc'),
    ('public.tm_source_fingerprint(bigint)','330607aea0a9bbf63ba6376685c03123')
  ) p(signature,digest) loop
    assert exists(select from pg_proc p where p.oid=to_regprocedure(expected.signature) and md5(p.prosrc)=expected.digest
      and p.proconfig=array['search_path=public'] and has_function_privilege('service_role',p.oid,'EXECUTE')),expected.signature;
  end loop;
end $$;

-- Three real opening matches. A/B share player 1, A/C have disjoint players.
-- The first division and its two entries come from the synthetic Main bench.
update public.calendar set is_visible=false where id=940041;
insert into public.tournament_workspace(event_id,settings) values (940041,'{"legacyMemo":"private workspace evidence"}');
insert into public.tournament_divisions(id,event_id,name,format,sort_order) values
  (test_fixture.draw_object(215),940041,'Mixed Fixed Pair','doubles',1),
  (test_fixture.draw_object(216),940041,'Other Fixed Pair','doubles',2);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_name,partner_email,payment_status,status,pay_token)
select test_fixture.draw_object(row_id),940041,test_fixture.draw_object(division_id),
  division_name, 'Fixture Player '||one,'player-'||one||'@example.invalid',
  'Fixture Player '||two,'player-'||two||'@example.invalid','paid','registered',test_fixture.draw_object(900+row_id)
from (values(611,215,'Mixed Fixed Pair',1,5),(612,215,'Mixed Fixed Pair',6,7),
  (613,216,'Other Fixed Pair',8,9),(614,216,'Other Fixed Pair',10,11)) v(row_id,division_id,division_name,one,two);

create function test_fixture.schedule_draft(registration integer, entry integer, fixture integer) returns jsonb
language sql immutable as $$
  select jsonb_build_object('format','knockout','groups','[]'::jsonb,
     'entries',jsonb_build_array(
       jsonb_build_object('id',test_fixture.draw_object(entry),'source_registration_id',test_fixture.draw_object(registration)),
       jsonb_build_object('id',test_fixture.draw_object(entry+1),'source_registration_id',test_fixture.draw_object(registration+1))),
     'matches',jsonb_build_array(jsonb_build_object('id',test_fixture.draw_object(fixture),
       'stage','knockout','round_code','F','round_label','Final','round_number',1,'bracket_position',1,
       'entry_one_id',test_fixture.draw_object(entry),'entry_two_id',test_fixture.draw_object(entry+1))))
$$;
create function test_fixture.pr71_prepare(p_division integer,p_registration integer,p_entry integer,p_match integer)
returns void language plpgsql as $$
declare
    division_id uuid := test_fixture.draw_object(p_division);
    payload jsonb;
begin
    perform public.tm_host_draw_preparation(test_fixture.draw_object(101),940041,'confirm',
       jsonb_build_object('p_division',division_id,'p_kind','players','p_payload','{}'::jsonb,'p_expected',0));
    payload := jsonb_build_object('configuration','{"format":"knockout","ranking_source":"active","sets_to_win":2,"seeded_team_count":1,"plate_mode":"none"}'::jsonb,
       'seeds',jsonb_build_array(test_fixture.draw_object(p_registration),test_fixture.draw_object(p_registration+1)));
    perform public.tm_host_draw_preparation(test_fixture.draw_object(101),940041,'confirm',
       jsonb_build_object('p_division',division_id,'p_kind','format_and_seeds','p_payload',payload,'p_expected',1));
    perform public.tm_host_draw_preparation(test_fixture.draw_object(101),940041,'save_draw',
       jsonb_build_object('p_division',division_id,'p_expected',3,'p_draw_token',null,
        'p_draw',test_fixture.schedule_draft(p_registration,p_entry,p_match)));
end $$;

set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.pr71_prepare(211,601,701,751);
select test_fixture.pr71_prepare(215,611,711,761);
select test_fixture.pr71_prepare(216,613,713,762);
reset role;
update public.draw_matches set not_before='2035-01-22T09:00:00+02' where id=test_fixture.draw_object(762);

-- Older platform schedule input is a separate event and an independently
-- published draw. Keep both routes live in the synthetic fixture.
set role authenticated;
select test_fixture.claims(6,6) as claims \gset
select public.tm_confirm(940043,test_fixture.draw_object(213),'players','{}',0);
select public.tm_confirm(940043,test_fixture.draw_object(213),'format','{"format":"knockout","ranking_source":"active","sets_to_win":2}',1);
select public.tm_confirm(940043,test_fixture.draw_object(213),'seeds',jsonb_build_object('seeds',test_fixture.seed_order(3)),2);
select public.tm_save_draw(940043,test_fixture.draw_object(213),3,test_fixture.draft(3));
select public.tm_publish_draw(940043,id,updated_at) from public.draws where division_id=test_fixture.draw_object(213);
reset role;

do $$ begin
  assert (select count(*)=3 from public.draws where event_id=940041 and status='draft');
  assert not exists(select from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id=940041 and m.scheduled_start is not null);
  assert (select count(*)=1 from public.draws where event_id=940043 and status='published');
end $$;

-- Carry the existing production day edit timestamp in the minimal local schema.
alter table public.event_play_days add column if not exists updated_at timestamptz not null default now();
create temp table before_functions as
select p.oid,p.proacl,p.provolatile,p.prosecdef,p.proconfig,pg_get_functiondef(p.oid) definition
from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'tm\_%';
create function test_fixture.timetable_rows() returns jsonb language plpgsql stable as $$
declare
    name text;
    rows jsonb;
    result jsonb:='{}';
begin
    foreach name in array array['public.calendar','public.tournament_workspace','public.event_play_days',
        'public.tournament_schedules','public.tournament_access','public.tournament_divisions','public.tournament_confirmations',
        'public.event_registrations','public.draws','public.draw_matches','public.draw_entries','public.draw_match_sets',
        'public.tournament_audit'] loop
        execute format('select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)),''[]'') from %s t',name) into rows;
        result:=result||jsonb_build_object(name,rows);
    end loop;
    return result;
end $$;
create temp table before_rows as select test_fixture.timetable_rows() as rows;
create temp table receipts(label text primary key,payload jsonb not null);
grant select,insert,update on receipts to authenticated,anon;
grant usage on schema test_fixture to anon;

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
insert into receipts values ('historic-platform',public.tm_snapshot(940031));
select test_fixture.claims(1,1) as claims \gset
insert into receipts values ('old-host',public.tm_host_draw_preparation(test_fixture.draw_object(101),940041,'snapshot','{}'));
reset role;

\i :schedule_migration

do $$ begin
    assert (select rows=test_fixture.timetable_rows() from before_rows),'Installation touched existing data';
    assert not exists(select from before_functions b left join pg_proc p on p.oid=b.oid
        where (b.proacl,b.provolatile,b.prosecdef,b.proconfig,b.definition) is distinct from
        (p.proacl,p.provolatile,p.prosecdef,p.proconfig,pg_get_functiondef(p.oid))),'Installation altered a legacy function';
    assert has_function_privilege('authenticated','public.tm_host_schedule(uuid,bigint,text,jsonb)','execute');
    assert not has_function_privilege('anon','public.tm_host_schedule(uuid,bigint,text,jsonb)','execute');
    assert not has_function_privilege('service_role','public.tm_host_schedule(uuid,bigint,text,jsonb)','execute');
end $$;

create function test_fixture.host_schedule(action text,payload jsonb default '{}',
    event_id bigint default 940041,organisation integer default 101) returns jsonb language sql as $$
    select public.tm_host_schedule(test_fixture.draw_object(organisation),event_id,action,payload)
$$;
create function test_fixture.review_schedule(revision integer) returns jsonb language sql as $$
    select jsonb_build_object('p_expected',revision,'p_source',test_fixture.host_schedule('snapshot')->>'sourceFingerprint')
$$;
create function test_fixture.court_settings() returns jsonb language sql immutable as $$
    select '{"duration":45,"rest":20,"centreCourt":"Court 1"}'::jsonb
$$;
create function test_fixture.court_days() returns jsonb language sql immutable as $$
    select '[{"play_date":"2035-01-22","start_time":"08:00","end_time":"16:00","courts_count":3,"is_active":true}]'::jsonb
$$;
create function test_fixture.booking(court integer,start_time text,end_time text) returns jsonb language sql immutable as $$
    select jsonb_build_object('court_name','Court '||court,'scheduled_start','2035-01-22T'||start_time||':00+02:00',
        'scheduled_end','2035-01-22T'||end_time||':00+02:00','pinned',false)
$$;
create function test_fixture.host_assignments() returns jsonb language sql immutable as $$
    select jsonb_build_object(
        test_fixture.draw_object(751)::text,test_fixture.booking(1,'09:00','09:45'),
        test_fixture.draw_object(761)::text,test_fixture.booking(3,'10:05','10:50'),
        test_fixture.draw_object(762)::text,test_fixture.booking(2,'09:00','09:45'))
$$;
create function test_fixture.host_plan(revision integer,assignments jsonb default null) returns jsonb language sql as $$
    select test_fixture.review_schedule(revision)||jsonb_build_object(
        'p_settings',test_fixture.court_settings(),
        'p_fixtures',coalesce((select jsonb_agg(jsonb_build_object('id',m->>'id','draw_id',m->>'draw_id') order by m->>'id')
            from jsonb_array_elements(s.snapshot->'matches') m where coalesce(assignments,test_fixture.host_assignments()) ? (m->>'id')),'[]'),
        'p_assignments',coalesce(assignments,test_fixture.host_assignments()))
    from (select test_fixture.host_schedule('snapshot') snapshot) s
$$;
create function test_fixture.move_booking(revision integer,match integer,court integer,start_time text,end_time text) returns jsonb language sql as $$
    select test_fixture.host_plan(revision,jsonb_set(test_fixture.host_assignments(),array[test_fixture.draw_object(match)::text],
        test_fixture.booking(court,start_time,end_time)))
$$;
create function test_fixture.publish_pr71_draws() returns void language plpgsql as $$
declare
    draw jsonb;
begin
    for draw in select d from jsonb_array_elements(test_fixture.host_schedule('snapshot')->'draws') d
        where d->>'status'='draft' order by d->>'id' loop
        perform public.tm_host_draw_preparation(test_fixture.draw_object(101),940041,'publish_draw',jsonb_build_object(
          'p_draw',draw->>'id','p_expected',draw->>'updated_at','p_draw_token',draw->>'_review_token'));
    end loop;
end $$;
create function test_fixture.timetable_error(query text, states text[], wording text default null) returns void language plpgsql as $$
begin
    begin execute query;
    exception when others then
        if sqlstate = any(states) and (wording is null or sqlerrm ~* wording) then return; end if;
        raise;
    end;
    raise exception 'Expected % matching % when executing %',states,wording,query;
end $$;

set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
do $$ begin
    assert public.tm_snapshot(940031)=(select payload from receipts where label='historic-platform');
end $$;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state('select test_fixture.host_schedule(''snapshot'')','42501');
select test_fixture.expect_state('select test_fixture.host_schedule(''snapshot'',''{}'',940041,102)','42501');
select test_fixture.expect_state('select test_fixture.host_schedule(''publish_schedule'',''{}'',940041,102)','42501');
do $$ begin
    assert test_fixture.host_schedule('snapshot','{}',940042,102)#>>'{event,id}'='940042';
end $$;
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state('select test_fixture.host_schedule(''snapshot'')','42501');
select test_fixture.expect_state('select test_fixture.host_schedule(''save_availability'')','42501');
select test_fixture.claims(4,4) as claims \gset
select test_fixture.expect_state('select test_fixture.host_schedule(''snapshot'')','42501');
select test_fixture.expect_state('select test_fixture.host_schedule(''save_schedule'')','42501');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state('select test_fixture.host_schedule(''snapshot'')','42501');

select test_fixture.claims(1,1) as claims \gset
do $$
declare snapshot jsonb := test_fixture.host_schedule('snapshot');
begin
    assert snapshot @> jsonb_build_object('organisationId',test_fixture.draw_object(101),'hostDrawPreparation',true,'hostSchedule',true,
        'sourceFingerprint',snapshot->>'sourceFingerprint');
    assert snapshot#>>'{event,id}'='940041' and snapshot#>>'{event,is_visible}'='false';
    assert snapshot->'capabilities' ?& array['schedule','host_schedule_settings'];
    assert jsonb_array_length(snapshot->'draws')=3 and jsonb_array_length(snapshot->'matches')=3;
    assert snapshot->>'settingsRevision'='0';
    assert snapshot#>'{settings,legacyMemo}' is null;
    assert snapshot->'schedule'='null'::jsonb;
    assert public.tm_host_draw_preparation(test_fixture.draw_object(101),940041,'snapshot','{}')
        =(select payload from receipts where label='old-host');
end $$;

insert into receipts select 'availability',test_fixture.host_schedule('save_availability',test_fixture.review_schedule(0)||
    jsonb_build_object('p_settings',test_fixture.court_settings(),'p_days',test_fixture.court_days()));
do $$ begin
    assert (select payload @> '{"action":"save_availability","status":"saved","revision":1}' from receipts where label='availability');
    assert test_fixture.host_schedule('snapshot')#>>'{playDays,0,courts_count}'='3';
    assert test_fixture.host_schedule('snapshot')->>'settingsRevision'='1';
end $$;
select test_fixture.expect_state($$select test_fixture.host_schedule('save_availability',test_fixture.review_schedule(0)||
    jsonb_build_object('p_settings',test_fixture.court_settings(),'p_days',test_fixture.court_days()))$$,'40001');
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_availability',test_fixture.review_schedule(1)||
    jsonb_build_object('p_settings',test_fixture.court_settings(),'p_days',test_fixture.court_days()||test_fixture.court_days()))$$,
    array['22023'],'playing date, opening hours and court count');

savepoint extra_playing_day;
do $$ begin
    assert test_fixture.host_schedule('save_availability',test_fixture.review_schedule(1)||jsonb_build_object(
        'p_settings',test_fixture.court_settings(),'p_days',jsonb_set(test_fixture.court_days(),
        '{0,play_date}','"2035-01-24"'::jsonb)))->>'revision'='2';
    assert test_fixture.host_schedule('snapshot')#>>'{event,end_date}'='2035-01-22';
    assert test_fixture.host_schedule('snapshot')#>>'{playDays,0,play_date}'='2035-01-22';
    assert test_fixture.host_schedule('snapshot')#>>'{playDays,1,play_date}'='2035-01-24';
end $$;
rollback to extra_playing_day;

savepoint finals_override;
do $$ begin
    assert test_fixture.host_schedule('save_availability',test_fixture.review_schedule(1)||jsonb_build_object(
        'p_settings',test_fixture.court_settings()||'{"finalsTime":"13:30"}'::jsonb,'p_days',test_fixture.court_days()))->>'revision'='2';
    assert test_fixture.host_schedule('snapshot')#>>'{settings,finalsTime}'='13:30';
    assert test_fixture.host_schedule('save_availability',test_fixture.review_schedule(2)||jsonb_build_object(
        'p_settings',test_fixture.court_settings(),'p_days',test_fixture.court_days()))->>'revision'='3';
    assert test_fixture.host_schedule('snapshot')#>'{settings,finalsTime}' is null;
end $$;
reset role;
do $$ begin
    assert (select settings->>'legacyMemo'='private workspace evidence' and not (settings ? 'finalsTime')
        from public.tournament_workspace where event_id=940041);
end $$;
rollback to finals_override;

savepoint historic_playing_day;
reset role;
insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes,is_active,updated_at)
values (940041,'2035-01-23','08:00','14:00',2,45,20,true,'2000-01-01T00:00:00Z');
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$ begin
    assert test_fixture.host_schedule('save_availability',test_fixture.review_schedule(1)||
      jsonb_build_object('p_settings',test_fixture.court_settings(),'p_days',jsonb_set(test_fixture.court_days(),
        '{0,play_date}','"2035-01-23"'::jsonb)))->>'revision'='2';
end $$;
reset role;
do $$ begin
    assert (select updated_at > '2000-01-01T00:00:00Z' and courts_count=3
        from public.event_play_days where event_id=940041 and play_date='2035-01-23');
end $$;
rollback to historic_playing_day;
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset

-- Same court, disjoint players.
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule',test_fixture.move_booking(0,762,1,'09:00','09:45'))$$,
    array['P0001','22023'],'court.*(overlap|clash|conflict|book)|overlap.*court');
-- Same player in another division and a different court.
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule',test_fixture.move_booking(0,761,3,'09:20','10:05'))$$,
    array['P0001','22023'],'player|rest');
-- A 19-minute break fails. The baseline allows the exact 20-minute break.
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule',test_fixture.move_booking(0,761,3,'10:04','10:49'))$$,
    array['P0001','22023'],'rest|player');
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule',test_fixture.move_booking(0,762,2,'08:59','09:44'))$$,
    array['P0001','22023'],'earliest|before|not.before');
select test_fixture.expect_state($$select test_fixture.host_schedule('save_schedule',test_fixture.host_plan(0)||'{"p_source":"old-review"}')$$,'40001');

insert into receipts select 'draft',test_fixture.host_schedule('save_schedule',test_fixture.host_plan(0));
do $$ begin
    assert (select payload @> '{"action":"save_schedule","status":"draft","revision":1}' from receipts where label='draft');
    assert test_fixture.host_schedule('snapshot')#>'{schedule,published_assignments}'='{}'::jsonb;
    assert test_fixture.host_schedule('snapshot')#>'{schedule,published_revision}'='null'::jsonb;
end $$;
select test_fixture.expect_state('select test_fixture.host_schedule(''save_schedule'',test_fixture.host_plan(0))','40001');
select test_fixture.timetable_error('select test_fixture.host_schedule(''publish_schedule'',test_fixture.review_schedule(1))',
    array['42501','P0001','22023'],'public|published');
reset role;

do $$ begin
    assert (select settings->>'legacyMemo'='private workspace evidence' from public.tournament_workspace where event_id=940041);
    assert not exists(select from public.draw_matches m join public.draws d on d.id=m.draw_id
        where d.event_id=940041 and m.scheduled_start is not null);
end $$;
update public.calendar set is_visible=true where id=940041;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.timetable_error('select test_fixture.host_schedule(''publish_schedule'',test_fixture.review_schedule(1))',
    array['42501','P0001','22023'],'publish|draft');
select test_fixture.publish_pr71_draws();
reset role;
do $$ begin
    assert (select source_fingerprint=public.tm_source_fingerprint(event_id)
        and revision=1 and status='draft' and published_revision is null from public.tournament_schedules where event_id=940041);
end $$;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
    assert (select count(*)=3 from public.draws where event_id=940041 and status='published');
    assert not exists(select from public.draw_matches m join public.draws d on d.id=m.draw_id
        where d.event_id=940041 and m.scheduled_start is not null);
end $$;
reset role;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
insert into receipts select 'published-1',test_fixture.host_schedule('publish_schedule',test_fixture.review_schedule(1));
do $$ begin
    assert (select payload @> '{"action":"publish_schedule","status":"published","revision":1}' from receipts where label='published-1');
end $$;
insert into receipts values ('published-map-1',test_fixture.host_schedule('snapshot')#>'{schedule,published_assignments}');
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_availability',test_fixture.review_schedule(1)||
    jsonb_build_object('p_settings',test_fixture.court_settings(),'p_days',jsonb_set(test_fixture.court_days(),
      '{0,courts_count}','1'::jsonb)))$$,array['22023'],'published match');
reset role;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
    assert (select count(*)=3 from jsonb_each(test_fixture.host_assignments()) a
        join public.draw_matches m on m.id::text=a.key
        where m.status='scheduled' and m.court_name=a.value->>'court_name'
          and m.scheduled_start=(a.value->>'scheduled_start')::timestamptz
          and m.scheduled_end=(a.value->>'scheduled_end')::timestamptz);
end $$;
reset role;

-- Prove the actual_start guard independently of a stale operator status label.
update public.draw_matches set actual_start=scheduled_start+interval '1 minute',updated_at=clock_timestamp()
where id=test_fixture.draw_object(751);
insert into receipts select 'started-row',to_jsonb(m) from public.draw_matches m where id=test_fixture.draw_object(751);

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule',test_fixture.move_booking(1,751,2,'09:00','09:45'))$$,
    array['40001','P0001','22023'],'start|resolved|played');
insert into receipts select 'draft-2',test_fixture.host_schedule('save_schedule',test_fixture.move_booking(1,762,3,'09:00','09:45'));
do $$ begin
    assert (select payload @> '{"action":"save_schedule","status":"draft","revision":2}' from receipts where label='draft-2');
    assert test_fixture.host_schedule('snapshot')#>'{schedule,published_assignments}'
        =(select payload from receipts where label='published-map-1');
end $$;
select test_fixture.expect_state('select test_fixture.host_schedule(''publish_schedule'',test_fixture.review_schedule(1))','40001');
reset role;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
    assert (select court_name='Court 2' from public.draw_matches where id=test_fixture.draw_object(762));
end $$;
reset role;

set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
insert into receipts select 'published-2',test_fixture.host_schedule('publish_schedule',test_fixture.review_schedule(2));
reset role;
do $$ begin
    assert (select payload @> '{"action":"publish_schedule","status":"published","revision":2}' from receipts where label='published-2');
    assert (select source_fingerprint=public.tm_source_fingerprint(940041) and published_revision=2
        from public.tournament_schedules where event_id=940041);
    assert (select to_jsonb(m)=(select payload from receipts where label='started-row')
        from public.draw_matches m where m.id=test_fixture.draw_object(751));
    assert (select court_name='Court 3' from public.draw_matches where id=test_fixture.draw_object(762));
end $$;

-- A different organisation can book a future knockout after its own group round.
create function test_fixture.group_review(revision integer) returns jsonb language sql as $$
    select jsonb_build_object('p_expected',revision,'p_source',test_fixture.host_schedule('snapshot','{}',940042,102)->>'sourceFingerprint')
$$;
create function test_fixture.group_plan(reservation text default 'r1-m1',start_time text default '10:05',end_time text default '10:50')
returns jsonb language sql as $$
    select test_fixture.group_review(0)||jsonb_build_object('p_settings',test_fixture.court_settings(),
        'p_fixtures',case when reservation is null then '[]'::jsonb else jsonb_build_array(
            jsonb_build_object('id',draw_id||':future:'||reservation,'draw_id',draw_id)) end,
        'p_assignments',jsonb_build_object(test_fixture.draw_object(752)::text,test_fixture.booking(1,'09:00','09:45'))||
            case when reservation is null then '{}'::jsonb else
                jsonb_build_object(draw_id||':future:'||reservation,test_fixture.booking(2,start_time,end_time)) end)
    from (select test_fixture.host_schedule('snapshot','{}',940042,102)#>>'{draws,0,id}' as draw_id) d
$$;
set local role authenticated;
select test_fixture.claims(2,2) as claims \gset
select public.tm_host_draw_preparation(test_fixture.draw_object(102),940042,'confirm',jsonb_build_object(
    'p_division',test_fixture.draw_object(212),'p_kind','players','p_expected',0,'p_payload','{}'::jsonb));
select public.tm_host_draw_preparation(test_fixture.draw_object(102),940042,'confirm',jsonb_build_object(
    'p_division',test_fixture.draw_object(212),'p_kind','format_and_seeds','p_expected',1,'p_payload',jsonb_build_object(
      'configuration','{"format":"group_knockout","groups":1,"advancers":2,"ranking_source":"active","sets_to_win":2,"seeded_team_count":0,"plate_mode":"none"}'::jsonb,
      'seeds',test_fixture.seed_order(2))));
select public.tm_host_draw_preparation(test_fixture.draw_object(102),940042,'save_draw',jsonb_build_object(
    'p_division',test_fixture.draw_object(212),'p_expected',3,'p_draw_token',null,'p_draw',test_fixture.draft(2,'group_knockout')));
select test_fixture.host_schedule('save_availability',test_fixture.group_review(0)||
    jsonb_build_object('p_settings',test_fixture.court_settings(),'p_days',test_fixture.court_days()),940042,102);
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule',test_fixture.group_plan(null),940042,102)$$,
    array['P0001','22023'],'Reserve the exact elimination');
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule',test_fixture.group_plan('r1-m1','10:04','10:49'),940042,102)$$,
    array['P0001','22023'],'predecessor must finish and leave enough rest');
select test_fixture.timetable_error($$select test_fixture.host_schedule('save_schedule', jsonb_set(jsonb_set(test_fixture.group_plan(),
    '{p_assignments}',(test_fixture.group_plan()->'p_assignments')||(test_fixture.group_plan('r1-m2','12:00','12:45')->'p_assignments')),
    '{p_fixtures}',(test_fixture.group_plan()->'p_fixtures')||(test_fixture.group_plan('r1-m2','12:00','12:45')->'p_fixtures')),940042,102)$$,
    array['P0001','22023'],'Unknown or unplayable provisional fixture');
insert into receipts select 'group-draft',test_fixture.host_schedule('save_schedule',test_fixture.group_plan(),940042,102);
select public.tm_host_draw_preparation(test_fixture.draw_object(102),940042,'publish_draw',jsonb_build_object(
    'p_draw',d->>'id','p_draw_token',d->>'_review_token','p_expected',d->>'updated_at'))
    from jsonb_array_elements(test_fixture.host_schedule('snapshot','{}',940042,102)->'draws') d;
insert into receipts select 'group-publish',test_fixture.host_schedule('publish_schedule',test_fixture.group_review(1),940042,102);
do $$ declare snapshot jsonb:=test_fixture.host_schedule('snapshot','{}',940042,102); begin
    assert (select payload @> '{"status":"draft","revision":1}' from receipts where label='group-draft');
    assert (select payload @> '{"status":"published","revision":1}' from receipts where label='group-publish');
    assert snapshot#>'{schedule,published_assignments}' ? ((snapshot#>>'{draws,0,id}')||':future:r1-m1');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true) as claims \gset
do $$ begin
    assert (select count(*)=1 and bool_and(m.stage='group' and m.court_name='Court 1')
        from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id=940042);
end $$;
reset role;

-- The organiser sees the announced booking first, while an unpublished move
-- changes the review token. Clients cannot execute the private projection.
savepoint group_booking_readback;
do $$
declare
    group_draw uuid := (select id from public.draws where event_id=940042 and draw_kind='main');
    announced jsonb := private.tm_group_booking_review(940042,group_draw);
    moved jsonb;
begin
    assert not has_function_privilege('anon','private.tm_group_booking_review(bigint,uuid)','execute');
    assert not has_function_privilege('authenticated','private.tm_group_booking_review(bigint,uuid)','execute');
    assert announced#>'{fixtures,r1-m1}' = (
        test_fixture.booking(2,'10:05','10:50') - 'pinned'
    ) || '{"published":true}'::jsonb;
    update public.tournament_schedules
    set assignments = jsonb_set(assignments,array[group_draw||':future:r1-m1'],
        test_fixture.booking(3,'11:00','11:45'))
    where event_id=940042;
    moved := private.tm_group_booking_review(940042,group_draw);
    assert moved->'fixtures'=announced->'fixtures';
    assert moved->>'token' is distinct from announced->>'token';
end $$;
rollback to savepoint group_booking_readback;
release savepoint group_booking_readback;

-- Older platform RPCs still save availability, validate a whole plan and publish it.
set local role authenticated;
select test_fixture.claims(6,6) as claims \gset
select public.tm_save_settings(940043,test_fixture.court_settings(),test_fixture.court_days(),0);
select public.tm_save_schedule(940043,0,public.tm_snapshot(940043)->>'sourceFingerprint',
    jsonb_build_object(test_fixture.draw_object(753)::text,test_fixture.booking(1,'11:00','11:45')),'[]',test_fixture.court_settings());
select public.tm_publish_schedule(940043,1);
do $$ begin
    assert public.tm_snapshot(940043)#>>'{schedule,status}'='published';
    assert public.tm_snapshot(940031)=(select payload from receipts where label='historic-platform');
end $$;
reset role;
\if :{?organiser_linked_plates_fixture}
\i :organiser_linked_plates_fixture
\endif
\if :{?group_qualification_fixture}
\i :group_qualification_fixture
\endif
\if :{?saved_opening_fixture}
\i :saved_opening_fixture
\endif
\if :{?native_sapa_seed_fixture}
\i :native_sapa_seed_fixture
\endif

rollback;
\echo 'PASS: scoped scheduling integration, private and public publications, future fixtures, and legacy calendar workflow'
