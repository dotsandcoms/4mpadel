\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_host_division_move_balance_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_host_division_move_balance_test database.';
  end if;
end $$;
\ir adminHostDivisionMoves.sql

-- Retain the installed verified move and receipt functions above. Replace its
-- narrow route fixture with the actual Paystack settlement functions below.
drop table private.payment_paystack_splits;
create table public.commerce_config(id text primary key,event_fee_percent numeric);
create schema banking_private;
create table banking_private.payout_requests(event_id bigint,amount numeric);
create table if not exists auth.users(id uuid primary key,email text);
alter table auth.users add column if not exists deleted_at timestamptz,add column if not exists banned_until timestamptz,
  add column if not exists is_anonymous boolean default false;
alter table public.calendar add column if not exists payment_method text default 'platform',
  add column if not exists allow_payments boolean default true,add column if not exists allow_payments_after_close boolean default true,
  add column if not exists start_date date default current_date,add column if not exists end_date date default current_date+2,
  add column if not exists cancellation_refund_status text;
alter table public.tournament_divisions add column if not exists cancellation_refund_status text;
alter table public.payment_refunds add column if not exists paystack_reference text;
create or replace function private.current_entry_fee(p_event bigint,p_division uuid,p_name text) returns numeric
language sql stable set search_path='' as $$
  select entry_fee from public.tournament_divisions where id=p_division and event_id=p_event
$$;
create function private.set_event_cancellation_refund_status(p_event bigint,p_division uuid,p_status text) returns text
language plpgsql set search_path='' as $$
begin
  if p_division is null then update public.calendar set cancellation_refund_status=p_status where id=p_event;
  else update public.tournament_divisions set cancellation_refund_status=p_status where event_id=p_event and id=p_division; end if;
  return p_status;
end $$;
\ir ../supabase/migrations/20261126102552_organisation_paystack_subaccounts.sql
\ir ../supabase/migrations/20261127092020_isolate_organisation_paystack_checkout.sql
\ir ../supabase/migrations/20261203101000_host_division_move_balance.sql

insert into auth.users(id,email) values (md5('actor-a')::uuid,'player-a@example.invalid'),(md5('actor-b')::uuid,'player-b@example.invalid'),
  (md5('late')::uuid,'late@example.invalid'),(md5('adjusted')::uuid,'adjusted@example.invalid'),
  (md5('platform')::uuid,'platform@example.invalid'),(md5('rerouted')::uuid,'rerouted@example.invalid'),
  (md5('historic')::uuid,'historic@example.invalid');
insert into private.organisation_paystack_accounts(organisation_id,code,provider_id,domain,business_name,updated_by)
values(md5('host')::uuid,'ACCT_fixturebalance',77,'live','Fixture Balance',gen_random_uuid());
insert into private.event_paystack_routes(event_id,organisation_id) values(201,md5('host')::uuid);
insert into public.calendar(id,organisation_id,event_name,allow_payments,payment_method,end_date)
values(220,md5('host')::uuid,'Cancelled balance fixture',true,'platform',current_date+3),
  (221,md5('host')::uuid,'Adjusted balance fixture',true,'platform',current_date+3),
  (222,md5('host')::uuid,'Primary balance fixture',true,'platform',current_date+3),
  (223,md5('host')::uuid,'Rerouted balance fixture',true,'platform',current_date+3),
  (224,md5('host')::uuid,'Historical organiser balance fixture',true,'platform',current_date+3);
insert into public.tournament_divisions(id,event_id,name,entry_fee)
select md5(n||'-original')::uuid,n,'Open',400 from generate_series(220,224) n
union all select md5(n||'-higher')::uuid,n,'Higher',460 from generate_series(220,224) n;
insert into public.event_registrations(id,event_id,email,full_name,division,division_id,status,payment_status,registered_by)
select md5(who||'-slot')::uuid,event_id,who||'@example.invalid',who||' payer','Open',md5(event_id||'-original')::uuid,
  'registered','paid',who||'@example.invalid'
from (values (220,'late'),(221,'adjusted'),(222,'platform'),(223,'rerouted'),(224,'historic')) actors(event_id,who);
update private.security_release_state set integrity_enabled=false;
insert into public.payments(id,event_id,amount,currency,status,payment_type,payment_method,reference,metadata)
select md5('original-'||r.id)::uuid,r.event_id,400,'ZAR','success','event_entry_fee','paystack','Original-'||r.id,
  jsonb_build_object('source','manual_event','registrant_email',r.email,'registration_id',r.id,'division_entry_fees','{"Open":400}'::jsonb,
    'covers',jsonb_build_array(jsonb_build_object('type','entry','email',r.email,'division','Open','division_id',r.division_id)))
