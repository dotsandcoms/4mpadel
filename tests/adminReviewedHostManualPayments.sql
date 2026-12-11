\set ON_ERROR_STOP on
do $fixture$
begin
    if current_database() <> 'fourm_admin_host_division_move_test'
      or to_regprocedure('private.host_division_move_scope(bigint,uuid,boolean)') is null
      or to_regclass('private.host_manual_payment_confirmations') is not null then
        raise exception 'Replay the organiser move fixture in its disposable database first.';
    end if;
end
$fixture$;
\ir ../supabase/migrations/20261209095445_reviewed_host_manual_payments.sql

alter table public.calendar add column if not exists series_id uuid;
insert into auth.users(id,email) values ('31000000-0000-4000-8000-000000000009','manual-host@example.invalid');
insert into auth.sessions(id,user_id)
  values ('32000000-0000-4000-8000-000000000009','31000000-0000-4000-8000-000000000009');
insert into public.organisation_members(organisation_id,user_email,role)
  values ('41000000-0000-4000-8000-000000000001','manual-host@example.invalid','admin');
insert into public.calendar(id,event_status,is_weekly,organisation_id,event_name,series_id)
  values (301,'active',true,'41000000-0000-4000-8000-000000000001','Synthetic Host Receipts',
          '41000000-0000-4000-8000-000000000100'),
         (302,'active',true,'41000000-0000-4000-8000-000000000001','Other Weekly Date',
          '41000000-0000-4000-8000-000000000100'),
         (303,'active',false,'41000000-0000-4000-8000-000000000002','Outside Host',null),
         (304,'cancelled',false,'41000000-0000-4000-8000-000000000001','Cancelled Host',null);
insert into public.tournament_divisions(id,event_id,name,entry_fee)
  values ('51000000-0000-4000-8000-000000000010',301,'Open',500),
         ('51000000-0000-4000-8000-000000000011',301,'Advanced',620),
         ('51000000-0000-4000-8000-000000000012',302,'Open',500);
insert into public.draws(event_id,division_id,status,published_at)
  values (301,'51000000-0000-4000-8000-000000000010','published',now());

insert into public.event_registrations
    (id,event_id,division_id,division,email,full_name,partner_email,partner_name,payment_status,status)
values
    ('61000000-0000-4000-8000-000000000010',301,'51000000-0000-4000-8000-000000000010','Open',
        'eft@example.invalid','EFT Player','paid-partner@example.invalid','Paid Partner','pending','registered'),
    ('61000000-0000-4000-8000-000000000011',301,'51000000-0000-4000-8000-000000000010','Open',
        'paid-partner@example.invalid','Paid Partner','eft@example.invalid','EFT Player','paid','registered'),
    ('61000000-0000-4000-8000-000000000012',301,'51000000-0000-4000-8000-000000000011','Advanced',
        'cash@example.invalid','Cash Player',null,null,'unpaid','registered'),
    ('61000000-0000-4000-8000-000000000013',301,'51000000-0000-4000-8000-000000000010','Open',
        'comp@example.invalid','Sponsor Guest',null,null,'pending','registered'),
    ('61000000-0000-4000-8000-000000000014',301,'51000000-0000-4000-8000-000000000010','Open',
        'checkout@example.invalid','Existing Checkout',null,null,'pending','registered'),
    ('61000000-0000-4000-8000-000000000015',301,'51000000-0000-4000-8000-000000000010','Open',
        'refund@example.invalid','Refund Review',null,null,'pending','registered'),
    ('61000000-0000-4000-8000-000000000016',301,'51000000-0000-4000-8000-000000000010','Open',
        'atomic@example.invalid','Rollback Player',null,null,'pending','registered'),
    ('61000000-0000-4000-8000-000000000017',301,'51000000-0000-4000-8000-000000000010','Open',
        'held@example.invalid','Held Checkout',null,null,'pending','registered'),
    ('61000000-0000-4000-8000-000000000018',301,'51000000-0000-4000-8000-000000000010','Open',
        'withdrawn@example.invalid','Withdrawn Player',null,null,'pending','withdrawn');

