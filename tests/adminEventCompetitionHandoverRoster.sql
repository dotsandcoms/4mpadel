\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_admin_event_competition_handover_roster_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_admin_event_competition_handover_roster_test database.';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

create extension dblink;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.actor',true),'')::uuid$$;
create function auth.email() returns text language sql stable as $$select current_setting('fixture.email',true)$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select jsonb_build_object('session_id',current_setting('fixture.session',true))
$$;
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
insert into auth.users(id,email) values
  ('93000000-0000-4000-8000-000000000001','platform-a@fixture.invalid'),
  ('93000000-0000-4000-8000-000000000002','platform-b@fixture.invalid'),
  ('93000000-0000-4000-8000-000000000003','host@fixture.invalid'),
  ('93000000-0000-4000-8000-000000000004','expired-platform@fixture.invalid');
insert into auth.sessions values
  ('94000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001',null),
  ('94000000-0000-4000-8000-000000000002','93000000-0000-4000-8000-000000000002',null),
  ('94000000-0000-4000-8000-000000000003','93000000-0000-4000-8000-000000000003',null),
  ('94000000-0000-4000-8000-000000000004','93000000-0000-4000-8000-000000000004',now()-interval '1 minute'),
  ('94000000-0000-4000-8000-000000000011','93000000-0000-4000-8000-000000000001',null);
create function private.permission_actor_active() returns boolean language sql stable as $$
  select exists(select from auth.users u join auth.sessions s on s.user_id=u.id where u.id=auth.uid()
    and u.email=auth.email() and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>now())
    and u.deleted_at is null and (u.banned_until is null or u.banned_until<now()) and not coalesce(u.is_anonymous,false))
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('platform-a@fixture.invalid','platform-b@fixture.invalid','expired-platform@fixture.invalid')
$$;
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$select p_value::timestamptz$$;

create table public.calendar (
  id bigint primary key,event_name text not null default 'Fixture Open',slug text,
  is_manual boolean default true,is_quick_event boolean default false,is_weekly boolean default false,is_league boolean default false,
  rankedin_id text,rankedin_url text,description text,organiser_email text,entry_fee numeric,registration_closes_at timestamptz,
  start_date date default (now() at time zone 'Africa/Johannesburg')::date+6,end_date date default (now() at time zone 'Africa/Johannesburg')::date+7,
  event_status text default 'active',is_visible boolean default true,cancelled_at timestamptz,
  sanction_status text default 'approved',registration_access text default 'public'
);
create table public.tournament_divisions(id uuid primary key default gen_random_uuid(),event_id bigint not null references public.calendar(id),
  is_active boolean default true,cancelled_at timestamptz,rankedin_class_id text,name text);
create table public.draws(id uuid primary key default gen_random_uuid(),event_id bigint,division_id uuid,format text,status text);
create table public.tournament_confirmations(event_id bigint,division_id uuid,configuration jsonb);
create table public.draw_player_reviews(event_id bigint,division_id uuid,state jsonb);
create table public.players(id bigint primary key,name text,email text,approved boolean,account_type text,rankedin_id text);
create table public.event_registrations(id uuid primary key,event_id bigint,division_id uuid,email text,partner_email text,partner_name text,
  status text,is_test boolean,created_at timestamptz default now(),payment_status text default 'pending');
create table public.payments(event_id bigint,amount numeric,receipt text);
create table public.rankedin_results_cache(id uuid default gen_random_uuid(),event_id bigint primary key references public.calendar(id),
  rankedin_id varchar(255),classes jsonb,winners jsonb,has_draw boolean,has_results boolean,upcoming_matches jsonb,
  last_synced_at timestamptz,created_at timestamptz,updated_at timestamptz);
create table public.rankedin_cache(id bigint generated always as identity,url text primary key,payload jsonb,
  created_at timestamptz,updated_at timestamptz);
alter table public.rankedin_results_cache enable row level security;
create policy public_read on public.rankedin_results_cache for select to anon,authenticated using (true);
create policy service_write on public.rankedin_results_cache for all to service_role using (true) with check (true);
grant select on public.rankedin_results_cache to anon,authenticated;
grant select,insert,update on public.rankedin_results_cache to service_role;
grant select,insert,update on public.calendar to authenticated,service_role;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
insert into private.rankedin_history_records(kind,record_key,event_key,data)
values
  ('event','published-tournament:7999','tournament:7999','{"providerId":"7999","classes":[{"HasResults":true}]}'),
  ('match','historical-match:7999:1','tournament:7999','{"score":[6,4],"providerId":"7999"}');
create temporary table before_handover_archive as
select jsonb_agg(to_jsonb(record) order by kind,record_key) as rows,
  array_agg(xmin::text order by kind,record_key) as row_versions
from private.rankedin_history_records record where event_key='tournament:7999';
\ir ../supabase/migrations/20261203080808_calendar_handover_catalog_prerequisites.sql
\ir ../supabase/migrations/20261203080809_event_competition_handover.sql
\ir ../supabase/migrations/20261204051529_public_event_competition_handover_batch.sql

insert into public.calendar(id,event_name,slug) values(31,'Previously handed over','previously-handed-over');
insert into private.event_competition_handovers(event_id,provider_id,original_rankedin_id,event_name,event_slug,
  start_date,handed_over_by,review_token)
select 31,'7031','7031',event_name,slug,start_date,'93000000-0000-4000-8000-000000000001',repeat('f',64)
from public.calendar where id=31;
\ir ../supabase/migrations/20261204054611_require_live_rankedin_event_handover_clearance.sql
\ir ../supabase/migrations/20261204055800_review_exact_rankedin_roster_reconciliation.sql
\ir ../supabase/migrations/20261204062753_review_rankedin_roster_guest_decisions.sql
\ir ../supabase/migrations/20261204064512_handover_verified_populated_rankedin_rosters.sql
\ir ../supabase/migrations/20261204065821_audit_rankedin_roster_export_handover.sql

insert into public.calendar(id,event_name,slug,rankedin_id) values
  (1,'Populated fixture','populated-fixture','8001'),(2,'Empty compatibility','empty-compatibility','8002');
insert into public.tournament_divisions(id,event_id,rankedin_class_id,name) values
  ('a0000000-0000-4000-8000-000000000001',1,'501','Open'),
  ('a0000000-0000-4000-8000-000000000002',1,'502','Mixed'),
  ('a0000000-0000-4000-8000-000000000003',1,'503','Local division'),
  ('a0000000-0000-4000-8000-000000000004',2,'601','Empty compatibility');
insert into public.players
select i,'Player '||i,'player'||i||'@fixture.invalid',true,'player','R'||lpad(i::text,9,'0')
from generate_series(1,10) i;
insert into public.event_registrations(id,event_id,division_id,email,partner_email,partner_name,status,is_test)
select ('b0000000-0000-4000-8000-'||lpad(r.id::text,12,'0'))::uuid,r.event_id,
  ('a0000000-0000-4000-8000-00000000000'||r.division)::uuid,' PLAYER'||r.owner||'@fixture.invalid ',
  'player'||r.partner||'@fixture.invalid',case when r.partner is not null then 'Fixture partner '||r.partner end,r.status,r.is_test
