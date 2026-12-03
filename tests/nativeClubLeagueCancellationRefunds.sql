\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_native_club_league_refunds_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_native_club_league_refunds_test database';
  end if;
end $$;
\ir nativeLeagueCancellation.sql

-- The fee fixture models only refund columns touched by checkout.
alter table public.payment_refunds add column initiated_by text not null;
create function auth.role() returns text language sql stable as $$select current_setting('role',true)$$;
\ir ../supabase/migrations/20261203100200_native_club_league_cancellation_refunds.sql

insert into auth.users(id,email) values
  (md5('refund-owner')::uuid,'owner@example.invalid'),(md5('refund-staff')::uuid,'staff@example.invalid'),
  (md5('refund-platform')::uuid,'platform@example.invalid');

select pg_temp.expect_fee(
  not has_table_privilege('authenticated','private.native_club_league_cancel_refunds','select')
  and not has_table_privilege('service_role','private.native_club_league_cancel_refunds','update')
  and not has_function_privilege('authenticated','public.next_native_club_cancellation_refund(bigint,integer,uuid,uuid,text,boolean,boolean,uuid[],boolean)','execute')
  and not has_function_privilege('authenticated','public.claim_native_club_cancellation_refund_recovery(uuid,text)','execute')
  and not has_function_privilege('anon','public.apply_paystack_split_refund(uuid,jsonb,text)','execute'),
  'fee refund work is private and worker RPCs are service-only');

-- The prior fixture verified a late Club payment with the real checkout SQL.
-- Replaying its fee-state update now exercises the late settlement trigger.
update private.native_club_league_fees set status=status where id=:'current_started_fee';
update private.native_club_league_fees set status=status where id=:'current_started_fee';
select pg_temp.expect_fee((select count(*)=1 from private.native_club_league_cancel_refunds where event_id=921)
  and (select count(*)=1 from public.payment_refunds where paystack_reference=:'current_started_reference'),
  'verified late settlement triggers exactly one reservation');

-- The second event is active. Its legitimate saved Club fee is already in
-- review with verified funds. Confirmation itself must reserve it immediately.
set role authenticated;
select pg_temp.league_actor('owner',1);
select public.review_native_league_cancellation(922,'aaaaaaaa-1111-4111-8111-111111111111')->>'reviewToken' as second_cancel_token \gset
select pg_temp.expect_fee(public.confirm_native_league_cancellation(922,:'second_cancel_token',
  'Unsafe courts','aaaaaaaa-1111-4111-8111-111111111111') @> '{"state":"cancelled","round":1}',
  'fixture cancels a new round through the real lifecycle');
reset role;
select pg_temp.expect_fee((select count(*)=1 from private.native_club_league_cancel_refunds where event_id=922),
  'new cancellation reserves the verified paid fee in its own transaction');

create function pg_temp.refund_queue(p_live boolean,p_test boolean,p_claim boolean, p_round integer default 2) returns jsonb
language sql as $$
  select public.next_native_club_cancellation_refund(921,p_round,'aaaaaaaa-1111-4111-8111-111111111111',
    md5('refund-owner')::uuid,'owner@example.invalid',p_live,p_test,'{}',p_claim)
$$;

set role service_role;
select pg_temp.expect_signup_error(
  $$select public.next_native_club_cancellation_refund(921,2,'aaaaaaaa-1111-4111-8111-111111111111',
    md5('refund-staff')::uuid,'staff@example.invalid',true,true)$$,
  '42501','%organisation owner%');
select pg_temp.expect_signup_error($$select pg_temp.refund_queue(false,true,true,1)$$,
  '40001','%scope could not be verified%');
select pg_temp.expect_fee(pg_temp.refund_queue(true,false,true) @>
  '{"eventId":"921","roundNumber":2,"status":"needs_attention","needsAttention":2,"candidate":null,"hasMore":false}',
  'recovery reserves only the exact previously cancelled round, and test payments do not use the live key');
select pg_temp.expect_fee(pg_temp.refund_queue(false,true,false) @> '{"hasMore":true}',
  'funded and unattempted candidates allow the organiser to continue batching');
select pg_temp.refund_queue(false,true,true)->'candidate' as candidate_wc \gset
select pg_temp.expect_fee(:'candidate_wc'::jsonb @> '{"mode":"submit","domain":"test"}',
  'first authorised dispatch uses the exact original domain');
select pg_temp.refund_queue(false,true,true)->'candidate' as second_wc \gset
select pg_temp.expect_fee(:'second_wc'::jsonb @> '{"mode":"submit","domain":"test"}'
  and :'candidate_wc'::jsonb->>'refundId'<>:'second_wc'::jsonb->>'refundId'
  and pg_temp.refund_queue(false,true,true) @> '{"candidate":null,"processing":2,"hasMore":false}',
  'repeat dispatch never issues two submit decisions for the same reserved fee');
