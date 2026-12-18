\set ON_ERROR_STOP on
\ir payment-security.sql
reset role;
select set_config('request.jwt.claims','{}',false);
alter table public.calendar add primary key(id);
alter table public.tournament_divisions add primary key(id);
create function private.verified_email_change_context() returns boolean language sql stable as $$select false$$;
create function public.event_access_grant_valid(bigint,uuid) returns boolean language sql stable as $$select false$$;
create function public.has_full_license(p_player bigint,p_year integer) returns boolean language sql stable security definer set search_path='' as $$select exists(select 1 from public.annual_licenses where player_id=p_player and season_year=p_year and revoked_at is null)$$;
create table public.temporary_licenses(id uuid primary key default gen_random_uuid(),player_id bigint,event_id bigint,revoked_at timestamptz,event_name text,event_date date,source text,payment_id uuid,unique(player_id,event_id));
create table public.native_license_checkouts(reference text,player_id bigint,amount numeric,license_type text,license_year integer,event_id bigint,created_at timestamptz default now());
create table public.license_audit_log(player_id bigint,license_id uuid,license_type text,action text,reason text,details jsonb);
create table private.event_license_quotes(payment_id uuid,amount numeric,license_covers jsonb);
create function private.event_license_quote_matches(p_id uuid,p_amount numeric,p_meta jsonb) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.event_license_quotes where payment_id=p_id and amount=p_amount and license_covers=(select coalesce(jsonb_agg(value),'[]') from jsonb_array_elements(coalesce(p_meta->'covers','[]')) where value->>'type'='license'))
$$;
\ir ../../supabase/migrations/20261019050830_division_team_capacity.sql
\ir ../../supabase/migrations/20261019050836_registration_deadline_payment_access.sql
alter table public.calendar drop column allow_payments_after_close;
\ir ../../supabase/migrations/20261019054258_event_late_payment_setting.sql
-- Existing abandoned online entry is withdrawn without changing paid/EFT rows.
insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee)
 values(203,'Legacy checkout',true,true,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000203',203,'Legacy',100,5,false);
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
 values(203,'60000000-0000-0000-0000-000000000203','Legacy','actor1@example.test','One','actor1@example.test','pending','platform'),
 (203,'60000000-0000-0000-0000-000000000203','Legacy','actor2@example.test','Two','actor2@example.test','paid','paystack'),
 (203,'60000000-0000-0000-0000-000000000203','Legacy','actor3@example.test','Three','actor3@example.test','pending','eft');
set role authenticated;
select pg_temp.identity(1);
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata,created_at)
 select 1,203,105,'processing','event_entry_fee','legacy-abandoned',jsonb_build_object('source','manual_event','registrant_email','actor1@example.test',
 'covers','[{"type":"entry","email":"actor1@example.test","division":"Legacy"}]'::jsonb,'registration_rows',jsonb_build_array(to_jsonb(r))),now()-interval '40 minutes'
 from public.event_registrations r where event_id=203 and email='actor1@example.test';