from (values
  (1,1,1,1,2,'registered',false),(2,1,1,2,1,'registered',false),(3,1,1,2,null,'registered',false),
  (4,1,1,3,4,'registered',false),(5,1,2,4,5,'registered',false),
  (6,1,1,6,7,'registered',false),(7,1,3,8,9,'registered',false),(8,2,4,1,2,'registered',false),
  (9,1,1,1,10,'withdrawn',false),(10,1,1,2,10,'registered',true)
) r(id,event_id,division,owner,partner,status,is_test);
insert into public.payments values(1,285.75,'synthetic-populated'),(2,430.75,'synthetic-empty');
create temporary table original_registrations as select * from public.event_registrations;
create temporary table original_players as select * from public.players;
create temporary table original_payments as select * from public.payments;
create temporary table original_event as select to_jsonb(c)-array['rankedin_id','rankedin_url'] data from public.calendar c where c.id=1;

create function pg_temp.actor_id(p_index integer default 1) returns uuid language sql immutable as $$
  select ('93000000-0000-4000-8000-'||lpad(p_index::text,12,'0'))::uuid
$$;
create function pg_temp.session_id(p_index integer default 1) returns uuid language sql immutable as $$
  select ('94000000-0000-4000-8000-'||lpad(p_index::text,12,'0'))::uuid
$$;
create function pg_temp.roster(p_reverse boolean default false) returns jsonb language sql immutable as $$
  select case when p_reverse then
    '{"totalPeople":6,"classes":[{"classId":"502","totalEntries":1,"entries":[{"entryId":"201","players":["R000000004","R000000005"],"guestProof":null,"guestIdentity":null}]},
      {"classId":"501","totalEntries":2,"entries":[{"entryId":"102","players":[null,"R000000003"],"guestProof":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","guestIdentity":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"},
      {"entryId":"101","players":["R000000002","R000000001"],"guestProof":null,"guestIdentity":null}]}]}'::jsonb
  else
    '{"totalPeople":6,"classes":[{"classId":"501","totalEntries":2,"entries":[{"entryId":"101","players":["R000000002","R000000001"],"guestProof":null,"guestIdentity":null},
      {"entryId":"102","players":[null,"R000000003"],"guestProof":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","guestIdentity":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"}]},
      {"classId":"502","totalEntries":1,"entries":[{"entryId":"201","players":["R000000004","R000000005"],"guestProof":null,"guestIdentity":null}]}]}'::jsonb end
$$;
create function pg_temp.roster_review(p_roster jsonb,p_event bigint default 1,p_provider text default '8001',p_actor integer default 1,
  p_session integer default 1,p_checked timestamptz default clock_timestamp()) returns jsonb language sql as $$
  select public.review_admin_competition_handover_roster(p_event,pg_temp.actor_id(p_actor),pg_temp.session_id(p_session),p_provider,p_checked,p_roster)
$$;
create function pg_temp.record_clearance(p_roster jsonb,p_roster_token text,p_event bigint default 1,p_provider text default '8001',
  p_checked timestamptz default clock_timestamp()) returns boolean language sql as $$
  select public.record_admin_competition_handover_roster_clearance(p_event,pg_temp.actor_id(),pg_temp.session_id(),p_provider,p_checked,
    current_setting('fixture.event_'||p_event),p_roster_token,p_roster)
$$;
create function pg_temp.record_export(p_roster jsonb,p_roster_token text,p_digest text,p_event bigint default 1,p_provider text default '8001',
  p_checked timestamptz default clock_timestamp(),p_session integer default 1) returns boolean language sql as $$
  select public.record_admin_competition_handover_export_clearance(p_event,pg_temp.actor_id(),pg_temp.session_id(p_session),p_provider,
    p_checked,current_setting('fixture.event_'||p_event),p_roster_token,p_roster,p_digest)
$$;
create function pg_temp.export_token(p_roster_token text,p_digest text) returns text language sql immutable as $$
  select encode(sha256(convert_to('["rankedin-export-handover-v1","'||p_roster_token||'","'||p_digest||'"]','UTF8')),'hex')
$$;
create function pg_temp.confirm_export(p_digest text,p_token text default null) returns jsonb language sql as $$
  select public.confirm_admin_event_competition_handover_export(1,current_setting('fixture.event_1'),
    coalesce(p_token,pg_temp.export_token(current_setting('fixture.roster'),p_digest)),p_digest)
$$;
create function pg_temp.guest(p_class text,p_entry text,p_known text,p_proof text,p_action text default 'review',p_token text default null)
returns jsonb language sql as $$
  select public.review_admin_event_roster_guest(1,pg_temp.actor_id(),pg_temp.session_id(),'8001',p_class,p_entry,p_known,p_proof,
    clock_timestamp(),p_action,p_token,case when p_action<>'review' then 'original_event_record' end,
    case when p_action<>'review' then 'Fixture record '||p_entry end)
$$;
create function pg_temp.expect_error(p_sql text,p_state text,p_hint text default null) returns void language plpgsql as $$
declare hint text;
begin
  begin execute p_sql;
  exception when others then
    get stacked diagnostics hint=pg_exception_hint;
    if sqlstate=p_state and (p_hint is null or hint=p_hint) then return; end if;
    raise;
  end;
  raise exception 'Expected % from %',p_state,p_sql;
end $$;

do $$declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(role_name,'public.review_admin_competition_handover_roster(bigint,uuid,uuid,text,timestamptz,jsonb)',
      'execute')=(role_name='service_role');
    assert has_function_privilege(role_name,'public.record_admin_competition_handover_roster_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb)',
      'execute')=(role_name='service_role');
    assert has_function_privilege(role_name,'public.record_admin_competition_handover_export_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb,text)',
      'execute')=(role_name='service_role');
    assert has_function_privilege(role_name,'public.confirm_admin_event_competition_handover_export(bigint,text,text,text)',
      'execute')=(role_name='authenticated');
    assert not has_function_privilege(role_name,'private.confirm_admin_event_competition_handover(bigint,text,text,text)','execute');
    assert not has_function_privilege(role_name,'private.admin_competition_handover_roster_state(bigint,uuid,uuid,text,jsonb)','execute');
    assert not has_table_privilege(role_name,'private.event_competition_handover_clearances','SELECT,INSERT,UPDATE,DELETE');
    assert not has_table_privilege(role_name,'private.event_competition_handovers','SELECT,INSERT,UPDATE,DELETE');
  end loop;
  assert private.admin_competition_handover_export_token(repeat('a',64),repeat('b',64))
    ='19e699796216ff9522f7858a62c7d241d7fa48e00e9fa17d2a8b3af058b17757';
end $$;

set role authenticated;
select set_config('fixture.actor',pg_temp.actor_id()::text,false);
select set_config('fixture.session',pg_temp.session_id()::text,false);
set fixture.email='platform-a@fixture.invalid';
select set_config('fixture.event_1',public.review_admin_event_competition_handover(1)->>'reviewToken',false);
select set_config('fixture.event_2',public.review_admin_event_competition_handover(2)->>'reviewToken',false);
select pg_temp.expect_error($q$select pg_temp.roster_review(pg_temp.roster())$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.record_export(pg_temp.roster(),repeat('f',64),repeat('a',64))$q$,'42501');
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(1,current_setting('fixture.event_1'))$q$,'40001');
do $$begin assert public.confirm_admin_event_competition_handover(31,repeat('f',64))->>'state'='complete'; end $$;
reset role;

