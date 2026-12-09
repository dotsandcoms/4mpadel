\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_admin_event_roster_reconciliation_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_admin_event_roster_reconciliation_test database.';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.actor',true),'')::uuid$$;
create function auth.email() returns text language sql stable as $$select current_setting('fixture.email',true)$$;
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
insert into auth.users(id,email) values
  ('93000000-0000-4000-8000-000000000001','platform@fixture.invalid'),
  ('93000000-0000-4000-8000-000000000002','host@fixture.invalid'),
  ('93000000-0000-4000-8000-000000000003','expired@fixture.invalid');
insert into auth.sessions values
  ('94000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001',null),
  ('94000000-0000-4000-8000-000000000002','93000000-0000-4000-8000-000000000002',null),
  ('94000000-0000-4000-8000-000000000003','93000000-0000-4000-8000-000000000003',now()-interval '1 minute');
create function private.permission_actor_active() returns boolean language sql stable as $$
  select exists(select from auth.users u join auth.sessions s on s.user_id=u.id where u.id=auth.uid()
    and u.email=auth.email() and (s.not_after is null or s.not_after>now()))
$$;
create function public.is_super_admin(p_email text) returns boolean language sql immutable as $$
  select p_email in ('platform@fixture.invalid','expired@fixture.invalid')
$$;
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$select p_value::timestamptz$$;
create table public.calendar(id bigint primary key,rankedin_id text,rankedin_url text,
  is_manual boolean,is_league boolean,is_quick_event boolean,is_weekly boolean);
create table public.tournament_divisions(id uuid primary key,event_id bigint,name text,rankedin_class_id text,
  is_active boolean default true,cancelled_at timestamptz);
create table public.players(id bigint primary key,name text,email text,approved boolean,account_type text,rankedin_id text);
create table public.event_registrations(id uuid default gen_random_uuid(), event_id bigint, division_id uuid,
  email text,partner_email text,partner_name text,status text,is_test boolean,payment_status text,receipt text);
create table public.rankedin_cache(url text,payload jsonb);
create table public.rankedin_results_cache(event_id bigint,rankedin_id text,has_draw boolean,has_results boolean,classes jsonb);

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261203080808_calendar_handover_catalog_prerequisites.sql
\ir ../supabase/migrations/20261203080809_event_competition_handover.sql
\ir ../supabase/migrations/20261204055800_review_exact_rankedin_roster_reconciliation.sql

insert into public.calendar values
  (1,'7001','https://rankedin.com/en/tournament/7001/fixture',false,false,false,false),
  (2,'7002',null,true,false,false,false),
  (3,null,'https://rankedin.com/en/tournament/7002/shared',true,false,false,false),
  (4,'7004','https://rankedin.com/en/tournament/7999/conflict',true,false,false,false),
  (5,null,null,true,false,false,false),
  (6,'7006',null,true,false,false,true),
  (7,null,'https://rankedin.com/en/tournament/7007/url-only',true,false,false,false),
  (8,'7008',null,true,false,true,false),
  (9,'7009','https://rankedin.com/en/teamleague/7009/not-a-tournament',true,true,false,false);
insert into public.tournament_divisions(id,event_id,name,rankedin_class_id,is_active,cancelled_at) values
  ('a0000000-0000-4000-8000-000000000001',1,'4M Open',' 501 ',true,null),
  ('a0000000-0000-4000-8000-000000000002',1,'Ambiguous','502',true,null),
  ('a0000000-0000-4000-8000-000000000003',1,'Inactive duplicate','502',false,now()),
  ('a0000000-0000-4000-8000-000000000004',1,'Different division','504',true,null),
  ('a0000000-0000-4000-8000-000000000005',7,'Another event','501',true,null);
