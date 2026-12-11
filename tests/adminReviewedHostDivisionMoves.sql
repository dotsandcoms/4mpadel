\set ON_ERROR_STOP on
do $fixture$
begin
    if current_database() <> 'fourm_admin_host_division_move_test' then
        raise exception 'Use the disposable fourm_admin_host_division_move_test database.';
    end if;
end
$fixture$;
\ir adminReviewedPlatformDivisionMoves.sql

create function auth.jwt() returns jsonb language sql stable as $$
    select nullif(current_setting('request.jwt.claims',true),'')::jsonb
$$;
create table auth.users (id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean default false);
create table auth.sessions (id uuid primary key,user_id uuid references auth.users,not_after timestamptz);
create function private.permission_actor_active() returns boolean language sql stable security definer set search_path = '' as $$
    select exists (
        select from auth.users u join auth.sessions s on s.user_id = u.id
        where u.id = auth.uid() and u.deleted_at is null
          and (u.banned_until is null or u.banned_until < now()) and not u.is_anonymous
          and lower(u.email) = lower(auth.email()) and s.id::text = auth.jwt()->>'session_id'
          and (s.not_after is null or s.not_after > now())
    )
$$;
create table public.organisations (id uuid primary key,status text);
create table public.organisation_members (organisation_id uuid references public.organisations,user_email text,role text);
alter table public.calendar add column organisation_id uuid references public.organisations,
    add column is_manual boolean default true, add column is_league boolean default false, add column event_name text,
    add column rankedin_id text, add column rankedin_url text;
alter table public.draws add column scoring_rules jsonb not null default '{}',add column updated_at timestamptz default now(),
    add column generated_at timestamptz,add column published_at timestamptz,add column completed_at timestamptz;
create table public.draw_matches (id uuid primary key default gen_random_uuid(),draw_id uuid references public.draws,
    scheduled_start timestamptz,scheduled_end timestamptz,entry_one_id uuid,entry_two_id uuid,status text,result_type text,winner_entry_id uuid);
create table public.draw_match_sets (match_id uuid references public.draw_matches);
create table public.tournament_finalisations (event_id bigint,division_id uuid);
create table public.tournament_schedules (event_id bigint,status text,assignments jsonb,published_assignments jsonb,fixtures jsonb);
create table public.tournament_draws (id uuid primary key default gen_random_uuid(),division_id uuid,metadata jsonb);
create table public.tournament_matches (id uuid primary key default gen_random_uuid(),division_id uuid,
    scheduled_time timestamptz,score text,winner_reg_id uuid,status text);
create function private.event_handover_has_provider_publication(p_event bigint,p_provider text)
returns boolean language sql stable as $$ select p_event = 201 and p_provider = '77' $$;

-- Keep the production legacy authority shape. The common transaction has
-- never used a privileged JWT override to satisfy this existing check.
create or replace function public.can_manage_event(p_event_id bigint) returns boolean language sql stable as $$
    select (p_event_id = 101 and auth.email() = 'admin@example.invalid') or exists (
        select from public.calendar c join public.organisation_members m on m.organisation_id = c.organisation_id
        where c.id = p_event_id and m.user_email = auth.email() and m.role in ('owner','admin')
    )
$$;

\ir ../supabase/migrations/20261209085500_guard_reviewed_division_move_checkout.sql
\ir ../supabase/migrations/20261209091251_reviewed_host_division_moves.sql

insert into auth.users (id,email) values
    ('31000000-0000-4000-8000-000000000001','host@example.invalid'),
    ('31000000-0000-4000-8000-000000000002','other-host@example.invalid'),
    ('31000000-0000-4000-8000-000000000003','outside@example.invalid'),
    ('31000000-0000-4000-8000-000000000004','viewer@example.invalid');
insert into auth.sessions (id,user_id) select
    replace(id::text,'31000000','32000000')::uuid,id from auth.users;
insert into public.organisations values ('41000000-0000-4000-8000-000000000001','approved'),
    ('41000000-0000-4000-8000-000000000002','approved'),('41000000-0000-4000-8000-000000000003','pending');