set role service_role;
select pg_temp.expect_error($q$select pg_temp.roster_review(pg_temp.roster())$q$,'40001','roster_mismatch');
do $$declare reviewed jsonb; changed jsonb; added_class jsonb;
begin
  assert pg_temp.guest('501','102','R000000003',repeat('b',64),'link',
    pg_temp.guest('501','102','R000000003',repeat('b',64))->>'reviewToken')->>'state'='linked';
  assert pg_temp.guest('503','301','R000000008',repeat('c',64),'link',
    pg_temp.guest('503','301','R000000008',repeat('c',64))->>'reviewToken')->>'state'='linked';
  reviewed:=pg_temp.roster_review(pg_temp.roster());
  assert reviewed-'rosterToken'='{"eventId":"1","providerId":"8001","pairs":3,"reviewedGuests":1}'::jsonb;
  assert (reviewed->>'rosterToken') ~ '^[a-f0-9]{64}$';
  assert pg_temp.roster_review(pg_temp.roster(true))=reviewed;
  assert pg_temp.roster_review(pg_temp.roster(),p_actor=>2,p_session=>2)->>'rosterToken'<>reviewed->>'rosterToken';
  assert pg_temp.roster_review(pg_temp.roster(),p_actor=>1,p_session=>11)->>'rosterToken'<>reviewed->>'rosterToken';
  perform set_config('fixture.roster',reviewed->>'rosterToken',false);
  added_class:=jsonb_build_object('classId','503','totalEntries',1,'entries',jsonb_build_array(jsonb_build_object('entryId','301',
    'players',jsonb_build_array('R000000008',null),'guestProof',repeat('c',64),'guestIdentity',repeat('f',64))));
  changed:=jsonb_build_object('totalPeople',8,'classes',(pg_temp.roster()->'classes')||jsonb_build_array(added_class));
  assert pg_temp.roster_review(changed)->>'reviewedGuests'='2';
  changed:=jsonb_set(jsonb_set(changed,'{classes,2,entries,0,guestIdentity}',to_jsonb(repeat('e',64))),'{totalPeople}','7');
  perform pg_temp.expect_error(format('select pg_temp.roster_review(%L)',changed),'40001','roster_mismatch');
  changed:=jsonb_set(jsonb_set(pg_temp.roster(),'{classes,0,totalEntries}','3'),'{classes,0,entries}',(pg_temp.roster()#>'{classes,0,entries}')||
    '[{"entryId":"103","players":["R000000003","R000000004"],"guestProof":null,"guestIdentity":null}]'::jsonb);
  changed:=jsonb_set(changed,'{totalPeople}','6');
  perform pg_temp.expect_error(format('select pg_temp.roster_review(%L)',changed),'40001','roster_mismatch');
end $$;
select pg_temp.expect_error($q$select pg_temp.roster_review(pg_temp.roster(),p_actor=>3,p_session=>3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.roster_review(pg_temp.roster(),p_session=>2)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.roster_review(pg_temp.roster(),p_provider=>'8002')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.roster_review(pg_temp.roster(),p_checked=>clock_timestamp()-interval '2 minutes')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.roster_review(pg_temp.roster(),p_checked=>clock_timestamp()+interval '6 seconds')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.roster_review(jsonb_set(pg_temp.roster(),'{totalPeople}','5'))$q$,'40001','roster_mismatch');
select pg_temp.expect_error($q$select pg_temp.roster_review(jsonb_set(pg_temp.roster(),'{classes,1,classId}','"507"'))$q$,'40001','roster_mismatch');
select pg_temp.expect_error($q$select pg_temp.roster_review(jsonb_set(pg_temp.roster(),'{classes,0,entries,0,players,1}','"R000000007"'))$q$,'40001','roster_mismatch');
select pg_temp.expect_error($q$select pg_temp.roster_review(jsonb_set(pg_temp.roster(),'{classes,0,entries,0,entryId}','"102"'))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.roster_review(jsonb_set(pg_temp.roster(),'{classes,0,entries,1,guestIdentity}','null'))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.record_clearance(pg_temp.roster(),repeat('f',64))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.record_export(pg_temp.roster(),repeat('f',64),repeat('a',64))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.record_export(pg_temp.roster(),current_setting('fixture.roster'),repeat('A',64))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.record_export(pg_temp.roster(),current_setting('fixture.roster'),null)$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.record_export(pg_temp.roster(),current_setting('fixture.roster'),repeat('a',64),p_session=>2)$q$,'42501');
do $$begin assert pg_temp.record_export(pg_temp.roster(true),current_setting('fixture.roster'),repeat('a',64)); end $$;
reset role;
do $$begin
  assert (select roster_export_digest=repeat('a',64) from private.event_competition_handover_clearances where event_id=1);
end $$;
set role authenticated;
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(1,current_setting('fixture.event_1'))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('a',64),repeat('f',64))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('b',64))$q$,'40001');
set fixture.session='94000000-0000-4000-8000-000000000011';
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('a',64))$q$,'40001');
select set_config('fixture.session',pg_temp.session_id()::text,false);
reset role;
set role service_role;
do $$begin assert pg_temp.record_clearance(pg_temp.roster(),current_setting('fixture.roster')); end $$;
reset role;
do $$begin
  assert (select roster is not null and roster_export_digest is null from private.event_competition_handover_clearances where event_id=1);
end $$;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('a',64))$q$,'40001');
reset role;
set role service_role;
do $$declare same_checked timestamptz:=clock_timestamp();
begin
  assert pg_temp.record_export(pg_temp.roster(true),current_setting('fixture.roster'),repeat('a',64),p_checked=>same_checked);
  assert pg_temp.record_export(pg_temp.roster(true),current_setting('fixture.roster'),repeat('c',64),p_checked=>same_checked);
end $$;
reset role;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('a',64))$q$,'40001');
reset role;

update public.event_registrations set partner_name='Different local binding' where id='b0000000-0000-4000-8000-000000000001';
set role service_role;
select pg_temp.expect_error($q$select pg_temp.record_clearance(pg_temp.roster(),current_setting('fixture.roster'))$q$,'40001');
reset role;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('c',64))$q$,'40001');
reset role;
update public.event_registrations set partner_name='Fixture partner 2' where id='b0000000-0000-4000-8000-000000000001';

set role service_role;
do $$begin
  assert pg_temp.guest('501','102','R000000003',repeat('b',64),'revoke',
    pg_temp.guest('501','102','R000000003',repeat('b',64))->>'reviewToken')->>'state'='ready';
end $$;
reset role;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('c',64))$q$,'40001','roster_mismatch');
reset role;
set role service_role;
do $$declare reviewed jsonb; empty_scope jsonb; same_checked timestamptz:=clock_timestamp();
begin
  assert pg_temp.guest('501','102','R000000003',repeat('b',64),'link',
    pg_temp.guest('501','102','R000000003',repeat('b',64))->>'reviewToken')->>'state'='linked';
  reviewed:=pg_temp.roster_review(pg_temp.roster());
  assert reviewed->>'rosterToken'<>current_setting('fixture.roster');
  assert pg_temp.record_export(pg_temp.roster(),reviewed->>'rosterToken',repeat('b',64));
  perform set_config('fixture.roster',reviewed->>'rosterToken',false);
  empty_scope:='{"totalPeople":2,"classes":[{"classId":"601","totalEntries":1,"entries":[{"entryId":"1",
    "players":["R000000001","R000000002"],"guestProof":null,"guestIdentity":null}]}]}'::jsonb;
  assert pg_temp.record_export(empty_scope,pg_temp.roster_review(empty_scope,2,'8002')->>'rosterToken',repeat('c',64),2,'8002',same_checked);
  assert public.record_admin_competition_handover_clearance(2,pg_temp.actor_id(),pg_temp.session_id(),current_setting('fixture.event_2'),'8002',same_checked);