insert into public.players
select i,'4M Player '||i,'player'||i||'@fixture.invalid',true,'player','R'||lpad(i::text,9,'0')
from generate_series(1,36) i;
update public.players set rankedin_id=' r000000001 ' where id=1;
update public.players set rankedin_id='R000000010' where id=30;
update public.players set rankedin_id='R000000001',approved=false where id=31;
update public.players set rankedin_id='R000000001',account_type='coach' where id=32;
update public.players set email=' PLAYER28@fixture.invalid ' where id=29;
insert into public.event_registrations(event_id,division_id,email,partner_email,partner_name,status,is_test,payment_status,receipt)
select r.event_id,('a0000000-0000-4000-8000-00000000000'||r.division)::uuid,
  ' PLAYER'||r.owner||'@fixture.invalid ','player'||r.partner||'@fixture.invalid',
  case when r.partner is not null and r.owner<>2 then 'Fixture Partner' end,
  r.status,r.is_test,r.payment_status,'private-receipt'
from (values
  (1,1,1,2,'registered',false,'paid'),(1,1,2,1,'registered',false,'paid'),
  (1,1,3,4,'registered',false,'pending'),(1,1,4,null,'registered',false,'pending'),
  (1,1,5,6,'withdrawn',false,'paid'),(1,1,5,6,'registered',true,'paid'),
  (1,4,5,6,'registered',false,'paid'),(1,4,1,2,'registered',false,'paid'),
  (7,5,33,34,'registered',false,'paid'),(1,3,33,34,'registered',false,'paid'),
  (1,4,35,36,'registered',true,'paid'),(1,4,35,36,'withdrawn',false,'paid'),
  (1,1,7,9,'registered',false,'paid'),(1,1,8,null,'registered',false,'pending'),
  (1,1,24,25,'registered',false,'pending'),(1,1,26,27,'registered',false,'paid'),(1,1,26,27,'registered',false,'paid')
) r(event_id,division,owner,partner,status,is_test,payment_status);

create function pg_temp.roster_player(p_id integer)
returns jsonb language sql immutable as $$ select jsonb_build_object('providerId','R'||lpad(p_id::text,9,'0'),'name',null) $$;
create function pg_temp.roster_team(p_id text,p_a integer,p_b integer)
returns jsonb language sql immutable as $$
  select jsonb_build_object('entryId',p_id,'players',jsonb_build_array(pg_temp.roster_player(p_a),pg_temp.roster_player(p_b)),
    'paid',true,'email','provider-contact@fixture.invalid')
$$;
create function pg_temp.review(p_event bigint,p_provider text,p_classes jsonb,p_actor integer default 1,p_session integer default 1,
  p_checked_at timestamptz default clock_timestamp()) returns jsonb language sql as $$
  select public.review_admin_event_roster_reconciliation(p_event,
    ('93000000-0000-4000-8000-00000000000'||p_actor)::uuid,
    ('94000000-0000-4000-8000-00000000000'||p_session)::uuid,p_provider,p_checked_at,p_classes)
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
    assert not has_function_privilege(role_name,'private.admin_event_roster_provider(bigint)','execute');
    assert has_function_privilege(role_name,'public.review_admin_event_roster_source(bigint)','execute')=(role_name='authenticated');
    assert has_function_privilege(role_name,'public.review_admin_event_roster_reconciliation(bigint,uuid,uuid,text,timestamptz,jsonb)','execute')
      =(role_name='service_role');
    assert not has_table_privilege(role_name,'public.event_registrations','SELECT');
  end loop;
end $$;
set role authenticated;
set fixture.actor='93000000-0000-4000-8000-000000000002';
set fixture.email='host@fixture.invalid';
select pg_temp.expect_error($q$select public.review_admin_event_roster_source(1)$q$,'42501');
set fixture.actor='93000000-0000-4000-8000-000000000001';
set fixture.email='platform@fixture.invalid';
do $$declare id bigint;
begin
  assert public.review_admin_event_roster_source(1)='{"eventId":"1","providerId":"7001"}'::jsonb;
  assert public.review_admin_event_roster_source(7)='{"eventId":"7","providerId":"7007"}'::jsonb;
  foreach id in array array[2,3,4,5,6,8,9,10] loop
    perform pg_temp.expect_error(format('select public.review_admin_event_roster_source(%s)',id),'40001');
  end loop;
  perform pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]')$q$,'42501');
end $$;
reset role;

