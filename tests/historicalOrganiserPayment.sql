-- Runs inside eventSettlementSignoff.sql against the same real settlement guards.
select pg_temp.check_true(not has_function_privilege('anon',
    'public.record_historical_organiser_payment(bigint,uuid,numeric,date,text,jsonb)','execute'),'anonymous cannot record');
select pg_temp.check_true(not has_table_privilege('authenticated','private.historical_organiser_payments','select,insert,update,delete'),
    'receipts are private');
select pg_temp.check_true(not has_function_privilege('anon','public.historical_payment_reference(bigint,uuid)','execute'),
    'reference is private');
select pg_temp.check_true(public.event_settlement_status('{505}')->0 @> '{"hold":"results","stage":"Complete","draws":0}',
    'pre-system event with early completion is held');

create function pg_temp.record_transfer(e bigint, amount numeric default 27550, paid date default current_date-1,
    ref text default 'EFT-505', org uuid default '00000000-0000-0000-0000-000000000002') returns jsonb
language sql security invoker as $$
    select public.record_historical_organiser_payment(e,org,amount,paid,ref,
        (select coalesce(organiser_interim_payments,'[]') from public.calendar where id=e))
$$;
-- Fail the test on any attempt to change requests, completion, results or awards.
create function pg_temp.forbid_change() returns trigger language plpgsql as $$
begin raise exception 'Unexpected write to %',tg_table_name; end $$;
create trigger unchanged before insert or update or delete on banking_private.payout_requests for each statement execute function pg_temp.forbid_change();
create trigger unchanged before insert or update or delete on public.event_management_completion for each statement execute function pg_temp.forbid_change();
create trigger unchanged before insert or update or delete on private.event_settlement_signoffs for each statement execute function pg_temp.forbid_change();
create trigger unchanged before insert or update or delete on public.player_ranking_points for each statement execute function pg_temp.forbid_change();
create trigger unchanged before insert or update or delete on public.draws for each statement execute function pg_temp.forbid_change();
create trigger unchanged before insert or update or delete on public.draw_matches for each statement execute function pg_temp.forbid_change();
create trigger unchanged before insert or update or delete on public.payments for each statement execute function pg_temp.forbid_change();

set local role authenticated;
set local test.actor='host';
select pg_temp.denied('select pg_temp.record_transfer(505)','Only an active');
set local test.actor='inactive';
select pg_temp.denied('select pg_temp.record_transfer(505)','Only an active');
set local test.actor='admin';
select pg_temp.denied('select pg_temp.record_transfer(505,0)','valid amount');
select pg_temp.denied('select pg_temp.record_transfer(505,1.001)','valid amount');
select pg_temp.denied('select pg_temp.record_transfer(505,1,current_date+1)','valid amount');
select pg_temp.denied($q$select pg_temp.record_transfer(505,1,current_date,'  ')$q$,'valid amount');
select pg_temp.denied('select pg_temp.record_transfer(505,org=>gen_random_uuid())','unavailable');
select pg_temp.denied('select pg_temp.record_transfer(506)','not eligible');
select pg_temp.denied('select pg_temp.record_transfer(1)','not eligible');
select pg_temp.denied($q$update public.calendar set organiser_interim_payments='[{"source":"historical","amount":20}]' where id=505$q$,'protected');
select pg_temp.denied($q$update public.calendar set organiser_interim_payments='[{"amount":20}]' where id=505$q$,'on hold');
select pg_temp.record_transfer(505)->>'id' as historical_id \gset
select pg_temp.check_true(public.historical_payment_reference(505,:'historical_id')='EFT-505','private payment reference');
select pg_temp.check_true(public.historical_payment_reference(1,:'historical_id') is null,'event-specific reference');
select pg_temp.check_true((select jsonb_array_length(organiser_interim_payments)=1
    and organiser_interim_payments->0 @> '{"amount":27550,"source":"historical"}'
    and organiser_interim_payments->0->>'paid_at'=(current_date-1)::text
    and organiser_interim_payments::text not like '%EFT-505%' from public.calendar where id=505),'single public ledger entry without bank reference');
select pg_temp.denied($q$select pg_temp.record_transfer(505,ref=>' eft-505 ')$q$,'already recorded');
select pg_temp.denied($q$select public.record_historical_organiser_payment(505,'00000000-0000-0000-0000-000000000002',2,current_date,'different','[]')$q$,'history changed');
select pg_temp.denied($q$update public.calendar set organiser_interim_payments='[]' where id=505$q$,'protected');
select pg_temp.denied($q$update public.calendar set organiser_interim_payments=organiser_interim_payments || '[{"amount":20}]' where id=505$q$,'on hold');
select pg_temp.denied($q$update public.calendar set organiser_settlement_confirmation='{}' where id=505$q$,'on hold');
select pg_temp.check_true(public.event_settlement_status('{505}')->0->>'hold'='results','ordinary payout still requires results');
set local test.actor='host';
select pg_temp.denied(format('select public.historical_payment_reference(505,%L)',:'historical_id'),'Super Admin access');
reset role;
set local test.actor='admin';
select pg_temp.check_true((select count(*)=1 and bool_and(actor='admin') from activity where event_id=505),'one finance audit record');
select pg_temp.check_true((select count(*)=1 and bool_and(status='cancelled') from banking_private.payout_requests where event_id=505),'cancelled request preserved');
select pg_temp.check_true((select count(*)=1 from private.historical_organiser_payments where event_id=505),'no duplicate receipt');
drop trigger unchanged on banking_private.payout_requests;
select pg_temp.denied('insert into banking_private.payout_requests(event_id) values(505)','on hold');
-- Simulate active requests that predate the new hold.
select pg_temp.denied('select pg_temp.record_transfer(2)','open payout request');

-- If another calendar trigger attempts an unrelated edit, no receipt, ledger
-- entry or audit record may survive. The same reference can be used safely.
create function pg_temp.unexpected_event_edit() returns trigger language plpgsql as $$
begin new.event_name := 'Unexpected change'; return new; end $$;
create trigger zzzz_unexpected_edit before update of organiser_interim_payments on public.calendar
    for each row execute function pg_temp.unexpected_event_edit();
select pg_temp.denied($q$select pg_temp.record_transfer(505,5,current_date,'EFT-506')$q$,'No payment was recorded');
select pg_temp.check_true((select count(*)=1 from private.historical_organiser_payments where event_id=505)
    and (select count(*)=1 from activity where event_id=505)
    and (select jsonb_array_length(organiser_interim_payments)=1 and event_name='Past Open' from public.calendar where id=505),
    'unexpected edit rolls back the full operation');
drop trigger zzzz_unexpected_edit on public.calendar;
select pg_temp.record_transfer(505,5,current_date,'EFT-506');
select pg_temp.check_true((select jsonb_array_length(organiser_interim_payments)=2
    and organiser_interim_payments->0->>'id'=:'historical_id'
    and organiser_interim_payments->1->>'amount'='5' from public.calendar where id=505),
    'separate transfers preserve earlier payments');