end $$;
reset role;
do $$begin
  assert (select roster is null and roster_token is null and roster_export_digest is null
    from private.event_competition_handover_clearances where event_id=2);
  assert (select roster is not null and roster_token=current_setting('fixture.roster') and roster_export_digest=repeat('b',64)
    from private.event_competition_handover_clearances where event_id=1);
  assert not exists(select from private.event_competition_handovers where event_id=1);
end $$;

select dblink_connect('handover_roster_writer',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('handover_roster_writer','begin');
select dblink_exec('handover_roster_writer',$$update public.event_registrations set partner_name='Competing update'
  where id='b0000000-0000-4000-8000-000000000001'$$);
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('b',64))$q$,'40001');
reset role;
select dblink_exec('handover_roster_writer','rollback');
select dblink_disconnect('handover_roster_writer');

set role authenticated;
do $$declare receipt jsonb;
begin
  assert public.confirm_admin_event_competition_handover(2,current_setting('fixture.event_2'))->>'state'='complete';
  receipt:=pg_temp.confirm_export(repeat('b',64));
  assert receipt->>'state'='complete' and receipt->>'providerId'='8001';
  assert not receipt ?| array['roster_export_digest','roster_export_token'];
  assert not receipt::text like '%'||repeat('b',64)||'%';
  assert pg_temp.confirm_export(repeat('b',64))=receipt;
end $$;
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(1,current_setting('fixture.event_1'))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('b',64),repeat('f',64))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.confirm_export(repeat('c',64))$q$,'40001');
reset role;
set role service_role;
do $$begin
  assert pg_temp.record_clearance(pg_temp.roster(),current_setting('fixture.roster'));
  assert pg_temp.record_export(pg_temp.roster(),current_setting('fixture.roster'),repeat('b',64));
end $$;
select pg_temp.expect_error($q$select pg_temp.record_export(pg_temp.roster(),current_setting('fixture.roster'),repeat('c',64))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.record_export(pg_temp.roster(),repeat('f',64),repeat('b',64))$q$,'40001');
reset role;

do $$begin
  assert (select rankedin_id is null and rankedin_url is null from public.calendar where id=1);
  assert (select roster_export_digest=repeat('b',64) from private.event_competition_handovers where event_id=1);
  assert (select roster_export_token=pg_temp.export_token(current_setting('fixture.roster'),repeat('b',64))
    from private.event_competition_handovers where event_id=1);
  assert (select roster_export_digest is null from private.event_competition_handovers where event_id=2);
  assert (select roster_export_digest is null from private.event_competition_handovers where event_id=31);
  assert (select to_jsonb(c)-array['rankedin_id','rankedin_url'] from public.calendar c where id=1)=(select data from original_event);
  assert not exists(select from private.event_competition_handover_clearances where event_id in (1,2));
  assert not exists((select * from public.event_registrations except select * from original_registrations)
    union all (select * from original_registrations except select * from public.event_registrations));
  assert not exists((select * from public.players except select * from original_players)
    union all (select * from original_players except select * from public.players));
  assert not exists((select * from public.payments except select * from original_payments)
    union all (select * from original_payments except select * from public.payments));
end $$;
select 'Populated RankedIn roster reviewed and rechecked atomically before handover' as result;

-- The transfer reuses the production team counter and native capacity trigger.
alter table public.tournament_divisions add column entry_limit integer;
alter table public.event_registrations add column division text,add column full_name text,add column registered_by text,
  add column partner_payment_status text,add column payment_method text,
  add unique(event_id,email,division);
alter table public.payments add column payment_type text,add column payment_method text,add column status text,add column metadata jsonb,
  add column player_id bigint,add column is_test boolean;
alter table public.tournament_confirmations add column players_confirmed_at timestamptz,add column players_fingerprint text,
  add column seeds_confirmed_at timestamptz,add column revision integer default 0,add column updated_by uuid;
create table public.tournament_schedules(event_id bigint,status text,published_revision integer);
create table public.tournament_finalisations(event_id bigint,division_id uuid);
create table public.tournament_participants(id uuid,event_id bigint,class_name text,email text,profile_id bigint,is_paid boolean,is_test boolean);
create table public.tournament_audit(event_id bigint,action text,details jsonb,actor uuid);
create table private.event_checkout_holds(id uuid default gen_random_uuid(),event_id bigint,division_id uuid,division text,email text,
  payload jsonb,state text,expires_at timestamptz);
create function private.canonical_entry_contact(p_email text,p_event bigint) returns text language sql immutable as $$select p_email$$;
\ir ../supabase/migrations/20261019050830_division_team_capacity.sql
\ir ../supabase/migrations/20261204072028_transfer_reviewed_rankedin_roster_pairs.sql
do $$begin
  assert not has_function_privilege('service_role',
    'public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text)','execute');
end $$;
\ir ../supabase/migrations/20261204072118_protect_rankedin_roster_transfer_registration_triggers.sql
do $$begin
  assert has_function_privilege('service_role',
    'public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text)','execute');
end $$;

create function pg_temp.transfer_division(p_division integer) returns uuid language sql immutable as $$
  select ('a0000000-0000-4000-8000-'||lpad(p_division::text,12,'0'))::uuid
$$;
insert into public.calendar(id,event_name,slug,rankedin_id) values(40,'Transfer fixture','transfer-fixture','8040');
insert into public.tournament_divisions(id,event_id,rankedin_class_id,name,entry_limit) values
  (pg_temp.transfer_division(40),40,'710','Open',5),(pg_temp.transfer_division(41),40,'711','At capacity',1),
  (pg_temp.transfer_division(42),40,'712','Mixed',2),(pg_temp.transfer_division(43),40,'713','Finance review',null),
  (pg_temp.transfer_division(44),40,null,'4M only',null);
insert into public.players
select i,'Player '||i,'player'||i||'@fixture.invalid',true,'player','R'||lpad(i::text,9,'0')
from generate_series(11,21) i;
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_email,partner_name,status,is_test,payment_status)
select gen_random_uuid(),40,pg_temp.transfer_division(d),name,'Player '||owner,'player'||owner||'@fixture.invalid',
  'player'||partner||'@fixture.invalid','Player '||partner,status,false,'paid'
from (values (40,'Open',1,2,'registered'),(40,'Open',8,9,'withdrawn'),(40,'Open',10,null,'registered'),
  (43,'Finance review',20,21,'registered'),
  (44,'4M only',16,17,'registered')) v(d,name,owner,partner,status);
insert into private.event_checkout_holds(event_id,division_id,division,email,payload,state,expires_at)
values(40,pg_temp.transfer_division(40),'Open','player6@fixture.invalid','{"email":"player6@fixture.invalid"}','active',clock_timestamp()+interval '10 minutes'),
  (40,null,' at Capacity ','player12@fixture.invalid','{"email":"player12@fixture.invalid"}','active',clock_timestamp()+interval '10 minutes');
insert into public.payments(event_id,amount,receipt,payment_type,status,metadata,player_id,is_test)
values(40,350,'other-division','event_entry_fee','success',
    jsonb_build_object('registration_rows',jsonb_build_array(jsonb_build_object('event_id',40,'division_id',pg_temp.transfer_division(43),'email','player3@fixture.invalid'))),3,false),
  (40,175,'unallocated','event_entry_fee','success','{"registrant_email":"player18@fixture.invalid"}',18,false);
