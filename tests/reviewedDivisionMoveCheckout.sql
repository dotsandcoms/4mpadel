\set ON_ERROR_STOP on
do $fixture$
begin
    if current_database() <> 'fourm_admin_platform_division_move_test'
        or to_regprocedure('public.admin_reviewed_move_registration_division(bigint,uuid,jsonb,numeric,numeric,jsonb)') is null then
        raise exception 'Run this after adminReviewedPlatformDivisionMoves.sql in its disposable database.';
    end if;
end
$fixture$;

\ir ../supabase/migrations/20261209085500_guard_reviewed_division_move_checkout.sql

begin;

insert into public.event_registrations(id,event_id,division_id,division,email,full_name,partner_email,partner_name,payment_status)
values ('10000000-0000-4000-8000-000000000011',101,'00000000-0000-4000-8000-000000000001','Open',
        'guard-player@example.invalid','Guard Player','guard-partner@example.invalid','Guard Partner','paid'),
       ('10000000-0000-4000-8000-000000000012',101,'00000000-0000-4000-8000-000000000001','Open',
        'guard-partner@example.invalid','Guard Partner','guard-player@example.invalid','Guard Player','pending');
insert into public.payments(id,event_id,amount,reference,metadata)
values ('20000000-0000-4000-8000-000000000011',101,525,'guard-original','{
  "source":"manual_event","registrant_email":"guard-player@example.invalid","registrations_persisted":true,
  "covers":[{"type":"entry","email":"guard-player@example.invalid","division":"Open"}],
  "division_entry_fees":{"Open":500}
}');
insert into private.event_checkout_security_quotes
    select p.id,sha256(convert_to(private.checkout_cart(p)::text,'UTF8')),525,p.amount,p.currency,p.is_test,0
    from public.payments p where p.reference = 'guard-original';

select set_config('request.jwt.claims','{"sub":"30000000-0000-4000-8000-000000000003","email":"admin@example.invalid"}',true);
set local role authenticated;
select public.admin_reviewed_move_registration_division(
    101,'00000000-0000-4000-8000-000000000002',
    (select jsonb_agg(jsonb_build_object('id',id,'email',email,'partner_email',partner_email,'division',division,
            'division_id',division_id,'status',status,'payment_status',payment_status) order by id)
     from public.event_registrations where id in ('10000000-0000-4000-8000-000000000011','10000000-0000-4000-8000-000000000012')),
    500,600
);
reset role;

create function pg_temp.ordinary_cart(p_event bigint,p_covers jsonb,p_rows jsonb default '[]',p_status text default 'processing',
    p_test boolean default false,p_source text default 'manual_event') returns uuid language sql as $$
    insert into public.payments(id,event_id,amount,status,is_test,metadata)
    values (gen_random_uuid(),p_event,630,p_status,p_test,
        jsonb_build_object('source',p_source,'covers',p_covers,'registration_rows',p_rows))
    returning id
$$;

create function pg_temp.expect_balance_guard(p_event bigint,p_covers jsonb,p_rows jsonb default '[]',
    p_status text default 'processing') returns void language plpgsql as $$
begin
    perform pg_temp.ordinary_cart(p_event,p_covers,p_rows,p_status);
    raise exception 'Expected ordinary cart to be rejected.';
exception when check_violation then
    if sqlerrm not like 'This entry has an earlier payment.%' then raise; end if;
end $$;

do $verify$
declare
    moving constant uuid := '10000000-0000-4000-8000-000000000011';
    primary_cover constant jsonb := '[{"type":"entry","email":"  GUARD-PLAYER@example.invalid  ","division":"Advanced"}]';
    partner_cover constant jsonb := '[{"type":"entry","email":"guard-partner@example.invalid","division":"Advanced"}]';
begin
    assert (select original_entry_fee = 500 from private.reviewed_division_move_amounts where registration_id = moving);
    assert (select payment_status = 'pending' and division = 'Advanced' from public.event_registrations where id = moving);
    assert not has_function_privilege('authenticated','private.guard_reviewed_division_move_checkout()','EXECUTE');
    assert not has_function_privilege('service_role','private.guard_reviewed_division_move_checkout()','EXECUTE');

    perform pg_temp.expect_balance_guard(101,primary_cover);
    perform pg_temp.expect_balance_guard(101,primary_cover,'[]','pending');
    perform pg_temp.expect_balance_guard(101,partner_cover || primary_cover);
    perform pg_temp.expect_balance_guard(101,partner_cover,'[{
        "email":"guard-player@example.invalid","division_id":"00000000-0000-4000-8000-000000000002"
    }]');
    perform pg_temp.expect_balance_guard(103,primary_cover || '[{
        "type":"entry","email":"guard-player@example.invalid","event_id":101,"division":"Advanced"
    }]');
    perform pg_temp.expect_balance_guard(101,'[{
        "type":"entry","email":"guard-player@example.invalid","division":"Advanced",
        "division_id":"00000000-0000-4000-8000-000000000003"
    }]');
    perform pg_temp.expect_balance_guard(101,'[{
        "type":"entry","email":"guard-player@example.invalid","division":"International",
        "division_id":"00000000-0000-4000-8000-000000000002"
    }]');

    assert pg_temp.ordinary_cart(101,partner_cover) is not null;
    assert pg_temp.ordinary_cart(101,'[{"type":"entry","email":"guard-player@example.invalid","division":"Open"}]') is not null;
    assert pg_temp.ordinary_cart(103,primary_cover) is not null;
    assert pg_temp.ordinary_cart(101,'[{
        "type":"entry","email":"guard-player@example.invalid","division":"International",
        "division_id":"00000000-0000-4000-8000-000000000003"
    }]') is not null;
    assert pg_temp.ordinary_cart(101,'[{"type":"license","email":"guard-player@example.invalid","division":"Advanced"}]') is not null;
    assert pg_temp.ordinary_cart(101,primary_cover,'[]','processing',true) is not null;
    assert pg_temp.ordinary_cart(101,primary_cover,'[]','processing',false,'native_entry_balance') is not null;
    assert pg_temp.ordinary_cart(101,primary_cover,'[]','success') is not null;

    update public.tournament_divisions set entry_fee = 450 where id = '00000000-0000-4000-8000-000000000002';
    perform pg_temp.expect_balance_guard(101,primary_cover);
    update public.event_registrations set payment_status = 'paid' where id = moving;
    assert pg_temp.ordinary_cart(101,primary_cover) is not null;
    update public.event_registrations set payment_status = 'pending',status = 'withdrawn' where id = moving;
    assert pg_temp.ordinary_cart(101,primary_cover) is not null;
    update public.event_registrations set status = 'registered',division = 'International',
        division_id = '00000000-0000-4000-8000-000000000003' where id = moving;
    assert pg_temp.ordinary_cart(101,'[{"type":"entry","email":"guard-player@example.invalid","division":"International"}]') is not null;
end
$verify$;

rollback;
\echo 'Reviewed division moves block duplicate ordinary checkout only for the affected entry.'
