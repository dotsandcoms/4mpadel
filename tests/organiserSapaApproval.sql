-- Run with psql in an empty local test database. No application data is used.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create table public.calendar (
    id integer primary key, organisation_id integer, sapa_status text not null,
    sanction_status text default 'approved' check (sanction_status in ('approved', 'pending', 'rejected')),
    is_visible boolean default true, rejection_notes text, federation_sanction_status text,
    pending_changes jsonb, pending_changes_status text, pending_changes_notes text,
    pending_changes_submitted_at timestamptz
);
create function public.is_super_admin() returns boolean language sql as
    $$ select current_setting('test.reviewer') = '4m' $$;
create function public.is_4m_admin() returns boolean language sql as
    $$ select current_setting('test.reviewer') in ('4m','custom') $$;
create function public.enforce_event_sanctioning() returns trigger language plpgsql as
    $$ begin return new; end; $$;
create trigger trg_enforce_event_sanctioning before insert or update on public.calendar
    for each row execute function public.enforce_event_sanctioning();
insert into public.calendar (id,organisation_id,sapa_status) values (100,1,'Gold');
\ir ../supabase/migrations/20261215122129_organiser_sapa_approval.sql
grant select,insert,update on public.calendar to authenticated;
set local role authenticated;
set local test.reviewer = 'organiser';
insert into public.calendar(id,organisation_id,sapa_status) values
    (1,1,'None'), (2,1,'Bronze'), (3,1,'Silver'), (4,1,'Gold'), (5,1,'Super Gold'),
    (6,1,'Major'), (7,1,'Future tier'), (8,null,'Gold');
insert into public.calendar(id,organisation_id,sapa_status,sanction_status,is_visible)
    values (9,1,'Gold','draft',false), (10,1,'Silver','approved',false);
set local test.reviewer = 'custom';
insert into public.calendar(id,organisation_id,sapa_status, sanction_status) values (11,1,'Gold','approved');
do $$
begin
    assert (select count(*) = 5 from public.calendar where sanction_status='pending' and not is_visible);
    assert (select bool_and(sanction_status='approved' and is_visible) from public.calendar where id in (1,2,3,8,100));
    assert (select sanction_status='approved' and not is_visible from public.calendar where id=10);
    assert (select sanction_status='draft' and not is_visible from public.calendar where id=9);
    update public.calendar set sanction_status='pending' where id=9;
    update public.calendar set sapa_status='Major',is_visible=true where id=2;
    update public.calendar set sanction_status='approved',is_visible=true,federation_sanction_status='approved' where id=4;
    assert (select bool_and(sanction_status='pending' and not is_visible) from public.calendar where id in (2,4,9,11));
end;
$$;
set local test.reviewer = '4m';
update public.calendar set sanction_status='approved',is_visible=true where id=4;
update public.calendar set sanction_status='rejected',rejection_notes='Check venue' where id=5;
set local test.reviewer = 'organiser';
do $$
begin
    update public.calendar set sapa_status='Gold' where id=4;
    assert (select sanction_status='approved' and is_visible from public.calendar where id=4);
    update public.calendar set sapa_status='Super Gold' where id=4;
    assert (select sanction_status='pending' and not is_visible from public.calendar where id=4);
    update public.calendar set sanction_status='approved',is_visible=true,rejection_notes=null where id=5;
    assert (select sanction_status='rejected' and not is_visible and rejection_notes='Check venue' from public.calendar where id=5);
    update public.calendar set sanction_status='pending' where id=5;
    assert (select sanction_status='pending' and not is_visible and rejection_notes is null from public.calendar where id=5);
    update public.calendar set sapa_status='Silver',is_visible=true where id=6;
    assert (select sanction_status='approved' and is_visible from public.calendar where id=6);
end;
$$;
rollback;
