\set ON_ERROR_STOP on
do $fixture$
begin
  if current_database()<>'fourm_admin_host_division_move_test'
    or to_regclass('private.reviewed_division_move_amounts') is null
    or to_regclass('private.host_division_move_balance_checkouts') is not null then
    raise exception 'Replay the current host move fixture in its disposable database first.';
  end if;
end
$fixture$;

-- Reuse the current verified paid weekly pair, then install the actual
-- Paystack routing functions and configure additional synthetic routes.
create schema banking_private;
create table banking_private.payout_requests(event_id bigint,amount numeric);
alter table public.payment_refunds add column id uuid primary key default gen_random_uuid(),add column metadata jsonb default '{}',
  add column amount numeric,add column currency text default 'ZAR',add column status text;
alter table public.payments add column created_at timestamptz default clock_timestamp();
alter table public.calendar
  add column payment_method text default 'platform',add column allow_payments boolean default true,
  add column allow_payments_after_close boolean default true,add column registration_closes_at timestamptz,
  add column cancelled_at timestamptz,add column cancellation_refund_status text,
  add column start_date date default current_date,add column end_date date default current_date+3;
alter table public.tournament_divisions add column entries_close_at timestamptz,add column cancellation_refund_status text;
alter table public.players add column approved boolean default true,add column account_type text default 'player';
create function private.worker_write() returns boolean language sql stable as $$
  select coalesce(auth.jwt()->>'role','')='service_role'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
  select exists(select from public.admin_sidebar_permissions p where p.email=p_email and p.role='super_admin')
$$;
\ir ../supabase/migrations/20261126102552_organisation_paystack_subaccounts.sql
\ir ../supabase/migrations/20261127092020_isolate_organisation_paystack_checkout.sql
-- Existing ordinary payment on the already-moved partner can still settle.
insert into public.payments(id,event_id,amount,status,reference,metadata)
values ('72000000-0000-4000-8000-000000000001',201,100,'processing','MBAL-111111111111111111111111111111111111111111111111',
  '{"source":"native_entry_balance","registration_id":"61000000-0000-4000-8000-000000000002"}');
\ir ../supabase/migrations/20261209092820_protected_reviewed_division_balance.sql
update public.payments set status='success',metadata=metadata||'{"verified_balance":true}'
where id='72000000-0000-4000-8000-000000000001';

insert into auth.users(id,email)
select md5(who)::uuid,who||'@example.invalid'
from unnest(array['player-one','player-two','split','late','rerouted','wrong-split']) names(who);
insert into public.players(id,email)
select 900+row_number() over(order by u.email),u.email from auth.users u
where u.email in ('player-one@example.invalid','player-two@example.invalid','split@example.invalid',
  'late@example.invalid','rerouted@example.invalid','wrong-split@example.invalid');
insert into auth.sessions(id,user_id) select md5('balance-session'||u.email)::uuid,u.id
from auth.users u where u.email in ('player-one@example.invalid','player-two@example.invalid');

insert into public.calendar(id,event_status,organisation_id,event_name)
select n,'active','41000000-0000-4000-8000-000000000001','Balance fixture '||n
from generate_series(221,224) events(n);
insert into public.tournament_divisions(id,event_id,name,entry_fee)
select md5(n||'-original')::uuid,n,'Open',400 from generate_series(221,224) events(n)
union all
select md5(n||'-higher')::uuid,n,'Higher',460 from generate_series(221,224) events(n);
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,payment_status)
select md5(who||'-slot')::uuid,event,md5(event||'-original')::uuid,'Open',who||'@example.invalid',who,'paid'
from (values (221,'split'),(222,'late'),(223,'rerouted'),(224,'wrong-split')) sample(event,who);
insert into public.payments(id,event_id,amount,reference,metadata)
select md5('original-'||r.id)::uuid,r.event_id,420,'Original-'||r.id,jsonb_build_object(
    'source','manual_event','registrant_email',r.email,'registration_id',r.id,'registrations_persisted',true,
    'division_entry_fees','{"Open":400}'::jsonb,'covers',jsonb_build_array(jsonb_build_object(
      'type','entry','email',r.email,'division','Open','division_id',r.division_id,'registration_id',r.id)))
from public.event_registrations r where r.event_id between 221 and 224;
insert into private.event_checkout_security_quotes
select p.id,sha256(convert_to(private.checkout_cart(p)::text,'UTF8')),p.amount,p.amount,'ZAR',false,0
from public.payments p where p.event_id between 221 and 224;

