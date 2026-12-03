\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_club_league_refunds_test'
    or to_regclass('private.native_club_league_cancel_refunds') is null then
    raise exception 'Run after the disposable native Club League refund fixture';
  end if;
end $$;
\ir ../supabase/migrations/20261203100300_native_club_league_cancellation_readback.sql

set role anon;
select pg_temp.expect_fee(public.get_public_cancelled_native_club_league(921) @>
    '{"source":"native","eventId":"921","rounds":[{"number":1,"state":"completed"}]}'
  and jsonb_array_length(public.get_public_cancelled_native_club_league(921)->'rounds')=1
  and public.get_public_cancelled_native_club_league(922) is null
  and public.get_public_cancelled_native_club_league(932) is null
  and public.get_public_cancelled_native_club_league(9007199254740997) is null,
  'only a recorded Club cancellation with a previously completed round exposes history');
select pg_temp.expect_fee(public.get_public_native_club_league(921) is null
  and public.get_public_native_club_league(932) is not null
  and not has_function_privilege('anon','public.get_my_native_club_league_fee(bigint)','execute'),
  'history leaves the active competition and fee privileges unchanged');
reset role;
select pg_temp.expect_fee(not exists(select 1 from private.native_club_league_player_rounds(1) where event_id=921),
  'a historical round does not bring canceled fixtures back into the active schedule');

select case when :'refund_reference_wc'=:'current_started_reference' then 'refunded' else 'processing' end as late_status,
  case when :'refund_reference_wc'=:'current_paid_reference' then 'refunded' else 'processing' end as paid_status \gset
set role authenticated;
select pg_temp.league_actor('player-4',4);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) @> jsonb_build_object(
    'id',:'current_started_fee','round',2,'cancelled',true,'canPay',false,'refundStatus',:'late_status')
  and not (public.get_my_native_club_league_fee(921)?'reference'), 'a verified late payment shows its exact refund state');
select pg_temp.league_actor('player-7',7);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) @> jsonb_build_object(
    'id',:'current_paid_fee','round',2,'cancelled',true,'canPay',false,'refundStatus',:'paid_status'),
  'a paid fee receives the state of its own original refund');
select pg_temp.league_actor('player-3',3);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(922) @>
  '{"round":1,"cancelled":true,"canPay":false,"refundStatus":"queued"}',
  'a reserved refund has a distinct status before it is sent to Paystack');
select pg_temp.league_actor('player-5',5);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) @>
    '{"round":2,"cancelled":true,"canPay":false,"status":"void"}'
  and not (public.get_my_native_club_league_fee(921)?'refundStatus'), 'an unstarted fee was closed without taking payment');
select pg_temp.league_actor('player-2',2);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) is null,
  'an earlier round fee cannot be mistaken for the cancelled round');
select pg_temp.league_actor('player-8',8);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) is null, 'an unrelated player cannot read the fee');
reset role;

begin;
update public.calendar set is_visible=false where id=921;
set local role anon;
select pg_temp.expect_fee(public.get_public_cancelled_native_club_league(921) is null, 'a hidden round stays private');
reset role;
update public.calendar set is_visible=true,registration_access='code' where id=921;
set local role anon;
select pg_temp.expect_fee(public.get_public_cancelled_native_club_league(921) is null, 'restricted entry stays private');
reset role;
update public.calendar set registration_access='public',sanction_status='pending' where id=921;
set local role anon;
select pg_temp.expect_fee(public.get_public_cancelled_native_club_league(921) is null, 'an unapproved event cannot expose earlier rounds');
rollback;
\echo Native Club League cancellation player readback checks passed.
