\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_admin_event_competition_handover_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_admin_event_competition_handover_test database.';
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
  is_active boolean default true,cancelled_at timestamptz);
create table public.draws(id uuid primary key default gen_random_uuid(),event_id bigint,division_id uuid,format text,status text);
create table public.tournament_confirmations(event_id bigint,division_id uuid,configuration jsonb);
create table public.draw_player_reviews(event_id bigint,division_id uuid,state jsonb);
create table public.event_registrations(event_id bigint,full_name text,payment_status text,private_contact text);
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
\ir ../supabase/migrations/20261203080808_calendar_handover_catalog_prerequisites.sql
\ir ../supabase/migrations/20261203080809_event_competition_handover.sql
do $$begin
  assert has_function_privilege('authenticated','public.review_admin_event_competition_handover(bigint)','execute');
  assert not has_function_privilege('authenticated','public.confirm_admin_event_competition_handover(bigint,text)','execute');
end $$;
\ir ../supabase/migrations/20261204051529_public_event_competition_handover_batch.sql

insert into public.calendar(id,event_name,slug) values(31,'Previously handed over','previously-handed-over');
insert into private.event_competition_handovers(event_id,provider_id,original_rankedin_id,event_name,event_slug,
  start_date,handed_over_by,review_token)
select 31,'7031','7031',event_name,slug,start_date,'93000000-0000-4000-8000-000000000001',repeat('f',64)
from public.calendar where id=31;
\ir ../supabase/migrations/20261204054611_require_live_rankedin_event_handover_clearance.sql
do $$begin
  assert has_function_privilege('authenticated','public.confirm_admin_event_competition_handover(bigint,text)','execute');
  assert not has_function_privilege('authenticated',
    'public.record_admin_competition_handover_clearance(bigint,uuid,uuid,text,text,timestamptz)','execute');
end $$;

create function pg_temp.actor(p_index integer,p_email text) returns void language plpgsql as $$
begin
  perform set_config('fixture.actor',coalesce('93000000-0000-4000-8000-'||lpad(p_index::text,12,'0'),''),false);
  perform set_config('fixture.email',p_email||'@fixture.invalid',false);
  perform set_config('fixture.session',coalesce('94000000-0000-4000-8000-'||lpad(p_index::text,12,'0'),''),false);
end $$;
create function pg_temp.expect_error(p_sql text,p_state text,p_message text default '%') returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state and sqlerrm like p_message then return; end if;
    raise;
  end;
  raise exception 'Expected %, % from %',p_state,p_message,p_sql;
end $$;
create function pg_temp.review(p_event bigint) returns jsonb language sql as $$
  select public.review_admin_event_competition_handover(p_event)
$$;
create function pg_temp.confirm(p_event bigint,p_token text) returns jsonb language sql as $$
  select public.confirm_admin_event_competition_handover(p_event,p_token)
$$;
create function pg_temp.clearance(p_event bigint,p_token text,p_provider text,p_actor integer default 1,p_session integer default 1,
  p_checked_at timestamptz default clock_timestamp())
returns boolean language sql as $$
  select public.record_admin_competition_handover_clearance(p_event,
    ('93000000-0000-4000-8000-'||lpad(p_actor::text,12,'0'))::uuid,
    ('94000000-0000-4000-8000-'||lpad(p_session::text,12,'0'))::uuid,p_token,p_provider,p_checked_at)
$$;

insert into public.calendar(id,rankedin_id,event_name,slug) select i,'7'||lpad(i::text,3,'0'),'Fixture '||i,'fixture-'||i
  from generate_series(1,28) i;
update public.calendar set rankedin_id=' 7001 ',rankedin_url=' https://www.rankedin.com/en/tournament/7001/fixture?view=draws ',
  description='Saved 4M event',organiser_email='host@fixture.invalid',entry_fee=285.75,
  registration_closes_at=now()+interval '4 days' where id=1;
