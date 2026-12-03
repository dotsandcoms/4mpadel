\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_admin_event_cancellation_operation_test'
    or exists(select from pg_namespace where nspname in ('auth','private'))
    or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') then
    raise exception 'Use the empty disposable fourm_admin_event_cancellation_operation_test database.';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create extension dblink;
create schema auth;
create schema private;
create table auth.users(email text primary key,deleted_at timestamptz,banned_until timestamptz);
create table public.organisations(id uuid primary key,status text);
create table public.organisation_members(organisation_id uuid,user_email text,role text,
  primary key(organisation_id,user_email));
create table public.calendar(id bigint primary key,organisation_id uuid,is_manual boolean default true,
  is_league boolean default false,paystack_subaccount_checkout boolean default false,event_status text default 'active',
  cancelled_at timestamptz,cancelled_by text,cancellation_reason text,cancellation_refund_status text,
  featured_event boolean default true,featured_result boolean default true,is_spotlight boolean default true,
  allow_payments boolean default true,event_name text default 'Saved tournament',
  allow_payments_after_close boolean default true,registration_closes_at timestamptz);
create table public.tournament_divisions(id uuid primary key,event_id bigint references public.calendar(id),
  name text,is_active boolean default true,entries_close_at timestamptz);
create table public.event_registrations(id uuid primary key default gen_random_uuid(),
  event_id bigint references public.calendar(id),division_id uuid references public.tournament_divisions(id),
  division text,status text default 'registered',payment_status text default 'pending',memo text);
create table public.payments(id uuid primary key,event_id bigint references public.calendar(id),
  status text,is_test boolean default false,metadata jsonb not null default '{}',amount numeric default 340);
create table public.payment_refunds(id uuid primary key,reason text);
create table private.event_checkout_holds(id uuid primary key default gen_random_uuid(),payment_id uuid,
  state text default 'active',event_id bigint,division_id uuid,division text);
create table private.event_paystack_routes(event_id bigint primary key,organisation_id uuid);
create table private.native_team_leagues(event_id bigint primary key references public.calendar(id));
create table private.native_club_leagues(event_id bigint primary key references public.calendar(id));
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
  select p_email='platform@fixture.invalid'
$$;
create function public.paystack_split_staff_permission(p_event_id bigint,p_email text) returns boolean
language sql stable as $$
  select public.is_super_admin(p_email) or exists (
    select 1 from public.organisation_members m where m.organisation_id=r.organisation_id
    and lower(trim(m.user_email))=lower(trim(p_email)) and m.role in ('owner','admin')
  ) from private.event_paystack_routes r where r.event_id=p_event_id
$$;
create function private.worker_write() returns boolean language sql stable as $$
  select current_setting('role',true) in ('none','service_role')
$$;
-- A surrogate for the established checkout worker verifies that this migration
-- only intercepts cancelled scopes and retains the existing retry contract.
create function public.finalize_paid_event_checkout(p_payment_id uuid) returns jsonb
language sql security definer as $$
  select case when metadata->>'registration_review_required'='true' then '{"savedRows":[],"persisted":false,"needsReview":true}'::jsonb
    else jsonb_build_object('delegated',id::text) end from public.payments where id=p_payment_id
$$;
create function public.assert_event_registration_payments_open(p_rows jsonb) returns void language sql as $$select null::void$$;
revoke all on function public.assert_event_registration_payments_open(jsonb) from public,anon;
grant execute on function public.assert_event_registration_payments_open(jsonb) to authenticated,service_role;
grant select on public.calendar,public.tournament_divisions to service_role;
\ir ../supabase/migrations/20260914160000_division_cancellation.sql
\ir ../supabase/migrations/20261203084424_claim_event_cancellation_operation.sql

create function pg_temp.fixture_id(p_input text) returns uuid language sql immutable strict as $$select md5(p_input)::uuid$$;
create function pg_temp.expect_error(p_sql text,p_state text,p_message text default '%')
returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state and sqlerrm like p_message then return; end if;
    raise;
  end;
  raise exception 'Expected %, % from %',p_state,p_message,p_sql;
