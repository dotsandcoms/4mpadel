reset role;
select set_config('request.jwt.claims','{}',false) as claims \gset
do $$ begin
  assert to_regclass('private.event_checkout_holds') is null, 'The baseline already includes checkout holds';
  assert to_regclass('private.event_checkout_security_quotes') is null, 'The baseline already includes checkout verification';
  assert to_regclass('private.native_checkout_references') is null, 'The baseline already includes named checkout mapping';
end $$;

-- Build the installed records and pricing schema without applying the
-- verification migration loaded by mobile/tests/payment-security.sql.
create extension if not exists "uuid-ossp";
\ir ../../../mobile/tests/fixtures/private-record-columns.sql
\ir ../../../mobile/tests/fixtures/payment-security-pricing.sql
create policy fixture_registration_access on public.event_registrations for all to authenticated using(true) with check(true);
create policy fixture_payment_access on public.payments for all to authenticated using(true) with check(true);
grant select,insert,update,delete on public.event_registrations,public.payments to authenticated,service_role;
insert into public.commerce_config values('default',5,0,120,true);
insert into public.players(id,name,email,approved) values
 (1,'Player One','actor1@example.test',true),(2,'Player Two','actor2@example.test',true),(3,'Player Three','actor3@example.test',true);

-- Same capacity and licence schema as the stock paid registration fixture.
alter table public.calendar add primary key(id);
alter table public.tournament_divisions add primary key(id);
create table public.draws(
 id uuid primary key default gen_random_uuid(),event_id bigint not null references public.calendar,
 division_id uuid not null references public.tournament_divisions
);
create function private.verified_email_change_context() returns boolean language sql stable as $$select false$$;
create function public.can_manage_licenses() returns boolean language sql stable security definer set search_path='' as $$
 select private.admin_module('licenses')
$$;
create function public.has_full_license(p_player bigint,p_year integer) returns boolean language sql stable
security definer set search_path='' as $$
 select exists(select from public.annual_licenses where player_id=p_player and season_year=p_year and revoked_at is null)
$$;
create table public.temporary_licenses(
 id uuid primary key default gen_random_uuid(),player_id bigint,event_id bigint,revoked_at timestamptz,
 event_name text,event_date date,source text,payment_id uuid,unique(player_id,event_id)
);
create table public.native_license_checkouts(
 reference text,player_id bigint,amount numeric,license_type text,license_year integer,
 event_id bigint,created_at timestamptz default now()
);
create table public.license_audit_log(player_id bigint,license_id uuid,license_type text,action text,reason text,details jsonb);
create table private.event_license_quotes(payment_id uuid,amount numeric,license_covers jsonb);
create function private.event_license_quote_matches(p_id uuid,p_amount numeric,p_meta jsonb)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from private.event_license_quotes where payment_id=p_id and amount=p_amount
  and license_covers=(select coalesce(jsonb_agg(value),'[]') from jsonb_array_elements(coalesce(p_meta->'covers','[]')) where value->>'type'='license'))
$$;
\ir ../../../supabase/migrations/20261019050830_division_team_capacity.sql
\ir ../../../supabase/migrations/20261019050836_registration_deadline_payment_access.sql
alter table public.calendar drop column allow_payments_after_close;
\ir ../../../supabase/migrations/20261019054258_event_late_payment_setting.sql

create table private.staging_fixed_pair_forward_events(event_id bigint primary key, organisation_id uuid not null);
revoke all on table private.staging_fixed_pair_forward_events from public,anon,authenticated,service_role;
alter table auth.users add column email_confirmed_at timestamptz;
create extension pgcrypto;
create table public.event_access_settings(event_id bigint primary key references public.calendar,code_hash text,updated_by uuid);
create table public.event_access_grants(id uuid primary key,event_id bigint,user_id uuid,expires_at timestamptz);
alter table public.event_access_grants enable row level security;
revoke all on table public.event_access_grants from public,anon,authenticated,service_role;
create function public.event_access_grant_valid(p_event_id bigint,p_grant_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from public.event_access_grants where id=p_grant_id and event_id=p_event_id
  and user_id=auth.uid() and expires_at>now())
$$;
revoke all on function public.event_access_grant_valid(bigint,uuid) from public,anon,authenticated,service_role;
grant execute on function public.event_access_grant_valid(bigint,uuid) to authenticated;

-- Reproduce the already installed Stage code-access distinction for worker
-- writes. The worker cannot use a grant issued to a different identity.
create function private.fixture_enforce_event_registration_access() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status='withdrawn' or not exists(select from public.calendar where id=new.event_id and registration_access='code') then
   return new;
 end if;
 if current_setting('request.jwt.claim.role',true)='service_role' then
   if exists(select from public.event_access_grants g join auth.users u on u.id=g.user_id
     where g.id=new.access_grant_id and g.event_id=new.event_id and g.expires_at>now() and u.email=new.registered_by) then
     return new;
   end if;
 elsif public.event_access_grant_valid(new.event_id,new.access_grant_id) then
   return new;
 end if;
 raise exception 'Use a current access code grant for this registration.' using errcode='42501';
end
$$;
revoke all on function private.fixture_enforce_event_registration_access() from public,anon,authenticated,service_role;
create trigger trg_enforce_event_registration_access before insert or update on public.event_registrations
for each row execute function private.fixture_enforce_event_registration_access();

