\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_admin_event_roster_guest_decisions_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_admin_event_roster_guest_decisions_test database.';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

create extension dblink;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;
create function auth.email() returns text language sql stable as $$select null::text$$;
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
insert into auth.users(id,email,banned_until) values
  ('93000000-0000-4000-8000-000000000001','platform-a@fixture.invalid',null),
  ('93000000-0000-4000-8000-000000000002','platform-b@fixture.invalid',null),
  ('93000000-0000-4000-8000-000000000003','host@fixture.invalid',null),
  ('93000000-0000-4000-8000-000000000004','expired-platform@fixture.invalid',null),
  ('93000000-0000-4000-8000-000000000005','banned-platform@fixture.invalid',now()+interval '1 hour');
insert into auth.sessions values
  ('94000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001',null),
  ('94000000-0000-4000-8000-000000000002','93000000-0000-4000-8000-000000000002',null),
  ('94000000-0000-4000-8000-000000000003','93000000-0000-4000-8000-000000000003',null),
  ('94000000-0000-4000-8000-000000000004','93000000-0000-4000-8000-000000000004',now()-interval '1 minute'),
  ('94000000-0000-4000-8000-000000000005','93000000-0000-4000-8000-000000000005',null),
  ('94000000-0000-4000-8000-000000000011','93000000-0000-4000-8000-000000000001',null);
create function private.permission_actor_active() returns boolean language sql stable as $$select false$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('platform-a@fixture.invalid','platform-b@fixture.invalid','expired-platform@fixture.invalid','banned-platform@fixture.invalid')
$$;
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$select p_value::timestamptz$$;
create table public.calendar(id bigint primary key,rankedin_id text,rankedin_url text,
  is_manual boolean,is_league boolean,is_quick_event boolean,is_weekly boolean);
create table public.tournament_divisions(id uuid primary key,event_id bigint,name text,rankedin_class_id text,
  is_active boolean default true,cancelled_at timestamptz);
create table public.players(id bigint primary key,name text,email text,approved boolean,account_type text,rankedin_id text);
create table public.event_registrations(id uuid primary key,event_id bigint,division_id uuid,email text,partner_email text,partner_name text,
  status text,is_test boolean,created_at timestamptz default now(),payment_status text default 'pending');
create table public.payments(event_id bigint,amount numeric,receipt text);
create table public.rankedin_cache(url text,payload jsonb);
create table public.rankedin_results_cache(event_id bigint,rankedin_id text,has_draw boolean,has_results boolean,classes jsonb);

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261203080808_calendar_handover_catalog_prerequisites.sql
\ir ../supabase/migrations/20261203080809_event_competition_handover.sql
\ir ../supabase/migrations/20261204055800_review_exact_rankedin_roster_reconciliation.sql
\ir ../supabase/migrations/20261204062753_review_rankedin_roster_guest_decisions.sql

insert into public.calendar values
  (1,'7001','https://rankedin.com/en/tournament/7001/fixture',false,false,false,false),
  (2,'7002',null,true,false,false,false),
  (3,null,'https://rankedin.com/en/tournament/7002/shared',true,false,false,false),
  (4,'7004',null,true,false,false,false);
insert into public.tournament_divisions values
  ('a0000000-0000-4000-8000-000000000001',1,'4M Open','501',true,null),
  ('a0000000-0000-4000-8000-000000000002',1,'Duplicate','502',true,null),
  ('a0000000-0000-4000-8000-000000000003',1,'Inactive duplicate','502',false,now()),
  ('a0000000-0000-4000-8000-000000000004',1,'Other class','504',true,null),
  ('a0000000-0000-4000-8000-000000000005',4,'Other event','501',true,null),
  ('a0000000-0000-4000-8000-000000000006',1,'Inactive','503',false,null);
insert into public.players
select i,'Player '||i,'player'||i||'@fixture.invalid',true,'player',case when i not in (2,3) then 'R'||lpad((100+i)::text,9,'0') end
from generate_series(1,10) i;
update public.players set rankedin_id=' r000000101 ' where id=1;
update public.players set name='profile-contact@fixture.invalid' where id=2;
update public.players set email=' PLAYER7@fixture.invalid ' where id=8;
insert into public.event_registrations(id,event_id,division_id,email,partner_email,partner_name,status,is_test)
select ('b0000000-0000-4000-8000-'||lpad(r.id::text,12,'0'))::uuid,r.event_id,
  ('a0000000-0000-4000-8000-00000000000'||r.division)::uuid,' PLAYER'||r.owner||'@fixture.invalid ',
  'player'||r.partner||'@fixture.invalid',r.partner_name,r.status,r.is_test