from public.event_registrations r where r.event_id between 220 and 224;
insert into private.event_checkout_security_quotes
select p.id,sha256(convert_to(private.checkout_cart(p)::text,'UTF8')),amount,amount,'ZAR',false,'[]',0,'[]'
from public.payments p where event_id between 220 and 224;
update private.security_release_state set integrity_enabled=true;
insert into private.event_paystack_routes(event_id,organisation_id)
select n,md5('host')::uuid from generate_series(220,221) n;
insert into private.paystack_routing_audit(organisation_id,event_id,action)
values(md5('host')::uuid,224,'pause');

set role authenticated;
select pg_temp.move_actor('owner');
select pg_temp.host_review(220,array[md5('late-slot')::uuid],md5('220-higher')::uuid)->>'reviewToken' as late_move_token \gset
select pg_temp.host_confirm(220,array[md5('late-slot')::uuid],md5('220-higher')::uuid,:'late_move_token');
select pg_temp.host_review(221,array[md5('adjusted-slot')::uuid],md5('221-higher')::uuid)->>'reviewToken' as adjusted_move_token \gset
select pg_temp.host_confirm(221,array[md5('adjusted-slot')::uuid],md5('221-higher')::uuid,:'adjusted_move_token');
select public.confirm_host_division_move(event_id,md5('host')::uuid,array[md5(who||'-slot')::uuid],md5(event_id||'-higher')::uuid,
  public.review_host_division_move(event_id,md5('host')::uuid,array[md5(who||'-slot')::uuid],md5(event_id||'-higher')::uuid)->>'reviewToken')
from (values (222,'platform'),(223,'rerouted'),(224,'historic')) actors(event_id,who);
reset role;
insert into public.payment_refunds(payment_id,event_registration_id,status,metadata,amount)
values(md5('original-'||md5('adjusted-slot')::uuid)::uuid,md5('adjusted-slot')::uuid,'processing','{}',20);

create function pg_temp.balance_worker() returns void language sql as $$
  select set_config('request.jwt.claims','{"role":"service_role"}',false);
$$;
create function pg_temp.balance_gateway(p_reference text,p_nonce uuid,p_email text,p_actor uuid,p_registration uuid,p_amount integer,p_id bigint,
  p_event bigint default 201)
returns jsonb language sql as $$
  select jsonb_build_object('reference',p_reference,'status','success','currency','ZAR','domain','live','id',p_id,'amount',p_amount,
    'customer',jsonb_build_object('email',p_email),'subaccount','{"subaccount_code":"ACCT_fixturebalance"}'::jsonb,
    'fees_split',jsonb_build_object('integration',0,'subaccount',p_amount-300,'paystack',300),
    'metadata',jsonb_build_object('source','native_entry_balance','host_move_balance',true,'nonce',p_nonce,
      'user_id',p_actor,'registration_id',p_registration,'event_id',p_event::text))
$$;

do $$begin
  assert not has_table_privilege('authenticated','private.host_division_move_balance_checkouts','SELECT');
  assert not has_function_privilege('authenticated','public.prepare_host_division_move_balance(uuid,uuid,text,boolean,bigint,text,boolean)','EXECUTE');
  assert not has_function_privilege('anon','public.get_my_host_division_move_balances(bigint,boolean)','EXECUTE');
end $$;
set role service_role;
select pg_temp.balance_worker();
do $$begin
  assert public.review_host_division_move_balance(md5('player-a')::uuid,md5('actor-a')::uuid,'player-a@example.invalid',false)
    @> '{"state":"due","paidCents":30000,"priceCents":45000,"dueCents":15000,"canPayBalance":true,"requiresSplit":true}';
  assert public.review_host_division_move_balance(md5('player-b')::uuid,md5('actor-b')::uuid,'player-b@example.invalid',false)
    @> '{"state":"review","paidCents":null,"dueCents":null,"canPayBalance":false}';
  assert public.review_host_division_move_balance(md5('adjusted-slot')::uuid,md5('adjusted')::uuid,'adjusted@example.invalid',false)
    @> '{"state":"review","paidCents":null,"dueCents":null,"canPayBalance":false}';
  perform pg_temp.must_fail($q$select public.review_host_division_move_balance(md5('player-a')::uuid,md5('actor-a')::uuid,'player-a@example.invalid',true)$q$,'unavailable for the current payer');
  perform pg_temp.must_fail($q$select public.prepare_host_division_move_balance(md5('player-a')::uuid,md5('actor-a')::uuid,
    'player-a@example.invalid',false,15000,'native',false)$q$,'online settlement is unavailable');
  perform pg_temp.must_fail($q$select public.prepare_host_division_move_balance(md5('player-a')::uuid,md5('actor-a')::uuid,
    'player-a@example.invalid',false,45000,'native',true)$q$,'could not be verified or has changed');
