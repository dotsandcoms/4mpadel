-- Included by the disposable competition handover fixture.
begin;
alter table public.payments add column created_at timestamptz default now();
alter table public.event_registrations alter column id set default gen_random_uuid(),
  add column phone text,add column tshirt_size text,add column tshirt_sponsor_name text,
  add column tshirt_logo_url text,add column access_grant_id uuid;
alter table private.event_checkout_holds add column payment_id uuid;
alter table private.event_checkout_security_quotes add column cart_hash bytea,
  add column required_amount numeric,add column original_amount numeric,add column currency text,
  add column is_test boolean,add column license_amount numeric,add column free_entries jsonb;
create table private.payment_paystack_splits(payment_id uuid,reference text);
create table private.event_checkout_policy(id boolean,activated_at timestamptz);
insert into private.event_checkout_policy values(true,clock_timestamp());
create function private.worker_write() returns boolean language sql stable as $$
  select current_setting('role')='service_role'
$$;
create function private.assert_checkout_hold_capacity(bigint,uuid) returns void language plpgsql as $$begin end$$;
create function private.checkout_cart(p public.payments) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object('event',p.event_id,'payer',p.player_id,'amount',p.amount,'currency',p.currency,'test',p.is_test,
    'source',p.metadata->'source','registrant',p.metadata->'registrant_email','covers',p.metadata->'covers',
    'rows',p.metadata->'registration_rows','links',p.metadata->'solo_link_updates',
    'registration',p.metadata->'registration_id','target',p.metadata->'target_division_id')
$$;
-- Use the reviewed partner persistence worker. The handover prerequisite supplies the contact parser.
\ir ../supabase/migrations/20261130053942_verified_checkout_partner_entries.sql

insert into public.calendar(id,event_name,slug,rankedin_id,is_manual,entry_fee)
values (98,'Quoted Paystack pair','quoted-paystack-pair','8098',false,400);
insert into public.tournament_divisions(id,event_id,rankedin_class_id,name,entry_fee,entry_limit,is_active)
values (pg_temp.transfer_division(98),98,'981','Open',400,4,true);
insert into public.tournament_participants(id,event_id,class_name,email,profile_id,is_paid,is_test,metadata)
values ('c0000000-0000-4000-8000-000000000098',98,'Open','player1@fixture.invalid',1,false,false,'{"source":"rankedin"}'),
  ('c0000000-0000-4000-8000-000000000099',98,'Open','player2@fixture.invalid',2,false,false,'{"source":"rankedin"}');

insert into public.payments(id,event_id,reference,amount,currency,payment_type,payment_method,status,metadata,player_id,is_test)
values ('d0000000-0000-4000-8000-000000000098',98,'PAID-PAIR-8098',420,'ZAR','event_entry_fee','paystack','success',
  jsonb_build_object('source','manual_event','event_id',98,'registrant_email','player1@fixture.invalid',
    'covers','[{"type":"entry","email":"player1@fixture.invalid","division":"Open"}]'::jsonb,
    'registration_rows',jsonb_build_array(
      jsonb_build_object('event_id',98,'division','Open','division_id',pg_temp.transfer_division(98),'email','player1@fixture.invalid',
        'full_name','Player 1','partner_name','Player 2','partner_email','player2@fixture.invalid','registered_by','player1@fixture.invalid'),
      jsonb_build_object('event_id',98,'division','Open','division_id',pg_temp.transfer_division(98),'email','player2@fixture.invalid',
        'full_name','Player 2','partner_name','Player 1','partner_email','player1@fixture.invalid','registered_by','player1@fixture.invalid'))),1,false);
insert into private.event_checkout_security_quotes(payment_id,cart_hash,required_amount,original_amount,currency,is_test,license_amount,free_entries)
select p.id,sha256(convert_to(private.checkout_cart(p)::text,'UTF8')),420,420,'ZAR',false,0,'[]'
from public.payments p where p.event_id=98;
insert into private.event_checkout_holds(event_id,division_id,division,email,payload,state,expires_at,payment_id)
select p.event_id,pg_temp.transfer_division(98),'Open',item->>'email',item,'active',clock_timestamp()+interval '10 minutes',p.id
from public.payments p cross join lateral jsonb_array_elements(p.metadata->'registration_rows') item where p.event_id=98;
set role service_role;
do $$declare result jsonb; begin
  result:=public.finalize_paid_event_checkout('d0000000-0000-4000-8000-000000000098');
  assert result->>'persisted'='true' and jsonb_array_length(result->'savedRows')=2,result::text;
end $$;
reset role;
do $$begin
  assert (select payment_status='paid' and payment_method='paystack' from public.event_registrations
    where event_id=98 and email='player1@fixture.invalid');
  assert (select payment_status='pending' and payment_method='platform' from public.event_registrations
    where event_id=98 and email='player2@fixture.invalid');
end $$;

set role authenticated;
select set_config('fixture.quoted_paystack_review',public.review_admin_event_competition_handover(98)->>'reviewToken',false);
reset role;
create function pg_temp.check_quoted_paystack_handover() returns boolean language sql as $$
  select pg_temp.external_clearance(98,current_setting('fixture.quoted_paystack_review'),pg_temp.linked_finance_roster('981'))
$$;
set role service_role;
select pg_temp.expect_error('select pg_temp.check_quoted_paystack_handover()','40001','registration_payment_review');
reset role;
\ir ../supabase/migrations/20261204085831_preserve_verified_paystack_handover_covers.sql