set role authenticated;
do $moves$
declare sample record;
begin
  perform pg_temp.host_actor('1','host@example.invalid');
  for sample in select * from (values (221,'split'),(222,'late'),(223,'rerouted'),(224,'wrong-split')) moves(event,who)
  loop
    perform public.admin_reviewed_move_registration_division(sample.event,md5(sample.event||'-higher')::uuid,
      jsonb_build_array(pg_temp.move_snapshot(md5(sample.who||'-slot')::uuid)),400,460);
  end loop;
end
$moves$;
reset role;
insert into private.organisation_paystack_accounts(organisation_id,code,provider_id,domain,business_name,updated_by)
values('41000000-0000-4000-8000-000000000001','ACCT_fixturebalance',77,'live','Synthetic Balance',gen_random_uuid());
insert into private.event_paystack_routes(event_id,organisation_id)
values(221,'41000000-0000-4000-8000-000000000001'),(224,'41000000-0000-4000-8000-000000000001');
create temporary table original_balance_receipts as
  select p.id,to_jsonb(p) receipt,q.cart_hash
  from public.payments p join private.event_checkout_security_quotes q on q.payment_id=p.id
  where p.event_id in (201,221,222,223,224);

create function pg_temp.balance_gateway(p_reference text,p_nonce uuid,p_player text,p_registration uuid,
  p_event bigint,p_amount bigint,p_id bigint,p_split text default null)
returns jsonb language sql as $$
  select jsonb_build_object('reference',p_reference,'status','success','currency','ZAR','domain','live','id',p_id,
    'amount',p_amount,'customer',jsonb_build_object('email',p_player||'@example.invalid'),
    'metadata',jsonb_build_object('source','native_entry_balance','host_move_balance',true,
      'nonce',p_nonce,'user_id',md5(p_player)::uuid,'registration_id',p_registration,'event_id',p_event::text))
    || case when p_split is null then '{}'::jsonb else jsonb_build_object(
      'subaccount',jsonb_build_object('subaccount_code',p_split),
      'fees_split',jsonb_build_object('integration',0,'subaccount',p_amount-300,'paystack',300)) end
$$;

do $acl$
begin
  assert not has_table_privilege('service_role','private.host_division_move_balance_checkouts','select');
  assert not has_function_privilege('anon','public.get_my_host_division_move_balances(bigint,boolean)','execute');
  assert not has_function_privilege('authenticated','public.prepare_host_division_move_balance(uuid,uuid,text,boolean,bigint,text,boolean)','execute');
  assert not has_function_privilege('authenticated','public.confirm_host_division_move_balance(text,jsonb)','execute');
end
$acl$;

set role authenticated;
do $summary$
declare scope jsonb;
begin
  perform set_config('request.jwt.claims',jsonb_build_object('sub',md5('player-one')::uuid,'email','player-one@example.invalid',
    'session_id',md5('balance-sessionplayer-one@example.invalid')::uuid)::text,true);
  scope:=public.get_my_host_division_move_balances(201);
  assert scope='[{"registrationId":"61000000-0000-4000-8000-000000000001","state":"due","canPayBalance":true}]'::jsonb;
  assert public.get_my_host_division_move_balances(201,true)='[]'::jsonb;
end
$summary$;
reset role;

create temporary table checkout_results(who text primary key,registration_id uuid,reference text,nonce uuid,site text);
grant select,insert on checkout_results to service_role;
set role service_role;
do $reserve$
declare
  one constant uuid:='61000000-0000-4000-8000-000000000001';
  two constant uuid:='61000000-0000-4000-8000-000000000002';
  sample record;
  result jsonb;
  repeated jsonb;
  reference text;
  nonce uuid;