from (values
  (1,1,1,1,2,'Guest slot','registered',false),(2,1,1,2,1,null,'registered',false),
  (3,1,1,2,null,null,'registered',false),
  (4,1,1,4,5,'Competing pair','registered',false),(5,1,1,6,4,'Competing pair','registered',false),
  (6,1,1,7,9,'Ambiguous profile','registered',false),
  (7,1,1,10,3,'Test pair','registered',true),(8,1,1,10,3,'Withdrawn pair','withdrawn',false),
  (9,1,4,10,3,'Wrong class','registered',false),(10,4,5,10,3,'Wrong event','registered',false)
) r(id,event_id,division,owner,partner,partner_name,status,is_test);
insert into public.payments values (1,430.75,'synthetic-receipt');
create temporary table original_registrations as select * from public.event_registrations;
create temporary table original_players as select * from public.players;
create temporary table original_payments as select * from public.payments;
create temporary table original_calendar as select * from public.calendar;

create function pg_temp.review(p_entry text,p_action text default 'review',p_token text default null,
  p_evidence text default null,p_reference text default null,p_proof text default repeat('a',64),p_class text default '501',
  p_known text default 'R000000101',p_event bigint default 1,p_provider text default '7001',
  p_actor integer default 1,p_session integer default 1,p_checked timestamptz default clock_timestamp()) returns jsonb language sql as $$
  select public.review_admin_event_roster_guest(p_event,
    ('93000000-0000-4000-8000-'||lpad(p_actor::text,12,'0'))::uuid,
    ('94000000-0000-4000-8000-'||lpad(p_session::text,12,'0'))::uuid,p_provider,p_class,p_entry,p_known,p_proof,p_checked,
    p_action,p_token,p_evidence,p_reference)
$$;
create function pg_temp.expect_error(p_sql text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state then return; end if;
    raise;
  end;
  raise exception 'Expected % from %',p_state,p_sql;
end $$;
create function pg_temp.saved(p_decision uuid,p_action text default 'review',p_token text default null,
  p_evidence text default null,p_reference text default null,p_event bigint default 1,p_provider text default '7001',
  p_actor integer default 1,p_session integer default 1) returns jsonb language sql as $$
  select public.review_admin_saved_roster_guest(p_event,
    ('93000000-0000-4000-8000-'||lpad(p_actor::text,12,'0'))::uuid,
    ('94000000-0000-4000-8000-'||lpad(p_session::text,12,'0'))::uuid,p_provider,p_decision,
    p_action,p_token,p_evidence,p_reference)
$$;
create function pg_temp.saved_list(p_event bigint default 1,p_provider text default '7001',
  p_actor integer default 1,p_session integer default 1) returns jsonb language sql as $$
  select public.list_admin_event_roster_guest_links(p_event,
    ('93000000-0000-4000-8000-'||lpad(p_actor::text,12,'0'))::uuid,
    ('94000000-0000-4000-8000-'||lpad(p_session::text,12,'0'))::uuid,p_provider)
$$;

do $$declare role_name text;
begin
  assert (select relrowsecurity from pg_class where oid='private.event_roster_guest_reviews'::regclass);
  assert (select relrowsecurity from pg_class where oid='private.event_roster_guest_decisions'::regclass);
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(role_name,'public.review_admin_event_roster_guest(bigint,uuid,uuid,text,text,text,text,text,timestamptz,text,text,text,text)',
      'execute')=(role_name='service_role');
    assert has_function_privilege(role_name,'public.review_admin_saved_roster_guest(bigint,uuid,uuid,text,uuid,text,text,text,text)',
      'execute')=(role_name='service_role');
    assert has_function_privilege(role_name,'public.list_admin_event_roster_guest_links(bigint,uuid,uuid,text)','execute')=(role_name='service_role');
    assert not has_table_privilege(role_name,'private.event_roster_guest_decisions','SELECT,INSERT,UPDATE,DELETE');
    assert not has_table_privilege(role_name,'private.event_roster_guest_reviews','SELECT,INSERT,UPDATE,DELETE');
    assert not has_function_privilege(role_name,'private.admin_event_roster_guest_target(bigint,text,text)','execute');
  end loop;
end $$;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.review('101')$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.saved_list()$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.saved('a0000000-0000-4000-8000-000000000001')$q$,'42501');
reset role;

