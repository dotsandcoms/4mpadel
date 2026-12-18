-- Transactional fixture for an empty local database.
\set ON_ERROR_STOP on
begin;
do $$ begin
    if current_database() <> 'fourm_data_api_grant_test' or exists(select from pg_tables where schemaname='public') then
        raise exception 'Use the empty disposable fourm_data_api_grant_test database.';
    end if;
    if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
    if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql as $$ select 'eeeeeeee-0000-0000-0000-000000000000'::uuid $$;
create function auth.email() returns text language sql as $$select current_setting('test.actor')$$;
create function public.is_super_admin(text default auth.email()) returns boolean language sql as $$ select $1='sapa' $$;
create function public.is_4m_admin() returns boolean language sql as $$select public.is_super_admin()$$;
create function public.is_organisation_admin(uuid) returns boolean language sql as $$select auth.email()='host' and $1='aaaaaaaa-0000-0000-0000-000000000000'::uuid$$;
create function private.permission_actor_active() returns boolean language sql as $$select true$$;
create table public.calendar (
    id bigint primary key, organisation_id uuid default 'aaaaaaaa-0000-0000-0000-000000000000',
    event_name text, venue text, entry_fee numeric,
    sapa_status text, sanction_status text default 'approved', is_visible boolean default true,
    is_manual boolean default true, is_weekly boolean, is_league boolean, rules_regs text default 'Rules',
    start_date date, end_date date, event_status text, cancelled_at timestamptz,
    license_required_default boolean, registration_closes_at timestamptz default now()-interval '1 day',
    rejection_notes text, federation_sanction_status text, pending_changes jsonb,
    pending_changes_status text, pending_changes_notes text, pending_changes_submitted_at timestamptz
);
create table public.organisations(id uuid primary key, status text);
create table public.organisation_members(organisation_id uuid, user_email text, role text);
insert into public.organisations values ('aaaaaaaa-0000-0000-0000-000000000000','approved');
insert into public.organisation_members select id,'host','owner' from public.organisations;
create function private.event_settlement_state(public.calendar) returns jsonb
language sql stable as $$select jsonb_build_object('hold',null,'signed_at',now())$$;
create table public.draws(event_id bigint,status text);
create table public.tournament_divisions(event_id bigint,license_required boolean);
create table public.event_registrations(event_id bigint,status text);
insert into public.calendar(id,sapa_status) values(9,'Gold');
\ir ../supabase/migrations/20261218052550_sapa_event_lifecycle.sql
create trigger trg_enforce_event_sanctioning before insert or update on public.calendar
    for each row execute function public.enforce_event_sanctioning();
grant usage on schema auth,private to authenticated;
grant all on all tables in schema public to authenticated;
set local role authenticated;
set local test.actor='host';
do $$
begin
    insert into public.calendar(id,sapa_status) values(1,'Silver'),(2,'Bronze'),(3,'None');
    insert into public.calendar(id,sapa_status,sanction_status) values(4,'Silver','draft');
    assert (select bool_and(not is_visible and sanction_status='pending') from public.calendar where id in (1,2));
    assert (select sanction_status='draft' and not is_visible from public.calendar where id=4);
    assert (select is_visible from public.calendar where id=3);
    update public.calendar set is_visible=true,sanction_status='approved' where id=1;
    assert (select not is_visible from public.calendar where id=1);
    begin
        insert into public.calendar(id,sapa_status) values(5,'Major');
        raise exception 'host authored major';
    exception when raise_exception then assert sqlerrm like 'SAPA creates%'; end;
    update public.calendar set is_visible=true where id=9;
    assert (select is_visible and sapa_review_key is null from public.calendar where id=9);
end $$;
set local test.actor='sapa';
update public.calendar set sanction_status='approved',is_visible=true where id=1;
update public.calendar set sanction_status='rejected',rejection_notes='Changes requested: Check venue' where id=2;
set local test.actor='host';
do $$
declare k uuid;
begin
    select sapa_review_key into k from public.calendar where id=2;
    update public.calendar set sanction_status='pending',venue='New courts' where id=2;
    assert (select sapa_review_key<>k and not is_visible and sanction_status='pending' and rejection_notes is null
        from public.calendar where id=2);
    begin
        update public.calendar set sapa_status='Gold' where id=2;
        raise exception 'host changed tier';
    exception when raise_exception then assert sqlerrm like 'Only SAPA%'; end;
end $$;
set local test.actor='sapa';
insert into public.calendar(id,sapa_status) values(5,'Gold'),(6,'Super Gold'),(7,'Major');
insert into public.tournament_divisions values(5,false),(1,true);
update public.tournament_divisions set license_required=false where event_id=5;
do $$
begin
    assert (select bool_and(not is_visible and sapa_rules_status='pending') from public.calendar where id in (5,6,7));
    assert (select bool_and(license_required=(event_id=5)) from public.tournament_divisions);
    begin
        perform public.decide_sapa_event(5,(select sapa_review_key from public.calendar where id=5),'accept');
        raise exception 'self acceptance';
    exception when insufficient_privilege then null; end;
end $$;
set local test.actor='host';
do $$
declare k uuid;
begin
    update public.calendar set is_visible=true,sapa_rules_status='accepted',sanction_status='approved',sapa_entries_reviewed_at=now() where id=5;
    select sapa_review_key into k from public.calendar where id=5;
    assert (select not is_visible and sapa_entries_reviewed_at is null from public.calendar where id=5);
    perform public.decide_sapa_event(5,k,'accept');
    assert (select is_visible and sanction_status='approved' and sapa_rules_status='accepted' from public.calendar where id=5);
    begin
        perform public.decide_sapa_event(5,k,'decline','late');
        raise exception 'stale action';
    exception when raise_exception then assert sqlerrm like 'The event changed%'; end;
    perform public.decide_sapa_event(6,(select sapa_review_key from public.calendar where id=6),'decline','Venue busy');
    assert (select not is_visible and rejection_notes='Venue busy' from public.calendar where id=6);
    insert into public.draws values(5,'draft');
    begin
        update public.draws set status='published';
        raise exception 'early release';
    exception when raise_exception then assert sqlerrm like 'Confirm entries%'; end;
    begin
        perform public.decide_sapa_event(5,(select sapa_review_key from public.calendar where id=5),'proceed');
        raise exception 'empty tournament accepted';
    exception when raise_exception then assert sqlerrm like 'Review registered%'; end;
    insert into public.event_registrations values(5,'registered');
    perform public.decide_sapa_event(5,(select sapa_review_key from public.calendar where id=5),'proceed');
    update public.draws set status='published';
    update public.calendar set event_status='cancelled' where id=1;
    assert (select event_status='cancelled' and not is_visible from public.calendar where id=1);
end $$;
reset role;
do $$ begin
    assert (select private.event_settlement_state(c)->>'hold' is null from public.calendar c where id=5);
    assert (select private.event_settlement_state(c)->>'hold'='event' from public.calendar c where id=6);
    assert (select private.event_settlement_state(c)->>'hold'='event' from public.calendar c where id=1);
end $$;
set local role authenticated;
set local test.actor='sapa';
update public.calendar set rules_regs='New rules' where id=5;
do $$ begin
    assert (select not is_visible and sapa_rules_status='pending' and sapa_entries_reviewed_at is null from public.calendar where id=5);
end $$;
\ir sapaDivisionApproval.sql
\ir sapaHostAgreement.sql
rollback;