begin
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  perform pg_temp.expect_failure(format('select public.review_host_division_move_balance(%L,%L,%L,false)',
    two,md5('player-one')::uuid,'player-one@example.invalid'),'unavailable for the current payer');
  perform pg_temp.expect_failure(format('select public.prepare_host_division_move_balance(%L,%L,%L,false,60000,%L,false)',
    one,md5('player-one')::uuid,'player-one@example.invalid','web'),'has changed');
  perform pg_temp.expect_failure(format('select public.prepare_host_division_move_balance(%L,%L,%L,false,6000,%L,false)',
    md5('split-slot')::uuid,md5('split')::uuid,'split@example.invalid','native'),'settlement is unavailable');

  for sample in select * from (values
      ('player-one',one,'web',10000,false),
      ('split',md5('split-slot')::uuid,'native',6000,true),
      ('late',md5('late-slot')::uuid,'native',6000,false),
      ('rerouted',md5('rerouted-slot')::uuid,'web',6000,false),
      ('wrong-split',md5('wrong-split-slot')::uuid,'native',6000,true)
    ) actors(who,slot,site,due,funds)
  loop
    result:=public.review_host_division_move_balance(sample.slot,md5(sample.who)::uuid,sample.who||'@example.invalid',false);
    assert result->>'state'='due' and (result->>'dueCents')::integer=sample.due and not (result?'transferKey');
    result:=public.prepare_host_division_move_balance(sample.slot,md5(sample.who)::uuid,sample.who||'@example.invalid',
      false,sample.due,sample.site,sample.funds);
    reference:=result->>'reference';
    assert reference ~ '^MBAL-[a-f0-9]{48}$';
    repeated:=public.prepare_host_division_move_balance(sample.slot,md5(sample.who)::uuid,sample.who||'@example.invalid',
      false,sample.due,sample.site,sample.funds);
    assert repeated->>'reference'=reference and repeated->>'amountCents'=sample.due::text;
    nonce:=(public.begin_host_division_move_balance(reference,md5(sample.who)::uuid,sample.who||'@example.invalid',sample.funds)->>'nonce')::uuid;
    assert nonce is not null;
    assert public.begin_host_division_move_balance(reference,md5(sample.who)::uuid,sample.who||'@example.invalid',sample.funds) is null;
    if sample.who='player-one' then
      perform pg_temp.expect_failure(format('select public.save_host_division_move_balance_url(%L,%L,%L)',reference,nonce,'https://other.invalid/checkout'),
        'Checkout link verification failed');
      result:=public.save_host_division_move_balance_url(reference,nonce,'https://checkout.paystack.com/synthetic-account');
      assert result->>'authorizationUrl'='https://checkout.paystack.com/synthetic-account';
      assert public.get_host_division_move_balance_checkout(reference,md5(sample.who)::uuid,sample.who||'@example.invalid')=result;
    end if;
    insert into checkout_results values(sample.who,sample.slot,reference,nonce,sample.site);
  end loop;
end
$reserve$;
reset role;

-- Provider responses that arrive after these state changes are still recorded
-- as exact captured funds, without making the old entry paid.
update public.calendar set event_status='cancelled',cancelled_at=clock_timestamp() where id=222;

insert into public.payments(id,event_id,amount,status,reference,metadata) values
  ('72000000-0000-4000-8000-000000000002',201,100,'processing','MBAL-222222222222222222222222222222222222222222222222',
    '{"source":"native_entry_balance","registration_id":"61000000-0000-4000-8000-000000000099"}'),
  ('72000000-0000-4000-8000-000000000003',201,100,'processing','MBAL-333333333333333333333333333333333333333333333333',
    '{"source":"native_entry_balance","registration_id":"61000000-0000-4000-8000-000000000098"}');
update public.payments set status='success',metadata=metadata||'{"verified_balance":true}'
where id='72000000-0000-4000-8000-000000000002';
update public.payments set status='abandoned'
where id='72000000-0000-4000-8000-000000000003'
   or reference=(select reference from checkout_results where who='player-one');
do $expiry$
begin
  assert (select status='abandoned' from public.payments where id='72000000-0000-4000-8000-000000000003');
  assert (select p.status='processing' and p.metadata->'host_move_balance'='true' and b.nonce is not null
    from public.payments p join checkout_results b using(reference) where b.who='player-one');
end
$expiry$;

create function private.account_deletion_context() returns boolean language sql stable as $$
  select current_setting('fourm.account_deletion',true)='on'
    and current_setting('role',true) in ('none','postgres','service_role')
$$;
do $redact$
begin
  perform set_config('fourm.account_deletion','on',true);
  update public.payments set player_id=null,metadata=jsonb_set(metadata,'{registrant_email}','"[deleted]"')
    where reference=(select reference from checkout_results where who='late');
  perform set_config('fourm.account_deletion','',true);
  assert (select payer_redacted and payer_email='[deleted]' from private.host_division_move_balance_checkouts
      where registration_id=md5('late-slot')::uuid);
