\set ON_ERROR_STOP on

-- Run in an empty disposable database named fourm_paid_division_switch_refund_test.
begin;
set local plpgsql.check_asserts = on;
do $fixture$
declare
    role_name text;
begin
    if current_database() <> 'fourm_paid_division_switch_refund_test'
        or to_regclass('public.event_registrations') is not null then
        raise exception 'Use an empty disposable paid division switch database.';
    end if;
    foreach role_name in array array['anon','authenticated','service_role'] loop
        if not exists (select from pg_roles where rolname = role_name) then
            execute format('create role %I nologin',role_name);
        end if;
    end loop;
end
$fixture$;

create schema auth;
create schema private;
-- Authentication and email canonicalisation use test identities. The roster
-- move, gender and capacity guards below are the real production migrations.
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create function public.can_manage_event(bigint) returns boolean language sql stable as $$ select false $$;
create function private.worker_write() returns boolean language sql stable as $$
    select coalesce(current_setting('request.jwt.claim.role', true) = 'service_role',false)
$$;
create function private.verified_email_change_context() returns boolean language sql stable as $$ select false $$;
create function private.canonical_entry_contact(text,bigint) returns text language sql immutable as $$ select $1 $$;

create table public.calendar (
    id bigint primary key, is_manual boolean, event_status text, registration_closes_at timestamptz,
    is_weekly boolean default false, is_quick_event boolean default false
);
create table public.tournament_divisions (
    id uuid primary key, event_id bigint references public.calendar, name text, entry_fee numeric,
    gender text, entry_limit integer, is_active boolean default true, entries_close_at timestamptz, cancelled_at timestamptz
);
create table public.players (email text primary key, gender text);
create table public.event_registrations (
    id uuid primary key, event_id bigint references public.calendar, division_id uuid references public.tournament_divisions,
    division text, email text, full_name text, partner_email text, partner_name text, partner_payment_status text,
    payment_status text, status text default 'registered', registered_by text, is_test boolean default true,
    created_at timestamptz default now()
);
create table public.payments (
    id uuid primary key, event_id bigint references public.calendar, reference text unique, amount numeric,
    currency text default 'ZAR', is_test boolean default true, status text default 'success',
    metadata jsonb default '{}', payment_method text default 'paystack', payment_type text default 'event_entry_fee'
);
create table public.payment_refunds (
    id uuid primary key, payment_id uuid references public.payments, event_registration_id uuid references public.event_registrations,
    paystack_reference text, amount numeric, currency text, status text, reason text, initiated_by text,
    metadata jsonb, processed_at timestamptz, paystack_refund_id text
);
create table private.event_checkout_holds (
    event_id bigint references public.calendar, division_id uuid references public.tournament_divisions,
    division text, email text, payload jsonb, payment_id uuid references public.payments, expires_at timestamptz, state text
);

\ir ../supabase/migrations/20261019050830_division_team_capacity.sql
\ir ../supabase/migrations/20261019050841_atomic_division_capacity_moves.sql
\ir ../supabase/migrations/20261210071826_enforce_registration_division_gender.sql
\ir ../supabase/migrations/20261210081458_atomic_paid_division_switch_refund.sql

insert into public.calendar(id,is_manual,event_status) values (701,true,'approved');
insert into public.tournament_divisions(id,event_id,name,entry_fee,gender,entry_limit) values
    ('20000000-0000-4000-8000-000000000001',701,'Open',500,'Mixed',8),
    ('20000000-0000-4000-8000-000000000002',701,'Women Restricted',300,'Women',4),
    ('20000000-0000-4000-8000-000000000003',701,'Men Full',300,'Men',1),
    ('20000000-0000-4000-8000-000000000004',701,'Men Advanced',300,'Men',4);
insert into public.players values
    ('mover@example.invalid','Male'), ('partner@example.invalid','Male'),
    ('existing@example.invalid','Male'), ('split@example.invalid','Male');
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,partner_email,partner_name,partner_payment_status,payment_status) values
    ('30000000-0000-4000-8000-000000000001',701,'20000000-0000-4000-8000-000000000001','Open',
        'mover@example.invalid','Moved Player','partner@example.invalid','Original Partner','paid','paid'),
    ('30000000-0000-4000-8000-000000000002',701,'20000000-0000-4000-8000-000000000001','Open',
        'partner@example.invalid','Original Partner','mover@example.invalid','Moved Player','paid','paid'),
    ('30000000-0000-4000-8000-000000000003',701,'20000000-0000-4000-8000-000000000003','Men Full',
        'existing@example.invalid','Existing Player',null,null,null,'pending'),
    ('30000000-0000-4000-8000-000000000004',701,'20000000-0000-4000-8000-000000000001','Open',
        'split@example.invalid','Split Player',null,null,null,'paid');