reset role;
select set_config('request.jwt.claims','{}',false);
-- The authenticated insert correctly stamps its own time. Age it as the fixture worker.
update public.payments set created_at=now()-interval '40 minutes' where reference='legacy-abandoned';
\ir ../../supabase/migrations/20261117101743_paid_registration_checkout_holds.sql
select pg_temp.expect((select status='withdrawn' from public.event_registrations where event_id=203 and email='actor1@example.test'),'migration removes legacy unpaid online entry from roster');
select pg_temp.expect((select state='expired' from private.event_checkout_holds where event_id=203 and email='actor1@example.test'),'legacy abandoned checkout does not renew its hold');
select pg_temp.expect((select status='registered' and payment_status='paid' from public.event_registrations where event_id=203 and email='actor2@example.test'),'migration preserves paid registration');
select pg_temp.expect((select status='registered' and payment_status='pending' and payment_method='eft' from public.event_registrations where event_id=203 and email='actor3@example.test'),'migration preserves organiser-managed EFT entry');
create trigger finalize_license_payment after insert or update on public.payments for each row execute function private.finalize_license_payment();
update public.commerce_config set event_fee_percent=0,license_fee_percent=0,temp_license_price=120;
insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee)
 values(201,'Paid registration test',true,true,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000201',201,'Open',100,1,false);
create function pg_temp.cart(p_email text,p_partner text default null) returns jsonb language sql as $$
 select jsonb_build_array(jsonb_build_object('event_id',201,'division_id','60000000-0000-0000-0000-000000000201','division','Open',
 'email',p_email,'full_name',p_email,'registered_by',p_email,'partner_email',p_partner,'payment_method','platform'))
$$;
set role authenticated;
select pg_temp.identity(1);
select public.reserve_event_registration_places(pg_temp.cart('actor1@example.test'));
select pg_temp.expect(not exists(select 1 from public.event_registrations where event_id=201),'opening checkout never registers a player');
select pg_temp.expect(not has_table_privilege('authenticated','private.event_checkout_holds','select'),'hold identities stay private');
select pg_temp.expect(not has_table_privilege('service_role','private.event_checkout_holds','select'),'service uses checked RPCs instead of direct hold reads');
select pg_temp.reject($q$insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
 values(201,'60000000-0000-0000-0000-000000000201','Open','actor1@example.test','One','actor1@example.test','pending','platform')$q$,'raw pending registrations are refused');
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(1,201,100,'processing','event_entry_fee','hold-one',jsonb_build_object('source','manual_event','registrant_email','actor1@example.test',
 'covers',jsonb_build_array(jsonb_build_object('type','entry','email','actor1@example.test','division','Open')),'registration_rows',pg_temp.cart('actor1@example.test')));
select pg_temp.expect(public.event_checkout_state('hold-one')->>'state'='awaiting_payment','active checkout is awaiting payment');
select pg_temp.identity(3);
select pg_temp.reject($q$select public.event_checkout_state('hold-one')$q$,'another account cannot inspect the hold');
select pg_temp.reject($q$select public.cancel_event_checkout('hold-one')$q$,'another account cannot cancel the hold');
select pg_temp.reject($q$select public.reserve_event_registration_places(pg_temp.cart('actor3@example.test'))$q$,'an active hold prevents overselling the final place');
select pg_temp.identity(1);
select public.cancel_event_checkout('hold-one');
select pg_temp.expect(public.event_checkout_state('hold-one')->>'state'='expired','cancelled checkout requires registration again');
select pg_temp.identity(3);
select public.reserve_event_registration_places(pg_temp.cart('actor3@example.test'));
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(3,201,100,'processing','event_entry_fee','hold-three',jsonb_build_object('source','manual_event','registrant_email','actor3@example.test',
 'covers',jsonb_build_array(jsonb_build_object('type','entry','email','actor3@example.test','division','Open')),'registration_rows',pg_temp.cart('actor3@example.test')));
reset role;
select set_config('request.jwt.claims','{}',false);
update private.event_checkout_holds set expires_at=now()-interval '1 second' where payment_id=(select id from public.payments where reference='hold-three');
set role authenticated;
select pg_temp.identity(1);
select public.reserve_event_registration_places(pg_temp.cart('actor1@example.test'));
select pg_temp.expect(not exists(select 1 from public.event_registrations where event_id=201),'expiry releases capacity without registering anyone');
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(1,201,100,'processing','event_entry_fee','hold-restarted',jsonb_build_object('source','manual_event','registrant_email','actor1@example.test',
 'covers',jsonb_build_array(jsonb_build_object('type','entry','email','actor1@example.test','division','Open')),'registration_rows',pg_temp.cart('actor1@example.test')));
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
update public.payments set status='success' where reference='hold-restarted';
select pg_temp.expect((public.finalize_paid_event_checkout((select id from public.payments where reference='hold-restarted'))->>'persisted')::boolean,'verified payment atomically confirms registration');
select pg_temp.expect((select count(*)=1 and bool_and(payment_status='paid' and status='registered') from public.event_registrations where event_id=201),'only the paid player appears on the roster');
select pg_temp.expect(not (public.finalize_paid_event_checkout((select id from public.payments where reference='hold-restarted'))->>'persisted')::boolean,'duplicate callbacks do not duplicate registration');
update public.payments set status='success' where reference='hold-three';
select pg_temp.expect((public.finalize_paid_event_checkout((select id from public.payments where reference='hold-three'))->>'needsReview')::boolean,'late expired payment goes to review instead of overbooking');
select pg_temp.expect((select count(*)=1 from public.event_registrations where event_id=201),'late payment never adds a second player');
reset role;
select set_config('request.jwt.claims','{}',false);
insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee,allow_temporary_license)
 values(202,'Required event licence',true,true,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100,true);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000202',202,'Licensed',100,2,false);
create function pg_temp.licence_cart() returns jsonb language sql as $$select jsonb_build_object('source','manual_event','registrant_email','actor3@example.test',
 'covers',jsonb_build_array(jsonb_build_object('type','entry','email','actor3@example.test','division','Licensed'),jsonb_build_object('type','license','license','temporary','email','actor3@example.test','event_id',202)),
 'registration_rows',jsonb_build_array(jsonb_build_object('event_id',202,'division_id','60000000-0000-0000-0000-000000000202','division','Licensed',
 'email','actor3@example.test','full_name','Three','registered_by','actor3@example.test','payment_method','platform')))$$;
