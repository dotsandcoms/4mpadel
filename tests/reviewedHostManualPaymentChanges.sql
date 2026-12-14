\set ON_ERROR_STOP on
do $fixture$
begin
    if current_database() <> 'fourm_admin_host_division_move_test'
      or to_regclass('private.host_manual_payment_confirmations') is null
      or not exists (select from private.host_manual_payment_confirmations where event_id=301)
      or to_regclass('private.host_manual_payment_changes') is not null then
        raise exception 'Replay the organiser manual payment fixture in its disposable database first.';
    end if;
end
$fixture$;
-- Disposable routing fixture has only the columns needed by the balance SQL.
alter table banking_private.payout_requests add column if not exists status text;
alter table public.calendar add column if not exists organiser_interim_payments jsonb;
\ir ../supabase/migrations/20261209115037_reviewed_host_manual_payment_changes.sql

begin;
insert into public.event_registrations
    (id,event_id,division_id,division,email,full_name,partner_email,partner_name,payment_status,status)
values
    ('61000000-0000-4000-8000-000000000040',301,'51000000-0000-4000-8000-000000000011','Advanced',
        'new-comp@example.invalid','New Comp','cash-teammate@example.invalid','Cash Teammate','pending','registered'),
    ('61000000-0000-4000-8000-000000000041',301,'51000000-0000-4000-8000-000000000011','Advanced',
        'cash-teammate@example.invalid','Cash Teammate','new-comp@example.invalid','New Comp','paid','registered');

create or replace function pg_temp.manual_payment_reject(p_command text,p_message text)
returns void language plpgsql as $$
begin
    begin
        execute p_command;
    exception when others then
        if position(p_message in sqlerrm) > 0 then return; end if;
        raise;
    end;
    raise exception 'Expected rejection: %',p_message;
end
$$;

create function pg_temp.deny_payment_change_audit() returns trigger language plpgsql as $$
begin
    if new.action = 'payment.method_corrected' and new.details->>'note' = 'fixture forced rollback' then
        raise exception 'Synthetic change audit failure';
    end if;
    return new;
end
$$;
create trigger fixture_block_payment_change_audit before insert on public.event_activity_log
    for each row execute function pg_temp.deny_payment_change_audit();

do $acl$
begin
    assert not has_function_privilege('anon','public.review_host_manual_payment_change(bigint,uuid,uuid,text)','execute');
    assert not has_function_privilege('service_role','public.confirm_host_manual_payment_change(bigint,uuid,uuid,text,text,text)','execute');
    assert not has_table_privilege('authenticated','private.host_manual_payment_changes','select');
    assert not has_function_privilege('authenticated','private.host_effective_manual_payments(bigint,uuid)','execute');
end
$acl$;

set local role authenticated;
do $changes$
declare
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    eft constant uuid := '61000000-0000-4000-8000-000000000010';
    gateway_entry constant uuid := '61000000-0000-4000-8000-000000000011';
    published_comp constant uuid := '61000000-0000-4000-8000-000000000013';
    new_comp constant uuid := '61000000-0000-4000-8000-000000000040';
    teammate constant uuid := '61000000-0000-4000-8000-000000000041';
    original_receipt uuid;
    original_amount numeric;
    original_partner_receipt jsonb;
    review jsonb;
    result jsonb;
    original_token text;
    token text;
