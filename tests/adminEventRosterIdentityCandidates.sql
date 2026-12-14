\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_admin_event_roster_identity_candidates_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_admin_event_roster_identity_candidates_test database.';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;
create function auth.email() returns text language sql stable as $$select null::text$$;
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
insert into auth.users(id,email,banned_until) values
  ('93000000-0000-4000-8000-000000000001','platform@fixture.invalid',null),
  ('93000000-0000-4000-8000-000000000002','host@fixture.invalid',null),
  ('93000000-0000-4000-8000-000000000003','expired@fixture.invalid',null),
  ('93000000-0000-4000-8000-000000000004','banned@fixture.invalid',now()+interval '1 hour');
insert into auth.sessions values
  ('94000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001',null),
  ('94000000-0000-4000-8000-000000000002','93000000-0000-4000-8000-000000000002',null),
  ('94000000-0000-4000-8000-000000000003','93000000-0000-4000-8000-000000000003',now()-interval '1 minute'),
  ('94000000-0000-4000-8000-000000000004','93000000-0000-4000-8000-000000000004',null);
create function private.permission_actor_active() returns boolean language sql stable as $$select false$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('platform@fixture.invalid','expired@fixture.invalid','banned@fixture.invalid')
$$;
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$select p_value::timestamptz$$;
create table public.calendar(id bigint primary key,rankedin_id text,rankedin_url text,
  is_manual boolean,is_league boolean,is_quick_event boolean,is_weekly boolean);
create table public.tournament_divisions(id uuid primary key,event_id bigint,name text,rankedin_class_id text,
  is_active boolean default true,cancelled_at timestamptz);
create table public.players(id bigint primary key,name text,email text,approved boolean,account_type text,rankedin_id text);
create table public.event_registrations(event_id bigint,division_id uuid,email text,partner_email text,partner_name text,status text,is_test boolean);
create table public.rankedin_cache(url text,payload jsonb);
create table public.rankedin_results_cache(event_id bigint,rankedin_id text,has_draw boolean,has_results boolean,classes jsonb);

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261203080808_calendar_handover_catalog_prerequisites.sql
\ir ../supabase/migrations/20261203080809_event_competition_handover.sql
\ir ../supabase/migrations/20261204055800_review_exact_rankedin_roster_reconciliation.sql
\ir ../supabase/migrations/20261204061324_review_rankedin_roster_identity_candidates.sql

insert into public.calendar values
  (1,'7001','https://rankedin.com/en/tournament/7001/fixture',false,false,false,false),
  (2,'7002',null,true,false,false,false),
  (3,null,'https://rankedin.com/en/tournament/7002/shared',true,false,false,false),
  (4,'7004','https://rankedin.com/en/teamleague/7004',true,true,false,false),
  (5,'7005',null,true,false,false,false);
insert into public.tournament_divisions values
  ('a0000000-0000-4000-8000-000000000001',1,'4M Open',' 501 ',true,null),
  ('a0000000-0000-4000-8000-000000000002',1,'Ambiguous','502',true,null),
  ('a0000000-0000-4000-8000-000000000003',1,'Inactive duplicate','502',false,now()),
  ('a0000000-0000-4000-8000-000000000004',1,'Unmapped from source','504',true,null),
  ('a0000000-0000-4000-8000-000000000005',5,'Other event','501',true,null),
  ('a0000000-0000-4000-8000-000000000006',1,'Inactive class','503',false,null);
insert into public.players
select i,'Private Name '||i,'player'||i||'@fixture.invalid',true,'player','R'||lpad((100+i)::text,9,'0')
from generate_series(1,22) i;
update public.players set rankedin_id=' r000000101 ' where id=1;
update public.players set approved=false where id=5;
update public.players set rankedin_id='R000000106' where id=7;
update public.players set email=' PLAYER11@fixture.invalid ' where id=12;
update public.players set rankedin_id='R000000114' where id=15;
insert into public.event_registrations
select r.event_id,('a0000000-0000-4000-8000-00000000000'||r.division)::uuid,
  ' PLAYER'||r.owner||'@fixture.invalid ','player'||r.partner||'@fixture.invalid',
  case when r.partner is not null and r.owner<>2 then 'Private Partner' end,r.status,r.is_test
from (values
  (1,1,1,2,'registered',false),(1,1,2,1,'registered',false),(1,1,2,null,'registered',false),
  (1,1,9,10,'registered',true),(1,1,9,10,'withdrawn',false),(1,4,9,10,'registered',false),(5,5,9,10,'registered',false),
  (1,1,11,13,'registered',false),(1,1,13,14,'registered',false),
  (1,1,16,17,'registered',false),(1,1,18,16,'registered',false),
  (1,2,1,2,'registered',false),(1,6,1,2,'registered',false)
) r(event_id,division,owner,partner,status,is_test);
insert into private.rankedin_history_records(kind,record_key,event_key,data) values
  ('player','R000000103',null,'{"player_ids":["R000000103"],"internal_id":"501"}'),
  ('player','R000000102',null,'{"player_ids":["R000000102"],"internal_id":"502"}'),
  ('player','R000000104',null,'{"player_ids":["R000000104"],"internal_id":"503"}'),
  ('player','R000000105',null,'{"player_ids":["R000000105"],"internal_id":"503"}'),
  ('player','R000000106',null,'{"player_ids":["R000000106"],"internal_id":"505"}'),
  ('player','R000000108',null,'{"player_ids":["R000000999"],"internal_id":"504"}'),
  ('player','R000000119',null,'{"player_ids":["R000000119"],"internal_id":"9007199254740993"}'),
  ('player','R000000120',null,'{"player_ids":["R000000120","R000000121"],"internal_id":"506"}'),
  ('player','R000000121',null,'{"player_ids":["R000000121"],"internal_id":507}'),
  ('player','R000000122','tournament:7001','{"player_ids":["R000000122"],"internal_id":"508"}'),
  ('player','published-player-matches:R000000119:9007199254740993',null,'{"internal_id":"509"}'),
  ('entry','tournament:7001:501:entry:100','tournament:7001','{"player_ids":["R000000119"],"internal_id":"510"}');