end $$;
create function pg_temp.fixture_claim(p_event bigint,p_division uuid default null,p_division_name text default null,
  p_email text default 'host@fixture.invalid',p_split boolean default false,p_scoped boolean default true,
  p_organisation uuid default md5('host')::uuid) returns jsonb language sql as $$
  select public.claim_event_cancellation_operation(p_event,p_division,p_email,'  Severe weather  ',
    p_organisation,p_split,p_scoped,p_division_name)
$$;

insert into auth.users(email,deleted_at,banned_until) values
  ('host@fixture.invalid',null,null),('admin@fixture.invalid',null,null),('member@fixture.invalid',null,null),
  ('platform@fixture.invalid',null,null),('other@fixture.invalid',null,null),('legacy@fixture.invalid',null,null),
  ('deleted@fixture.invalid',now(),null),('banned@fixture.invalid',null,now()+interval '1 day');
insert into public.organisations values
  (pg_temp.fixture_id('host'),'approved'),(pg_temp.fixture_id('other'),'approved'),
  (pg_temp.fixture_id('pending'),'pending');
insert into public.organisation_members values
  (pg_temp.fixture_id('host'),'host@fixture.invalid','owner'),
  (pg_temp.fixture_id('host'),'admin@fixture.invalid','admin'),
  (pg_temp.fixture_id('host'),'member@fixture.invalid','member'),
  (pg_temp.fixture_id('host'),'deleted@fixture.invalid','owner'),
  (pg_temp.fixture_id('host'),'banned@fixture.invalid','owner'),
  (pg_temp.fixture_id('other'),'other@fixture.invalid','owner'),
  (pg_temp.fixture_id('pending'),'host@fixture.invalid','owner');
insert into public.calendar(id,organisation_id)
  select event_id,pg_temp.fixture_id('host') from generate_series(1,17) event_id;
insert into public.calendar(id,organisation_id) values(9007199254740995,null);
update public.calendar set is_manual=false where id=2;
update public.calendar set organisation_id=pg_temp.fixture_id('pending') where id=3;
update public.calendar set paystack_subaccount_checkout=true where id in (4,5);
update public.calendar set is_league=true where id in (14,15,16);
insert into private.event_paystack_routes values(4,pg_temp.fixture_id('host')),(5,pg_temp.fixture_id('other'));
insert into private.native_team_leagues values(14);
insert into private.native_club_leagues values(15);
insert into public.tournament_divisions(id,event_id,name) values
  (pg_temp.fixture_id('1-open'),1,'Open'),(pg_temp.fixture_id('1-mixed'),1,'Mixed'),
  (pg_temp.fixture_id('6-open'),6,'Open'),(pg_temp.fixture_id('6-open-duplicate'),6,'Open'),
  (pg_temp.fixture_id('11-open'),11,'Open'),(pg_temp.fixture_id('11-mixed'),11,'Mixed'),
  (pg_temp.fixture_id('12-open'),12,'Open'),(pg_temp.fixture_id('12-mixed'),12,'Mixed');
insert into public.event_registrations(id,event_id,division_id,division,status,payment_status,memo) values
  (pg_temp.fixture_id('eligible'),1,pg_temp.fixture_id('1-open'),'Open','registered','pending','keep me'),
  (pg_temp.fixture_id('archived'),1,pg_temp.fixture_id('1-open'),'Open','withdrawn','pending',null),
  (pg_temp.fixture_id('legacy-ambiguous'),6,null,'Open','registered','pending','unassigned'),
  (pg_temp.fixture_id('native-balance'),11,pg_temp.fixture_id('11-open'),'Open','registered','paid',null);
insert into public.payments(id,event_id,status,metadata) values
  (pg_temp.fixture_id('late-division'),1,'success',jsonb_build_object('source','manual_event','covers',
    jsonb_build_array(jsonb_build_object('type','entry','event_id','1','division','Open','division_id',pg_temp.fixture_id('1-open'))))),
  (pg_temp.fixture_id('unrelated'),1,'success',jsonb_build_object('source','manual_event','registration_rows',
    jsonb_build_array(jsonb_build_object('event_id','1','division','Mixed','division_id',pg_temp.fixture_id('1-mixed'))))),
  (pg_temp.fixture_id('native-balance-payment'),11,'processing',jsonb_build_object('source','native_entry_balance',
    'registration_id',pg_temp.fixture_id('native-balance'),'division','Open')),
  (pg_temp.fixture_id('late-event'),8,'success',jsonb_build_object('source','manual_event','covers',
    jsonb_build_array(jsonb_build_object('type','entry','event_id','7','division','Open')))),
  (pg_temp.fixture_id('already-persisted'),7,'success','{"source":"manual_event","registrations_persisted":true}');
