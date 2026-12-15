-- Local live-admin-order.sql fixture only.
savepoint inbox_fixture;
alter table public.calendar add column if not exists pending_changes_status text, add column if not exists federation_id uuid,
  add column if not exists pending_changes_submitted_at timestamptz, add column if not exists federation_sanction_status text,
  add column if not exists created_at timestamptz default now();
alter table public.players add column if not exists created_at timestamptz default now();
alter table public.organisations add column if not exists name text, add column if not exists created_at timestamptz default now();
create table if not exists public.events(id bigint,title text,created_at timestamptz);
create table if not exists public.clubs(id uuid,name text,status text,created_at timestamptz);
create table public.club_claim_requests(id uuid,full_name text,status text,created_at timestamptz);
create table public.coach_applications(id uuid,full_name text,status text,created_at timestamptz);
create table public.help_requests(id uuid,status text,created_at timestamptz,updated_at timestamptz);
create schema if not exists banking_private;
create table banking_private.payout_requests(id uuid,status text,created_at timestamptz);
\ir ../../supabase/migrations/20261215084000_admin_live_inbox.sql
insert into banking_private.payout_requests values(gen_random_uuid(),'pending',now());
insert into public.club_claim_requests values(gen_random_uuid(),'Player','pending',now());
insert into public.help_requests values(gen_random_uuid(),'open',now(),now());
insert into public.calendar(id,event_name,organisation_id,sanction_status,created_at,is_manual,start_date)
values (947711,'Fictional approval',test_fixture.draw_object(101),'pending',now(),true,current_date);
set local role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state('select public.admin_live_inbox()','42501');
select test_fixture.claims(6,6) as claims \gset
do $$ declare
  snapshot jsonb:=public.admin_live_inbox();
  ids text[];
begin
  assert snapshot->'counts' @> '{"payouts":1,"calendar":1,"clubs":1,"help":1}';
  select array_agg(i->>'id') into ids from jsonb_array_elements(snapshot->'items') i;
  assert cardinality(ids)>=4;
  snapshot:=public.admin_live_inbox(ids);
  assert not exists(select from jsonb_array_elements(snapshot->'items') i where i->>'read'<>'true');
  assert snapshot->'counts' @> '{"payouts":1,"calendar":1,"clubs":1,"help":1}';
end $$;
reset role;
update public.calendar set sanction_status='approved' where id=947711;
do $$ begin
  assert not (public.admin_live_inbox()->'counts' ? 'calendar');
end $$;
rollback to savepoint inbox_fixture;
\echo Admin unread state and outstanding review counts passed.