insert into public.organisation_members values
    ('41000000-0000-4000-8000-000000000001','host@example.invalid','owner'),
    ('41000000-0000-4000-8000-000000000001','other-host@example.invalid','admin'),
    ('41000000-0000-4000-8000-000000000001','viewer@example.invalid','member'),
    ('41000000-0000-4000-8000-000000000002','outside@example.invalid','owner'),
    ('41000000-0000-4000-8000-000000000003','host@example.invalid','owner');
insert into public.calendar (id,event_status,organisation_id,event_name) values
    (201,'active','41000000-0000-4000-8000-000000000001','Synthetic Host Open'),
    (202,'active','41000000-0000-4000-8000-000000000002','Synthetic Outside Open'),
    (203,'active','41000000-0000-4000-8000-000000000003','Synthetic Unapproved Open'),
    (204,'cancelled','41000000-0000-4000-8000-000000000001','Synthetic Cancelled Open'),
    (205,'active','41000000-0000-4000-8000-000000000001','Synthetic Quick Open');
update public.calendar set is_weekly = true where id = 201;
update public.calendar set is_quick_event = true where id = 205;
insert into public.tournament_divisions(id,event_id,name,entry_fee) values
    ('51000000-0000-4000-8000-000000000001',201,'Open',500),
    ('51000000-0000-4000-8000-000000000002',201,'Advanced',600),
    ('51000000-0000-4000-8000-000000000003',202,'Outside',600);
insert into public.event_registrations
    (id,event_id,division_id,division,email,full_name,partner_email,partner_name,payment_status)
values
    ('61000000-0000-4000-8000-000000000001',201,'51000000-0000-4000-8000-000000000001','Open',
        'player-one@example.invalid','First Player','player-two@example.invalid','Second Player','paid'),
    ('61000000-0000-4000-8000-000000000002',201,'51000000-0000-4000-8000-000000000001','Open',
        'player-two@example.invalid','Second Player','player-one@example.invalid','First Player','paid');
insert into public.payments(id,event_id,amount,reference,metadata)
values ('71000000-0000-4000-8000-000000000001',201,1100,'paid-host-pair','{
    "source":"manual_event","registrant_email":"player-one@example.invalid","registrations_persisted":true,
    "covers":[{"type":"entry","email":"player-one@example.invalid","division":"Open"},
              {"type":"license","email":"player-two@example.invalid","license":"temporary"},
              {"type":"entry","email":"player-two@example.invalid","division":"Open"}],
    "division_entry_fees":{"Open":500}
}');
insert into private.event_checkout_security_quotes
  select p.id,sha256(convert_to(private.checkout_cart(p)::text,'UTF8')),1100,p.amount,p.currency,p.is_test,50
  from public.payments p where p.reference = 'paid-host-pair';
insert into public.draws(id,event_id,division_id,status,generated_at)
 values ('81000000-0000-4000-8000-000000000001',201,'51000000-0000-4000-8000-000000000001','draft',now()-interval '1 hour');

create temporary table host_review_fixture (token text,confirmed jsonb);
grant select,insert on host_review_fixture to authenticated;
create function pg_temp.host_actor(p_tail text,p_email text) returns void language sql as $$
    select set_config('request.jwt.claims',jsonb_build_object('sub','31000000-0000-4000-8000-00000000000'||p_tail,
        'email',p_email,'session_id','32000000-0000-4000-8000-00000000000'||p_tail)::text,true)
$$;

do $rights$
begin
    assert not has_function_privilege('authenticated','private.reviewed_registration_division_move(bigint,uuid,jsonb,numeric,numeric,jsonb,boolean,text)','execute');
    assert not has_table_privilege('authenticated','private.host_division_move_review_key','select');
    assert not has_table_privilege('service_role','private.host_division_move_emails','select');
    assert not has_function_privilege('anon','public.host_division_moves_available(bigint,uuid)','execute');
    assert not has_function_privilege('authenticated','public.get_host_division_move_notices(bigint,uuid,text,uuid)','execute');
    assert not has_function_privilege('authenticated','public.record_host_division_move_email(uuid,text)','execute');
    assert has_function_privilege('service_role','public.get_host_division_move_notices(bigint,uuid,text,uuid)','execute');
end
$rights$;

set role authenticated;
do $moves$
declare
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    target constant uuid := '51000000-0000-4000-8000-000000000002';
    outside_target constant uuid := '51000000-0000-4000-8000-000000000003';
    ids constant uuid[] := array['61000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000002']::uuid[];
    review jsonb;
    confirmed jsonb;
    token text;