set role authenticated;
select pg_temp.identity(3);
select pg_temp.reject($q$insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(3,202,220,'processing','event_entry_fee','unnecessary-temp',pg_temp.licence_cart())$q$,'temporary licence cannot be bought for a division that does not require it');
reset role;
select set_config('request.jwt.claims','{}',false);
update public.tournament_divisions set license_required=true where event_id=202;
set role authenticated;
select pg_temp.identity(3);
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(3,202,220,'processing','event_entry_fee','required-temp',pg_temp.licence_cart());
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect(not exists(select 1 from public.temporary_licenses where event_id=202),'opening checkout issues no temporary licence');
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
update public.payments set status='success' where reference='required-temp';
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect(not exists(select 1 from public.temporary_licenses where event_id=202),'money claim alone does not issue an event licence');
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
select public.finalize_paid_event_checkout((select id from public.payments where reference='required-temp'));
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect(exists(select 1 from public.temporary_licenses where player_id=3 and event_id=202),'confirmed paid event issues its required temporary licence');
select pg_temp.expect(not exists(select 1 from public.temporary_licenses where player_id=3 and event_id=201),'temporary entitlement is tied to the purchased event');
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(1,202,120,'success','temp_license','standalone-temp-bypass','{"source":"web_license_modal","license_type":"temporary","event_id":202}');
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect(not exists(select 1 from public.temporary_licenses where player_id=1 and event_id=202),'a direct standalone payment cannot issue a new event licence');
select pg_temp.expect(exists(select 1 from public.license_audit_log where details->>'payment_id'=(select id::text from public.payments where reference='standalone-temp-bypass') and action='payment_review'),'unexpected standalone money is retained for review');
-- Paying for yourself does not register an unpaid partner.
insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee)
 values(205,'Unpaid partner',true,true,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000205',205,'Open',100,5,false);
create function pg_temp.partner_cart() returns jsonb language sql as $$select jsonb_build_array(
 jsonb_build_object('event_id',205,'division_id','60000000-0000-0000-0000-000000000205','division','Open','email','actor1@example.test','full_name','One','registered_by','actor1@example.test','partner_email','actor3@example.test'),
 jsonb_build_object('event_id',205,'division_id','60000000-0000-0000-0000-000000000205','division','Open','email','actor3@example.test','full_name','Three','registered_by','actor1@example.test','partner_email','actor1@example.test'))$$;
set role authenticated;
select pg_temp.identity(1);
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(1,205,100,'processing','event_entry_fee','pay-self-only',jsonb_build_object('source','manual_event','registrant_email','actor1@example.test',
 'covers','[{"type":"entry","email":"actor1@example.test","division":"Open"}]'::jsonb,'registration_rows',pg_temp.partner_cart()));
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
update public.payments set status='success' where reference='pay-self-only';
select public.finalize_paid_event_checkout((select id from public.payments where reference='pay-self-only'));
select pg_temp.expect((select count(*)=1 and bool_and(email='actor1@example.test' and payment_status='paid') from public.event_registrations where event_id=205),'unpaid partner must complete their own registration');
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect((select state='released' from private.event_checkout_holds where event_id=205 and email='actor3@example.test'),'unpaid partner does not retain a checkout hold');
-- Simulate a retried checkout that archived an old unpaid row.
update public.event_registrations set division='__archived__/'||id::text,division_id=null where event_id=203 and email='actor1@example.test';
-- Prospective-only policy recovery: retain historical unpaid entries and staff access.
\ir ../../supabase/migrations/20261117105019_restore_existing_unpaid_entries_and_admin_access.sql
select pg_temp.expect((select status='registered' and payment_status='pending' and withdrawn_at is null from public.event_registrations where event_id=203 and email='actor1@example.test'),'previous unpaid registration is restored without manufacturing payment');
select pg_temp.expect(exists(select 1 from public.event_registrations_public where event_id=203 and payment_status='pending'),'public roster retains legitimate unpaid registrations');
update public.calendar set organisation_id=(select organisation_id from public.calendar where id=101) where id=203;
set role authenticated;
select pg_temp.identity(2);
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method,partner_email)
 values(203,'60000000-0000-0000-0000-000000000203','Legacy','staff-one@example.test','Staff entry one','actor2@example.test','pending','platform','staff-two@example.test'),
 (203,'60000000-0000-0000-0000-000000000203','Legacy','staff-two@example.test','Staff entry two','actor2@example.test','pending','platform','staff-one@example.test');