insert into private.event_checkout_holds(payment_id,state,event_id)
  values(pg_temp.fixture_id('late-division'),'active',1),(pg_temp.fixture_id('late-event'),'active',7),
    (pg_temp.fixture_id('late-event'),'consumed',8);

-- RPC access is limited to the Edge worker and the in-flight ledger is private
-- even to service_role clients with API access.
do $$begin
  assert not has_function_privilege('anon','public.claim_event_cancellation_operation(bigint,uuid,text,text,uuid,boolean,boolean,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.finish_event_cancellation_operation(bigint,uuid,text)','EXECUTE');
  assert not has_function_privilege('anon','public.finalize_paid_event_checkout(uuid)','EXECUTE');
  assert not has_function_privilege('anon','public.assert_event_registration_payments_open(jsonb)','EXECUTE');
  assert not has_table_privilege('service_role','private.event_cancellation_operations','SELECT');
  assert (select relrowsecurity from pg_class where oid='private.event_cancellation_operations'::regclass);
end $$;
set role authenticated;
select pg_temp.expect_error('select pg_temp.fixture_claim(1)','42501');
reset role;

set role service_role;
do $$begin
  perform pg_temp.expect_error('select pg_temp.fixture_claim(0)','22023');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(99)','P0002');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(2)','22023','Only events with 4M%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(14)','22023','League entries need a separate%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(15)','22023','League entries need a separate%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,p_email=>''member@fixture.invalid'')','42501');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,p_email=>''other@fixture.invalid'')','42501');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,p_email=>''deleted@fixture.invalid'')','42501');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,p_email=>''banned@fixture.invalid'')','42501');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(3,p_organisation=>md5(''pending'')::uuid)','42501','The current organiser%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(4)','40001','The event host or refund routing changed%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(5,p_split=>true)','42501','Current access%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,p_organisation=>md5(''other'')::uuid)','40001');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,md5(''6-open'')::uuid,''Open'')','40001','The selected division%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,md5(''1-open'')::uuid,''Old Open'')','40001','The division name changed%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,md5(''1-open'')::uuid)','22023');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(6,md5(''6-open'')::uuid,''Open'')','40001','Some entries share%');
end $$;
reset role;
do $$begin
  assert not exists(select from private.event_cancellation_operations);
  assert not exists(select from public.calendar where cancelled_at is not null);
  assert not exists(select from public.tournament_divisions where cancelled_at is not null);
end $$;

update public.organisation_members set role='member' where user_email='admin@fixture.invalid';
set role service_role;
select pg_temp.expect_error('select pg_temp.fixture_claim(1,p_email=>''admin@fixture.invalid'')','42501','Current organisation%');
reset role;

set role service_role;
select set_config('fixture.division_operation',pg_temp.fixture_claim(1,pg_temp.fixture_id('1-open'),'Open')::text,false);
do $$declare receipt jsonb:=current_setting('fixture.division_operation')::jsonb;
begin
  assert receipt=jsonb_build_object('eventId','1','divisionId',md5('1-open')::uuid::text,'divisionName','Open',
    'operationId',(receipt->>'operationId')::uuid::text);
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1)','40001','Another cancellation%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,md5(''1-mixed'')::uuid,''Mixed'')','40001','Another cancellation%');
  perform pg_temp.expect_error('select pg_temp.fixture_claim(1,md5(''1-open'')::uuid,''Open'')','40001','This division is already cancelled%');
  assert public.finish_event_cancellation_operation(1,gen_random_uuid(),'complete') is null;
  assert public.finish_event_cancellation_operation(8,(receipt->>'operationId')::uuid,'complete') is null;
  perform pg_temp.expect_error(format('select public.finish_event_cancellation_operation(1,%L,''modified'')',receipt->>'operationId'),'22023');