update public.calendar set rankedin_id=null where id=2;
update public.calendar set is_manual=false where id=3;
update public.calendar set is_weekly=true where id=4;
update public.calendar set is_quick_event=true where id=5;
update public.calendar set is_league=true where id=6;
update public.calendar set start_date=(now() at time zone 'Africa/Johannesburg')::date where id=7;
update public.calendar set start_date=(now() at time zone 'Africa/Johannesburg')::date-2 where id=8;
update public.calendar set event_status='completed' where id=9;
update public.calendar set event_status='cancelled' where id=10;
update public.calendar set rankedin_url='https://rankedin.com/en/tournament/99999/conflicting' where id=11;
update public.calendar set rankedin_url='https://rankedin.com/en/tournament/7012/conflicting' where id=13;
update public.calendar set rankedin_url='https://rankedin.com.example.test/en/tournament/7014/bad-origin' where id=14;
update public.calendar set rankedin_id=null,rankedin_url='https://rankedin.com/en/tournament/7021/only-url' where id=21;
update public.calendar set start_date=null where id=23;
update public.calendar set is_visible=false where id=24;
insert into public.tournament_divisions(event_id) select id from public.calendar where id<>20;
insert into public.draws(event_id,division_id,format,status)
  select event_id,id,'americano','draft' from public.tournament_divisions where event_id=19;
insert into public.draws(event_id,division_id,format,status)
  select event_id,id,'group_knockout','draft' from public.tournament_divisions where event_id=1;
insert into public.tournament_confirmations select event_id,id,'{"format":"team_americano"}'
  from public.tournament_divisions where event_id=22;
insert into public.draw_player_reviews select event_id,id,'{"workflow":{"format":"americano"}}'
  from public.tournament_divisions where event_id=25;

insert into public.event_registrations values(1,'Example Player','paid','private-contact');
insert into public.payments values(1,285.75,'synthetic-receipt');
insert into public.rankedin_results_cache(event_id,rankedin_id,has_results,has_draw,classes,winners,last_synced_at) values
  (1,'7001',false,false,'[{"IsPublished":false,"TournamentDraws":[{}]}]','[]',now()),
  (15,'7015',true,false,'[]','[]',now()),
  (16,'7016',false,true,'{}','[]',now()),
  (17,'7017',false,false,'[{"IsPublished":true,"TournamentDraws":[{}]}]','[]',now()),
  (26,'7026',false,false,'{"malformed":true}','[]',now()),
  (27,'7777',true,false,'[]','[]',now());
insert into public.rankedin_cache(url,payload) values
  ('https://api.rankedin.com/v1/tournament/GetClassesAndDrawNamesAsync/?tournamentId=7018','[{"ShowDraws":true,"TournamentDraws":[{}]}]');
insert into private.rankedin_history_records(kind,record_key,event_key,data) values
  ('event','published-tournament:7028','tournament:7028','{"providerId":"7028","classes":[{"HasResults":true}]}');
create temporary table untouched_event as select to_jsonb(c)-array['rankedin_id','rankedin_url'] as data from public.calendar c where id=1;
create temporary table untouched_registrations as select * from public.event_registrations;
create temporary table untouched_payments as select * from public.payments;
create temporary table untouched_cache as select * from public.rankedin_results_cache;

do $$declare actor text;
begin
  assert (select relrowsecurity from pg_class where oid='private.event_competition_handovers'::regclass);
  assert (select relrowsecurity from pg_class where oid='private.event_competition_handover_clearances'::regclass);
  foreach actor in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(actor,'private.event_competition_handovers','SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');
    assert not has_table_privilege(actor,'private.event_competition_handover_clearances','SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');
    assert has_function_privilege(actor,'public.record_admin_competition_handover_clearance(bigint,uuid,uuid,text,text,timestamptz)','EXECUTE')=(actor='service_role');
    assert has_function_privilege(actor,'public.review_admin_event_competition_handover(bigint)','EXECUTE')=(actor='authenticated');
    assert has_function_privilege(actor,'public.confirm_admin_event_competition_handover(bigint,text)','EXECUTE')=(actor='authenticated');
    assert has_function_privilege(actor,'public.get_public_event_competition_handover(text)','EXECUTE');
    assert has_function_privilege(actor,'public.get_public_event_competition_handovers(text[])','EXECUTE');
  end loop;
  assert not (select prosecdef from pg_proc where oid='public.get_public_event_competition_handovers(text[])'::regprocedure);