begin read only;
set local role service_role;
do $$declare results jsonb; classes jsonb; observed timestamptz:=clock_timestamp()-interval '10 seconds'; expected text[];
begin
  classes:=jsonb_build_array(jsonb_build_object('classId','501','name','RankedIn Open','teams',jsonb_build_array(
    pg_temp.roster_team('101',2,1),pg_temp.roster_team('102',3,4),pg_temp.roster_team('103',7,9)
  )));
  results:=pg_temp.review(1,'7001',classes,1,1,observed);
  assert (results->>'checkedAt')::timestamptz=observed;
  assert results->'summary'='{"providerTeams":3,"matched":3,"needsReview":0,"localOnly":1}'::jsonb,results::text;
  assert results#>>'{classes,0,divisionId}'='a0000000-0000-4000-8000-000000000001';
  assert results#>>'{classes,0,teams,0,players,0,playerId}'='2';
  assert results#>>'{classes,0,teams,0,players,0,name}'='4M Player 2';
  assert results::text !~ 'fixture.invalid|paid|receipt|@|payment';

  classes:=jsonb_build_array(jsonb_build_object('classId','501','name','RankedIn Open','teams',jsonb_build_array(
    pg_temp.roster_team('111',2,1),pg_temp.roster_team('112',3,4),pg_temp.roster_team('113',5,6),
    pg_temp.roster_team('114',7,8),pg_temp.roster_team('115',10,11),pg_temp.roster_team('116',12,null),
    jsonb_build_object('entryId','117','players',jsonb_build_array(pg_temp.roster_player(13))),
    pg_temp.roster_team(null,15,16),pg_temp.roster_team('118',17,18),pg_temp.roster_team('118',19,20),
    pg_temp.roster_team('119',21,22),pg_temp.roster_team('120',21,23),pg_temp.roster_team('121',26,27),
    pg_temp.roster_team('122',28,29),pg_temp.roster_team('123',33,34),pg_temp.roster_team('124',35,36)
  )),jsonb_build_object('classId','502','name','Duplicate 4M link','teams',jsonb_build_array(pg_temp.roster_team('201',1,2))),
    jsonb_build_object('classId','503','name','No 4M link','teams','[]'::jsonb));
  results:=pg_temp.review(1,'7001',classes);
  assert results->'summary'='{"providerTeams":17,"matched":2,"needsReview":15,"localOnly":null}'::jsonb,results::text;
  expected:=array['matched','matched','conflicting_native_pair','conflicting_native_pair','ambiguous_player_identity',
    'missing_player_identity','partial_team','partial_team','duplicate_provider_entry','duplicate_provider_entry',
    'duplicate_provider_entry','duplicate_provider_entry','conflicting_native_pair','ambiguous_player_identity',
    'missing_native_pair','missing_native_pair'];
  assert (select array_agg(team.value->>'status' order by team.ordinality)
    from jsonb_array_elements(results#>'{classes,0,teams}') with ordinality team)=expected,results::text;
  assert results#>>'{classes,1,status}'='ambiguous_division' and results#>>'{classes,1,teams,0,status}'='invalid_class_link';
  assert results#>>'{classes,2,status}'='missing_division';
  assert results#>'{classes,0,teams,7,entryId}'='null'::jsonb;
  assert results#>'{classes,0,teams,4,players,0,playerId}'='null'::jsonb;
  assert results#>'{classes,0,teams,5,players,1,providerId}'='null'::jsonb;
end $$;

select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',1,2)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',2,2)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',3,3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review(1,'7002','[]')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(2,'7002','[]')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',1,1,clock_timestamp()-interval '2 minutes')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]',1,1,clock_timestamp()+interval '6 seconds')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[{"classId":501,"name":"Open","teams":[]}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[{"classId":"501","name":"Open","teams":[{"entryId":"0","players":[]}]}]')$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[{"classId":"501","name":"Open","teams":[{"entryId":"1","players":[null]}]}]')$q$,'22023');
rollback;

update public.calendar set rankedin_id='7111',rankedin_url=null where id=1;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.review(1,'7001','[]')$q$,'40001');
reset role;
select 'Exact read-only roster reconciliation, source scopes and registration conflicts verified' as result;