select pg_temp.expect((select count(*)=2 from public.event_registrations where event_id=203 and email like 'staff-%' and payment_status='pending'),'authorised event admin can add an unpaid team');
select pg_temp.identity(3);
select pg_temp.reject($q$insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
 values(205,'60000000-0000-0000-0000-000000000205','Open','actor3@example.test','Three','actor3@example.test','pending','platform')$q$,'new ordinary pay-now entries still require verified payment');
reset role;
select set_config('request.jwt.claims','{}',false);
-- Explicit event opt-in and later payment are separate from the registration deadline.
\ir ../../supabase/migrations/20261117110333_register_now_pay_later_event_policy.sql
insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee,weekly_payment_policy)
 values(207,'Pay later opt-in',true,true,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100,'allow_reserve');
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000207',207,'Open',100,1,false);
create function pg_temp.deferred_cart(p_email text) returns jsonb language sql as $$select jsonb_build_array(jsonb_build_object(
 'event_id',207,'division_id','60000000-0000-0000-0000-000000000207','division','Open','full_name',p_email,'email',p_email,'registered_by',p_email,'payment_method','platform','payment_status','pending'))$$;
set role authenticated;
select pg_temp.identity(1);
select public.register_event_pay_later(pg_temp.deferred_cart('actor1@example.test'));
select pg_temp.expect((select status='registered' and payment_status='pending' from public.event_registrations where event_id=207),'opt-in creates a saved unpaid registration');
select pg_temp.expect(exists(select 1 from public.event_registrations_public where event_id=207),'saved unpaid entry remains visible on the roster');
select pg_temp.identity(3);
select pg_temp.reject($q$select public.register_event_pay_later(pg_temp.deferred_cart('actor3@example.test'))$q$,'pay-later entries consume event capacity');
select pg_temp.reject($q$select public.register_event_pay_later(pg_temp.cart('actor3@example.test'))$q$,'player cannot choose pay later for a pay-now event');
reset role;
select set_config('request.jwt.claims','{}',false);
update public.calendar set registration_closes_at=now()-interval '1 hour' where id=207;
set role authenticated;
select pg_temp.identity(1);
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(1,207,100,'processing','event_entry_fee','deferred-pay-after-close','{"source":"manual_event","registrant_email":"actor1@example.test","covers":[{"type":"entry","email":"actor1@example.test","division":"Open"}],"registration_rows":[]}');
select pg_temp.expect(public.event_checkout_state('deferred-pay-after-close')->>'state'='awaiting_payment','saved entry payment does not require a new expiring place hold');
select public.cancel_event_checkout('deferred-pay-after-close');
select pg_temp.expect(exists(select 1 from public.event_registrations where event_id=207 and status='registered' and payment_status='pending'),'cancelling a payment attempt retains the saved entry');
reset role;
select set_config('request.jwt.claims','{}',false);
update public.calendar set allow_payments_after_close=false where id=207;
set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject($q$insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
 values(1,207,100,'processing','event_entry_fee','deferred-late-disabled','{"source":"manual_event","registrant_email":"actor1@example.test","covers":[{"type":"entry","email":"actor1@example.test","division":"Open"}],"registration_rows":[]}')$q$,'late payment toggle also protects payment-only carts');
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
update public.payments set status='success' where reference='deferred-pay-after-close';
select public.finalize_paid_event_checkout((select id from public.payments where reference='deferred-pay-after-close'));
select pg_temp.expect((select payment_status='paid' from public.event_registrations where event_id=207),'already started payment confirms the original saved entry');
reset role;
select set_config('request.jwt.claims','{}',false);
-- Regression: manual events hidden from calendar listings stay payable by link.
insert into public.calendar(id,event_name,organisation_id,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee)
 select 208,'Direct-link checkout',organisation_id,true,false,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100 from public.calendar where id=101;
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000208',208,'Open',100,5,false);
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status)
 values(208,'60000000-0000-0000-0000-000000000208','Open','actor1@example.test','Staff-added player','actor9@example.test','pending');
create function pg_temp.link_cart() returns jsonb language sql as $$select jsonb_build_array(jsonb_build_object(
 'event_id',208,'division_id','60000000-0000-0000-0000-000000000208','division','Open','email','actor1@example.test',
 'full_name','Staff-added player','registered_by','actor9@example.test','payment_status','pending'))$$;
create function pg_temp.link_payment(p_reference text) returns void language sql as $$
 insert into public.payments(player_id,event_id,amount,status,payment_type,payment_method,reference,metadata)
 values(1,208,100,'processing','event_entry_fee','paystack',p_reference,jsonb_build_object('source','manual_event','registrant_email','actor1@example.test',
 'covers','[{"type":"entry","email":"actor1@example.test","division":"Open"}]'::jsonb,'registration_rows',pg_temp.link_cart()))