insert into public.tournament_confirmations(event_id,division_id,players_confirmed_at,players_fingerprint,seeds_confirmed_at,revision)
select 40,pg_temp.transfer_division(d),now(),'saved',now(),5 from generate_series(40,43) d;
set role service_role;
do $$declare review jsonb; linked jsonb;
begin
  review:=public.review_admin_event_roster_guest(40,pg_temp.actor_id(),pg_temp.session_id(),'8040','713','402',
    'R000000020',repeat('e',64),clock_timestamp());
  linked:=public.review_admin_event_roster_guest(40,pg_temp.actor_id(),pg_temp.session_id(),'8040','713','402',
    'R000000020',repeat('e',64),clock_timestamp(),'link',review->>'reviewToken','original_event_record','Fixture roster 402');
  assert linked->>'state'='linked';
end $$;
reset role;

create function pg_temp.transfer_roster() returns jsonb language sql immutable as $$
  with paired as (
    select class_id,jsonb_agg(jsonb_build_object('entryId',entry_id::text,'players',jsonb_build_array(
      'R'||lpad(player_one::text,9,'0'),'R'||lpad(player_two::text,9,'0')),
      'guestProof',case entry_id when 103 then repeat('a',64) when 402 then repeat('e',64) end,
      'guestIdentity',case entry_id when 103 then repeat('b',64) when 402 then repeat('f',64) end) order by entry_id) entries
    from (values (710,101,1,2),(710,102,3,4),(710,103,5,null),(710,104,6,7),(710,105,8,9),(710,106,10,11),
      (711,201,14,15),(712,301,16,17),(713,401,18,19),(713,402,20,null)) v(class_id,entry_id,player_one,player_two)
    group by class_id
  )
  select jsonb_build_object('totalPeople',20,'classes',jsonb_agg(
    jsonb_build_object('classId',class_id::text,'totalEntries',jsonb_array_length(entries),'entries',entries) order by class_id)) from paired
$$;
create function pg_temp.review_transfer(p_digest text default repeat('d',64),p_roster jsonb default pg_temp.transfer_roster(),
  p_actor integer default 1,p_session integer default 1,p_checked timestamptz default clock_timestamp())
returns jsonb language sql as $$
  select public.review_admin_competition_roster_transfer(40,pg_temp.actor_id(p_actor),pg_temp.session_id(p_session),'8040',p_checked,p_roster,p_digest)
$$;
create function pg_temp.apply_transfer(p_token text,p_digest text default repeat('d',64),p_session integer default 1)
returns jsonb language sql as $$
  select public.apply_admin_competition_roster_transfer(40,pg_temp.actor_id(),pg_temp.session_id(p_session),'8040',
    clock_timestamp(),pg_temp.transfer_roster(),p_digest,p_token)
$$;
create function pg_temp.read_transfer(p_token text,p_digest text default repeat('d',64),p_session integer default 1)
returns jsonb language sql as $$
  select public.read_admin_competition_roster_transfer_receipt(40,pg_temp.actor_id(),pg_temp.session_id(p_session),'8040',p_token,p_digest)
$$;

do $$declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(r,'public.review_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text)','execute')=(r='service_role');
    assert has_function_privilege(r,'public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text)','execute')=(r='service_role');
    assert has_function_privilege(r,'public.read_admin_competition_roster_transfer_receipt(bigint,uuid,uuid,text,text,text)','execute')=(r='service_role');
    assert not has_table_privilege(r,'private.competition_roster_transfer_receipts','select');
  end loop;
end $$;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.review_transfer(p_actor=>3,p_session=>3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review_transfer(p_actor=>4,p_session=>4)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review_transfer(p_roster=>jsonb_set(pg_temp.transfer_roster(),'{totalPeople}','9'))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review_transfer(p_checked=>clock_timestamp()-interval '3 minutes')$q$,'40001');
do $$declare review jsonb;
begin
  review:=pg_temp.review_transfer();
  assert review->>'eventId'='40' and review->>'providerId'='8040';
  assert review->>'existing'='2' and review->>'blocked'='6', review::text;
  assert review->'entries'='[
    {"classId":"710","entryId":"102","divisionName":"Open","players":["Player 3","Player 4"]},
    {"classId":"712","entryId":"301","divisionName":"Mixed","players":["Player 16","Player 17"]}
  ]'::jsonb, review::text;
  assert not review::text like '%@fixture.invalid%' and not review ? 'registrations';
  assert review->>'transferToken'<>pg_temp.review_transfer(null)->>'transferToken';
  assert pg_temp.read_transfer(review->>'transferToken') is null;
  perform set_config('fixture.transfer',review->>'transferToken',false);
end $$;
select pg_temp.expect_error($q$select pg_temp.apply_transfer(current_setting('fixture.transfer'),repeat('f',64))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.apply_transfer(current_setting('fixture.transfer'),p_session=>11)$q$,'40001');
reset role;

update public.players set name='Changed local name' where id=3;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.apply_transfer(current_setting('fixture.transfer'))$q$,'40001');
reset role;
update public.players set name='Player 3' where id=3;