end $$;
set role anon;
select pg_temp.expect_error($q$select pg_temp.review(1)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.clearance(1,repeat('a',64),'7001')$q$,'42501');
select pg_temp.expect_error($q$select public.get_public_event_competition_handover('07001')$q$,'22023');
select pg_temp.expect_error($q$select public.get_public_event_competition_handover('9223372036854775808')$q$,'22023');
select pg_temp.expect_error($q$select public.get_public_event_competition_handovers(null)$q$,'22023');
select pg_temp.expect_error($q$select public.get_public_event_competition_handovers(array['7001',null])$q$,'22023');
select pg_temp.expect_error($q$select public.get_public_event_competition_handovers(array['7001','07001'])$q$,'22023');
select pg_temp.expect_error($q$select public.get_public_event_competition_handovers(array['9223372036854775808'])$q$,'22023');
select pg_temp.expect_error($q$select public.get_public_event_competition_handovers(array_fill('7001'::text,array[101]))$q$,'22023');
do $$begin
  assert public.get_public_event_competition_handover('7001') is null;
  assert public.get_public_event_competition_handovers(array[]::text[])='{}'::jsonb;
  assert public.get_public_event_competition_handovers(array['7001','9223372036854775807'])='{}'::jsonb;
  assert exists(select from public.rankedin_results_cache where event_id=1);
end $$;
reset role;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.confirm(1,repeat('a',64))$q$,'42501');
reset role;
set role authenticated;
select pg_temp.actor(null,'platform-a');
select pg_temp.expect_error($q$select pg_temp.review(1)$q$,'42501');
select pg_temp.actor(3,'host');
select pg_temp.expect_error($q$select pg_temp.review(1)$q$,'42501');
select pg_temp.actor(4,'expired-platform');
select pg_temp.expect_error($q$select pg_temp.review(1)$q$,'42501');
select pg_temp.actor(1,'platform-a');

do $$declare event bigint; review jsonb;
begin
  review:=pg_temp.review(1);
  assert review->>'state'='ready' and review->>'eventId'='1' and review->>'providerId'='7001';
  assert review->>'eventName'='Fixture 1' and review->>'startDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  assert review->>'reviewToken' ~ '^[a-f0-9]{64}$' and review->'handedOverAt'='null' and review->'reason'='null';
  assert review::text not like '%private-contact%' and review::text not like '%fixture.invalid%' and review::text not like '%view=draws%';
  perform set_config('fixture.token_1',review->>'reviewToken',false);
  assert pg_temp.review(2)->>'state'='unlinked' and pg_temp.review(2)->'providerId'='null';
  foreach event in array array[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,22,23,25,28,396] loop
    review:=pg_temp.review(event);
    assert review->>'state'='blocked' and review->>'reason' is not null and review->'reviewToken'='null', review::text;
    perform pg_temp.expect_error(format('select pg_temp.confirm(%s,repeat(''a'',64))',event),'40001');
  end loop;
  assert pg_temp.review(21)->>'state'='ready' and pg_temp.review(21)->>'providerId'='7021';
  assert pg_temp.review(24)->>'state'='ready';
  assert pg_temp.review(26)->>'state'='ready';
  assert pg_temp.review(27)->>'state'='ready';
end $$;

