\set ON_ERROR_STOP on
do $fixture$
begin
    if current_database() not in ('fourm_admin_platform_division_move_test','fourm_admin_host_division_move_test') or to_regclass('public.payments') is not null then
        raise exception 'Use an empty disposable fourm_admin_platform_division_move_test database.';
    end if;
    if not exists(select from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists(select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists(select from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
end
$fixture$;

create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
$$;
create function auth.email() returns text language sql stable as $$
    select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'email'
$$;
create function public.account_is_active() returns boolean language sql stable as $$
    select auth.uid() is not null and auth.email() is distinct from 'inactive@example.invalid'
$$;
create function public.can_manage_event(p_event_id bigint) returns boolean language sql stable as $$
    select p_event_id = 101 and auth.email() in ('admin@example.invalid','organiser@example.invalid')
$$;
create table public.admin_sidebar_permissions(email text primary key,role text);
create table public.calendar (id bigint primary key,event_status text,is_weekly boolean default false,is_quick_event boolean default false);
create table public.tournament_divisions (id uuid primary key,event_id bigint references public.calendar,name text,entry_fee numeric,
    is_active boolean default true,cancelled_at timestamptz,entry_limit integer);
create table public.event_registrations (
    id uuid primary key,event_id bigint references public.calendar,division_id uuid references public.tournament_divisions,division text,
    email text,full_name text,partner_email text,partner_name text,partner_payment_status text,
    status text default 'registered',payment_status text default 'pending',payment_method text default 'paystack',
    registered_by text,is_test boolean default false, refund_amount numeric default 0,refunded_at timestamptz,withdrawn_at timestamptz,
    created_at timestamptz default now(), unique(event_id,email,division)
);
create table public.players(id bigint primary key,email text);
create table public.payments (
    id uuid primary key,event_id bigint references public.calendar,player_id bigint,amount numeric,currency text default 'ZAR',
    status text default 'success',payment_method text default 'paystack',payment_type text default 'event_entry_fee',
    is_test boolean default false,reference text,metadata jsonb
);
create table public.payment_refunds(payment_id uuid references public.payments,event_registration_id uuid references public.event_registrations,paystack_reference text);
create table public.commerce_config(id text primary key,event_fee_percent numeric);
create table public.draws(id uuid primary key default gen_random_uuid(),event_id bigint,division_id uuid references public.tournament_divisions,status text);
create table public.event_activity_log(event_id bigint,actor_email text,actor_role text,action text,category text,summary text,details jsonb);
create table private.event_checkout_holds(event_id bigint,division_id uuid,division text,email text,owner_email text,state text,expires_at timestamptz);
create table private.event_checkout_security_quotes(payment_id uuid primary key references public.payments,cart_hash bytea,required_amount numeric,
    original_amount numeric,currency text,is_test boolean,license_amount numeric);

-- Only the dependencies used by this move are supplied by the fixture.
-- Replay the actual atomic move, capacity guard and checked ledger migrations.
create function private.current_entry_fee(p_event bigint,p_division uuid,p_name text) returns numeric
language sql stable as $$
    select entry_fee from public.tournament_divisions where id = p_division and event_id = p_event and name = p_name
$$;
create function private.checkout_cart(p public.payments) returns jsonb language sql immutable set search_path = '' as $$
    select jsonb_build_object('event',p.event_id,'payer',p.player_id,'amount',p.amount,'currency',p.currency,'test',p.is_test,
        'source',p.metadata->'source','registrant',p.metadata->'registrant_email','covers',p.metadata->'covers',
        'rows',p.metadata->'registration_rows','links',p.metadata->'solo_link_updates',
        'registration',p.metadata->'registration_id','target',p.metadata->'target_division_id')
$$;
\ir ../supabase/migrations/20261019050830_division_team_capacity.sql
\ir ../supabase/migrations/20261019050841_atomic_division_capacity_moves.sql
\ir ../supabase/migrations/20261203080808_calendar_handover_catalog_prerequisites.sql
\ir ../supabase/migrations/20261204083431_calendar_handover_payment_transfer_ledger.sql

create temporary table pre_move_functions as select oid,pg_get_functiondef(oid) body from pg_proc where oid in (
    'private.move_registration_division(uuid[],uuid,boolean)'::regprocedure,
    'public.move_registration_division(uuid[],uuid,boolean)'::regprocedure
);
create temporary table pre_move_triggers as select oid,pg_get_triggerdef(oid) body from pg_trigger
    where tgrelid in ('public.payments'::regclass,'public.event_registrations'::regclass) and not tgisinternal;
\ir ../supabase/migrations/20261209085457_reviewed_platform_division_moves.sql
\ir ../supabase/migrations/20261204083431_calendar_handover_payment_transfer_ledger.sql

grant usage on schema auth to authenticated,anon,service_role;
grant select on public.event_registrations, public.tournament_divisions to authenticated;
grant select,insert,update on public.payments to authenticated;
insert into public.admin_sidebar_permissions values ('admin@example.invalid','super_admin'),
    ('inactive@example.invalid','super_admin'),('organiser@example.invalid','organiser');
insert into public.commerce_config values ('default',5);
insert into public.calendar(id,event_status) values (101,'active'),(102,'completed'),(103,'active');
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit) values
    ('00000000-0000-4000-8000-000000000001',101,'Open',500,null),
    ('00000000-0000-4000-8000-000000000002',101,'Advanced',600,null),
    ('00000000-0000-4000-8000-000000000003',101,'International',450,null),
    ('00000000-0000-4000-8000-000000000004',101,'Full',500,1),
    ('00000000-0000-4000-8000-000000000005',103,'Foreign',600,null);
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,partner_email,partner_name,payment_status) values
    ('10000000-0000-4000-8000-000000000001',101,'00000000-0000-4000-8000-000000000001','Open',
        'move@example.invalid','Player Moves','stay@example.invalid','Player Stays','paid'),
    ('10000000-0000-4000-8000-000000000002',101,'00000000-0000-4000-8000-000000000001','Open',
        'stay@example.invalid','Player Stays','move@example.invalid','Player Moves','paid'),
    ('10000000-0000-4000-8000-000000000003',101,'00000000-0000-4000-8000-000000000001','Open',
        'unpaid@example.invalid','Unpaid',null,null,'pending'),
    ('10000000-0000-4000-8000-000000000004',101,'00000000-0000-4000-8000-000000000004','Full',
        'full@example.invalid','Occupied',null,null,'pending'),
    ('10000000-0000-4000-8000-000000000005',101,'00000000-0000-4000-8000-000000000001','Open',
        'legacy@example.invalid','Manual receipt',null,null,'paid');
insert into public.payments(id,event_id,amount,reference,metadata) values
    ('20000000-0000-4000-8000-000000000001',101,1150,'paid-pair','{
        "source":"manual_event","registrant_email":"move@example.invalid","registrations_persisted":true,
        "covers":[{"type":"entry","email":"move@example.invalid","division":"Open","division_id":"00000000-0000-4000-8000-000000000001"},
                  {"type":"license","email":"stay@example.invalid","license":"temporary"},
                  {"type":"entry","email":"stay@example.invalid","division":"Open"}],
        "division_entry_fees":{"Open":500},"unrelated_flag":true
    }'::jsonb),
    ('20000000-0000-4000-8000-000000000002',101,500,'old-unquoted',
        '{"source":"manual_event","covers":[{"type":"entry","email":"legacy@example.invalid","division":"Open"}],"verified_entry_transfers":[{"legacy":"preserve"}]}');
insert into private.event_checkout_security_quotes
    select p.id,sha256(convert_to(private.checkout_cart(p)::text,'UTF8')),1150,p.amount,p.currency,p.is_test,100
    from public.payments p where p.reference = 'paid-pair';
create temporary table original_paid as select to_jsonb(p) payment, q.cart_hash
    from public.payments p join private.event_checkout_security_quotes q on q.payment_id = p.id;
grant select on original_paid to authenticated;

create function pg_temp.move_snapshot(p_id uuid) returns jsonb language sql stable as $$
    select jsonb_build_object('id',r.id,'email',lower(btrim(r.email)),'partner_email',lower(btrim(coalesce(r.partner_email,''))),
        'division',r.division,'division_id',r.division_id,'status',r.status,'payment_status',r.payment_status)
    from public.event_registrations r where r.id = p_id
$$;
create function pg_temp.expect_failure(p_command text,p_message text) returns void language plpgsql as $$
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

do $acl$
begin
    assert (select bool_and(pg_get_functiondef(oid) = body) from pre_move_functions);
    assert (select bool_and(pg_get_triggerdef(oid) = body) from pre_move_triggers);
    assert not has_table_privilege('authenticated','private.reviewed_division_move_amounts','SELECT');
    assert not has_table_privilege('service_role','private.reviewed_division_move_amounts','INSERT');
    assert not has_function_privilege('anon','public.admin_reviewed_division_moves_available(bigint)','EXECUTE');
    assert not has_function_privilege('service_role','public.admin_reviewed_move_registration_division(bigint,uuid,jsonb,numeric,numeric,jsonb)','EXECUTE');
end
$acl$;

set role authenticated;
do $review$
declare
    moving constant uuid := '10000000-0000-4000-8000-000000000001';
    staying constant uuid := '10000000-0000-4000-8000-000000000002';
    unpaid constant uuid := '10000000-0000-4000-8000-000000000003';
    legacy constant uuid := '10000000-0000-4000-8000-000000000005';
    target constant uuid := '00000000-0000-4000-8000-000000000002';
    full_target constant uuid := '00000000-0000-4000-8000-000000000004';
    foreign_target constant uuid := '00000000-0000-4000-8000-000000000005';
    original_payment constant uuid := '20000000-0000-4000-8000-000000000001';
    reviewed jsonb := jsonb_build_array(pg_temp.move_snapshot(moving));
    other jsonb := pg_temp.move_snapshot(staying);
    response jsonb;
begin
    perform set_config('request.jwt.claims','{"sub":"30000000-0000-4000-8000-000000000001","email":"organiser@example.invalid"}',true);
    assert public.can_manage_event(101) and not public.admin_reviewed_division_moves_available(101);
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600,%L)',target,reviewed,other),
        'verified platform super-admin');
    perform set_config('request.jwt.claims','{"sub":"30000000-0000-4000-8000-000000000002","email":"inactive@example.invalid"}',true);
    assert not public.admin_reviewed_division_moves_available(101);
    perform set_config('request.jwt.claims','{"sub":"30000000-0000-4000-8000-000000000003","email":"admin@example.invalid"}',true);
    assert public.admin_reviewed_division_moves_available(101) and not public.admin_reviewed_division_moves_available(102);
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600)',target,reviewed),
        'Review the exact linked players');
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,599,%L)',target,reviewed,other),
        'divisions or fees changed');
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600,%L)',foreign_target,reviewed,other),
        'divisions or fees changed');
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600,%L)',target,reviewed,other || '{"status":"withdrawn"}'),
        'Review the exact linked players');
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,500,%L)',full_target,reviewed,other),
        'is full');
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600)',target,jsonb_build_array(pg_temp.move_snapshot(legacy))),
        'exact, settled and verified payment');
    perform pg_temp.expect_failure($attempt$
        insert into public.payments(id,event_id,amount,status,metadata)
        values ('20000000-0000-4000-8000-000000000099',101,500,'pending','{"reviewed_division_transfers":[]}')
    $attempt$,'must originate from the roster service');
    perform pg_temp.expect_failure(format($attempt$
        update public.payments set metadata = metadata || '{"reviewed_division_transfers":[{"version":1,"original_entry_fee":999}]}'
        where id = %L
    $attempt$,original_payment),'does not match its verified payment');
    update public.payments set metadata = jsonb_set(metadata,'{division_entry_fees,Open}','300') where id = original_payment;
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600,%L)',target,reviewed,other),
        'original fee cannot be confirmed');
    update public.payments set metadata = jsonb_set(metadata,'{division_entry_fees,Open}','500') where id = original_payment;
    assert (select to_jsonb(p) = b.payment from public.payments p cross join original_paid b where p.id = original_payment);
    reset role;
    insert into public.draws(event_id,division_id,status) values (101,target,'published');
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600,%L)',target,reviewed,other),
        'published draw locks');
    reset role;
    delete from public.draws where event_id = 101;
    insert into private.event_checkout_holds values (101,target,'Advanced','move@example.invalid','move@example.invalid','active',now()+interval '10 minutes');
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600,%L)',target,reviewed,other),
        'existing checkout to finish');
    reset role;
    delete from private.event_checkout_holds where event_id = 101;
    insert into public.event_registrations(id,event_id,division,email,status) values
        ('10000000-0000-4000-8000-000000000099',101,'__archived__/same-player','move@example.invalid','withdrawn');
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(101,%L,%L,500,600,%L)',target,reviewed,other),
        'prior entry makes this payment allocation ambiguous');
    reset role;
    delete from public.event_registrations where id = '10000000-0000-4000-8000-000000000099';
    set local role authenticated;
    perform public.admin_reviewed_move_registration_division(
        101,target,jsonb_build_array(pg_temp.move_snapshot(unpaid)),500,600
    );
    response := public.admin_reviewed_move_registration_division(101,target,reviewed,500,600,other);
    assert response = jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('id',moving,'payment_status','pending')));
    assert (select division = 'Advanced' and payment_status = 'pending' and partner_email is null from public.event_registrations where id = moving);
    assert (select division = 'Open' and payment_status = 'paid' and partner_email is null from public.event_registrations where id = staying);
    perform pg_temp.expect_failure(format($attempt$
        update public.payments set metadata = jsonb_set(metadata,'{reviewed_division_transfers,0,original_entry_fee}','999')
        where id = %L
    $attempt$,original_payment),'does not match its verified payment');

    response := public.admin_reviewed_move_registration_division(101,'00000000-0000-4000-8000-000000000003',
        jsonb_build_array(pg_temp.move_snapshot(moving)),600,450);
    assert response = jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('id',moving,'payment_status','paid')));
    assert (select division = 'International' and payment_status = 'paid' from public.event_registrations where id = moving);