set role service_role;
select pg_temp.expect_error($q$select pg_temp.review('101',p_actor=>1,p_session=>2)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review('101',p_actor=>3,p_session=>3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review('101',p_actor=>4,p_session=>4)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review('101',p_actor=>5,p_session=>5)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review('101',p_event=>2,p_provider=>'7002')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101',p_provider=>'7004')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101',p_checked=>clock_timestamp()-interval '2 minutes')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101',p_checked=>clock_timestamp()+interval '6 seconds')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('0101')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review('101',p_proof=>'unverified')$q$,'22023');
do $$declare receipt jsonb;
begin
  receipt:=pg_temp.review('101');
  assert receipt->>'state'='ready' and receipt->>'allowedAction'='link' and receipt->'decisionId'='null'::jsonb;
  assert receipt->>'eventId'='1' and receipt->>'providerId'='7001' and receipt->>'classId'='501' and receipt->>'entryId'='101';
  assert receipt->>'registrationId'='b0000000-0000-4000-8000-000000000001' and receipt->>'divisionName'='4M Open';
  assert receipt->'knownPlayer'='{"playerId":"1","name":"Player 1"}'::jsonb;
  assert receipt->'guestPlayer'='{"playerId":"2","name":"Player #2"}'::jsonb;
  assert (receipt->>'expiresAt')::timestamptz between clock_timestamp()+interval '1 minute' and clock_timestamp()+interval '2 minutes';
  assert receipt::text !~ 'fixture.invalid|private|receipt|sourceProof|localKey';
  perform set_config('fixture.link',receipt->>'reviewToken',false);
  perform set_config('fixture.competing',pg_temp.review('102')->>'reviewToken',false);
  perform set_config('fixture.expired',pg_temp.review('103')->>'reviewToken',false);
  assert pg_temp.review('101',p_class=>'502')->>'reason'='division_unavailable';
  assert pg_temp.review('101',p_class=>'503')->>'reason'='division_unavailable';
  assert pg_temp.review('101',p_known=>'R000000104')->>'reason'='local_pair_unavailable';
  assert pg_temp.review('101',p_known=>'R000000107')->>'reason'='local_pair_unavailable';
  assert pg_temp.review('101',p_known=>'R000000110')->>'reason'='local_pair_unavailable';
end $$;
reset role;
update private.event_roster_guest_reviews set expires_at=clock_timestamp()-interval '1 second' where token=current_setting('fixture.expired')::uuid;

set role service_role;
select pg_temp.expect_error($q$select pg_temp.review('103','link',current_setting('fixture.expired'),'registration_record','Registry A-184')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('102','link',current_setting('fixture.link'),'registration_record','Registry A-184')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','Registry A-184',p_actor=>2,p_session=>2)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','Registry A-184',p_session=>11)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','Registry A-184',p_proof=>repeat('b',64))$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101','revoke',current_setting('fixture.link'),'original_event_record','Registry A-184')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'untrusted','Registry A-184')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','012-345-7890')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','profile@fixture.invalid')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','https://fixture.invalid/private')$q$,'22023');
do $$declare receipt jsonb;
begin
  receipt:=pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','Registry A-184');
  assert receipt->>'state'='linked' and receipt->>'allowedAction'='revoke' and receipt->>'decisionId' is not null;
  assert receipt->>'evidenceKind'='registration_record' and receipt::text not like '%Registry A-184%';
  assert pg_temp.review('102')->>'reason'='player_already_assigned';
  perform set_config('fixture.revoke',receipt->>'reviewToken',false);
  perform set_config('fixture.first_decision',receipt->>'decisionId',false);
end $$;
select pg_temp.expect_error($q$select pg_temp.review('101','link',current_setting('fixture.link'),'registration_record','Registry A-184')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('102','link',current_setting('fixture.competing'),'registration_record','Registry A-184')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('101','revoke',current_setting('fixture.revoke'),'original_event_record','Registry A-184',p_proof=>repeat('b',64))$q$,'40001');
reset role;