select pg_temp.actor(2,'platform-b');
select pg_temp.expect_error($q$select pg_temp.confirm(1,current_setting('fixture.token_1'))$q$,'40001','%changed%');
select pg_temp.expect_error($q$select pg_temp.confirm(1,pg_temp.review(1)->>'reviewToken')$q$,'40001','RankedIn must be checked again%');
select pg_temp.actor(1,'platform-a');
select set_config('fixture.token_21',pg_temp.review(21)->>'reviewToken',false);
select pg_temp.expect_error($q$select pg_temp.confirm(1,current_setting('fixture.token_1'))$q$,'40001','RankedIn must be checked again%');
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7001')$q$,'42501');
do $$begin
  assert pg_temp.confirm(31,repeat('f',64))=pg_temp.review(31);
end $$;
reset role;

set role service_role;
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7001',1,2)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7001',3,3)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7001',4,4)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7002')$q$,'40001','%changed%');
select pg_temp.expect_error($q$select pg_temp.clearance(1,repeat('a',64),'7001')$q$,'40001','%changed%');
select pg_temp.expect_error($q$select pg_temp.clearance(3,repeat('a',64),'7003')$q$,'40001','%changed%');
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7001',1,1,null)$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7001',1,1,
  clock_timestamp()-interval '2 minutes')$q$,'40001','RankedIn must be checked again%');
select pg_temp.expect_error($q$select pg_temp.clearance(1,current_setting('fixture.token_1'),'7001',1,1,
  clock_timestamp()+interval '6 seconds')$q$,'40001','RankedIn must be checked again%');
do $$begin
  perform set_config('fixture.checked_1',(clock_timestamp()-interval '30 seconds')::text,false);
  assert pg_temp.clearance(1,current_setting('fixture.token_1'),'7001',1,1,current_setting('fixture.checked_1')::timestamptz);
  assert pg_temp.clearance(21,current_setting('fixture.token_21'),'7021',1,1,clock_timestamp()+interval '2 seconds');
end $$;
reset role;
do $$begin
  assert (select checked_at from private.event_competition_handover_clearances where event_id=1)
    =current_setting('fixture.checked_1')::timestamptz;
end $$;

set role authenticated;
select set_config('fixture.session','94000000-0000-4000-8000-000000000011',false);
select pg_temp.expect_error($q$select pg_temp.confirm(1,current_setting('fixture.token_1'))$q$,'40001','RankedIn must be checked again%');
select pg_temp.actor(1,'platform-a');
reset role;

update private.event_competition_handover_clearances set checked_at=now()-interval '2 minutes 1 second' where event_id=21;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm(21,current_setting('fixture.token_21'))$q$,'40001','RankedIn must be checked again%');
reset role;
set role service_role;
do $$begin
  assert pg_temp.clearance(21,current_setting('fixture.token_21'),'7021');
end $$;
reset role;
update public.calendar set event_name='Changed name while reviewing' where id=21;
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm(21,current_setting('fixture.token_21'))$q$,'40001','%changed%');
select pg_temp.expect_error($q$select pg_temp.confirm(21,pg_temp.review(21)->>'reviewToken')$q$,'40001','RankedIn must be checked again%');
select set_config('fixture.receipt_1',pg_temp.confirm(1,current_setting('fixture.token_1'))::text,false);
do $$declare receipt jsonb:=current_setting('fixture.receipt_1')::jsonb;
begin
  assert receipt->>'state'='complete' and receipt->>'providerId'='7001' and receipt->>'handedOverAt' ~ 'Z$';
  assert receipt->'reviewToken'='null' and receipt->'reason'='null';
  assert pg_temp.confirm(1,current_setting('fixture.token_1'))=receipt;
  assert pg_temp.review(1)=receipt;
end $$;
reset role;