select (:'candidate_wc'::jsonb->>'refundId') as refund_id_wc,
       (:'candidate_wc'::jsonb->>'originalReference') as refund_reference_wc,
       (:'candidate_wc'::jsonb->>'amountCents')::integer as refund_amount_wc \gset
select pg_temp.expect_signup_error(format('select public.claim_paystack_split_refund(%L,%L,%s,false)',
  :'refund_reference_wc',:'refund_id_wc',:'refund_amount_wc'::integer-1),'22023','%whole settled%');
select pg_temp.expect_fee(public.claim_paystack_split_refund(:'refund_reference_wc',:'refund_id_wc',:'refund_amount_wc',false) @>
  jsonb_build_object('domain','test','reference','ORGREF-'||:'refund_id_wc','fundedBy','organiser_and_4m'),
  'whole-fee claim keeps a stable ORGREF and explicitly separates retained funds from a licence');
select public.note_native_club_cancellation_refund_ambiguity(:'refund_id_wc');
select pg_temp.expect_fee(pg_temp.refund_queue(false,true,false) @> '{"status":"needs_attention","needsAttention":1}',
  'an ambiguous POST stays held for reconciliation');
reset role;

update private.native_club_league_cancel_refunds set next_reconcile_at=clock_timestamp()-interval '1 minute' where refund_id=:'refund_id_wc';
set role service_role;
select pg_temp.expect_fee(pg_temp.refund_queue(false,true,true)->'candidate' @>
  jsonb_build_object('refundId',:'refund_id_wc','mode','recover'), 'an unresolved dispatch gets one possible same-reference recovery');
select pg_temp.expect_fee(not public.claim_native_club_cancellation_refund_recovery(:'refund_id_wc','CLUB-foreign'),
  'a recovery permission cannot move to a different original payment');
select pg_temp.expect_fee(public.claim_native_club_cancellation_refund_recovery(:'refund_id_wc',:'refund_reference_wc'),
  'the worker can claim the single recovery attempt after exact missing and original provider proof');
select pg_temp.expect_fee(not public.claim_native_club_cancellation_refund_recovery(:'refund_id_wc',:'refund_reference_wc'),
  'a duplicate worker cannot claim a second recovery POST');
reset role;
update private.native_club_league_cancel_refunds set next_reconcile_at=clock_timestamp()-interval '1 minute' where refund_id=:'refund_id_wc';
set role service_role;
select pg_temp.expect_fee(pg_temp.refund_queue(false,true,true)->'candidate' @>
  jsonb_build_object('refundId',:'refund_id_wc','mode','reconcile'), 'after the bounded recovery all requests reconcile only');
select pg_temp.expect_fee(not public.apply_paystack_split_refund(:'refund_id_wc',jsonb_build_object(
  'id','4101','reference','ORGREF-'||:'refund_id_wc','transaction_reference','CLUB-foreign',
  'currency','ZAR','domain','test','amount',:'refund_amount_wc'::integer),'processed'), 'foreign gateway evidence is rejected');
select pg_temp.expect_fee(public.apply_paystack_split_refund(:'refund_id_wc',jsonb_build_object(
  'id','4101','reference','ORGREF-'||:'refund_id_wc','transaction_reference',:'refund_reference_wc',
  'currency','ZAR','domain','test','amount',:'refund_amount_wc'::integer),'processed'), 'exact callback completes the held reservation');
select public.note_native_club_cancellation_refund_ambiguity(:'refund_id_wc');
select pg_temp.expect_fee(not public.claim_native_club_cancellation_refund_recovery(:'refund_id_wc',:'refund_reference_wc'),
  'a completed provider receipt cannot be retried');
select pg_temp.expect_fee(pg_temp.refund_queue(false,true,false) @> '{"processed":1,"processing":1,"needsAttention":0}',
  'late worker responses cannot replace a completed refund');
reset role;

select pg_temp.expect_fee(
  (select status='processed' and event_registration_id is null and reason='club_league_fee_cancelled'
    and metadata->>'refund_funded_by'='organiser_and_4m' from public.payment_refunds where id=:'refund_id_wc')
  and (select status='success' from public.payments where reference=:'refund_reference_wc')
  and not exists(select 1 from public.payment_refunds where paystack_reference=:'doubles_reference')
  and (select count(*)=2 from private.native_club_league_cancel_refunds where event_id=921 and round_number=2),
  'verified originals stay settled, earlier rounds excluded, and no generic registration is changed by the refund');
\echo Native Club League cancellation refund checks passed.