insert into public.payments(id,event_id,amount,status,payment_method,reference,metadata)
values
    ('71000000-0000-4000-8000-000000000010',301,500,'success','paystack','existing-partner-payment','{
      "source":"manual_event","covers":[{"type":"entry","email":"paid-partner@example.invalid","division":"Open"}],
      "registration_rows":[{"email":"paid-partner@example.invalid","division":"Open"},{"email":"eft@example.invalid","division":"Open"}]
    }'),
    ('71000000-0000-4000-8000-000000000011',301,620,'cancelled','cash','MANUAL-ADMIN-61000000-0000-4000-8000-000000000012',
        '{"source":"manual_event_admin","email":"cash@example.invalid","division":"Advanced","registration_id":"61000000-0000-4000-8000-000000000012","marked_by_admin":true}'),
    ('71000000-0000-4000-8000-000000000012',302,500,'pending','paystack','shared-weekly-checkout',
        '{"source":"manual_event","covers":[{"type":"entry","event_id":301,"email":"checkout@example.invalid","division_id":"51000000-0000-4000-8000-000000000012","division":"Open"}]}');
insert into public.payment_refunds(event_registration_id,paystack_reference)
  values ('61000000-0000-4000-8000-000000000015','previous-verified-charge');
insert into private.event_checkout_holds(event_id,division_id,division,email,owner_email,state,expires_at)
  values (301,'51000000-0000-4000-8000-000000000010','Open','held@example.invalid','held@example.invalid','active',now()+interval '10 minutes');
create temporary table original_manual_payments as
  select p.id,to_jsonb(p) as original from public.payments p where p.event_id in (301,302);

create function pg_temp.manual_payment_actor(p_actor text,p_email text) returns void language sql as $$
    select set_config('request.jwt.claims',jsonb_build_object('sub','31000000-0000-4000-8000-00000000000'||p_actor,
        'email',p_email,'session_id','32000000-0000-4000-8000-00000000000'||p_actor)::text,true)
$$;
create function pg_temp.manual_payment_reject(p_command text,p_text text)
returns void language plpgsql as $$
begin
    begin
        execute p_command;
    exception when others then
        if position(p_text in sqlerrm) > 0 then return; end if;
        raise;
    end;
    raise exception 'Expected rejection: %',p_text;
end
$$;
create function pg_temp.reject_fixture_audit() returns trigger language plpgsql as $$
begin
    if new.details->>'registration_id' = '61000000-0000-4000-8000-000000000016' then
        raise exception 'Synthetic audit failure';
    end if;
    return new;
end
$$;
create trigger fixture_block_manual_payment_audit before insert on public.event_activity_log
  for each row execute function pg_temp.reject_fixture_audit();

do $acl$
begin
    assert not has_function_privilege('anon','public.host_manual_payments_available(bigint,uuid)','execute');
    assert not has_function_privilege('anon','public.host_recorded_manual_entry_payment_statuses(bigint,uuid)','execute');
    assert not has_function_privilege('service_role','public.host_recorded_manual_entry_payment_statuses(bigint,uuid)','execute');
    assert not has_function_privilege('service_role','public.record_host_manual_payment(bigint,uuid,uuid,text,text,text)','execute');
    assert not has_function_privilege('authenticated','private.host_manual_payment_plan(bigint,uuid,uuid,text,bigint,boolean)','execute');
    assert not has_table_privilege('authenticated','private.host_manual_payment_confirmations','select');
end
$acl$;

set role authenticated;
do $host$
declare
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    eft constant uuid := '61000000-0000-4000-8000-000000000010';
    cash constant uuid := '61000000-0000-4000-8000-000000000012';
    comp constant uuid := '61000000-0000-4000-8000-000000000013';
    rollback_entry constant uuid := '61000000-0000-4000-8000-000000000016';
    token text;
    preview jsonb;
    result jsonb;