update public.event_registrations set partner_name='Changed partner label' where id='b0000000-0000-4000-8000-000000000001';
set role service_role;
select pg_temp.expect_error($q$select pg_temp.review('101','revoke',current_setting('fixture.revoke'),'original_event_record','Registry A-184')$q$,'40001');
do $$declare receipt jsonb;
begin
  receipt:=pg_temp.review('101',p_proof=>repeat('b',64));
  assert receipt->>'state'='blocked' and receipt->>'reason'='assignment_changed' and receipt->>'allowedAction'='revoke';
  assert receipt->>'decisionId'=current_setting('fixture.first_decision');
  receipt:=pg_temp.review('101','revoke',receipt->>'reviewToken','organiser_confirmation','Meeting minutes 2',repeat('b',64));
  assert receipt->>'state'='ready' and receipt->'decisionId'='null'::jsonb and receipt->>'allowedAction'='link';
  receipt:=pg_temp.review('101','link',receipt->>'reviewToken','original_event_record','Original list 8',repeat('b',64));
  assert receipt->>'state'='linked' and receipt->>'decisionId'<>current_setting('fixture.first_decision');
end $$;
reset role;

update public.players set approved=false where id=2;
set role service_role;
do $$declare receipt jsonb;
begin
  receipt:=pg_temp.review('101',p_proof=>repeat('b',64));
  assert receipt->>'state'='blocked' and receipt->>'reason'='assignment_changed' and receipt->>'allowedAction'='revoke';
  assert receipt->'guestPlayer'='null'::jsonb;
  receipt:=pg_temp.review('101','revoke',receipt->>'reviewToken','organiser_confirmation','Minutes 36',repeat('b',64));
  assert receipt->>'state'='blocked' and receipt->'decisionId'='null'::jsonb and receipt->'allowedAction'='null'::jsonb;
end $$;
reset role;
update public.players set approved=true where id=2;
update public.event_registrations set partner_name='Guest slot' where id='b0000000-0000-4000-8000-000000000001';

set role service_role;
select set_config('fixture.first_race',pg_temp.review('104')->>'reviewToken',false);
select set_config('fixture.second_race',pg_temp.review('105')->>'reviewToken',false);
reset role;
select dblink_connect('roster_guest_race',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('roster_guest_race','set role service_role');
select dblink_exec('roster_guest_race','set statement_timeout=''10s''');
select set_config('fixture.guest_pid',pid::text,false) from dblink('roster_guest_race','select pg_backend_pid()') remote(pid integer);
begin;
set local role service_role;
do $$begin
  assert pg_temp.review('104','link',current_setting('fixture.first_race'),'registration_record','Record 104')->>'state'='linked';
end $$;
reset role;
select dblink_send_query('roster_guest_race',format($query$do $$begin
  perform public.review_admin_event_roster_guest(1,'93000000-0000-4000-8000-000000000001',
    '94000000-0000-4000-8000-000000000001','7001','501','105','R000000101',repeat('a',64),clock_timestamp(),
    'link',%L,'registration_record','Record 105');
  raise exception 'A player was concurrently assigned to two source slots.';
exception when serialization_failure then null;
end $$;$query$,current_setting('fixture.second_race')));
do $$declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=current_setting('fixture.guest_pid')::integer and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy('roster_guest_race')=0 then
      raise exception 'Competing guest assignment did not wait on the tournament lock.';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
commit;
select * from dblink_get_result('roster_guest_race') remote(value text);
select * from dblink_get_result('roster_guest_race') remote(value text);
select dblink_disconnect('roster_guest_race');

do $$begin
  assert (select count(*) from private.event_roster_guest_decisions)=5;
  assert (select array_agg(action order by revision) from private.event_roster_guest_decisions where entry_id='101')
    =array['link','revoke','link','revoke'];
  assert exists(select from private.event_roster_guest_decisions where entry_id='101' and revision=1 and guest_player_id=2
    and evidence_reference='Registry A-184' and actor_id='93000000-0000-4000-8000-000000000001'
    and session_id='94000000-0000-4000-8000-000000000001' and registration_id='b0000000-0000-4000-8000-000000000001');
  assert exists(select from private.event_roster_guest_decisions where entry_id='104' and action='link');
  assert not exists(select from private.event_roster_guest_decisions where entry_id='105');
end $$;

-- With no provider row to review, the recorded latest decision still supports exact removal.
do $$begin
  assert not exists(select from private.rankedin_history_records where event_key='tournament:7001');
end $$;
set role service_role;
do $$declare list jsonb; receipt jsonb; decision_id uuid;
begin
  list:=pg_temp.saved_list();
  assert list->>'eventId'='1' and list->>'providerId'='7001' and jsonb_array_length(list->'links')=1;
  assert list#>>'{links,0,classId}'='501' and list#>>'{links,0,entryId}'='104';
  assert list#>>'{links,0,knownName}'='Player 1' and list#>>'{links,0,guestName}'='Player #2' and list#>>'{links,0,divisionName}'='4M Open';
  assert list::text !~ 'fixture.invalid|sourceProof|payment|reference|provider_checked';
  assert pg_temp.saved_list(4,'7004')->'links'='[]'::jsonb;
  assert pg_temp.review('105')->>'reason'='player_already_assigned';
  decision_id:=(list#>>'{links,0,decisionId}')::uuid;
  perform set_config('fixture.saved_decision',decision_id::text,false);
  receipt:=pg_temp.saved(decision_id);
  assert receipt->>'state'='linked' and receipt->>'allowedAction'='revoke' and receipt->>'decisionId'=decision_id::text;
  assert receipt->>'registrationId'='b0000000-0000-4000-8000-000000000001';
  assert (receipt->>'expiresAt')::timestamptz between clock_timestamp()+interval '1 minute' and clock_timestamp()+interval '2 minutes';
  perform set_config('fixture.saved_revoke',receipt->>'reviewToken',false);
  perform set_config('fixture.saved_expired',pg_temp.saved(decision_id)->>'reviewToken',false);
  perform set_config('fixture.live_revoke',pg_temp.review('104')->>'reviewToken',false);
end $$;
reset role;
update private.event_roster_guest_reviews set expires_at=clock_timestamp()-interval '1 second'
where token=current_setting('fixture.saved_expired')::uuid;

set role service_role;
select pg_temp.expect_error($q$select pg_temp.saved_list(p_actor=>3,p_session=>3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.saved_list(1,'7004')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,p_event=>4,p_provider=>'7004')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.first_decision')::uuid)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'link')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'revoke',
  current_setting('fixture.live_revoke'),'registration_record','Record 104')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review('104','revoke',current_setting('fixture.saved_revoke'),'registration_record','Record 104')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'revoke',
  current_setting('fixture.saved_expired'),'registration_record','Record 104')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'revoke',
  current_setting('fixture.saved_revoke'),'registration_record','Record 104',p_session=>11)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'revoke',
  current_setting('fixture.saved_revoke'),'registration_record','Record 104',p_actor=>2,p_session=>2)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'revoke',
  current_setting('fixture.saved_revoke'),'registration_record','mailto:contact')$q$,'22023');