do $$begin
  assert (select rankedin_id is null and rankedin_url is null and is_manual from public.calendar where id=1);
  assert not exists(select from private.event_competition_handover_clearances where event_id in (1,31));
  assert (select to_jsonb(c)-array['rankedin_id','rankedin_url'] from public.calendar c where id=1)=(select data from untouched_event);
  assert (select array_agg(c.receipt) from public.payments c)=(select array_agg(c.receipt) from untouched_payments c);
  assert (select array_agg(c.private_contact) from public.event_registrations c)=(select array_agg(c.private_contact) from untouched_registrations c);
  assert not exists(select * from public.rankedin_results_cache except select * from untouched_cache)
    and not exists(select * from untouched_cache except select * from public.rankedin_results_cache);
  assert exists(select from private.event_competition_handovers where event_id=1 and provider_id='7001'
    and original_rankedin_id=' 7001 ' and original_rankedin_url=' https://www.rankedin.com/en/tournament/7001/fixture?view=draws '
    and event_slug='fixture-1' and handed_over_by='93000000-0000-4000-8000-000000000001'
    and review_token=current_setting('fixture.token_1'));
end $$;

set role service_role;
do $$begin
  assert pg_temp.clearance(1,current_setting('fixture.token_1'),'7001');
  assert pg_temp.clearance(31,repeat('f',64),'7031');
end $$;
select pg_temp.expect_error($q$update public.calendar set rankedin_id='7001',rankedin_url='https://rankedin.com/en/tournament/7001/fixture' where id=1$q$,
  '23514','This tournament is run in 4M.%');
select pg_temp.expect_error($q$insert into public.calendar(id,rankedin_id,is_manual,is_quick_event) values(101,'7001',false,true)$q$,
  '23514','This RankedIn tournament has already moved to 4M.');
select pg_temp.expect_error($q$update public.calendar set rankedin_url='https://rankedin.com/en/tournament/7001/fixture' where id=2$q$,
  '23514','This RankedIn tournament has already moved to 4M.');
update public.rankedin_results_cache set has_draw=true,has_results=true,classes='[{"HasResults":true}]' where event_id=1;
do $$begin
  assert exists(select from public.rankedin_results_cache where event_id=1 and has_draw and has_results);
  assert public.get_public_event_competition_handover('7001')='{"status":"moved","eventId":"1","slug":"fixture-1"}'::jsonb;
end $$;
reset role;
set role authenticated;
do $$begin
  assert not exists(select from public.rankedin_results_cache where event_id=1);
  assert exists(select from public.rankedin_results_cache where event_id=15);
end $$;
select pg_temp.expect_error($q$update public.calendar set is_manual=false where id=1$q$,'23514','This tournament is run in 4M.%');
select pg_temp.expect_error($q$update public.calendar set is_weekly=true where id=1$q$,'23514','This tournament is run in 4M.%');
update public.calendar set event_name='New public name',slug='new-public-slug',rankedin_id='',rankedin_url='   ',registration_access='code' where id=1;
do $$begin
  assert public.get_public_event_competition_handover('7001')='{"status":"unavailable"}'::jsonb;
  assert public.get_public_event_competition_handovers(array['7001','7002'])='{"7001":{"status":"unavailable"}}'::jsonb;
  assert pg_temp.review(1)=current_setting('fixture.receipt_1')::jsonb;
  assert (select rankedin_id is null and rankedin_url is null from public.calendar where id=1);
end $$;
update public.calendar set registration_access='public',sanction_status='pending' where id=1;
do $$begin
  assert public.get_public_event_competition_handover('7001')='{"status":"unavailable"}'::jsonb;
end $$;
update public.calendar set sanction_status='approved',event_status='cancelled' where id=1;
do $$begin
  assert public.get_public_event_competition_handover('7001')='{"status":"unavailable"}'::jsonb;
  assert pg_temp.review(1)=current_setting('fixture.receipt_1')::jsonb;
  assert pg_temp.confirm(1,current_setting('fixture.token_1'))=current_setting('fixture.receipt_1')::jsonb;