begin
    perform pg_temp.manual_payment_actor('9','manual-host@example.invalid');
    assert public.host_manual_payments_available(301,org);
    assert public.host_recorded_manual_entry_payment_statuses(301,org) = '[]'::jsonb;
    perform pg_temp.manual_payment_reject(format('select public.host_recorded_manual_entry_payment_statuses(303,%L)',org),
        'active 4M tournament');
    assert not public.host_manual_payments_available(303,org) and not public.host_manual_payments_available(304,org);
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment(301,%L,%L,%L)',org,eft,'paystack'),
        'Choose EFT, cash or a complimentary entry');
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment(301,%L,%L,%L)',org,
        '61000000-0000-4000-8000-000000000018','eft'),'no longer eligible');
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment(301,%L,%L,%L)',org,
        '61000000-0000-4000-8000-000000000014','cash'),'existing payment, refund or checkout');
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment(301,%L,%L,%L)',org,
        '61000000-0000-4000-8000-000000000015','cash'),'existing payment, refund or checkout');
    perform pg_temp.manual_payment_reject(format('select public.review_host_manual_payment(301,%L,%L,%L)',org,
        '61000000-0000-4000-8000-000000000017','cash'),'existing payment, refund or checkout');

    preview := public.review_host_manual_payment(301,org,eft,'eft');
    token := preview->>'reviewToken';
    assert preview @> '{"eventId":"301","method":"eft","amountCents":50000,"playerName":"EFT Player","division":"Open"}';
    assert not (preview ? 'recorded') and preview::text not like '%example.invalid%';
    reset role;
    assert not exists(select from public.payments p where p.metadata->>'registration_id'=eft::text);
    assert not exists(select from public.event_activity_log where event_id=301);
    update public.tournament_divisions set entry_fee=505 where id='51000000-0000-4000-8000-000000000010';
    set local role authenticated;
    perform pg_temp.manual_payment_reject(format('select public.record_host_manual_payment(301,%L,%L,%L,%L,%L)',org,eft,'eft',token,'Host bank receipt'),
        'division fee changed');
    reset role;
    update public.tournament_divisions set entry_fee=500 where id='51000000-0000-4000-8000-000000000010';
    set local role authenticated;

    perform pg_temp.manual_payment_actor('2','other-host@example.invalid');
    perform pg_temp.manual_payment_reject(format('select public.record_host_manual_payment(301,%L,%L,%L,%L,%L)',org,eft,'eft',token,'Host bank receipt'),
        'division fee changed');
    perform pg_temp.manual_payment_actor('3','outside@example.invalid');
    assert not public.host_manual_payments_available(301,org);
    perform pg_temp.manual_payment_reject(format('select public.host_recorded_manual_entry_payment_statuses(301,%L)',org),
        'approved host');
    perform pg_temp.manual_payment_reject(format('select public.record_host_manual_payment(301,%L,%L,%L,%L,%L)',org,eft,'eft',token,'Host bank receipt'),
        'approved host');
    perform pg_temp.manual_payment_actor('9','manual-host@example.invalid');
    perform pg_temp.manual_payment_reject(format('select public.record_host_manual_payment(301,%L,%L,%L,%L,%L)',org,eft,'eft',
        '00000001'||substr(token,9),'Host bank receipt'),'review expired');

    preview := public.review_host_manual_payment(301,org,rollback_entry,'cash');
    perform pg_temp.manual_payment_reject(format('select public.record_host_manual_payment(301,%L,%L,%L,%L,%L)',
        org,rollback_entry,'cash',preview->>'reviewToken','Test audit rollback'),'Synthetic audit failure');

    preview := public.review_host_manual_payment(301,org,eft,'eft');
    token := preview->>'reviewToken';
    result := public.record_host_manual_payment(301,org,eft,'eft',token,'Host bank receipt');
    assert result = preview||'{"recorded":true}'::jsonb;
    assert public.record_host_manual_payment(301,org,eft,'eft',token,'  Host bank receipt  ')=result;
    perform pg_temp.manual_payment_reject(format('select public.record_host_manual_payment(301,%L,%L,%L,%L,%L)',org,eft,'eft',token,'Different note'),
        'stale or belongs to a different payment');

    preview := public.review_host_manual_payment(301,org,cash,'cash');
    assert preview->>'amountCents'='62000';
    assert public.record_host_manual_payment(301,org,cash,'cash',preview->>'reviewToken','Court desk received cash')->>'recorded'='true';
    preview := public.review_host_manual_payment(301,org,comp,'comp');
    assert preview->>'amountCents'='0';
    assert public.record_host_manual_payment(301,org,comp,'comp',preview->>'reviewToken','Sponsor place')->>'recorded'='true';
end
$host$;
reset role;

do $later_checkout$
begin
    perform pg_temp.manual_payment_actor('9','manual-host@example.invalid');
    perform pg_temp.manual_payment_reject($sql$
        insert into public.payments(id,event_id,amount,status,payment_method,reference,metadata)
        values (gen_random_uuid(),302,500,'processing','paystack','later-weekly-checkout',
          '{"source":"manual_event","covers":[{"type":"entry","event_id":301,"email":"eft@example.invalid","division":"Open"}]}')
    $sql$,'already recorded payment for this entry');
    perform pg_temp.manual_payment_reject($sql$
        insert into public.payments(id,event_id,amount,status,payment_method,reference,metadata)
        values (gen_random_uuid(),301,500,'processing','paystack','later-native-checkout',
          '{"source":"native_entry_balance","registration_id":"61000000-0000-4000-8000-000000000010"}')
    $sql$,'already recorded payment for this entry');
    insert into public.payments(id,event_id,amount,status,payment_method,reference,metadata)
    values (gen_random_uuid(),301,620,'processing','paystack','later-other-division-checkout',
      '{"source":"manual_event","covers":[{"type":"entry","email":"eft@example.invalid","division":"Advanced"}],
        "registration_rows":[{"event_id":301,"email":"eft@example.invalid","division":"Open"}]}');