end
$redact$;
drop function private.account_deletion_context();
insert into private.event_paystack_routes(event_id,organisation_id,starts_at)
values(223,'41000000-0000-4000-8000-000000000001',clock_timestamp()-interval '1 day');

set role service_role;
do $capture$
declare sample record;
  claim checkout_results; -- resolved to the disposable temporary row type
  gateway jsonb;
  result jsonb;
begin
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  for sample in select * from (values
    ('player-one',201,10000,6701,null::text,'paid'),
    ('split',221,6000,6702,'ACCT_fixturebalance','paid'),
    ('late',222,6000,6703,null::text,'review'),
    ('rerouted',223,6000,6704,null::text,'review'),
    ('wrong-split',224,6000,6705,'ACCT_otheraccount','review')
  ) actors(who,event,due,provider,split,state)
  loop
    select * into strict claim from checkout_results c where c.who=sample.who;
    gateway:=pg_temp.balance_gateway(claim.reference,claim.nonce,sample.who,claim.registration_id,
      sample.event,sample.due,sample.provider,sample.split);
    perform pg_temp.expect_failure(format('select public.confirm_host_division_move_balance(%L,%L)',claim.reference,
      gateway||jsonb_build_object('amount',sample.due+1)),'does not match');
    result:=public.confirm_host_division_move_balance(claim.reference,gateway);
    assert result->>'state'=sample.state and result->>'verified'='true';
    assert public.confirm_host_division_move_balance(claim.reference,gateway)=result;
  end loop;
end
$capture$;
reset role;

do $post$
begin
  assert (select payment_status='paid' from public.event_registrations where id='61000000-0000-4000-8000-000000000001');
  assert (select payment_status='pending' and partner_payment_status='paid' from public.event_registrations where id='61000000-0000-4000-8000-000000000002');
  assert (select payment_status='paid' from public.event_registrations where event_id=221);
  assert (select count(*)=3 and bool_and(payment_status='pending') from public.event_registrations where event_id between 222 and 224);
  assert (select p.status='success' and p.metadata->'verified_balance'='true' and not (p.metadata ? 'unallocated_credit_amount')
    from public.payments p join checkout_results b using(reference) where b.who='player-one');
  assert (select count(*)=2 and bool_and(p.status='success' and p.metadata->'host_move_balance_review_required'='true'
      and (p.metadata->>'unallocated_credit_amount')::numeric=60 and not (p.metadata ? 'verified_balance'))
    from public.payments p join checkout_results b using(reference) where b.who in ('late','rerouted'));
  assert (select p.status='processing' and p.metadata->'host_move_balance_review_required'='true'
    from public.payments p join checkout_results b using(reference) where b.who='wrong-split');
  assert (select cancellation_refund_status='needs_attention' from public.calendar where id=222);
  assert (select bool_and(to_jsonb(p)=o.receipt and q.cart_hash=o.cart_hash) from original_balance_receipts o
    join public.payments p using(id) join private.event_checkout_security_quotes q on q.payment_id=p.id);
  assert (select count(*)=2 and bool_and(status='success' and metadata->'verified_balance'='true')
    from public.payments where id in ('72000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000002'));
  perform pg_temp.expect_failure($sql$
    insert into public.payments (id,event_id,amount,status,reference,metadata)
    select gen_random_uuid(),201,100,'processing',reference,'{}'
    from checkout_results where who='player-one'
  $sql$,'protected balance payment is immutable');
  perform pg_temp.expect_failure($sql$
    update public.payments set metadata=metadata-'host_move_balance'
    where reference=(select reference from checkout_results where who='player-one')
  $sql$,'protected balance payment is immutable');
  perform pg_temp.expect_failure($sql$
    insert into public.payments (id,event_id,amount,status,reference,metadata)
    values (gen_random_uuid(),201,600,'processing','legacy-generic-balance',
      '{"source":"native_entry_balance","registration_id":"61000000-0000-4000-8000-000000000002"}')
  $sql$,'Use the verified division balance');
  perform pg_temp.expect_failure($sql$
    update public.payments set metadata=metadata-'covers'
    where reference=(select reference from checkout_results where who='player-one')
  $sql$,'protected balance payment is immutable');
  perform pg_temp.expect_failure($sql$
    update public.payments set metadata=metadata-'unallocated_credit_amount'
    where reference=(select reference from checkout_results where who='late')
  $sql$,'protected balance settlement state is immutable');
end
$post$;