-- Clearing the false conflict requires the live receipt, the exact quote and
-- matching current registrations. Local refunds and active holds still block.
create temporary table quoted_payment_before as select * from public.payments where event_id=98;
create temporary table quoted_entries_before as select * from public.event_registrations where event_id=98;
update private.event_checkout_security_quotes set cart_hash='\x00' where payment_id='d0000000-0000-4000-8000-000000000098';
set role service_role;
select pg_temp.expect_error('select pg_temp.check_quoted_paystack_handover()','40001','registration_payment_review');
reset role;
update private.event_checkout_security_quotes q set cart_hash=sha256(convert_to(private.checkout_cart(p)::text,'UTF8'))
from public.payments p where p.id=q.payment_id and p.event_id=98;
insert into private.payment_paystack_splits(payment_id,reference)
values ('d0000000-0000-4000-8000-000000000098','PAID-PAIR-8098');
set role service_role;
select pg_temp.expect_error('select pg_temp.check_quoted_paystack_handover()','40001','registration_payment_review');
reset role;
delete from private.payment_paystack_splits where reference='PAID-PAIR-8098';
update private.event_checkout_holds set state='active' where event_id=98;
set role service_role;
select pg_temp.expect_error('select pg_temp.check_quoted_paystack_handover()','40001','registration_payment_review');
reset role;
update private.event_checkout_holds set state='released' where event_id=98;
update public.payments set status='processing' where event_id=98;
set role service_role;
select pg_temp.expect_error('select pg_temp.check_quoted_paystack_handover()','40001','registration_payment_review');
reset role;
update public.payments set status='success',metadata=jsonb_set(metadata,'{covers,0,email}','"player2@fixture.invalid"') where event_id=98;
set role service_role;
select pg_temp.expect_error('select pg_temp.check_quoted_paystack_handover()','40001','registration_payment_review');
reset role;
update public.payments p set metadata=saved.metadata from quoted_payment_before saved where p.id=saved.id;
set role service_role;
do $$begin assert pg_temp.check_quoted_paystack_handover(); end $$;
reset role;

-- A second verified charge can still need review even if its cover points to
-- the entry already paid by the first charge. A later callback must not be
-- treated as reconciled merely because that registration exists.
\ir ../supabase/migrations/20261208093259_block_rankedin_handover_with_checkout_review.sql
savepoint unresolved_quoted_checkout;
insert into public.payments(id,event_id,reference,amount,currency,payment_type,payment_method,status,metadata,player_id,is_test)
values ('d0000000-0000-4000-8000-000000000099',98,'LATE-PAID-PAIR-8098',420,'ZAR','event_entry_fee','paystack','success',
  '{"source":"manual_event","event_id":98,"registrant_email":"player1@fixture.invalid",
    "covers":[{"type":"entry","email":"player1@fixture.invalid","division":"Open"}],
    "registration_review_required":true,"registration_review_reason":"checkout_expired_or_cancelled"}',1,false);
set role service_role;
select pg_temp.expect_error($q$select pg_temp.external_readiness(98,current_setting('fixture.quoted_paystack_review'),
  pg_temp.linked_finance_roster('981'))$q$,'40001','registration_payment_review');
select pg_temp.expect_error('select pg_temp.check_quoted_paystack_handover()','40001','registration_payment_review');
reset role;
set role authenticated;
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(
  98,current_setting('fixture.quoted_paystack_review'))$q$,'40001','registration_payment_review');
do $$begin assert public.get_public_event_competition_handover('8098') is null; end $$;
reset role;
do $$begin
  assert (select is_manual is false and rankedin_id='8098' from public.calendar where id=98);
  assert (select status='success' and amount=420 and metadata->>'registration_review_required'='true'
    from public.payments where reference='LATE-PAID-PAIR-8098');
end $$;
update public.payments set status='refunded' where reference='LATE-PAID-PAIR-8098';
set role service_role;
do $$begin
  assert pg_temp.external_readiness(98,current_setting('fixture.quoted_paystack_review'),pg_temp.linked_finance_roster('981'));
  assert pg_temp.check_quoted_paystack_handover();
end $$;
reset role;
rollback to savepoint unresolved_quoted_checkout;

insert into public.payment_refunds(payment_id,paystack_reference)
values ('d0000000-0000-4000-8000-000000000098','PAID-PAIR-8098');
set role authenticated;
select pg_temp.expect_error($q$select public.confirm_admin_event_competition_handover(
  98,current_setting('fixture.quoted_paystack_review'))$q$,'40001','registration_payment_review');
reset role;
delete from public.payment_refunds where paystack_reference='PAID-PAIR-8098';
set role authenticated;
do $$begin
  assert public.confirm_admin_event_competition_handover(98,current_setting('fixture.quoted_paystack_review'))->>'state'='complete';
end $$;
reset role;
do $$begin
  assert (select is_manual and rankedin_id is null from public.calendar where id=98);
  assert not exists(select * from quoted_payment_before except select * from public.payments where event_id=98);
  assert not exists(select * from quoted_entries_before except select * from public.event_registrations where event_id=98);
  assert not has_function_privilege('authenticated','private.competition_handover_payment_metadata(public.payments)','execute');
end $$;
rollback;
select 'A verified Paystack payer can hand over with their registered pending partner' as result;