select dblink_connect('transfer_checkout_writer',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('transfer_checkout_writer','begin');
select dblink_exec('transfer_checkout_writer',$$update public.payments set status='refunded' where receipt='unallocated'$$);
set role service_role;
select pg_temp.expect_error($q$select pg_temp.apply_transfer(current_setting('fixture.transfer'))$q$,'40001');
reset role;
select dblink_exec('transfer_checkout_writer','rollback');
select dblink_disconnect('transfer_checkout_writer');

create temporary table transfer_before_registrations as select * from public.event_registrations;
create temporary table transfer_before_payment as select * from public.payments;
create temporary table transfer_before_holds as select * from private.event_checkout_holds;
set role service_role;
do $$declare receipt jsonb; review jsonb;
begin
  receipt:=pg_temp.apply_transfer(current_setting('fixture.transfer'));
  assert receipt='{"eventId":"40","providerId":"8040","transferred":2,"remaining":6}'::jsonb;
  assert pg_temp.read_transfer(current_setting('fixture.transfer'))=receipt;
  assert pg_temp.read_transfer(current_setting('fixture.transfer'),null) is null;
  assert pg_temp.read_transfer(current_setting('fixture.transfer'),p_session=>11) is null;
  assert pg_temp.apply_transfer(current_setting('fixture.transfer'))=receipt;
  review:=pg_temp.review_transfer();
  assert review->>'existing'='4' and review->>'blocked'='6' and jsonb_array_length(review->'entries')=0;
end $$;
reset role;

do $$begin
  assert (select rankedin_id from public.calendar where id=40)='8040';
  assert not exists(select from private.event_competition_handovers where event_id=40);
  assert not exists(select * from transfer_before_registrations except select * from public.event_registrations);
  assert (select count(*) from (select * from public.event_registrations except select * from transfer_before_registrations) added)=4;
  assert not exists((select * from transfer_before_payment except select * from public.payments)
    union all (select * from public.payments except select * from transfer_before_payment));
  assert not exists((select * from transfer_before_holds except select * from private.event_checkout_holds)
    union all (select * from private.event_checkout_holds except select * from transfer_before_holds));
  assert (select count(*) from public.event_registrations a join public.event_registrations b
    on a.event_id=b.event_id and a.division_id=b.division_id and a.email=b.partner_email and b.email=a.partner_email
    where a.event_id=40 and a.payment_status='pending' and b.payment_status='pending'
      and a.partner_payment_status='pending' and a.registered_by='platform-a@fixture.invalid'
      and a.payment_method is null and not a.is_test)=4;
  assert (select count(*) from public.tournament_confirmations where event_id=40
    and players_confirmed_at is null and seeds_confirmed_at is null and revision=6)=2;
  assert (select count(*) from public.tournament_confirmations where event_id=40
    and players_confirmed_at is not null and seeds_confirmed_at is not null and revision=5)=2;
  assert (select count(*) from private.competition_roster_transfer_receipts where event_id=40
    and export_digest=repeat('d',64) and jsonb_array_length(pairs)=2)=1;
  assert (select count(*) from public.tournament_audit where event_id=40 and action='registration.rankedin_transfer')=1;
end $$;
select pg_temp.expect_error($q$
  insert into public.payments(event_id,amount,receipt,payment_type,payment_method,status,metadata,player_id)
  select 40,350,'too-early','event_entry_fee','paystack','pending',
    jsonb_build_object('source','native_entry_balance','registration_id',r.id),3
  from public.event_registrations r where r.event_id=40 and r.division_id=pg_temp.transfer_division(40)
    and r.email='player3@fixture.invalid'
$q$,'23514');
select 'Reviewed RankedIn-only pairs transferred atomically as pending native entries' as result;

-- Nationals-sized synthetic pairs exercise one reviewed transaction at the
-- exact native caps. They use their own event, accounts and receipt.
insert into public.calendar(id,event_name,slug,rankedin_id) values(50,'Nationals-sized transfer','nationals-sized-transfer','8050');
insert into public.tournament_divisions(id,event_id,rankedin_class_id,name,entry_limit)
select pg_temp.transfer_division(class_id),50,class_id::text,'Fixture division '||class_id,capacity
from (values (751,19),(752,10),(753,47),(754,25)) divisions(class_id,capacity);
insert into public.players
select i,'Synthetic player '||i,'synthetic'||i||'@fixture.invalid',true,'player','R'||lpad(i::text,9,'0')
from generate_series(1001,1202) i;
create function pg_temp.nationals_transfer_roster() returns jsonb language sql immutable as $$
  with source as (
    select class_id,first_entry+place entry_id,1001+2*(first_entry+place) player_one,1002+2*(first_entry+place) player_two
    from (values (751,19,0),(752,10,19),(753,47,29),(754,25,76)) divisions(class_id,capacity,first_entry)
    cross join lateral generate_series(0,capacity-1) place
  ), paired as (
    select class_id,jsonb_agg(jsonb_build_object('entryId',(entry_id+1)::text,'players',jsonb_build_array(
      'R'||lpad(player_one::text,9,'0'),'R'||lpad(player_two::text,9,'0')),'guestProof',null,'guestIdentity',null)
      order by entry_id) entries
    from source group by class_id
  )
  select jsonb_build_object('totalPeople',202,'classes',jsonb_agg(
    jsonb_build_object('classId',class_id::text,'totalEntries',jsonb_array_length(entries),'entries',entries) order by class_id)) from paired
$$;
set role service_role;
do $$declare checked jsonb; receipt jsonb;
begin
  checked:=public.review_admin_competition_roster_transfer(50,pg_temp.actor_id(),pg_temp.session_id(),'8050',
    clock_timestamp(),pg_temp.nationals_transfer_roster(),null);
  assert checked->>'existing'='0' and checked->>'blocked'='0' and jsonb_array_length(checked->'entries')=101;
  receipt:=public.apply_admin_competition_roster_transfer(50,pg_temp.actor_id(),pg_temp.session_id(),'8050',
    clock_timestamp(),pg_temp.nationals_transfer_roster(),null,checked->>'transferToken');
  assert receipt='{"eventId":"50","providerId":"8050","transferred":101,"remaining":0}'::jsonb;
  assert public.read_admin_competition_roster_transfer_receipt(50,pg_temp.actor_id(),pg_temp.session_id(),'8050',
    checked->>'transferToken',null)=receipt;
  assert public.review_admin_competition_handover_roster(50,pg_temp.actor_id(),pg_temp.session_id(),'8050',
    clock_timestamp(),pg_temp.nationals_transfer_roster())->>'pairs'='101';
end $$;
reset role;
do $$begin
  assert (select count(*) from public.event_registrations where event_id=50 and status='registered' and payment_status='pending')=202;
  assert not exists(select from public.payments where event_id=50);
  assert not exists(select from private.rankedin_transfer_registration_context);
end $$;
select 'Nationals-sized transfer loaded and verified 101 pairs across four capped divisions' as result;

-- External registration remains visible through RankedIn during staging.
alter table public.calendar add column allow_payments_after_close boolean default true,
  add column registration_opens_at timestamptz;
alter table public.tournament_divisions add column entries_close_at timestamptz;
alter table public.tournament_participants add column metadata jsonb;
create function private.sync_verified_registration_participant() returns trigger
language plpgsql security definer as $$
begin
  if exists(select from public.calendar where id=new.event_id and is_manual is false) then
    update public.tournament_participants p set is_paid=(new.payment_status='paid'),
      metadata=coalesce(p.metadata,'{}')||jsonb_build_object('registration_id',new.id)
    where p.event_id=new.event_id and p.email=new.email and p.class_name=new.division;
  end if;
  return new;
end $$;
create trigger sync_verified_registration_participant after insert or update on public.event_registrations
for each row execute function private.sync_verified_registration_participant();
\ir ../supabase/migrations/20261204074400_external_rankedin_tournament_handover.sql
\ir ../supabase/migrations/20261204092203_review_external_rankedin_handover_readiness.sql

insert into public.calendar(id,event_name,slug,rankedin_id,rankedin_url,is_manual,description,entry_fee,
  registration_closes_at,registration_opens_at)
values (60,'External pre-play','external-pre-play','8060','https://www.rankedin.com/en/tournament/8060/external',false,'Keep this',210,
  clock_timestamp()+interval '5 days',clock_timestamp()+interval '3 days'),
  (61,'External empty','external-empty','8061',null,null,null,0,null,null),
  (62,'4M-owned registration','4m-owned-registration','8062',null,true,null,195,
    clock_timestamp()+interval '5 days',null);
insert into public.tournament_divisions(id,event_id,rankedin_class_id,name,entry_limit,entries_close_at,is_active)
values (pg_temp.transfer_division(60),60,'801','External Open',4,clock_timestamp()+interval '4 days',true),
  (pg_temp.transfer_division(61),61,'802','Empty',4,null,true),
  (pg_temp.transfer_division(62),60,'803','Inactive',4,clock_timestamp()+interval '4 days',false),
  (pg_temp.transfer_division(63),62,'804','Native',4,null,true);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_email,partner_name,status,is_test,payment_status)
values ('b0000000-0000-4000-8000-000000000060',60,pg_temp.transfer_division(60),'External Open','Player 1',
  'player1@fixture.invalid','player2@fixture.invalid','Player 2','registered',false,'paid');
insert into public.tournament_participants(id,event_id,class_name,email,profile_id,is_paid,is_test,metadata)
values ('c0000000-0000-4000-8000-000000000060',60,'External Open','player1@fixture.invalid',1,true,false,'{"source":"rankedin"}'),
  ('c0000000-0000-4000-8000-000000000061',60,'External Open','player3@fixture.invalid',3,false,false,'{"source":"rankedin"}'),
  ('c0000000-0000-4000-8000-000000000062',61,'Empty','unresolved@fixture.invalid',null,false,false,'{"source":"rankedin"}');