end $$;
reset role;
do $$begin
  assert (select cancelled_at is not null and not is_active and cancelled_by='host@fixture.invalid'
      and cancellation_reason='Severe weather' and cancellation_refund_status='processing'
    from public.tournament_divisions where id=md5('1-open')::uuid);
  assert (select event_status='active' and allow_payments from public.calendar where id=1);
  assert (select status='registered' and memo='keep me' from public.event_registrations where id=md5('eligible')::uuid);
  perform pg_temp.expect_error($q$insert into public.event_registrations(event_id,division) values(1,'Open')$q$,'23514');
  perform pg_temp.expect_error($q$update public.event_registrations set payment_status='paid' where id=md5('eligible')::uuid$q$,'23514');
  perform pg_temp.expect_error($q$update public.event_registrations set status='registered' where id=md5('archived')::uuid$q$,'23514');
  perform pg_temp.expect_error($q$update public.event_registrations set division_id=md5('1-mixed')::uuid,division='Mixed'
    where id=md5('eligible')::uuid$q$,'23514','Entries in a cancelled%');
  perform pg_temp.expect_error($q$insert into private.event_checkout_holds(event_id,division_id,division)
    values(1,md5('1-open')::uuid,'Open')$q$,'23514','This event or division is cancelled and closed to checkout.');
  perform pg_temp.expect_error($q$insert into public.payments(id,event_id,status,metadata) values
    (gen_random_uuid(),1,'processing','{"source":"manual_event","covers":[{"type":"entry","division":"Open"}]}')$q$,
    '23514','This event or division is cancelled and closed to payments.');
end $$;
update public.event_registrations set status='withdrawn',memo='Refund audit' where id=md5('eligible')::uuid;
insert into public.event_registrations(event_id,division_id,division) values(1,md5('1-mixed')::uuid,'Mixed');

set role service_role;
do $$declare claim_id uuid:=(current_setting('fixture.division_operation')::jsonb->>'operationId')::uuid;
begin
  perform pg_temp.expect_error($q$select public.assert_event_registration_payments_open('[{"event_id":1,"division":"open"}]')$q$,
    '23514','This event or division is cancelled and closed to payments.');
  perform public.assert_event_registration_payments_open('[{"event_id":1,"division":"Mixed"}]');
  assert public.finalize_paid_event_checkout(md5('unrelated')::uuid)->>'delegated'=md5('unrelated')::uuid::text;
  assert public.finalize_paid_event_checkout(md5('late-division')::uuid)='{"savedRows":[],"persisted":false,"needsReview":true}'::jsonb;
  assert public.finalize_paid_event_checkout(md5('late-division')::uuid)='{"savedRows":[],"persisted":false,"needsReview":true}'::jsonb;
  assert public.finish_event_cancellation_operation(1,claim_id,'complete')='needs_attention';
  assert public.finish_event_cancellation_operation(1,claim_id,'complete') is null;
  -- This scope can proceed even when prior division refunds need finance review.
  assert pg_temp.fixture_claim(1)->>'eventId'='1';
end $$;
reset role;
update public.calendar set allow_payments_after_close=false,registration_closes_at=now()-interval '1 hour' where id=10;
set role service_role;
select pg_temp.expect_error($q$select public.assert_event_registration_payments_open('[{"event_id":10,"division":"Open"}]')$q$,
  'P0001','Payments have closed.%');
reset role;
do $$begin
  assert (select amount=340 and status='success' and metadata->>'registration_review_reason'='event_or_division_cancelled'
    from public.payments where id=md5('late-division')::uuid);
  assert (select state='expired' from private.event_checkout_holds where payment_id=md5('late-division')::uuid);
  assert (select cancelled_at is not null and event_status='cancelled' and cancelled_by='host@fixture.invalid'
    and cancellation_reason='Severe weather' and cancellation_refund_status='processing'
    and not (featured_event or featured_result or is_spotlight or allow_payments)
    and event_name='Saved tournament' from public.calendar where id=1);
  perform pg_temp.expect_error($q$insert into public.event_registrations(event_id,division) values(1,'Other')$q$,'23514');
end $$;