insert into public.payments(id,event_id,reference,amount,metadata) values
    ('40000000-0000-4000-8000-000000000001',701,'SWITCH-SOURCE-PAYMENT',1075,'{
        "source":"manual_event",
        "covers":[{"type":"entry","email":"partner@example.invalid","division":"Open"},
                  {"type":"license","email":"mover@example.invalid"},
                  {"type":"entry","email":"mover@example.invalid","division":"Open"}],
        "registration_rows":[{"email":"mover@example.invalid","division":"Open"}],
        "division_entry_fees":{"Open":500},
        "verified_entry_transfers":[{"cover_position":1,"email":"partner@example.invalid","event_id":701,
            "registration_id":"30000000-0000-4000-8000-000000000002",
            "division_id":"20000000-0000-4000-8000-000000000001","division":"Open"}]
    }'),
    ('40000000-0000-4000-8000-000000000002',701,'SPLIT-SOURCE-PAYMENT',500,'{
        "source":"manual_event",
        "organisation_paystack_required":true,
        "covers":[{"type":"entry","email":"split@example.invalid","division":"Open"}]
    }');

set local request.jwt.claim.role = 'service_role';
do $verify$
declare
    source_id constant uuid := '20000000-0000-4000-8000-000000000001';
    target_id constant uuid := '20000000-0000-4000-8000-000000000004';
    entry_id constant uuid := '30000000-0000-4000-8000-000000000001';
    partner_id constant uuid := '30000000-0000-4000-8000-000000000002';
    original_payment_id constant uuid := '40000000-0000-4000-8000-000000000001';
    split_payment_id constant uuid := '40000000-0000-4000-8000-000000000002';
    move_signature constant text := 'public.move_paid_division_with_refund(bigint,uuid,text,uuid,text,uuid,uuid,numeric,text)';
    refund_signature constant text := 'public.apply_paid_division_switch_refund(uuid,jsonb,text)';
    rejected record;
    original_receipt jsonb;
    updated_receipt jsonb;
    move_result jsonb;
    refund_id uuid;
    refund_reference text;
    callback jsonb;
    processed_at_before timestamptz;