create temp table paid_fixture(
 slug text primary key,
 event_id bigint generated always as (800000000 + ((hashtextextended(slug,0) & 9223372036854775807) % 300000000)) stored,
 division_id uuid not null,
 organiser uuid not null,
 organiser_actor uuid not null,
 organiser_email text not null,
 access_grant uuid not null,
 other_grant uuid not null,
 payer_actor uuid not null,
 teammate_actor uuid not null,
 payer_email text not null,
 teammate_email text not null,
 payer_player bigint generated always as (1200000000 + ((hashtextextended(slug,1) & 9223372036854775807) % 150000000) + 1) stored
);
insert into paid_fixture(slug,division_id,organiser,organiser_actor,organiser_email,access_grant,other_grant,
 payer_actor,teammate_actor,payer_email,teammate_email) values(
 'paid-rehearsal-fixture-2031-05-08','60000000-0000-0000-0000-000000000251','20000000-0000-0000-0000-000000000251',
 '00000000-0000-0000-0000-000000000259','rehearsal-fixture-2031-05-08-organiser@example.test',
 '70000000-0000-0000-0000-000000000251','70000000-0000-0000-0000-000000000252',
 '00000000-0000-0000-0000-000000000251','00000000-0000-0000-0000-000000000252',
 'rehearsal-fixture-2031-05-08-001@example.test','rehearsal-fixture-2031-05-08-002@example.test'
);
grant select on paid_fixture to authenticated,service_role;
insert into auth.users(id,email,email_confirmed_at)
select payer_actor,payer_email,now() from paid_fixture union all
select teammate_actor,teammate_email,now() from paid_fixture union all
select organiser_actor,organiser_email,now() from paid_fixture;
insert into auth.sessions(id,user_id)
select payer_actor,payer_actor from paid_fixture union all
select teammate_actor,teammate_actor from paid_fixture union all
select organiser_actor,organiser_actor from paid_fixture;
insert into public.organisations(id,slug,name,contact_email,status)
select organiser,slug||'-host','Fictional paid rehearsal organiser',organiser_email,'approved' from paid_fixture;
insert into public.organisation_members(organisation_id,user_email,role)
select organiser,organiser_email,'owner' from paid_fixture;
insert into public.players(id,name,email,approved,contact_number,gender,points,account_type,license_type,paid_registration)
select payer_player+player_no-1,'Fictional paid rehearsal player '||lpad(player_no::text,3,'0'),
 'rehearsal-'||substr(slug,length('paid-rehearsal-')+1)||'-'||lpad(player_no::text,3,'0')||'@example.test',
 true,'000000000'||player_no,'male',0,'player','full',true
from paid_fixture cross join generate_series(1,8) player_no;
insert into public.calendar(id,slug,event_name,organisation_id,is_manual,is_visible,sanction_status,registration_access,
 payment_method,allow_payments,start_date,end_date,registration_opens_at,registration_closes_at,entry_fee,
 event_status,weekly_payment_policy,is_quick_event,is_weekly,is_league,licences_required,license_required_default)
select event_id,slug,'Fictional paid tournament rehearsal',organiser,true,true,'approved','code',
 'platform',true,date '2031-05-08',date '2031-05-08',now()-interval '1 day',now()+interval '2 days',100,'active','pay_now',
 false,false,false,true,true from paid_fixture
union all
select 942001,'unrelated-local-checkout','Unrelated checkout history','20000000-0000-0000-0000-000000000001',
 true,true,'approved','public','platform',true,current_date+3,current_date+3,now()-interval '1 day',now()+interval '2 days',100,
 'active','pay_now',false,false,false,false,false from paid_fixture;
insert into public.event_access_settings(event_id,code_hash,updated_by)
select event_id,crypt('disposable-checkout',gen_salt('bf')),organiser_actor from paid_fixture;
insert into private.staging_fixed_pair_forward_events
select event_id,organiser from paid_fixture;
insert into public.event_access_grants
select access_grant,event_id,payer_actor,now()+interval '15 minutes' from paid_fixture union all
select other_grant,event_id,teammate_actor,now()+interval '15 minutes' from paid_fixture;
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required,is_active,gender,format)
select division_id,event_id,'Men Open',100,4,true,true,'Men','doubles' from paid_fixture
union all select '60000000-0000-0000-0000-000000942001'::uuid,942001,'Open',100,10,false,true,'Men','doubles';

-- Seed a future legacy unpaid cart which the original Hold migration would
-- withdraw, and paid and EFT history in the same unrelated division.
select set_config('request.jwt.claims','{"role":"service_role"}',false) as claims \gset
select set_config('request.jwt.claim.role','service_role',false) as claim_role \gset
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
values(942001,'60000000-0000-0000-0000-000000942001','Open','actor1@example.test','Legacy pending','actor1@example.test','pending','platform'),
 (942001,'60000000-0000-0000-0000-000000942001','Open','actor2@example.test','Legacy paid','actor2@example.test','paid','paystack'),
 (942001,'60000000-0000-0000-0000-000000942001','Open','actor3@example.test','Legacy EFT','actor3@example.test','pending','eft');
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata,created_at)
select 1,942001,105,'processing','event_entry_fee','fixture-before-abandoned',
 jsonb_build_object('source','manual_event','registrant_email',email,'registration_rows',jsonb_build_array(to_jsonb(r)),
 'covers',jsonb_build_array(jsonb_build_object('type','entry','email',email,'division',division))),now()-interval '40 minutes'
from public.event_registrations r where event_id=942001 and email='actor1@example.test';
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
values(2,942001,105,'success','event_entry_fee','fixture-before-paid',
 '{"source":"manual_event","registrant_email":"actor2@example.test","covers":[{"type":"entry","email":"actor2@example.test","division":"Open"}]}');
select set_config('request.jwt.claims','{}',false) as claims \gset
select set_config('request.jwt.claim.role','',false) as claim_role \gset

create temp table paid_existing_registrations as select id,to_jsonb(r)::text as row,xmin::text as version from public.event_registrations r;
create temp table paid_existing_payments as select id,to_jsonb(p)::text as row,xmin::text as version from public.payments p;
\echo Prepared existing checkout data before staging adapter installation.