set role service_role;
do $$declare r jsonb;
begin
  r:=pg_temp.fixture_claim(4,p_email=>'platform@fixture.invalid',p_split=>true);
  assert public.finish_event_cancellation_operation(4,(r->>'operationId')::uuid,'processing')='processing';
  perform pg_temp.expect_error('select pg_temp.fixture_claim(4,p_email=>''platform@fixture.invalid'',p_split=>true)','40001','This event is already cancelled%');

  r:=pg_temp.fixture_claim(9007199254740995,p_email=>'legacy@fixture.invalid',p_scoped=>false,p_organisation=>null);
  assert r->>'eventId'='9007199254740995';
  assert public.finish_event_cancellation_operation(9007199254740995,(r->>'operationId')::uuid,'complete')='complete';
  r:=pg_temp.fixture_claim(16);
  assert public.finish_event_cancellation_operation(16,(r->>'operationId')::uuid,'complete')='complete';

  r:=pg_temp.fixture_claim(7);
  assert public.finish_event_cancellation_operation(7,(r->>'operationId')::uuid,'complete')='complete';
  assert public.finalize_paid_event_checkout(md5('already-persisted')::uuid)->>'delegated'=md5('already-persisted')::uuid::text;
  assert public.finalize_paid_event_checkout(md5('late-event')::uuid)->>'needsReview'='true';

  r:=pg_temp.fixture_claim(12,md5('12-open')::uuid,'Open');
  -- Pending provider refunds on the earlier division do not hold the event.
  assert public.finish_event_cancellation_operation(12,(r->>'operationId')::uuid,'processing')='processing';
  r:=pg_temp.fixture_claim(12,md5('12-mixed')::uuid,'Mixed');
  perform set_config('fixture.expiring_operation',r->>'operationId',false);
  r:=pg_temp.fixture_claim(11,md5('11-open')::uuid,'Open');
  perform set_config('fixture.native_operation',r->>'operationId',false);
end $$;
reset role;
do $$begin
  assert (select cancellation_refund_status='needs_attention' from public.calendar where id=7);
  assert (select event_status='active' and cancellation_refund_status is null from public.calendar where id=8);
  assert (select amount=340 and status='success' from public.payments where id=md5('late-event')::uuid);
  assert (select state='expired' from private.event_checkout_holds where payment_id=md5('late-event')::uuid and event_id=7);
  assert (select state='consumed' from private.event_checkout_holds where payment_id=md5('late-event')::uuid and event_id=8);
  assert exists(select from private.event_cancellation_operations where event_id=11);
end $$;
update public.payments set status='success',metadata=metadata||'{"verified_balance":true}'::jsonb where id=md5('native-balance-payment')::uuid;
do $$begin
  assert exists(select from private.event_cancellation_operations where event_id=11);
  assert (select cancellation_refund_status='needs_attention' from public.tournament_divisions where id=md5('11-open')::uuid);
  assert (select cancellation_refund_status is null from public.tournament_divisions where id=md5('11-mixed')::uuid);
  assert (select amount=340 and status='success' and metadata->>'verified_balance'='true'
    from public.payments where id=md5('native-balance-payment')::uuid);
  perform pg_temp.expect_error($q$insert into public.payments(id,event_id,status,metadata) values
    (gen_random_uuid(),11,'processing',jsonb_build_object('source','native_entry_balance','registration_id',md5('native-balance')::uuid))$q$,
    '23514','This event or division is cancelled and closed to payments.');
end $$;
update private.event_cancellation_operations set started_at=clock_timestamp()-interval '16 minutes' where event_id=12;
set role service_role;
do $$declare r jsonb;
begin
  assert public.finish_event_cancellation_operation(11,current_setting('fixture.native_operation')::uuid,'complete')='needs_attention';
  perform pg_temp.expect_error('select pg_temp.fixture_claim(12,md5(''12-mixed'')::uuid,''Mixed'')','40001','This division is already cancelled%');
  r:=pg_temp.fixture_claim(12);
  assert public.finish_event_cancellation_operation(12,current_setting('fixture.expiring_operation')::uuid,'complete') is null;
  assert public.finish_event_cancellation_operation(12,(r->>'operationId')::uuid,'complete')='complete';