create temporary table external_original_event as
select to_jsonb(c)-array['is_manual','rankedin_id','rankedin_url','registration_closes_at','registration_opens_at','allow_payments_after_close'] data
from public.calendar c where c.id=60;
create temporary table staged_original_participants as select * from public.tournament_participants where event_id=60;
create function pg_temp.external_roster() returns jsonb language sql immutable as $$
  select '{"totalPeople":4,"classes":[{"classId":"801","totalEntries":2,"entries":[
    {"entryId":"91","players":["R000000001","R000000002"],"guestProof":null,"guestIdentity":null},
    {"entryId":"92","players":["R000000003","R000000004"],"guestProof":null,"guestIdentity":null}
  ]}]}'::jsonb
$$;
create function pg_temp.external_clearance(p_event bigint,p_review text,p_roster jsonb default null,p_checked timestamptz default clock_timestamp(),
  p_export_digest text default null)
returns boolean language plpgsql as $$
declare provider text:= (8000+p_event)::text; roster_token text;
begin
  if p_roster is not null then
    roster_token:=public.review_admin_competition_handover_roster(
      p_event,pg_temp.actor_id(),pg_temp.session_id(),provider,p_checked,p_roster)->>'rosterToken';
  end if;
  return public.record_admin_external_competition_handover_clearance(
    p_event,pg_temp.actor_id(),pg_temp.session_id(),provider,p_checked,p_review,roster_token,p_roster,p_export_digest,p_checked
  );
end $$;
create function pg_temp.external_readiness(p_event bigint,p_review text,p_roster jsonb default null)
returns boolean language plpgsql as $$
declare provider text:=(8000+p_event)::text; checked_at timestamptz:=clock_timestamp(); roster_token text;
begin
  if p_roster is not null then
    roster_token:=public.review_admin_competition_handover_roster(
      p_event,pg_temp.actor_id(),pg_temp.session_id(),provider,checked_at,p_roster)->>'rosterToken';
  end if;
  return public.review_admin_external_competition_handover_readiness(
    p_event,pg_temp.actor_id(),pg_temp.session_id(),provider,p_review,checked_at,checked_at,roster_token,p_roster);
end $$;
do $$declare signature text:='public.review_admin_external_competition_handover_readiness(bigint,uuid,uuid,text,text,timestamptz,timestamptz,text,jsonb)';
begin
  assert not has_function_privilege('anon',signature,'execute');
  assert not has_function_privilege('authenticated',signature,'execute');
  assert has_function_privilege('service_role',signature,'execute');
end $$;
set role authenticated;
select set_config('fixture.actor',pg_temp.actor_id()::text,false),
  set_config('fixture.session',pg_temp.session_id()::text,false),
  set_config('fixture.email','platform-a@fixture.invalid',false);
select set_config('fixture.external_review',public.review_admin_event_competition_handover(60)->>'reviewToken',false);
select set_config('fixture.external_empty_review',public.review_admin_event_competition_handover(61)->>'reviewToken',false);
select set_config('fixture.native_review',public.review_admin_event_competition_handover(62)->>'reviewToken',false);
do $$begin
  assert public.review_admin_event_competition_handover(60)->>'registrationSource'='rankedin';
  assert current_setting('fixture.external_review') ~ '^[a-f0-9]{64}$';
  assert public.get_public_event_competition_handover('8060') is null;
end $$;
select pg_temp.expect_error($q$update public.calendar set is_manual=true where id=60$q$,'23514');
select pg_temp.expect_error($q$update public.calendar set rankedin_id='' where id=61$q$,'23514');
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(60,current_setting('fixture.external_review'))$q$,'40001');
reset role;

set role service_role;
select pg_temp.expect_error($q$select public.review_admin_competition_roster_transfer(
  60,pg_temp.actor_id(),pg_temp.session_id(),'8060',clock_timestamp(),pg_temp.external_roster(),null)$q$,'40001');
select pg_temp.expect_error($q$select public.record_admin_competition_handover_clearance(
  61,pg_temp.actor_id(),pg_temp.session_id(),current_setting('fixture.external_empty_review'),'8061',clock_timestamp())$q$,'40001');
select pg_temp.expect_error($q$select public.review_admin_external_competition_roster_transfer(
  60,pg_temp.actor_id(),pg_temp.session_id(),'8060',clock_timestamp(),pg_temp.external_roster(),null,null)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  61,current_setting('fixture.external_empty_review'),null,clock_timestamp()-interval '3 minutes')$q$,'40001');
do $$declare checked_at timestamptz:=clock_timestamp(); review jsonb; receipt jsonb;
begin
  review:=public.review_admin_external_competition_roster_transfer(
    60,pg_temp.actor_id(),pg_temp.session_id(),'8060',checked_at,pg_temp.external_roster(),null,checked_at);
  assert review->>'existing'='1' and review->>'blocked'='0' and jsonb_array_length(review->'entries')=1,review::text;
  perform pg_temp.expect_error(format(
    'select public.apply_admin_competition_roster_transfer(60,pg_temp.actor_id(),pg_temp.session_id(),%L,clock_timestamp(),pg_temp.external_roster(),null,%L)',
    '8060',review->>'transferToken'),'40001');
  receipt:=public.apply_admin_external_competition_roster_transfer(
    60,pg_temp.actor_id(),pg_temp.session_id(),'8060',checked_at,pg_temp.external_roster(),null,review->>'transferToken',checked_at);
  assert receipt='{"eventId":"60","providerId":"8060","transferred":1,"remaining":0}'::jsonb;
end $$;
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  60,current_setting('fixture.external_review'),pg_temp.external_roster())$q$,'40001','registration_payment_review');
select pg_temp.expect_error($q$select pg_temp.external_readiness(
  60,current_setting('fixture.external_review'),pg_temp.external_roster())$q$,'40001','registration_payment_review');
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  61,current_setting('fixture.external_empty_review'))$q$,'40001','registration_roster_review');
select pg_temp.expect_error($q$select pg_temp.external_readiness(
  61,current_setting('fixture.external_empty_review'))$q$,'40001','registration_roster_review');
select pg_temp.expect_error($q$select pg_temp.external_readiness(
  62,current_setting('fixture.native_review'))$q$,'40001');
select pg_temp.expect_error($q$select public.review_admin_external_competition_handover_readiness(
  61,pg_temp.actor_id(),pg_temp.session_id(),'8060',current_setting('fixture.external_empty_review'),
  statement_timestamp(),statement_timestamp(),null,null)$q$,'40001');
select pg_temp.expect_error($q$select public.review_admin_external_competition_handover_readiness(
  61,pg_temp.actor_id(),pg_temp.session_id(),'8061',current_setting('fixture.external_empty_review'),
  statement_timestamp()-interval '3 minutes',statement_timestamp()-interval '3 minutes',null,null)$q$,'40001');
select pg_temp.expect_error($q$select public.review_admin_external_competition_handover_readiness(
  61,pg_temp.actor_id(),'94000000-0000-4000-8000-000000000002','8061',current_setting('fixture.external_empty_review'),
  statement_timestamp(),statement_timestamp(),null,null)$q$,'42501');
select pg_temp.expect_error($q$select public.review_admin_external_competition_handover_readiness(
  60,pg_temp.actor_id(),pg_temp.session_id(),'8060',current_setting('fixture.external_review'),
  statement_timestamp(),statement_timestamp(),repeat('b',64),pg_temp.external_roster())$q$,'40001','roster_mismatch');
select public.record_admin_competition_handover_clearance(
  62,pg_temp.actor_id(),pg_temp.session_id(),current_setting('fixture.native_review'),'8062',clock_timestamp());
reset role;