end $$;
select public.prepare_host_division_move_balance(md5('player-a')::uuid,md5('actor-a')::uuid,
  'player-a@example.invalid',false,15000,'native',true)->>'reference' as balance_reference \gset
select public.prepare_host_division_move_balance(md5('player-a')::uuid,md5('actor-a')::uuid,
  'player-a@example.invalid',false,15000,'native',true)->>'reference' as repeated_reference \gset
select (:'balance_reference'=:'repeated_reference') as one_reference \gset
\if :one_reference
\else
  \echo A repeated reservation generated a second balance reference.
  \quit 1
\endif
select public.begin_host_division_move_balance(:'balance_reference',md5('actor-a')::uuid,'player-a@example.invalid',true)->>'nonce' as balance_nonce \gset
select pg_temp.must_fail(format($q$select public.save_host_division_move_balance_url(%L,gen_random_uuid(),'https://checkout.paystack.com/balanceFixture')$q$,
  :'balance_reference'),'checkout attempt changed');
select public.save_host_division_move_balance_url(:'balance_reference',:'balance_nonce','https://checkout.paystack.com/balanceFixture') as saved_url \gset
select pg_temp.must_fail(format($q$select public.confirm_host_division_move_balance(%L,pg_temp.balance_gateway(%L,%L,
  'player-a@example.invalid',md5('actor-a')::uuid,md5('player-a')::uuid,14900,9011))$q$,
  :'balance_reference',:'balance_reference',:'balance_nonce'),'does not match');
select pg_temp.must_fail(format($q$select public.confirm_host_division_move_balance(%L,pg_temp.balance_gateway(%L,%L,
  'player-a@example.invalid',md5('actor-a')::uuid,md5('player-a')::uuid,15000,9011,777))$q$,
  :'balance_reference',:'balance_reference',:'balance_nonce'),'does not match');
select pg_temp.must_fail(format($q$select public.get_host_division_move_balance_checkout(%L,md5('actor-b')::uuid,'player-b@example.invalid')$q$,
  :'balance_reference'),'belongs to another account');