end
$review$;
reset role;

do $verify$
declare
    aliased public.payments;
    expected record;
    item jsonb;
begin
    select * into aliased from public.payments where reference = 'paid-pair';
    select * into expected from original_paid;
    assert to_jsonb(aliased)-'metadata' = expected.payment-'metadata';
    assert aliased.metadata-'reviewed_division_transfers' = (expected.payment->'metadata')-'reviewed_division_transfers';
    assert (select q.cart_hash = expected.cart_hash and q.cart_hash = sha256(convert_to(private.checkout_cart(aliased)::text,'UTF8'))
        from private.event_checkout_security_quotes q where q.payment_id = aliased.id);
    assert jsonb_array_length(aliased.metadata->'reviewed_division_transfers') = 1;
    item := aliased.metadata->'reviewed_division_transfers'->0;
    assert item = '{"version":1,"registration_id":"10000000-0000-4000-8000-000000000001","cover_position":1,
        "event_id":101,"division_id":"00000000-0000-4000-8000-000000000003","division":"International",
        "original_division_id":"00000000-0000-4000-8000-000000000001","original_division":"Open","original_entry_fee":500}'::jsonb;
    assert (select count(*) = 1 and count(*) filter (where original_entry_fee = 500) = 1 from private.reviewed_division_move_amounts);
    assert (select count(*) = 3 and bool_and(actor_email = 'admin@example.invalid') from public.event_activity_log where action = 'admin.moved_entries');
    assert exists(select from public.event_activity_log where details->>'staying_registration_id' = '10000000-0000-4000-8000-000000000002');
    assert (select metadata->'verified_entry_transfers' = '[{"legacy":"preserve"}]' from public.payments where reference = 'old-unquoted');
end
$verify$;