do $$begin
  assert (select is_manual is false and rankedin_id='8060' from public.calendar where id=60);
  assert (select count(*) from public.event_registrations where event_id=60 and payment_status='pending')=2;
  assert not exists(select from private.event_competition_handovers where event_id=60);
  assert not exists(select from private.event_competition_handover_clearances where event_id in (60,61));
  assert public.get_public_event_competition_handover('8060') is null;
end $$;
update public.event_registrations set full_name='Stage review name' where event_id=60 and email='player3@fixture.invalid';
do $$begin
  assert not exists((select * from staged_original_participants except select * from public.tournament_participants where event_id=60)
    union all (select * from public.tournament_participants where event_id=60 except select * from staged_original_participants));
end $$;

update public.tournament_participants set metadata=metadata||'{"registration_id":"b0000000-0000-4000-8000-000000000060"}'::jsonb
where id='c0000000-0000-4000-8000-000000000060';
update public.tournament_participants set metadata=metadata||'{"status":"withdrawn"}'::jsonb where event_id=61;
insert into public.payments(event_id,amount,receipt,payment_type,payment_method,status,metadata,is_test)
values(60,210,'external-legacy-receipt','event_entry_fee','manual','success',
  '{"participant_id":"c0000000-0000-4000-8000-000000000060"}',false);
set role service_role;
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  60,current_setting('fixture.external_review'),pg_temp.external_roster())$q$,'40001','registration_payment_review');
select pg_temp.expect_error($q$select pg_temp.external_readiness(
  60,current_setting('fixture.external_review'),pg_temp.external_roster())$q$,'40001','registration_payment_review');
reset role;
update public.payments set metadata=metadata||'{"registration_id":"b0000000-0000-4000-8000-000000000060"}'::jsonb
where receipt='external-legacy-receipt';
create temporary table final_original_payments as select * from public.payments;
create temporary table final_original_participants as select * from public.tournament_participants;
create temporary table final_original_entries as select * from public.event_registrations;
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_email,partner_name,status,is_test)
values ('b0000000-0000-4000-8000-000000000061',60,pg_temp.transfer_division(60),'External Open','Player 18',
  'player18@fixture.invalid','player19@fixture.invalid','Player 19','registered',false);
set role service_role;
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  60,current_setting('fixture.external_review'),pg_temp.external_roster())$q$,'40001','registration_roster_review');
reset role;
delete from public.event_registrations where id='b0000000-0000-4000-8000-000000000061';

insert into private.event_checkout_holds(event_id,division_id,division,email,payload,state,expires_at)
values (61,pg_temp.transfer_division(61),'Empty','checkout@fixture.invalid','{}','active',clock_timestamp()+interval '1 minute');
set role service_role;
select pg_temp.expect_error($q$select pg_temp.external_readiness(
  61,current_setting('fixture.external_empty_review'))$q$,'40001','registration_payment_review');
reset role;
update private.event_checkout_holds set expires_at=clock_timestamp()-interval '1 second' where event_id=61;
set role service_role;
do $$begin
  assert pg_temp.external_readiness(60,current_setting('fixture.external_review'),pg_temp.external_roster());
  assert pg_temp.external_readiness(61,current_setting('fixture.external_empty_review'));
end $$;
reset role;
do $$begin
  assert not exists(select from private.event_competition_handover_clearances where event_id in (60,61));
  assert not exists(select from private.event_competition_handovers where event_id in (60,61));
end $$;

set role service_role;
select pg_temp.external_clearance(60,current_setting('fixture.external_review'),pg_temp.external_roster());
reset role;
update public.tournament_divisions set entries_close_at=entries_close_at+interval '1 day' where id=pg_temp.transfer_division(60);
set role authenticated;
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(60,current_setting('fixture.external_review'))$q$,'40001');
reset role;
set role service_role;
select pg_temp.external_clearance(60,current_setting('fixture.external_review'),pg_temp.external_roster(),p_export_digest=>repeat('c',64));
select pg_temp.external_clearance(61,current_setting('fixture.external_empty_review'));
reset role;
select set_config('fixture.external_export_roster_token',
  private.admin_competition_handover_export_token(roster_token,roster_export_digest),false)
from private.event_competition_handover_clearances where event_id=60;
set role authenticated;
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(60,current_setting('fixture.external_review'))$q$,'40001');
do $$declare receipt jsonb;
begin
  receipt:=public.confirm_admin_event_competition_handover_export(60,current_setting('fixture.external_review'),
    current_setting('fixture.external_export_roster_token'),repeat('c',64));
  assert receipt->>'state'='complete' and receipt->>'registrationSource'='rankedin';
  assert receipt=public.confirm_admin_event_competition_handover_export(60,current_setting('fixture.external_review'),
    current_setting('fixture.external_export_roster_token'),repeat('c',64));
  assert public.confirm_admin_event_competition_handover(61,current_setting('fixture.external_empty_review'))->>'state'='complete';
  assert public.confirm_admin_event_competition_handover(62,current_setting('fixture.native_review'))->>'registrationSource'='4m';
  assert public.get_public_event_competition_handover('8060')='{"status":"moved","eventId":"60","slug":"external-pre-play"}'::jsonb;
end $$;
reset role;
do $$begin
  assert (select is_manual and rankedin_id is null and rankedin_url is null and registration_opens_at is null
    and not allow_payments_after_close and registration_closes_at<=clock_timestamp() from public.calendar where id=60);
  assert (select is_manual and rankedin_id is null and registration_closes_at<=clock_timestamp() from public.calendar where id=61);
  assert (select is_manual and rankedin_id is null and allow_payments_after_close and registration_closes_at>clock_timestamp()
    from public.calendar where id=62);
  assert (select registration_source='rankedin' and original_rankedin_id='8060' and registration_closed_at<=clock_timestamp()
    and roster_export_digest=repeat('c',64)
    from private.event_competition_handovers where event_id=60);
  assert (select entries_close_at<=clock_timestamp() from public.tournament_divisions where id=pg_temp.transfer_division(60));
  assert (select entries_close_at>clock_timestamp() from public.tournament_divisions where id=pg_temp.transfer_division(62));
  assert (select to_jsonb(c)-array['is_manual','rankedin_id','rankedin_url','registration_closes_at','registration_opens_at','allow_payments_after_close']
    from public.calendar c where id=60)=(select data from external_original_event);
  assert not exists((select * from final_original_payments except select * from public.payments)
    union all (select * from public.payments except select * from final_original_payments));
  assert not exists((select * from final_original_participants except select * from public.tournament_participants)
    union all (select * from public.tournament_participants except select * from final_original_participants));
  assert not exists((select * from final_original_entries except select * from public.event_registrations)
    union all (select * from public.event_registrations except select * from final_original_entries));
end $$;
select 'Verified closed external registrations move atomically into the same 4M event' as result;

\ir adminEventRankedinDivisions.sql
\ir adminEventRankedinDivisionLinkFinance.sql
\ir adminEventRankedinReceiptBinding.sql
\ir adminEventRankedinPaidPairTriggers.sql
\ir adminEventRankedinPaidPairTransfer.sql
\ir adminEventRankedinPaystackHandover.sql

do $$declare
  archived_rows jsonb;
  archived_versions text[];
begin
  select jsonb_agg(to_jsonb(record) order by kind,record_key),array_agg(xmin::text order by kind,record_key)
  into archived_rows,archived_versions
  from private.rankedin_history_records record where event_key='tournament:7999';
  assert jsonb_array_length(archived_rows)=2;
  assert (select rows=archived_rows and row_versions=archived_versions from before_handover_archive);
end $$;
select 'Existing archived tournament records were preserved' as result;