begin
    perform pg_temp.host_actor('1','host@example.invalid');
    assert public.host_division_moves_available(201,org);
    assert public.host_division_moves_available(205,org);
    assert not public.host_division_moves_available(202,org);
    assert not public.host_division_moves_available(203,'41000000-0000-4000-8000-000000000003');
    assert not public.host_division_moves_available(204,org);
    perform pg_temp.expect_failure(format('select public.review_host_division_move(201,%L,%L,%L)',org,array[ids[1]],target),
        'Review the exact linked players');
    perform pg_temp.expect_failure(format('select public.review_host_division_move(201,%L,%L,%L)',org,ids,outside_target),
        'current divisions');
    perform pg_temp.expect_failure(format('select public.admin_reviewed_move_registration_division(201,%L,%L,500,600)',target,
        jsonb_build_array(pg_temp.move_snapshot(ids[1]),pg_temp.move_snapshot(ids[2]))),'platform super-admin');

    review := public.review_host_division_move(201,org,ids,target);
    token := review->>'reviewToken';
    assert token ~ '^[a-f0-9]{64}$';
    assert review->>'eventId' = '201' and review->>'organisationId' = org::text and not (review ? 'moved');
    assert review#>>'{entries,0,paymentStatus}' = 'paid' and review#>>'{entries,1,nextPaymentStatus}' = 'pending';
    assert review#>>'{source,feeCents}' = '50000' and review#>>'{target,feeCents}' = '60000';
    assert not (review::text like '%example.invalid%' or review::text like '%paymentDigest%');

    reset role;
    assert not exists(select from private.host_division_move_confirmations where event_id = 201);
    assert not exists(select from private.host_division_move_emails where event_id = 201);
    assert not exists(select from private.verified_payment_entry_transfers where event_id = 201);
    assert not exists(select from public.event_activity_log where event_id = 201);
    assert (select count(*) = 2 from public.event_registrations where event_id = 201 and division = 'Open');
    update public.tournament_divisions set entry_fee = 610 where id = target;
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.confirm_host_division_move(201,%L,%L,%L,%L)',org,ids,target,token),
        'fees or draw changed');
    reset role;
    update public.tournament_divisions set entry_fee = 600 where id = target;
    insert into public.tournament_matches(division_id,scheduled_time,status)
      values (target,clock_timestamp(),'scheduled');
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.review_host_division_move(201,%L,%L,%L)',org,ids,target),
        'scheduled or scored legacy matches');
    reset role;
    delete from public.tournament_matches where division_id = target;
    update public.calendar set rankedin_id = '77' where id = 201;
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.review_host_division_move(201,%L,%L,%L)',org,ids,target),
        'linked tournament publication');
    reset role;
    update public.calendar set rankedin_id = null where id = 201;
    insert into public.payments(id,event_id,amount,status,reference,metadata)
      values ('71000000-0000-4000-8000-000000000099',201,600,'pending','unconverted-target-checkout',
        '{"source":"manual_event","covers":[{"type":"entry","email":"player-one@example.invalid","division":"Advanced",
          "division_id":"51000000-0000-4000-8000-000000000003"}]}');
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.review_host_division_move(201,%L,%L,%L)',org,ids,target),
        'exact, settled and verified payment');
    reset role;
    update public.payments set status = 'success' where reference = 'unconverted-target-checkout';
    set local role authenticated;
    perform pg_temp.expect_failure(format('select public.review_host_division_move(201,%L,%L,%L)',org,ids,target),
        'exact, settled and verified payment');
    reset role;
    delete from public.payments where reference = 'unconverted-target-checkout';
    set local role authenticated;

    perform pg_temp.host_actor('4','viewer@example.invalid');
    assert not public.host_division_moves_available(201,org);
    perform pg_temp.host_actor('3','outside@example.invalid');
    assert not public.host_division_moves_available(201,org);
    perform pg_temp.expect_failure(format('select public.confirm_host_division_move(201,%L,%L,%L,%L)',org,ids,target,token),
        'approved host is required');
    perform pg_temp.host_actor('2','other-host@example.invalid');
    perform pg_temp.expect_failure(format('select public.confirm_host_division_move(201,%L,%L,%L,%L)',org,ids,target,token),
        'fees or draw changed');
    perform pg_temp.host_actor('1','host@example.invalid');
    perform pg_temp.expect_failure(format('select public.confirm_host_division_move(201,%L,%L,%L,%L)',org,ids,target,'00000001'||substr(token,9)),
        'review expired');

    reset role;
    insert into public.admin_sidebar_permissions values ('host@example.invalid','super_admin');
    set local role authenticated;
    review := public.review_host_division_move(201,org,ids,target);
    token := review->>'reviewToken';
    confirmed := public.confirm_host_division_move(201,org,ids,target,token);
    assert confirmed = review || '{"moved":true}'::jsonb;
    assert public.confirm_host_division_move(201,org,ids,target,token) = confirmed;
    assert (select count(*) = 2 from public.event_registrations where event_id = 201 and division = 'Advanced'
        and payment_status = 'pending' and partner_email is not null);
    insert into host_review_fixture values (token,confirmed);