create function pg_temp.slot(p_class text,p_entry text,p_known text,p_internal text) returns jsonb language sql immutable as $$
  select jsonb_build_object('classId',p_class,'entryId',p_entry,'knownProviderId',p_known,'missingInternalId',p_internal)
$$;
create function pg_temp.review(p_event bigint,p_provider text,p_slots jsonb,p_actor integer default 1,p_session integer default 1,
  p_checked_at timestamptz default clock_timestamp()) returns jsonb language sql as $$
  select public.review_admin_event_roster_identity_candidates(p_event,
    ('93000000-0000-4000-8000-00000000000'||p_actor)::uuid,
    ('94000000-0000-4000-8000-00000000000'||p_session)::uuid,p_provider,p_checked_at,p_slots)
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

do $$declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(role_name,'public.review_admin_event_roster_identity_candidates(bigint,uuid,uuid,text,timestamptz,jsonb)',
      'execute')=(role_name='service_role');
    assert not has_table_privilege(role_name,'public.event_registrations','SELECT');
  end loop;
end $$;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]')$q$,'42501');
reset role;

begin read only;
set local role service_role;
do $$declare result jsonb; slots jsonb;
begin
  assert pg_temp.review(1,'7001','[]')='[]'::jsonb;
  slots:=jsonb_build_array(pg_temp.slot('501','100','R000000101','501'),pg_temp.slot('501','101','R000000101','502'),
    pg_temp.slot('501','102','R000000101','503'),pg_temp.slot('501','103','R000000109','504'),
    pg_temp.slot('501','104','R000000109','505'),pg_temp.slot('502','105','R000000101','505'),
    pg_temp.slot('503','106','R000000101','505'),pg_temp.slot('501','107','R000000111','505'),
    pg_temp.slot('501','108','R000000113','505'),pg_temp.slot('501','109','R000000116','505'),
    pg_temp.slot('501','110','R000000109','9007199254740993'),pg_temp.slot('501','111','R000000119','9007199254740993'),
    pg_temp.slot('501','112','R000000109','506'),pg_temp.slot('501','113','R000000109','507'),
    pg_temp.slot('501','114','R000000109','508'),pg_temp.slot('501','115','R000000109','510'));
  result:=pg_temp.review(1,'7001',slots);
  assert jsonb_array_length(result)=16;
  assert result->0='{"classId":"501","entryId":"100","missingInternalId":"501","candidates":["R000000103","R000000102"]}'::jsonb;
  assert result#>'{1,candidates}'='["R000000102"]'::jsonb;
  assert result#>'{2,candidates}'='["R000000102"]'::jsonb;
  assert result#>'{10,candidates}'='["R000000119"]'::jsonb;
  assert result#>>'{10,missingInternalId}'='9007199254740993';
  assert not exists(select from jsonb_array_elements(result) with ordinality r where r.ordinality not in (1,2,3,11)
    and r.value->'candidates'<>'[]'::jsonb),result::text;
  assert result::text !~ 'fixture.invalid|Private|@|knownProviderId';
  assert not exists(select from jsonb_array_elements(slots) with ordinality slot join jsonb_array_elements(result) with ordinality r
    using (ordinality) where slot.value-'knownProviderId'<>r.value-'candidates');
  perform pg_temp.expect_error(format('select pg_temp.review(1,''7001'',%L)',slots||jsonb_build_array(pg_temp.slot('501','116','R000000101','511'))),'22023');
end $$;
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',1,2)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',2,2)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',3,3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',4,4)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review(1,'7002','[]')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(2,'7002','[]')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(4,'7004','[]')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',1,1,clock_timestamp()-interval '2 minutes')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',1,1,clock_timestamp()+interval '6 seconds')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','{}')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[{"classId":"501","entryId":"100","knownProviderId":"R000000101","missingInternalId":501}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001',jsonb_build_array(pg_temp.slot('501','100','R000000000','501')))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001',jsonb_build_array(pg_temp.slot('501','100','R000000101','9223372036854775808')))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001',jsonb_build_array(pg_temp.slot('501','100','R000000101','501'),
  pg_temp.slot('501','100','R000000103','502')))$q$,'22023');
rollback;

update public.players set rankedin_id='R000000127' where id=3;
set role service_role;
do $$begin
  assert pg_temp.review(1,'7001',jsonb_build_array(pg_temp.slot('501','100','R000000101','501')))#>'{0,candidates}'
    ='["R000000102"]'::jsonb, 'Removed RankedIn link retained a stale archive candidate.';
end $$;
reset role;
update public.calendar set rankedin_id='7111',rankedin_url=null where id=1;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]')$q$,'40001');
reset role;
select 'Exact RankedIn identity candidates verified without changing data' as result;