begin
    assert not has_function_privilege('anon',move_signature,'EXECUTE');
    assert not has_function_privilege('authenticated',move_signature,'EXECUTE');
    assert has_function_privilege('service_role',move_signature,'EXECUTE');
    assert not has_function_privilege('anon',refund_signature,'EXECUTE');
    assert not has_function_privilege('authenticated',refund_signature,'EXECUTE');
    assert has_function_privilege('service_role',refund_signature,'EXECUTE');

    select metadata into strict original_receipt from public.payments where id = original_payment_id;
    for rejected in select * from (values
        ('20000000-0000-4000-8000-000000000002'::uuid, 'The player is not eligible%'),
        ('20000000-0000-4000-8000-000000000003'::uuid, 'Men Full is full%')
    ) as targets(id,error_message) loop
        begin
            perform public.move_paid_division_with_refund(701,entry_id,'mover@example.invalid',
                source_id,'Open',rejected.id,original_payment_id,200,'mover@example.invalid');
            raise exception 'A rejected division move unexpectedly succeeded.' using errcode = 'P0400';
        exception when raise_exception then
            if sqlerrm not like rejected.error_message then raise; end if;
        end;
        assert (select division_id = source_id and partner_email = 'partner@example.invalid'
                from public.event_registrations where id = entry_id);
        assert (select division_id = source_id and partner_email = 'mover@example.invalid'
                from public.event_registrations where id = partner_id);
        assert (select metadata = original_receipt from public.payments where id = original_payment_id);
        assert not exists (select from public.payment_refunds);
    end loop;

    begin
        perform public.move_paid_division_with_refund(701,entry_id,'mover@example.invalid',
            source_id,'Open',target_id,split_payment_id,200,'mover@example.invalid');
        raise exception 'A receipt for a different player unexpectedly funded the move.' using errcode = 'P0400';
    exception when invalid_parameter_value then
        if sqlerrm not like 'Finance must verify the exact entry%' then raise; end if;
    end;
    assert (select division_id = source_id and payment_status = 'paid' from public.event_registrations where id = entry_id);
    assert not exists (select from public.payment_refunds);

    move_result := public.move_paid_division_with_refund(701,entry_id,'  MOVER@example.invalid ',
        source_id,'Open',target_id,original_payment_id,200,'mover@example.invalid');
    refund_id := (move_result#>>'{refund,id}')::uuid;
    refund_reference := move_result#>>'{refund,metadata,division_switch_refund_reference}';
    assert refund_reference = '4MDSREF-' || refund_id::text;
    assert (move_result#>>'{payment,id}')::uuid = original_payment_id;
    assert (select count(*) = 1 from public.payment_refunds);
    assert (select f.payment_id = original_payment_id and f.event_registration_id = entry_id and f.amount = 200 and f.status = 'pending'
            from public.payment_refunds f where f.id = refund_id);
    assert (select division_id = target_id and payment_status = 'paid' and partner_email is null
            from public.event_registrations where id = entry_id);
    assert (select division_id = source_id and payment_status = 'paid' and partner_email is null
            from public.event_registrations where id = partner_id);
    select metadata into strict updated_receipt from public.payments where id = original_payment_id;
    assert updated_receipt->'covers' = original_receipt->'covers';
    assert updated_receipt->'registration_rows' = original_receipt->'registration_rows';
    assert updated_receipt#>'{verified_entry_transfers,0}' = original_receipt#>'{verified_entry_transfers,0}';
    assert updated_receipt#>'{verified_entry_transfers,1}' = jsonb_build_object('cover_position',2,'event_id',701,
        'registration_id',entry_id,'email','mover@example.invalid','division','Men Advanced','division_id',target_id);
    assert updated_receipt->'division_entry_fees' = '{"Open":500,"Men Advanced":300}'::jsonb;

    begin
        perform public.move_paid_division_with_refund(701,entry_id,'mover@example.invalid',
            source_id,'Open',target_id,original_payment_id,200,'mover@example.invalid');
        raise exception 'A stale request unexpectedly created another move.' using errcode = 'P0400';
    exception when invalid_parameter_value then
        if sqlerrm not like 'The paid entry has changed%' then raise; end if;
    end;
    assert (select count(*) = 1 from public.payment_refunds);

    -- The Edge worker claims the refund and saves the verified original
    -- transaction evidence before submission to the gateway.
    update public.payment_refunds
    set status = 'processing',
        metadata = metadata || '{"division_switch_transaction_id":"771100","division_switch_domain":"test"}'::jsonb
    where id = refund_id and status = 'pending';
    callback := jsonb_build_object('id',9901,'refund_reference',refund_reference,
        'transaction',jsonb_build_object('reference','SWITCH-SOURCE-PAYMENT','id',771100),
        'amount',20000,'domain','test','currency','ZAR');
    assert not public.apply_paid_division_switch_refund(refund_id,callback || '{"amount":19999}'::jsonb,'processed');
    assert not public.apply_paid_division_switch_refund(refund_id,callback || '{"domain":"live"}'::jsonb,'processed');
    assert not public.apply_paid_division_switch_refund(refund_id,callback || '{"currency":"EUR"}'::jsonb,'processed');
    assert not public.apply_paid_division_switch_refund(refund_id,
        jsonb_set(callback,'{transaction,id}','771101'),'processed');
    assert not public.apply_paid_division_switch_refund(refund_id,
        jsonb_set(callback,'{transaction,reference}','"SPLIT-SOURCE-PAYMENT"'),'processed');
    assert not public.apply_paid_division_switch_refund(refund_id,callback - 'refund_reference','processed');
    assert (select status = 'processing' and paystack_refund_id is null from public.payment_refunds where id = refund_id);
    assert public.apply_paid_division_switch_refund(refund_id,callback,'processing');
    assert not public.apply_paid_division_switch_refund(refund_id,callback || '{"id":9902}'::jsonb,'processed');
    assert (select status = 'processing' and paystack_refund_id = '9901' from public.payment_refunds where id = refund_id);
    assert public.apply_paid_division_switch_refund(refund_id,callback - 'refund_reference','processed');
    select processed_at into strict processed_at_before from public.payment_refunds where id = refund_id and status = 'processed';
    assert processed_at_before is not null;
    assert public.apply_paid_division_switch_refund(refund_id,callback,'pending');
    assert (select status = 'processed' and processed_at = processed_at_before from public.payment_refunds where id = refund_id);
    assert (select division_id = target_id and status = 'registered' and payment_status = 'paid'
            from public.event_registrations where id = entry_id);

    move_result := public.move_paid_division_with_refund(701,'30000000-0000-4000-8000-000000000004','split@example.invalid',
        source_id,'Open',target_id,split_payment_id,200,'split@example.invalid');
    assert (move_result#>>'{payment,id}')::uuid = split_payment_id;
    assert not (move_result#>'{refund,metadata}' ? 'division_switch_refund_reference'),
        'The split refund belongs to the organisation callback and must not get an ordinary refund reference.';
    assert (select count(*) = 2 from public.payment_refunds);
end
$verify$;

rollback;
\echo 'Paid division switch rollback, receipt association, and refund evidence passed'