end $$;
update public.calendar set event_status='completed' where id=1;
reset role;
set role anon;
do $$begin
  assert public.get_public_event_competition_handover('7001')='{"status":"moved","eventId":"1","slug":"new-public-slug"}'::jsonb;
  assert not exists(select from public.rankedin_results_cache where event_id=1);
  assert exists(select from public.rankedin_results_cache where event_id=15);
end $$;
reset role;

-- A failed Calendar write rolls back the handover receipt and its consumed clearance together.
set role authenticated;
select set_config('fixture.token_27',pg_temp.review(27)->>'reviewToken',false);
reset role;
set role service_role;
do $$begin
  assert pg_temp.clearance(27,current_setting('fixture.token_27'),'7027');
end $$;
reset role;
create function pg_temp.fail_handover_write() returns trigger language plpgsql as $$
begin
  raise exception 'Fixture Calendar update rejected.' using errcode='23514';
end $$;
create trigger fixture_handover_write before update on public.calendar
for each row when (new.id=27 and new.rankedin_id is null) execute function pg_temp.fail_handover_write();
set role authenticated;
select pg_temp.expect_error($q$select pg_temp.confirm(27,current_setting('fixture.token_27'))$q$,'23514','Fixture Calendar update rejected.');
reset role;
do $$begin
  assert exists(select from public.calendar where id=27 and rankedin_id='7027');
  assert exists(select from private.event_competition_handover_clearances where event_id=27);
  assert not exists(select from private.event_competition_handovers where event_id=27);
end $$;
drop trigger fixture_handover_write on public.calendar;
set role authenticated;
do $$begin
  assert pg_temp.confirm(27,current_setting('fixture.token_27'))->>'state'='complete';
end $$;
reset role;
do $$begin
  assert not exists(select from private.event_competition_handover_clearances where event_id=27);
end $$;

create temporary table handover_connections as select format('dbname=%L user=%L port=%L host=%L',
  current_database(),current_user,current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))) value;
select dblink_connect('handover_admin',(select value from handover_connections));
select dblink_connect('handover_importer',(select value from handover_connections));
select dblink_exec('handover_admin','set statement_timeout=''10s''');
select dblink_exec('handover_importer','set statement_timeout=''10s''');
select dblink_exec('handover_admin','set role authenticated');
select dblink_exec('handover_importer','set role service_role');
select dblink_exec('handover_admin','set fixture.actor=''93000000-0000-4000-8000-000000000001''');
select dblink_exec('handover_admin','set fixture.email=''platform-a@fixture.invalid''');
select dblink_exec('handover_admin','set fixture.session=''94000000-0000-4000-8000-000000000001''');
select set_config('fixture.admin_pid',pid::text,false) from dblink('handover_admin','select pg_backend_pid()') remote(pid integer);
select set_config('fixture.importer_pid',pid::text,false) from dblink('handover_importer','select pg_backend_pid()') remote(pid integer);
create function pg_temp.wait_for_handover_lock(p_connection text,p_pid text) returns void language plpgsql as $$
declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=current_setting(p_pid)::integer and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy(p_connection)=0 then
      raise exception 'The concurrent handover operation did not wait for the reviewed lock';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;

set role authenticated;
select set_config('fixture.token_24',pg_temp.review(24)->>'reviewToken',false);
select set_config('fixture.token_26',pg_temp.review(26)->>'reviewToken',false);
reset role;
set role service_role;
do $$begin
  assert pg_temp.clearance(24,current_setting('fixture.token_24'),'7024');
  assert pg_temp.clearance(26,current_setting('fixture.token_26'),'7026');
end $$;
reset role;