end
$moves$;
reset role;

grant select on host_review_fixture to service_role;
set role service_role;
do $notices$
declare
    token text := (select f.token from host_review_fixture f);
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    actor constant uuid := '31000000-0000-4000-8000-000000000001';
    receipt jsonb;
    notice uuid;
begin
    assert public.get_host_division_move_notices(201,org,token,'31000000-0000-4000-8000-000000000002') is null;
    receipt := public.get_host_division_move_notices(201,org,token,actor);
    assert receipt->>'accepted' = '0' and receipt->>'pending' = '2' and jsonb_array_length(receipt->'notices') = 2;
    assert receipt#>>'{notices,0,feeChange}' = 'higher' and receipt#>>'{notices,0,paymentPending}' = 'true';
    notice := (receipt#>>'{notices,0,id}')::uuid;
    assert not public.record_host_division_move_email(notice,'INVALID-provider');
    assert public.record_host_division_move_email(notice,'fixture-provider');
    assert public.record_host_division_move_email(notice,'fixture-provider');
    assert not public.record_host_division_move_email(notice,'other-provider');
    receipt := public.get_host_division_move_notices(201,org,token,actor);
    assert receipt->>'accepted' = '1' and receipt->>'pending' = '1' and jsonb_array_length(receipt->'notices') = 1;
end
$notices$;
reset role;

do $post$
declare
    token text := (select f.token from host_review_fixture f);
    receipt jsonb;
begin
    assert (select count(*) = 1 from private.host_division_move_confirmations where event_id = 201);
    assert (select count(*) = 2 from private.host_division_move_emails where event_id = 201);
    assert (select count(*) = 1 and bool_and(actor_role = 'ORGANISER' and actor_email = 'host@example.invalid')
        from public.event_activity_log where event_id = 201 and action = 'admin.moved_entries');
    assert (select jsonb_array_length(metadata->'reviewed_division_transfers') = 2
        and metadata#>>'{reviewed_division_transfers,1,cover_position}' = '2'
        and (metadata#>>'{reviewed_division_transfers,1,original_entry_fee}')::numeric = 500
        and metadata#>>'{covers,2,division}' = 'Open' and amount = 1100
      from public.payments where event_id = 201);
    assert (select scoring_rules->>'host_division_move_roster_stale' = 'true' from public.draws where event_id = 201);
    perform pg_temp.expect_failure($sql$update public.draws set status = 'published' where event_id = 201$sql$,
        'Regenerate the draw');
    update public.draws set scoring_rules = '{}',generated_at = clock_timestamp() where event_id = 201;
    assert (select not (scoring_rules ? 'host_division_move_roster_stale') from public.draws where event_id = 201);
    update private.host_division_move_emails set created_at = now()-interval '24 hours' where accepted_at is null and event_id = 201;
    receipt := public.get_host_division_move_notices(201,'41000000-0000-4000-8000-000000000001',token,'31000000-0000-4000-8000-000000000001');
    assert receipt->>'pending' = '1' and receipt->'notices' = '[]'::jsonb;
end
$post$;

begin;
alter function private.event_handover_has_provider_publication(bigint,text)
    rename to fixture_missing_provider_publication;
set local role authenticated;
do $catalog$
begin
    perform pg_temp.host_actor('1','host@example.invalid');
    assert not public.host_division_moves_available(201,'41000000-0000-4000-8000-000000000001');
end
$catalog$;
rollback;