$$;
create function pg_temp.reject_message(query text,expected text) returns void language plpgsql as $$
begin
 begin execute query;
 exception when others then
  if sqlerrm=expected then perform pg_temp.expect(true,'reproduced: '||expected);return;end if;
  raise exception 'Expected %, received %',expected,sqlerrm;
 end;
 raise exception 'Expected rejection: %',expected;
end $$;
set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject_message('select public.reserve_event_registration_places(pg_temp.link_cart())','This event is unavailable.');
select pg_temp.identity(9);
select public.reserve_event_registration_places(pg_temp.link_cart());
select pg_temp.reject_message($q$select pg_temp.link_payment('staff-payer-before-fix')$q$,'Sign in before starting registration.');
reset role;
select set_config('request.jwt.claims','{}',false);
delete from private.event_checkout_holds where event_id=208;
\ir ../../supabase/migrations/20261117133715_direct_link_manual_event_checkout.sql
\ir ../../supabase/migrations/20261117133726_staff_assisted_event_checkout.sql
set role authenticated;
select pg_temp.identity(1);
select public.reserve_event_registration_places(pg_temp.link_cart());
select pg_temp.link_payment('direct-link-player');
select pg_temp.expect(public.event_checkout_state('direct-link-player')->>'state'='awaiting_payment','hidden manual event permits the existing player to pay');
select public.cancel_event_checkout('direct-link-player');
select pg_temp.expect((select payment_status='pending' and status='registered' from public.event_registrations where event_id=208),'direct-link cancellation preserves the staff-added unpaid entry');
select pg_temp.identity(9);
select public.reserve_event_registration_places(pg_temp.link_cart());
select pg_temp.link_payment('direct-link-staff');
select pg_temp.expect(public.event_checkout_state('direct-link-staff')->>'state'='awaiting_payment','super admin can start and inspect checkout on behalf of a player');
select pg_temp.identity(2);
select pg_temp.expect(public.event_checkout_state('direct-link-staff')->>'state'='awaiting_payment','authorised event organiser can inspect event checkout');
select pg_temp.identity(3);
select pg_temp.reject($q$select public.event_checkout_state('direct-link-staff')$q$,'foreign event organiser cannot inspect another event checkout');
select pg_temp.reject($q$select public.cancel_event_checkout('direct-link-staff')$q$,'foreign event organiser cannot cancel another event checkout');
select pg_temp.reject($q$select pg_temp.link_payment('forged-payer')$q$,'ordinary player cannot claim another payer through the staff path');
select pg_temp.identity(9,1);
select pg_temp.reject($q$select public.reserve_event_registration_places(pg_temp.link_cart())$q$,'revoked super-admin session cannot reserve places');
select pg_temp.reject($q$select public.event_checkout_state('direct-link-staff')$q$,'revoked super-admin session cannot inspect checkout');
select pg_temp.identity(9);
select public.cancel_event_checkout('direct-link-staff');
select pg_temp.identity(1);
select pg_temp.expect(public.event_checkout_state('direct-link-staff')->>'state'='awaiting_payment','receipt stays attached to the player after staff assistance');
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect((select owner_email='actor9@example.test' from private.event_checkout_holds where event_id=208),'staff hold keeps the real authenticated actor');
select pg_temp.expect((select metadata->>'registrant_email'='actor1@example.test' and player_id=1 and status='processing' from public.payments where reference='direct-link-staff'),'staff checkout keeps the player as payer and does not mark payment successful');
update public.calendar set is_manual=false where id=208;
set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject_message('select public.reserve_event_registration_places(pg_temp.link_cart())','This event is unavailable.');
reset role;
select set_config('request.jwt.claims','{}',false);
update public.calendar set is_manual=true,sanction_status='rejected' where id=208;
set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject_message('select public.reserve_event_registration_places(pg_temp.link_cart())','This event is unavailable.');
reset role;
select set_config('request.jwt.claims','{}',false);
update public.calendar set sanction_status='approved',registration_access='protected' where id=208;
set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject_message('select public.reserve_event_registration_places(pg_temp.link_cart())','Unlock this event before registering.');
reset role;
select set_config('request.jwt.claims','{}',false);
update public.calendar set registration_access='public',event_status='cancelled' where id=208;
set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject_message('select public.reserve_event_registration_places(pg_temp.link_cart())','Choose an available event and division.');
reset role;
select set_config('request.jwt.claims','{}',false);
\ir ../../supabase/migrations/20261130053942_verified_checkout_partner_entries.sql

insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee)
select n,'Partner checkout '||n,true,true,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100
from generate_series(209,214) n;
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
select ('60000000-0000-0000-0000-000000000'||n)::uuid,n,'Open',100,1,false from generate_series(209,214) n;
update public.calendar set is_weekly=true where id=214;