-- A provider proof that expires while waiting for the tournament lock cannot be recorded.
begin;
select pg_advisory_xact_lock(hashtextextended('tm:26',0));
select dblink_send_query('handover_importer',format($query$do $$begin
  perform public.record_admin_competition_handover_clearance(26,'93000000-0000-4000-8000-000000000001',
    '94000000-0000-4000-8000-000000000001',%L,'7026',clock_timestamp()-interval '1 minute 59 seconds');
  raise exception 'Expired provider evidence was recorded after the lock wait.';
exception when serialization_failure then
  assert sqlerrm='RankedIn must be checked again before confirming this handover.';
end $$;$query$,current_setting('fixture.token_26')));
select pg_temp.wait_for_handover_lock('handover_importer','fixture.importer_pid');
select pg_sleep(1.1);
commit;
select * from dblink_get_result('handover_importer') remote(value text);
select * from dblink_get_result('handover_importer') remote(value text);

begin;
set local role authenticated;
select set_config('fixture.receipt_24',pg_temp.confirm(24,current_setting('fixture.token_24'))::text,false);
reset role;
select dblink_send_query('handover_admin',format('select public.confirm_admin_event_competition_handover(24,%L)',current_setting('fixture.token_24')));
select pg_temp.wait_for_handover_lock('handover_admin','fixture.admin_pid');
select dblink_send_query('handover_importer',$query$do $$begin
  insert into public.calendar(id,rankedin_id,is_manual) values(102,'7024',false);
  raise exception 'The old importer inserted a Calendar alias during the handover';
exception when check_violation then
  assert sqlerrm='This RankedIn tournament has already moved to 4M.';
end $$;$query$);
select pg_temp.wait_for_handover_lock('handover_importer','fixture.importer_pid');
commit;
do $$begin
  assert (select value from dblink_get_result('handover_admin') remote(value jsonb))=current_setting('fixture.receipt_24')::jsonb;
  assert not exists(select from public.calendar where id=102);
  assert (select count(*) from private.event_competition_handovers where event_id=24)=1;
end $$;
select * from dblink_get_result('handover_admin') remote(value jsonb);
select * from dblink_get_result('handover_importer') remote(value text);
select * from dblink_get_result('handover_importer') remote(value text);

-- Publication evidence committed while a confirmation waits blocks the move.
begin;
set local role service_role;
update public.rankedin_results_cache set has_results=true where event_id=26;
reset role;
select dblink_send_query('handover_admin',format($query$do $$begin
  perform public.confirm_admin_event_competition_handover(26,%L);
  raise exception 'The confirmation missed a concurrently saved provider result';
exception when serialization_failure then
  assert sqlerrm='The event or its RankedIn evidence changed. Review the handover again.';
end $$;$query$,current_setting('fixture.token_26')));
select pg_temp.wait_for_handover_lock('handover_admin','fixture.admin_pid');
commit;
select * from dblink_get_result('handover_admin') remote(value text);
select * from dblink_get_result('handover_admin') remote(value text);
select dblink_disconnect('handover_admin');
select dblink_disconnect('handover_importer');

do $$begin
  assert not exists(select from private.event_competition_handovers where event_id=26);
  assert (select rankedin_id from public.calendar where id=26)='7026';
  assert exists(select from private.event_competition_handover_clearances where event_id=26);
  assert not exists(select from private.event_competition_handover_clearances where event_id in (1,24,31));
end $$;
delete from public.tournament_divisions where event_id=24;
delete from public.calendar where id=24;
do $$begin
  assert public.get_public_event_competition_handover('7024')='{"status":"unavailable"}'::jsonb;
  perform pg_temp.expect_error($q$insert into public.calendar(id,is_manual) values(24,true)$q$,'23514','This tournament is run in 4M.%');
end $$;
set role anon;
do $$begin
  assert public.get_public_event_competition_handovers(array['7001','7024','7002','7001'])=
    '{"7001":{"status":"moved","eventId":"1","slug":"new-public-slug"},"7024":{"status":"unavailable"}}'::jsonb;
  assert public.get_public_event_competition_handovers(array_fill('7001'::text,array[100]))=
    jsonb_build_object('7001',public.get_public_event_competition_handover('7001'));
end $$;
reset role;
select 'Live handover clearance, reviewed event handover, public lookup, legacy protection and concurrency checks passed' as result;