end $$;
reset role;
do $$begin
  assert (select cancellation_refund_status='needs_attention' from public.tournament_divisions where id=md5('12-mixed')::uuid);
  assert (select cancellation_refund_status='processing' from public.tournament_divisions where id=md5('12-open')::uuid);
end $$;

-- An interrupted whole-event worker leaves a closed event for review. The
-- scheduled database pass retires its claim while keeping newer work active.
set role service_role;
select set_config('fixture.abandoned_event',pg_temp.fixture_claim(17)->>'operationId',false);
reset role;
do $$begin
  assert not has_function_privilege('authenticated','private.expire_event_cancellation_operations()','EXECUTE');
  assert private.expire_event_cancellation_operations()=0;
  update private.event_cancellation_operations set started_at=clock_timestamp()-interval '16 minutes' where event_id=17;
  assert private.expire_event_cancellation_operations()=1;
  assert private.expire_event_cancellation_operations()=0;
  assert (select event_status='cancelled' and cancellation_refund_status='needs_attention'
    from public.calendar where id=17);
end $$;
set role service_role;
do $$begin
  assert public.finish_event_cancellation_operation(17,current_setting('fixture.abandoned_event')::uuid,'complete') is null;
  perform pg_temp.expect_error('select pg_temp.fixture_claim(17)','40001','This event is already cancelled%');
end $$;
reset role;

-- Competing sessions begin while the still-empty event is being marked
-- cancelled. After lock release they must reevaluate committed current state.
create temporary table fixture_connections as
  select format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,current_setting('port'),
    trim(split_part(current_setting('unix_socket_directories'),',',1))) as value;
select dblink_connect('competing_claim',(select value from fixture_connections));
select dblink_connect('competing_entry',(select value from fixture_connections));
select dblink_exec('competing_claim',$q$set application_name='cancellation-operation-claim-fixture'$q$);
select dblink_exec('competing_entry',$q$set application_name='cancellation-operation-entry-fixture'$q$);
select dblink_exec('competing_claim',$q$set statement_timeout='10s'$q$);
select dblink_exec('competing_entry',$q$set statement_timeout='10s'$q$);
select dblink_exec('competing_claim','set role service_role');
begin;
set local role service_role;
select set_config('fixture.race_claim',pg_temp.fixture_claim(13)::text,false);
reset role;
select dblink_send_query('competing_claim',$query$do $$begin
  begin
    perform public.claim_event_cancellation_operation(13,null,'host@fixture.invalid','Second try',md5('host')::uuid,false,true);
  exception when serialization_failure then
    if sqlerrm like 'This event is already cancelled%' then return; end if;
    raise;
  end;
  raise exception 'Duplicate cancellation succeeded.';
end $$;$query$);
select dblink_send_query('competing_entry',$query$do $$begin
  begin
    insert into public.event_registrations(event_id,division) values(13,'Late');
  exception when check_violation then
    if sqlerrm like 'This event or division is cancelled%' then return; end if;
    raise;
  end;
  raise exception 'A registration entered after the cancellation claim.';
end $$;$query$);
do $$begin
  for i in 1..100 loop
    perform pg_stat_clear_snapshot();
    if (select count(*) from pg_stat_activity where application_name in (
      'cancellation-operation-claim-fixture','cancellation-operation-entry-fixture') and wait_event_type='Lock')=2 then
      return;
    end if;
    perform pg_sleep(0.01);
  end loop;
  raise exception 'Both competing sessions should wait for the Calendar lock.';
end $$;
commit;
select * from dblink_get_result('competing_claim') result(value text);
select * from dblink_get_result('competing_claim') result(value text);
select * from dblink_get_result('competing_entry') result(value text);
select * from dblink_get_result('competing_entry') result(value text);
select dblink_disconnect('competing_claim');
select dblink_disconnect('competing_entry');
do $$begin
  assert not exists(select from public.event_registrations where event_id=13);
  assert (select cancelled_by='host@fixture.invalid' and cancellation_reason='Severe weather' from public.calendar where id=13);
  assert (select operation_id=(current_setting('fixture.race_claim')::jsonb->>'operationId')::uuid
    from private.event_cancellation_operations where event_id=13);
end $$;

\echo Event cancellation claims, verified late payments, and concurrent entries passed.