-- A retry of an existing one-sided booking can create and fully pay the partner.
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,partner_name,partner_email)
values (209,'60000000-0000-0000-0000-000000000209','Open','actor1@example.test','One','actor1@example.test','pending','Three','actor3@example.test'),
 (212,'60000000-0000-0000-0000-000000000212','Open','actor1@example.test','One','actor1@example.test','pending','Three','actor3@example.test');
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,registered_by,payment_status)
values ('70000000-0000-0000-0000-000000000213',213,'60000000-0000-0000-0000-000000000213','Open','actor3@example.test','Three','actor3@example.test','pending');
create function pg_temp.team_checkout(p_event bigint, p_pay_partner boolean, p_reciprocal boolean default true) returns jsonb language sql as $$
 select jsonb_build_object('source','manual_event','registrant_email','actor1@example.test',
  'covers',jsonb_build_array(jsonb_build_object('type','entry','division','Open','email','actor1@example.test'))
   ||case when p_pay_partner then jsonb_build_array(jsonb_build_object('type','entry','division','Open','email','actor3@example.test')) else '[]'::jsonb end,
  'registration_rows',jsonb_build_array(
   jsonb_build_object('event_id',p_event,'division_id',d.id,'division','Open','email','actor1@example.test','full_name','One','registered_by','actor1@example.test',
    'partner_name',case when p_reciprocal then 'Three' end,'partner_email',case when p_reciprocal then 'actor3@example.test' end),
   jsonb_build_object('event_id',p_event,'division_id',d.id,'division','Open','email','actor3@example.test','full_name','Three','registered_by','actor1@example.test',
    'partner_name','One','partner_email','actor1@example.test')))
 from public.tournament_divisions d where d.event_id=p_event