do $$declare receipt jsonb;
begin
  receipt:=pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'revoke',current_setting('fixture.saved_revoke'),
    'organiser_confirmation','Meeting minute 51');
  assert receipt->>'state'='blocked' and receipt->>'reason'='assignment_removed' and receipt->'decisionId'='null'::jsonb;
  assert receipt->'reviewToken'='null'::jsonb and receipt->'allowedAction'='null'::jsonb and receipt->'evidenceKind'='null'::jsonb;
  assert receipt->>'classId'='501' and receipt->>'entryId'='104';
  assert pg_temp.saved_list()->'links'='[]'::jsonb;
  assert pg_temp.review('105')->>'state'='ready';
end $$;
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid,'revoke',
  current_setting('fixture.saved_revoke'),'organiser_confirmation','Meeting minute 51')$q$,'40001');
reset role;

do $$begin
  assert (select count(*) from private.event_roster_guest_decisions)=6;
  assert exists(select from private.event_roster_guest_decisions removed join private.event_roster_guest_decisions saved
    on saved.id=removed.supersedes_decision_id where removed.entry_id='104' and removed.action='revoke' and removed.source_basis='saved_link'
      and removed.evidence_reference='Meeting minute 51' and removed.revision=saved.revision+1
      and removed.source_proof=saved.source_proof and removed.provider_checked_at=saved.provider_checked_at
      and removed.provider_checked_at<removed.decided_at and saved.source_basis='live_roster');
  assert not exists((select * from public.event_registrations except select * from original_registrations)
    union all (select * from original_registrations except select * from public.event_registrations));
  assert not exists((select * from public.players except select * from original_players)
    union all (select * from original_players except select * from public.players));
  assert not exists((select * from public.payments except select * from original_payments)
    union all (select * from original_payments except select * from public.payments));
  assert not exists((select * from public.calendar except select * from original_calendar)
    union all (select * from original_calendar except select * from public.calendar));
end $$;
update public.calendar set rankedin_id='7111',rankedin_url=null where id=1;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.review('104')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved_list()$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.saved(current_setting('fixture.saved_decision')::uuid)$q$,'40001');
reset role;
select 'Scoped RankedIn guest decisions, saved-link removal, concurrency and data preservation verified' as result;