begin
    perform set_config('request.jwt.claims','{"sub":"31000000-0000-4000-8000-000000000009","email":"manual-host@example.invalid","session_id":"32000000-0000-4000-8000-000000000009"}',true);
    assert public.host_manual_payment_changes_available(301,org);
    assert not public.host_manual_payment_changes_available(303,org);
    review := public.review_host_manual_payment(301,org,new_comp,'comp');
    assert public.record_host_manual_payment(301,org,new_comp,'comp',review->>'reviewToken','Volunteer entry')->>'recorded'='true';

    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment_change(301,%L,%L,%L)',org,gateway_entry,'cash'),
        'exact organiser receipt');
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment_change(301,%L,%L,%L)',org,published_comp,'remove_comp'),
        'division already has a draw');
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment_change(301,%L,%L,%L)',org,eft,'remove_comp'),
        'exact organiser receipt');
    review := public.review_host_manual_payment_change(301,org,eft,'cash');
    original_token := review->>'reviewToken';
    assert review @> '{"eventId":"301","previousMethod":"eft","method":"cash","amountCents":50000}';
    assert not (review ? 'recorded') and not (review ? 'receiptId') and review::text not like '%example.invalid%';

    reset role;
    select p.id,p.amount into original_receipt,original_amount from public.payments p
      join private.host_manual_payment_confirmations c on c.payment_id=p.id where c.registration_id=eft;
    select to_jsonb(p) into strict original_partner_receipt from public.payments p where p.reference='existing-partner-payment';
    assert (select payment_method='eft' from public.event_registrations where id=eft);
    assert not exists(select from private.host_manual_payment_changes);
    insert into banking_private.payout_requests(event_id,amount,status) values(301,250,'pending');
    set local role authenticated;
    perform pg_temp.manual_payment_reject(format('select public.confirm_host_manual_payment_change(301,%L,%L,%L,%L,%L)',org,eft,'cash',original_token,'Desk receipt'),
        'payout or recorded settlement');
    reset role;
    update banking_private.payout_requests set status='cancelled' where event_id=301;
    set local role authenticated;

    perform set_config('request.jwt.claims','{"sub":"31000000-0000-4000-8000-000000000002","email":"other-host@example.invalid","session_id":"32000000-0000-4000-8000-000000000002"}',true);
    perform pg_temp.manual_payment_reject(format('select public.confirm_host_manual_payment_change(301,%L,%L,%L,%L,%L)',org,eft,'cash',original_token,'Desk receipt'),
        'changed');
    perform set_config('request.jwt.claims','{"sub":"31000000-0000-4000-8000-000000000009","email":"manual-host@example.invalid","session_id":"32000000-0000-4000-8000-000000000009"}',true);
    perform pg_temp.manual_payment_reject(format('select public.confirm_host_manual_payment_change(301,%L,%L,%L,%L,%L)',org,eft,'cash',original_token,'fixture forced rollback'),
        'Synthetic change audit failure');

    reset role;
    assert (select payment_method='eft' and amount=original_amount from public.payments where id=original_receipt);
    assert not exists(select from private.host_manual_payment_changes);
    update public.event_registrations set full_name='Reviewed EFT Player' where id=eft;
    set local role authenticated;
    perform pg_temp.manual_payment_reject(format('select public.confirm_host_manual_payment_change(301,%L,%L,%L,%L,%L)',org,eft,'cash',original_token,'Desk receipt'),
        'entry or receipt changed');
    review := public.review_host_manual_payment_change(301,org,eft,'cash');
    assert review->>'playerName'='Reviewed EFT Player';
    original_token := review->>'reviewToken';
    result := public.confirm_host_manual_payment_change(301,org,eft,'cash',original_token,'Desk receipt');
    assert result = review||'{"recorded":true}'::jsonb;
    assert public.confirm_host_manual_payment_change(301,org,eft,'cash',original_token,'  Desk receipt  ') = result;
    perform pg_temp.manual_payment_reject(format('select public.confirm_host_manual_payment_change(301,%L,%L,%L,%L,%L)',org,eft,'cash',original_token,'Different details'),
        'stale or belongs to a different');
    assert public.host_recorded_manual_entry_payment_statuses(301,org) @> jsonb_build_array(jsonb_build_object('registrationId',eft,'method','cash'));

    review := public.review_host_manual_payment_change(301,org,eft,'eft');
    assert public.confirm_host_manual_payment_change(301,org,eft,'eft',review->>'reviewToken','Bank statement reconciled')->>'recorded'='true';
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment_change(301,%L,%L,%L)',org,eft,'eft'),
        'exact organiser receipt');

    reset role;
    assert (select payment_method='eft' and amount=original_amount and status='success'
      and metadata->>'collection_recipient'='organiser' from public.payments where id=original_receipt);
    assert (select payment_status='paid' and payment_method='eft' from public.event_registrations where id=eft);
    assert (select count(*)=2 from private.host_manual_payment_changes where registration_id=eft);
    assert (select to_jsonb(p)=original_partner_receipt from public.payments p where p.reference='existing-partner-payment');

    set local role authenticated;
    review := public.review_host_manual_payment_change(301,org,new_comp,'remove_comp');
    token := review->>'reviewToken';
    assert review @> '{"amountCents":0,"method":"remove_comp","previousMethod":"comp"}';
    reset role;
    insert into private.event_checkout_holds(event_id,division_id,division,email,owner_email,state,expires_at)
      values (301,'51000000-0000-4000-8000-000000000011','Advanced',
        'new-comp@example.invalid','new-comp@example.invalid','active',now()+interval '10 minutes');
    set local role authenticated;
    perform pg_temp.manual_payment_reject(format('select public.confirm_host_manual_payment_change(301,%L,%L,%L,%L,%L)',org,new_comp,'remove_comp',token,'Comp approval withdrawn'),
        'Another payment or checkout');
    reset role;
    assert (select p.status='success' from public.payments p join private.host_manual_payment_confirmations c on p.id=c.payment_id where c.registration_id=new_comp);
    assert (select r.payment_status='paid' from public.event_registrations r where r.id=new_comp);
    delete from private.event_checkout_holds where email='new-comp@example.invalid';
    set local role authenticated;
    result := public.confirm_host_manual_payment_change(301,org,new_comp,'remove_comp',token,'Comp approval withdrawn');
    assert result = review||'{"recorded":true}'::jsonb;
    assert public.confirm_host_manual_payment_change(301,org,new_comp,'remove_comp',token,'Comp approval withdrawn') = result;
    assert not (public.host_recorded_manual_entry_payment_statuses(301,org) @> jsonb_build_array(jsonb_build_object('registrationId',new_comp)));

    reset role;
    assert (select r.payment_status='pending' and r.payment_method is null from public.event_registrations r where r.id=new_comp);
    assert (select r.payment_status='paid' and r.partner_payment_status='pending' from public.event_registrations r where r.id=teammate);
    assert (select p.status='cancelled' and p.amount=0 from public.payments p
      join private.host_manual_payment_confirmations c on p.id=c.payment_id where c.registration_id=new_comp);
    assert (select count(*)=1 from public.event_activity_log where action='admin.unmarked_paid'
       and details->>'registration_id'=new_comp::text and actor_role='ORGANISER');
    assert (select count(*)=2 from public.event_activity_log where action='payment.method_corrected'
       and details->>'registration_id'=eft::text and actor_role='ORGANISER');
end
$changes$;
rollback;