$$;
set role authenticated;
select pg_temp.identity(1);
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata) values
 (1,209,200,'processing','event_entry_fee','checkout-pay-both',pg_temp.team_checkout(209,true)),
 (1,210,100,'processing','event_entry_fee','checkout-valid-pending',pg_temp.team_checkout(210,false)),
 (1,211,100,'processing','event_entry_fee','checkout-unrelated-pending',pg_temp.team_checkout(211,false,false)),
 (1,212,100,'processing','event_entry_fee','checkout-existing-payer-pending',pg_temp.team_checkout(212,false) #- '{registration_rows,0}'),
 (1,214,100,'processing','event_entry_fee','checkout-weekly-pending',
  pg_temp.team_checkout(214,false) #- '{registration_rows,0,division_id}' #- '{registration_rows,1,division_id}');
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
values (1,213,100,'processing','event_entry_fee','checkout-existing-solo-pending',
 (pg_temp.team_checkout(213,false) #- '{registration_rows,1}')
 || jsonb_build_object('solo_link_updates',jsonb_build_array(jsonb_build_object(
 'id','70000000-0000-0000-0000-000000000213','email','actor3@example.test','division','Open',
 'partner_email','actor1@example.test','partner_name','One'))));
select pg_temp.expect(not exists(select 1 from public.event_registrations_public where event_id in (210,211)),'the cart stays private before successful payment');

set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
update public.payments set status='success' where reference in ('checkout-pay-both','checkout-valid-pending','checkout-unrelated-pending','checkout-existing-payer-pending','checkout-existing-solo-pending','checkout-weekly-pending');
select public.finalize_paid_event_checkout((select id from public.payments where reference='checkout-pay-both'));
select pg_temp.expect((select count(*)=2 and bool_and(payment_status='paid' and partner_payment_status='paid') from public.event_registrations where event_id=209),'verified payment for both creates the missing partner and marks both paid');
select pg_temp.expect((select count(*)=2 and bool_and(payment_status='paid') from public.event_registrations_public where event_id=209),'both paid players are visible on the public roster');
select pg_temp.expect(
 (select public.finalize_paid_event_checkout(id)->'savedRows' @> '[{"email":"actor3@example.test","payment_status":"pending"}]'::jsonb
  from public.payments where reference='checkout-valid-pending'),
 'an uncovered valid partner is saved pending and returned for an invitation to pay');
select pg_temp.expect(not (public.finalize_paid_event_checkout((select id from public.payments where reference='checkout-valid-pending'))->>'persisted')::boolean,'replaying the receipt does not create another entry');
select public.finalize_paid_event_checkout((select id from public.payments where reference='checkout-unrelated-pending'));
select pg_temp.expect((select count(*)=1 from public.event_registrations where event_id=211),'an unmatched unpaid cart row does not become a registration');
select public.finalize_paid_event_checkout((select id from public.payments where reference='checkout-existing-payer-pending'));
select pg_temp.expect((select count(*)=2 from public.event_registrations where event_id=212),'an existing reciprocal pointer can establish the pending pairing without resubmitting the payer row');
select public.finalize_paid_event_checkout((select id from public.payments where reference='checkout-existing-solo-pending'));
select pg_temp.expect((select payment_status='pending' and partner_payment_status='paid' and partner_email='actor1@example.test'
 from public.event_registrations where event_id=213 and email='actor3@example.test'),'linking a saved solo partner retains their outstanding fee');

select public.finalize_paid_event_checkout((select id from public.payments where reference='checkout-weekly-pending'));
select pg_temp.expect((select count(*)=2 and count(*) filter (where payment_status='pending')=1
 from public.event_registrations where event_id=214),'weekly checkout resolves a held division by name when the entry has no division ID');

set role authenticated;
select pg_temp.identity(3);
select pg_temp.expect((select payment_status='pending' and partner_payment_status='paid' and partner_email='actor1@example.test'
 from public.event_registrations where event_id=210 and email='actor3@example.test'),'the partner can see their own pending entry');
select pg_temp.expect(exists(select 1 from public.event_registrations_public paid
 join public.event_registrations_public pending on pending.event_id=paid.event_id and pending.division_id=paid.division_id
  and pending.partner_email_hash=paid.email_hash and paid.partner_email_hash=pending.email_hash
 where paid.event_id=210 and paid.payment_status='paid' and pending.payment_status='pending'),'public roster pairs the pending entry with the paid player');

reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect((select state='converted' from private.event_checkout_holds where event_id=210 and email='actor3@example.test'),'pending registration consumes the same team place as its held pairing');
\ir ../../supabase/migrations/20261130130840_pay_for_registered_partner.sql

update public.commerce_config set event_fee_percent=5;
insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee)
 values(215,'Staff-added partner payment',true,true,'approved','platform',true,current_date+3,now()-interval '1 day',now()+interval '2 days',100);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000215',215,'Open',100,1,false),
       ('60000000-0000-0000-0000-000000001215',215,'Other',100,1,false);
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,registered_by,partner_email,payment_status,payment_method)
 values('80000000-0000-0000-0000-000000000215',215,'60000000-0000-0000-0000-000000000215','Open','actor1@example.test','Player One','staff@example.test','actor3@example.test','paid','cash'),
       ('80000000-0000-0000-0000-000000001215',215,'60000000-0000-0000-0000-000000000215','Open','actor3@example.test','Player Three','staff@example.test','actor1@example.test','pending',null),
       ('80000000-0000-0000-0000-000000002215',215,'60000000-0000-0000-0000-000000001215','Other','actor3@example.test','Player Three','staff@example.test',null,'pending',null);

create function pg_temp.pay_partner(p_reference text,p_amount numeric default 105,
    p_payer uuid default '80000000-0000-0000-0000-000000000215') returns void
language sql as $$
    insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
    values(1,215,p_amount,'processing','event_entry_fee',p_reference,jsonb_build_object(
        'source','manual_event','registrant_email','actor1@example.test',
        'covers',jsonb_build_array(jsonb_build_object('type','entry','email','actor3@example.test','division','Open',
            'payer_registration_id',p_payer,'registration_id','80000000-0000-0000-0000-000000001215'))));
$$;
create function pg_temp.pay_own(p_reference text) returns void language sql as $$
    insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
    values(3,215,105,'processing','event_entry_fee',p_reference,
        '{"source":"manual_event","registrant_email":"actor3@example.test","covers":[{"type":"entry","email":"actor3@example.test","division":"Open"}]}');
$$;

set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject($q$select pg_temp.pay_partner('partner-wrong-payer',105,'80000000-0000-0000-0000-000000002215')$q$,'an unrelated registration cannot authorise payment');
select pg_temp.reject($q$select pg_temp.pay_partner('partner-overpay',205)$q$,'the exact server-calculated entry and fee are required');
select pg_temp.reject($q$select public.finalize_paid_event_checkout(gen_random_uuid())$q$,'only the verified worker can finalise a partner payment');
select pg_temp.identity(3);
select pg_temp.pay_own('partner-original-own-checkout');
select pg_temp.identity(1);
select pg_temp.reject($q$select pg_temp.pay_partner('partner-concurrent-own')$q$,'partner cannot start a checkout while the entrant is paying');
select pg_temp.identity(3);
update public.payments set status='cancelled' where reference='partner-original-own-checkout';
select pg_temp.identity(1);
select pg_temp.pay_partner('partner-abandoned');
update public.payments set status='cancelled' where reference='partner-abandoned';
select pg_temp.pay_partner('partner-verified');
select pg_temp.expect((select status='processing' and amount=105 from public.payments where reference='partner-verified'),'staff-added team can pay only the outstanding fee and retry a cancelled checkout');
select pg_temp.expect((select payment_status='pending' from public.event_registrations where id='80000000-0000-0000-0000-000000001215'),'opening checkout leaves the partner pending');
select pg_temp.identity(3);
select pg_temp.reject($q$select pg_temp.pay_own('own-concurrent-partner')$q$,'entrant cannot start a checkout while their partner is paying');

set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
update public.payments set status='success' where reference='partner-verified';
select pg_temp.expect((public.finalize_paid_event_checkout((select id from public.payments where reference='partner-verified'))->>'persisted')::boolean,'verified payment confirms the saved partner entry');
select pg_temp.expect((select payment_status='paid' and payment_method='paystack' and registered_by='staff@example.test' from public.event_registrations where id='80000000-0000-0000-0000-000000001215'),'payment preserves original registration attribution');
select pg_temp.expect((select payment_status='paid' and payment_method='cash' and partner_payment_status='paid' from public.event_registrations where id='80000000-0000-0000-0000-000000000215'),'payer keeps the original payment and sees the partner as paid');
select pg_temp.expect((select payment_status='pending' from public.event_registrations where id='80000000-0000-0000-0000-000000002215'),'payment does not affect the partner’s other division');
select pg_temp.expect(not (public.finalize_paid_event_checkout((select id from public.payments where reference='partner-verified'))->>'persisted')::boolean,'callback retry is idempotent');
update public.payments set status='success' where reference='partner-abandoned';
select pg_temp.expect((public.finalize_paid_event_checkout((select id from public.payments where reference='partner-abandoned'))->>'needsReview')::boolean,'a second late provider receipt goes to review');

set role authenticated;
select pg_temp.identity(3);
select pg_temp.reject($q$select pg_temp.pay_own('paid-stale-own-checkout')$q$,'an open event page cannot start an additional payment for the settled partner');
reset role;
select set_config('request.jwt.claims','{}',false);
-- A full division can still collect the original player's fee and licence.
update public.commerce_config set event_fee_percent=0,license_fee_percent=0,temp_license_price=120;
insert into public.calendar(id,event_name,is_manual,is_visible,sanction_status,payment_method,allow_payments,start_date,registration_opens_at,registration_closes_at,entry_fee,allow_temporary_license)
 values(216,'Saved solo payment',true,true,'approved','platform',true,current_date+30,now()-interval '1 day',now()+interval '2 days',600,true);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
 values('60000000-0000-0000-0000-000000000216',216,'Masters',600,1,true);
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,registered_by,payment_status)
 values('80000000-0000-0000-0000-000000000216',216,'60000000-0000-0000-0000-000000000216','Masters','actor3@example.test','Player Three','actor3@example.test','pending');