reset role;
select pg_temp.must_fail($q$update public.payments set metadata=metadata||'{"verified_balance":true}'
  where event_id=201 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set metadata=metadata||'{"host_move_balance_review_required":true}'
  where event_id=201 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set status='cancelled'
  where event_id=201 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
set role service_role;
select public.confirm_host_division_move_balance(:'balance_reference',pg_temp.balance_gateway(:'balance_reference',:'balance_nonce',
  'player-a@example.invalid',md5('actor-a')::uuid,md5('player-a')::uuid,15000,9011)
  ||'{"subaccount":{"subaccount_code":"ACCT_mismatch"}}'::jsonb) as provisional_review \gset
reset role;
select (:'provisional_review'::jsonb @> '{"state":"review","verified":false}') as unconfirmed_review \gset
\if :unconfirmed_review
\else
  \echo A mismatched split must remain an unconfirmed review.
  \quit 1
\endif
select pg_temp.must_fail($q$update public.payments set metadata=metadata||'{"host_move_balance_review_required":true}'
  where event_id=201 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set status='success'
  where event_id=201 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
update private.event_paystack_routes set paused=false where event_id=201;
set role service_role;
select public.confirm_host_division_move_balance(:'balance_reference',pg_temp.balance_gateway(:'balance_reference',:'balance_nonce',
  'player-a@example.invalid',md5('actor-a')::uuid,md5('player-a')::uuid,15000,9011)) as settled_balance \gset
reset role;

do $$begin
  assert (select payment_status='paid' from public.event_registrations where id=md5('player-a')::uuid);
  assert (select payment_status='pending' and partner_payment_status='paid' from public.event_registrations where id=md5('player-b')::uuid);
  assert (select amount=150 and status='success' and metadata->>'verified_balance'='true'
    and metadata->>'host_move_balance_review_required' is null and metadata#>>'{organisation_paystack,entry_cents}'='15000'
    from public.payments where metadata->>'host_move_balance'='true' and event_id=201);
  assert (select count(*)=1 from private.host_division_move_balance_checkouts where registration_id=md5('player-a')::uuid);
end $$;
select (:'saved_url'::jsonb @> '{"authorizationUrl":"https://checkout.paystack.com/balanceFixture","amountCents":15000,"split":{"code":"ACCT_fixturebalance","retainedCents":0}}'
  and :'settled_balance'::jsonb @> '{"state":"paid","verified":true,"dueCents":0,"amountCents":15000,"authorizationUrl":null}') as exact_paid \gset
\if :exact_paid
\else
  \echo The balance receipt does not match the settled amount.
  \quit 1
\endif

set role service_role;
select public.prepare_host_division_move_balance(md5('late-slot')::uuid,md5('late')::uuid,
  'late@example.invalid',false,6000,'web',true)->>'reference' as late_reference \gset
select public.begin_host_division_move_balance(:'late_reference',md5('late')::uuid,'late@example.invalid',true)->>'nonce' as late_nonce \gset
reset role;
update public.tournament_divisions set cancelled_at=now(),is_active=false,cancellation_refund_status='complete' where id=md5('220-higher')::uuid;
update public.event_registrations set status='withdrawn' where id=md5('late-slot')::uuid;
set role service_role;
select public.save_host_division_move_balance_url(:'late_reference',:'late_nonce','https://checkout.paystack.com/lateFixture') as late_url \gset
select public.confirm_host_division_move_balance(:'late_reference',pg_temp.balance_gateway(:'late_reference',:'late_nonce',
  'late@example.invalid',md5('late')::uuid,md5('late-slot')::uuid,6000,9022,220)) as late_settled \gset
select public.confirm_host_division_move_balance(:'late_reference',pg_temp.balance_gateway(:'late_reference',:'late_nonce',
  'late@example.invalid',md5('late')::uuid,md5('late-slot')::uuid,6000,9022,220)) as late_repeated \gset
reset role;
select (:'late_url'::jsonb @> '{"state":"review","authorizationUrl":null,"verified":false}'
  and :'late_settled'::jsonb @> '{"state":"review","amountCents":6000,"authorizationUrl":null,"verified":true}'
  and :'late_repeated'::jsonb=:'late_settled'::jsonb) as exact_late \gset
\if :exact_late
\else
  \echo Late settlement cannot release a charge link or report a paid entry.
  \quit 1
\endif
do $$begin
  assert (select status='withdrawn' and payment_status='pending' from public.event_registrations where id=md5('late-slot')::uuid);
  assert (select amount=60 and status='success' and metadata->>'verified_balance' is null
    and metadata->>'host_move_balance_review_required'='true'
    from public.payments where metadata->>'host_move_balance'='true' and event_id=220);
  assert (select cancellation_refund_status='needs_attention' from public.tournament_divisions where id=md5('220-higher')::uuid);
end $$;

select set_config('request.jwt.claims',jsonb_build_object('sub',md5('actor-a')::uuid,'email','player-a@example.invalid','role','authenticated')::text,false);
set role authenticated;
do $$begin
  assert public.get_my_host_division_move_balances(201) @> jsonb_build_array(jsonb_build_object(
    'registrationId',md5('player-a')::uuid::text,'canPayBalance',false,'state','paid'));
  assert jsonb_array_length(public.get_my_host_division_move_balances(201))=1;
end $$;
reset role;
\echo Reviewed host division move balance checkout checks passed.

set role service_role;
select pg_temp.balance_worker();
do $$begin
  assert public.review_host_division_move_balance(md5('platform-slot')::uuid,md5('platform')::uuid,'platform@example.invalid',false)
    @> '{"state":"due","requiresSplit":false,"split":null,"dueCents":6000}';
  assert public.review_host_division_move_balance(md5('historic-slot')::uuid,md5('historic')::uuid,'historic@example.invalid',false)
    @> '{"state":"review","canPayBalance":false}';
end $$;
select public.prepare_host_division_move_balance(md5('platform-slot')::uuid,md5('platform')::uuid,
  'platform@example.invalid',false,6000,'web',false)->>'reference' as platform_reference \gset
select public.begin_host_division_move_balance(:'platform_reference',md5('platform')::uuid,'platform@example.invalid',false)->>'nonce' as platform_nonce \gset
select pg_temp.must_fail(format($q$select public.confirm_host_division_move_balance(%L,pg_temp.balance_gateway(%L,%L,
  'platform@example.invalid',md5('platform')::uuid,md5('platform-slot')::uuid,6000,9033,222))$q$,
  :'platform_reference',:'platform_reference',:'platform_nonce'),'does not match');
select public.confirm_host_division_move_balance(:'platform_reference',pg_temp.balance_gateway(:'platform_reference',:'platform_nonce',
  'platform@example.invalid',md5('platform')::uuid,md5('platform-slot')::uuid,6000,9033,222)
  ||'{"subaccount":{},"split":{},"fees_split":null}'::jsonb) as platform_settled \gset
select public.prepare_host_division_move_balance(md5('rerouted-slot')::uuid,md5('rerouted')::uuid,
  'rerouted@example.invalid',false,6000,'web',false)->>'reference' as rerouted_reference \gset
select public.begin_host_division_move_balance(:'rerouted_reference',md5('rerouted')::uuid,'rerouted@example.invalid',false)->>'nonce' as rerouted_nonce \gset
reset role;

-- Fixture a prior primary initialization crossing a routing correction. The
-- provider will still report this exact historical primary capture.
insert into private.event_paystack_routes(event_id,organisation_id,starts_at)
values(223,md5('host')::uuid,clock_timestamp()-interval '1 day');
insert into public.payments(id,event_id,amount,currency,status,payment_type,payment_method,reference,is_test,metadata)
values(md5('generic-rerouted')::uuid,223,60,'ZAR','processing','event_entry_fee','paystack',
  'GenericUnsplitFixture',false,'{"source":"native_entry_balance"}');
select pg_temp.must_fail($q$update public.payments set status='success' where id=md5('generic-rerouted')::uuid$q$,
  'A verified Paystack split is required');
set role service_role;
select public.confirm_host_division_move_balance(:'rerouted_reference',pg_temp.balance_gateway(:'rerouted_reference',:'rerouted_nonce',
  'rerouted@example.invalid',md5('rerouted')::uuid,md5('rerouted-slot')::uuid,6000,9044,223)
  ||'{"subaccount":{},"split":{},"fees_split":null}'::jsonb) as rerouted_settled \gset
reset role;
select (:'platform_settled'::jsonb @> '{"state":"paid","verified":true,"requiresSplit":false,"split":null}'
  and :'rerouted_settled'::jsonb @> '{"state":"review","verified":true,"requiresSplit":false,"split":null}') as exact_primary \gset
\if :exact_primary
\else
  \echo The route change must preserve held primary cash without marking an entry paid.
  \quit 1
\endif
do $$begin
  assert (select status='success' and amount=60 and metadata->>'host_move_balance_destination'='platform'
    and metadata->>'host_move_balance_review_required'='true' and metadata->>'verified_balance' is null
    from public.payments where event_id=223 and metadata->>'host_move_balance'='true');
  assert (select payment_status='pending' from public.event_registrations where id=md5('rerouted-slot')::uuid);
  assert not exists(select 1 from private.payment_paystack_splits where event_id in (222,223));
end $$;
\echo Pinned 4M platform balance checkout checks passed.

select pg_temp.must_fail($q$update public.payments set metadata=metadata-'verified_balance'
  where event_id=222 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set metadata=metadata||'{"verified_balance":"true"}'
  where event_id=222 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set metadata=metadata||'{"host_move_balance_review_required":true}'
  where event_id=222 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set status='processing'
  where event_id=222 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set metadata=metadata-'host_move_balance_review_required'
  where event_id=223 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set metadata=metadata||'{"verified_balance":true}'
  where event_id=223 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set status='processing'
  where event_id=223 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');

-- Retaining the two distinct classifications does not prevent Finance from
-- recording an actual refund. Refunds cannot be made to look successful again.
update public.payments set status='refunded'
  where event_id in (222,223) and metadata->>'host_move_balance'='true';
update public.payments set metadata=metadata||'{"fixture_finance_note":"reviewed"}'
  where event_id in (222,223) and metadata->>'host_move_balance'='true';
select pg_temp.must_fail($q$update public.payments set status='success'
  where event_id=222 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
select pg_temp.must_fail($q$update public.payments set status='success'
  where event_id=223 and metadata->>'host_move_balance'='true'$q$,'settlement state is immutable');
do $$begin
  assert (select count(*)=2 and bool_and(status='refunded')
    from public.payments where event_id in (222,223) and metadata->>'host_move_balance'='true');
  assert (select metadata->'verified_balance'='true'::jsonb and not (metadata?'host_move_balance_review_required')
    from public.payments where event_id=222 and metadata->>'host_move_balance'='true');
  assert (select metadata->'host_move_balance_review_required'='true'::jsonb and not (metadata?'verified_balance')
    from public.payments where event_id=223 and metadata->>'host_move_balance'='true');
end $$;
\echo Protected balance settlement state checks passed.