end
$later_checkout$;

do $verify$
begin
    assert (select count(*) = 3 from private.host_manual_payment_confirmations where event_id=301);
    assert (select count(*) = 3 from private.host_manual_payment_confirmations c join public.payments p
        on p.id = c.payment_id and p.event_id = c.event_id and p.metadata->>'registration_id' = c.registration_id::text);
    assert (select count(*) = 1 and bool_and(status='processing') from public.payments
        where reference like 'later-%-checkout');
    assert (select count(*) = 3 and bool_and(actor_role='ORGANISER' and actor_email='manual-host@example.invalid')
        from public.event_activity_log where event_id=301 and action in ('admin.marked_paid','admin.comped_entry'));
    assert (select payment_status='paid' and payment_method='eft' from public.event_registrations
        where id='61000000-0000-4000-8000-000000000010');
    assert (select payment_status='paid' and payment_method='paystack' and partner_payment_status='paid'
        from public.event_registrations where id='61000000-0000-4000-8000-000000000011');
    assert (select payment_status='paid' and payment_method='cash' from public.event_registrations
        where id='61000000-0000-4000-8000-000000000012');
    assert (select payment_status='paid' and payment_method='manual' from public.event_registrations
        where id='61000000-0000-4000-8000-000000000013');
    assert (select payment_status='pending' from public.event_registrations where id='61000000-0000-4000-8000-000000000016');
    assert not exists(select from public.payments p where p.metadata->>'registration_id'='61000000-0000-4000-8000-000000000016');
    assert (select count(*)=2 and sum(amount)=1120 and bool_and(metadata->>'collection_recipient'='organiser' and metadata->>'source'='manual_event_admin')
        from public.payments where event_id=301 and payment_method in ('eft','cash') and status='success');
    assert (select amount=0 and payment_method='manual' and metadata->>'comp_entry'='true' and metadata->>'free_entry'='true'
        and metadata->>'collection_recipient' is null from public.payments
        where event_id=301 and metadata->>'registration_id'='61000000-0000-4000-8000-000000000013');
    assert (select count(*)=3 and bool_and(to_jsonb(p)=o.original) from original_manual_payments o join public.payments p using(id));
    assert (select count(*)=1 and bool_and(status='published') from public.draws where event_id=301);
end
$verify$;

begin;
set local role authenticated;
do $host_projection$
declare
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    eft constant uuid := '61000000-0000-4000-8000-000000000010';
    cash constant uuid := '61000000-0000-4000-8000-000000000012';
    comp constant uuid := '61000000-0000-4000-8000-000000000013';
    expected jsonb;
begin
    -- A different approved organiser in the same scope can refresh the roster.
    perform pg_temp.manual_payment_actor('2','other-host@example.invalid');
    expected := jsonb_build_array(
        jsonb_build_object('registrationId',eft,'method','eft'),
        jsonb_build_object('registrationId',cash,'method','cash'),
        jsonb_build_object('registrationId',comp,'method','comp'));
    assert public.host_recorded_manual_entry_payment_statuses(301,org) = expected;
    assert public.host_recorded_manual_entry_payment_statuses(302,org) = '[]'::jsonb;

    reset role;
    update public.payments p set status='cancelled'
      from private.host_manual_payment_confirmations c where c.registration_id=cash and c.payment_id=p.id;
    set local role authenticated;
    assert public.host_recorded_manual_entry_payment_statuses(301,org) = expected-1;

    reset role;
    update public.event_registrations set payment_status='pending' where id=comp;
    set local role authenticated;
    assert public.host_recorded_manual_entry_payment_statuses(301,org) = jsonb_build_array(expected->0);

    reset role;
    insert into public.payment_refunds(event_registration_id,paystack_reference)
      values (eft,'synthetic-later-refund');
    set local role authenticated;
    assert public.host_recorded_manual_entry_payment_statuses(301,org) = '[]'::jsonb;
end
$host_projection$;
rollback;