set role authenticated;
select pg_temp.identity(1);
select pg_temp.reject($q$select public.reserve_event_registration_places(
 '[{"event_id":216,"division_id":"60000000-0000-0000-0000-000000000216","division":"Masters","email":"actor1@example.test","registered_by":"actor1@example.test"}]')$q$,
 'the saved solo entry occupies the last team place');
select pg_temp.identity(3);
insert into public.payments(player_id,event_id,amount,status,payment_type,payment_method,reference,metadata)
 values(3,216,720,'processing','event_entry_fee','paystack','licensed-solo',
 '{"source":"manual_event","registrant_email":"actor3@example.test","registration_rows":[],
   "covers":[{"type":"entry","division":"Masters","email":"actor3@example.test","event_id":216},
             {"type":"license","license":"temporary","event_id":216,"email":"actor3@example.test","license_amount":120}]}');
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect(not exists(select 1 from private.event_checkout_holds where event_id=216),'payment of the saved entry takes no extra place');
select pg_temp.expect(not exists(select 1 from public.temporary_licenses where event_id=216),'licence awaits verification');
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
update public.payments set status='success' where reference='licensed-solo';
select pg_temp.expect((public.finalize_paid_event_checkout((select id from public.payments where reference='licensed-solo'))->>'persisted')::boolean,'verified payment confirms the saved licensed entry');
select pg_temp.expect(not (public.finalize_paid_event_checkout((select id from public.payments where reference='licensed-solo'))->>'persisted')::boolean,'duplicate callback does not confirm twice');
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect((select count(*)=1 and bool_and(id='80000000-0000-0000-0000-000000000216' and payment_status='paid') from public.event_registrations where event_id=216),'the original entry alone is paid');
select pg_temp.expect((select count(*)=1 from public.temporary_licenses where event_id=216 and player_id=3),'the player receives one event licence');

select 'Paid registration DB: '||count(*)||' assertions passed' from checks;
