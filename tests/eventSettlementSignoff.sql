\set ON_ERROR_STOP on
do $$ begin
    if current_database() <> 'fourm_data_api_grant_test' or inet_server_addr() is not null then
        raise exception 'Use the disposable local grant-test database over a Unix socket.';
    end if;
end $$;
begin;
create role authenticated;
create role service_role;
create role anon;
create schema auth;
create schema private;
create schema banking_private;
grant usage on schema private,auth to authenticated;
create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
create function auth.email() returns text language sql as $$ select current_setting('test.actor') $$;
create function private.permission_actor_active() returns boolean language sql as $$ select auth.email()<>'inactive' $$;
create function public.is_super_admin(text) returns boolean language sql as $$ select $1 in ('admin','inactive') $$;
create function public.is_organisation_admin(uuid) returns boolean language sql as $$ select auth.email()='host' and $1='00000000-0000-0000-0000-000000000002' $$;

create table public.calendar(id bigint primary key, event_name text, organisation_id uuid default '00000000-0000-0000-0000-000000000002',
    start_date date default current_date-4, end_date date default current_date-2, event_status text, cancelled_at timestamptz,
    rankedin_id text,rankedin_url text,sapa_status text, finance_managed boolean default true, is_league boolean, is_quick_event boolean,
    organiser_interim_payments jsonb, organiser_settlement_confirmation jsonb);
create table public.event_management_completion(event_id bigint, completed_at timestamptz);
create table public.rankedin_results_cache(event_id bigint,rankedin_id text,has_draw boolean,has_results boolean,winners jsonb);
create table public.payments(event_id bigint);
create table public.draws(id int, event_id bigint, division_id int, status text, completed_at timestamptz, updated_at timestamptz, format text, scoring_rules jsonb);
create table public.draw_standings(draw_id int,requires_manual_resolution boolean);
create table public.draw_matches(id int,draw_id int,status text,result_summary smallint[],americano_fixture_key text);
create table public.draw_match_sets(match_id int);
create table public.tournament_divisions(id int,ranking_tier_id int,ranking_category text);
create table public.player_ranking_points(id int,event_id bigint,points int);
create table private.event_paystack_routes(event_id bigint,paused boolean default false);
create table private.payment_paystack_splits(event_id bigint);
create table banking_private.payout_requests(event_id bigint,organisation_id uuid default '00000000-0000-0000-0000-000000000002',status text default 'pending');
create table activity(event_id bigint, actor text, details jsonb);
create function public._insert_event_activity(bigint,text,text,text,text,text,jsonb) returns void language sql as $$
    insert into public.activity values ($1,$2,$7)
$$;
-- Stub only the existing tournament services. Exercise the new RPCs and write triggers as installed.
create function private.tm_tournament_finished_at(bigint) returns timestamptz language sql as $$
    select (current_date-1)::timestamptz where $1=1 and current_setting('test.finished')='yes'
$$;
create function private.tm_finish_public_tournament(public.calendar) returns boolean language sql as $$ select $1.id=1 $$;
create function private.tm_tournament_finish_review(public.calendar,uuid) returns jsonb language sql as $$
    select '{"divisions":[{"finalised":true}]}'::jsonb
$$;
create function private.tm_rankings_handoff_candidates(bigint,timestamptz,int,int)
returns table(event_id bigint,division_id int,draw_id int) language sql as $$ select 1::bigint,1,1 where $1=1 $$;
create function private.tm_rankings_handoff_state(bigint,int,int) returns text language sql as $$ select current_setting('test.points') $$;
create function public.tm_result_fingerprint(int) returns text language sql as $$ select result_summary::text from public.draw_matches where id=$1 $$;

\ir ../supabase/migrations/20261217093923_event_settlement_signoff.sql

create function pg_temp.check_true(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Failed %',label; end if; end $$;
create function pg_temp.denied(stmt text, msg text) returns void language plpgsql as $$
begin
    begin execute stmt;
    exception when others then
        if strpos(sqlerrm,msg)=0 then raise; end if;
        return;
    end;
    raise exception 'Unexpected success %',stmt;
end $$;
set local timezone='Africa/Johannesburg';
set local test.actor='admin';
set local test.finished='no';
set local test.points='awaiting_review';
insert into public.calendar(id,sapa_status) values(1,'Gold'),(2,'Bronze'),(3,'None'),(4,null),(5,'Silver');
update public.calendar set start_date=current_date+1,end_date=current_date+2 where id in (3,5);
insert into public.calendar(id,sapa_status,start_date,end_date) values
    (6,'Key Event',current_date-1,current_date),(7,'FIP event',current_date-1,null);
select pg_temp.check_true(public.event_settlement_status('{5}')->0->>'stage'='Upcoming','future SAPA event');
select pg_temp.check_true(public.event_settlement_status('{6}')->0 @> '{"stage":"Live","sapa":true,"hold":"event"}','live Key Event');
select pg_temp.check_true(public.event_settlement_status('{7}')->0 @> '{"stage":"Complete","sapa":false,"days":1}','single-day FIP');
select pg_temp.check_true(public.event_settlement_status('{2}')->0 @> '{"stage":"Complete","days":2,"hold":"results"}','elapsed days from event end');
insert into public.event_management_completion values(6,now());
select pg_temp.check_true(public.event_settlement_status('{6}')->0 @> '{"stage":"Complete","days":0,"hold":"signoff"}','same-day completion');
update public.calendar set cancelled_at=now() where id=6;
select pg_temp.denied('insert into banking_private.payout_requests(event_id) values(6)','on hold');
insert into public.tournament_divisions values (1,2,'A');
insert into public.draws values (1,1,1,'completed',now(),now(),'knockout',null);
insert into public.draw_matches values (1,1,'completed',null,null),(2,1,'walkover',null,null);
insert into public.event_management_completion values(1,now()),(4,now());
grant update,select on public.calendar to authenticated;
select pg_temp.check_true(not has_function_privilege('anon','public.sign_off_event_settlement(bigint,text)','execute'),'no public writes');
select pg_temp.check_true(not has_table_privilege('authenticated','private.event_settlement_signoffs','select'),'private reviews');
set local role authenticated;
select pg_temp.check_true(public.event_settlement_status('{1}')->0->>'hold'='results','completed status without score');
select pg_temp.denied($q$select public.sign_off_event_settlement(1,null)$q$,'review changed');
select pg_temp.denied($q$update public.calendar set organiser_interim_payments='[{"amount":500}]' where id=1$q$,'on hold');
select pg_temp.denied($q$update public.calendar set organiser_settlement_confirmation='{}' where id=2$q$,'on hold');
reset role;
select pg_temp.denied('insert into banking_private.payout_requests(event_id) values(5)','on hold');
select pg_temp.denied('insert into private.event_paystack_routes(event_id) values(5)','Automatic splits');
select pg_temp.denied('insert into private.payment_paystack_splits values(1)','Automatic splits');
insert into private.event_paystack_routes(event_id) values(3);
select pg_temp.denied($q$update public.calendar set sapa_status='Major' where id=3$q$,'routing');
insert into banking_private.payout_requests(event_id) values(3),(4);
update public.draw_matches set result_summary='{2,0}' where id=1;
select pg_temp.check_true(public.event_settlement_status('{1}')->0->>'hold'='finish','finish required');
set local test.finished='yes';
select pg_temp.check_true(public.event_settlement_status('{1}')->0->>'hold'='rankings','awards outstanding');
set local test.points='recorded';
insert into public.player_ranking_points values(1,1,40);
set local role authenticated;
select public.event_settlement_status('{1}')->0->>'review_key' token \gset
set local test.actor='host';
select pg_temp.check_true(not (public.event_settlement_status('{1}')->0 ? 'review_key'),'no review token for host');
select pg_temp.denied($q$select public.sign_off_event_settlement(1,'fake')$q$,'Only an active');
select pg_temp.denied($q$update public.calendar set sapa_status='None' where id=1$q$,'Only a Super Admin');
set local test.actor='inactive';
select pg_temp.denied($q$select public.sign_off_event_settlement(1,'fake')$q$,'Only an active');
set local test.actor='stranger';
select pg_temp.denied($q$select public.event_settlement_status('{1}')$q$,'denied');
set local test.actor='admin';
select public.sign_off_event_settlement(1,:'token');
select pg_temp.check_true(public.event_settlement_status('{1}')->0->>'signed_at' is not null,'approval');
update public.calendar set organiser_interim_payments='[{"amount":100}]' where id=1;
reset role;
select pg_temp.check_true((select count(*)=1 from activity where actor='admin'),'audit');
insert into banking_private.payout_requests(event_id) values(1);
update public.player_ranking_points set points=60;
select pg_temp.denied(format('select public.sign_off_event_settlement(1,%L)',:'token'),'review changed');
select pg_temp.denied($q$update banking_private.payout_requests set status='approved' where event_id=1$q$,'on hold');
select pg_temp.denied($q$update banking_private.payout_requests set status='paid' where event_id=1$q$,'on hold');
update banking_private.payout_requests set status='cancelled' where event_id=1;
select public.sign_off_event_settlement(1,public.event_settlement_status('{1}')->0->>'review_key');
update public.draw_matches set result_summary='{2,1}' where id=1;
select pg_temp.denied('insert into banking_private.payout_requests(event_id) values(1)','on hold');
select pg_temp.denied($q$update public.calendar set organiser_interim_payments='[{"amount":100},{"amount":100}]' where id=1$q$,'on hold');
update public.calendar set organiser_interim_payments='[]' where id=1;
insert into public.event_management_completion values(2,now());
update public.calendar set rankedin_url='https://rankedin.com/en/tournament/12/test' where id=2;
insert into public.rankedin_results_cache values(2,'12',true,false,null);
select pg_temp.check_true(public.event_settlement_status('{2}')->0->>'hold'='rankedin','imported draw has no results');
update public.rankedin_results_cache set has_results=true,winners='[]' where event_id=2;
select pg_temp.check_true(public.event_settlement_status('{2}')->0->>'hold'='rankedin','empty winners');
update public.rankedin_results_cache set winners='[{"winners":"Unknown"}]' where event_id=2;
select pg_temp.check_true(public.event_settlement_status('{2}')->0->>'hold'='rankedin','unverified winner source');
update public.rankedin_results_cache set rankedin_id='20',winners='[{"resultSource":"rankedin-standings","winners":"A"}]' where event_id=2;
select pg_temp.check_true(public.event_settlement_status('{2}')->0->>'hold'='rankedin','another tournament');
update public.rankedin_results_cache set rankedin_id='12' where event_id=2;
select public.sign_off_event_settlement(2,public.event_settlement_status('{2}')->0->>'review_key');
insert into banking_private.payout_requests(event_id) values(2);
update banking_private.payout_requests set status='approved' where event_id=2;
update public.rankedin_results_cache set winners='[{"resultSource":"rankedin-standings","winners":"B"}]' where event_id=2;
select pg_temp.check_true(public.event_settlement_status('{2}')->0->>'hold'='signoff','changed winners require a new review');
select public.sign_off_event_settlement(2,public.event_settlement_status('{2}')->0->>'review_key');
update public.event_management_completion set completed_at=null where event_id=2;
select pg_temp.denied($q$update banking_private.payout_requests set status='paid' where event_id=2$q$,'on hold');
-- Apply the follow-up migration over an already reviewed event.
alter table public.calendar add cancellation_refund_status text;
alter table public.draws add draw_kind text default 'main';
alter table public.tournament_divisions add event_id bigint default 1, add is_active boolean default true,
    add cancelled_at timestamptz, add name text default 'Open';
alter table public.player_ranking_points add player_id bigint default 7, add division_id int default 1,
    add reversal_of int, add round_code text default 'win',
    add config_snapshot jsonb default '{"source":"native_draw","draw_id":"1","final_placement":"Winner"}';
create view private.native_sapa_main_public_players as select 7::bigint id;
alter table public.payments add id uuid default gen_random_uuid(), add status text default 'success',
    add payment_method text,add amount numeric;
create table public.event_registrations(id uuid primary key default gen_random_uuid(),event_id bigint,division_id int,division text,
    payment_status text default 'paid',status text default 'withdrawn',withdrawn_at timestamptz default now(),refunded_at timestamptz,refund_amount numeric);
create table public.payment_refunds(id uuid primary key default gen_random_uuid(),payment_id uuid,event_registration_id uuid,
    reason text default 'event_cancelled',status text,metadata jsonb,amount numeric,currency text default 'ZAR',
    processed_at timestamptz,paystack_refund_id text);

\ir ../supabase/migrations/20261218052431_sapa_event_finalisation.sql

-- Install the entry and approval checks on top of the real profile and payout checks.
alter table public.calendar add is_manual boolean default false, add is_weekly boolean default false,
    add venue text, add entry_fee numeric, add rules_regs text default 'Tournament rules',
    add sanction_status text default 'approved', add federation_sanction_status text, add rejection_notes text,
    add is_visible boolean default true, add license_required_default boolean,
    add registration_closes_at timestamptz default now()-interval '5 days';
alter table public.tournament_divisions add license_required boolean;
create table public.organisations(id uuid primary key, status text);
create table public.organisation_members(organisation_id uuid, user_email text, role text);
insert into public.organisations select organisation_id,'approved' from public.calendar where id=1;
insert into public.organisation_members select id,'host','owner' from public.organisations;
-- Existing tournament from before the SAPA review workflow.
insert into public.calendar(id,event_name,sapa_status,is_manual,license_required_default)
    values(505,'Past Open','Gold',true,true),(506,'Future Open',null,true,false);
update public.calendar set end_date=current_date+2 where id=506;
update public.calendar set is_manual=true where id=2;
insert into public.event_management_completion values(505,current_date-5);
insert into banking_private.payout_requests(event_id,status) values(505,'cancelled');
\ir ../supabase/migrations/20261218052550_sapa_event_lifecycle.sql
update public.tournament_divisions set ranking_category=null;
select pg_temp.check_true(public.event_settlement_status('{1}')->0 @> '{"hold":"rankings","missing_setup":1,"review_key":null}','missing ranking category');
select pg_temp.denied('insert into banking_private.payout_requests(event_id) values(1)','on hold');
update public.tournament_divisions set ranking_category='A';
-- Bring the completed fixture into the workflow. Results alone cannot release a payment.
update public.calendar set is_manual=true,sapa_rules_status='pending' where id=1;
select pg_temp.check_true(public.event_settlement_status('{1}')->0->>'hold'='event','waiting for host acceptance');
select pg_temp.denied('insert into banking_private.payout_requests(event_id) values(1)','on hold');
set local test.actor='host';
select public.decide_sapa_event(id,sapa_review_key,'accept') from public.calendar where id=1;
set local test.actor='admin';
select pg_temp.check_true(public.event_settlement_status('{1}')->0->>'hold'='event','waiting for entry review');
insert into public.event_registrations(event_id,status,division) values(1,'registered','Open');
select public.decide_sapa_event(id,sapa_review_key,'proceed') from public.calendar where id=1;
set local role anon;
select pg_temp.check_true(public.sapa_profile_event_points(7)='[]','unapproved points hidden');
select pg_temp.check_true(not has_function_privilege('anon','public.confirm_manual_cancellation_refund(bigint,uuid,numeric,text)','execute'),'no public repayment');
reset role;
set local role authenticated;
select pg_temp.check_true(public.event_settlement_status('{1}')->0 @> '{"profile_awards":1,"hold":"signoff"}','review shows count');
select public.sign_off_event_settlement(1,public.event_settlement_status('{1}')->0->>'review_key');
reset role;
set local role anon;
select pg_temp.check_true(public.sapa_profile_event_points(7) @> '[{"eventId":"1","division":"Open","points":60,"position":"Winner"}]','signed event visible');
select pg_temp.check_true(public.sapa_profile_event_points(2)='[]','no other player points');
reset role;
insert into banking_private.payout_requests(event_id) values(1);
update public.draw_matches set result_summary='{1,2}' where id=1;
select pg_temp.check_true(public.sapa_profile_event_points(7)='[]','result correction hides old awards');
select pg_temp.denied('insert into banking_private.payout_requests(event_id) values(1)','on hold');

update public.calendar set event_status='cancelled',cancelled_at=now() where id in (3,4,5);
insert into public.payments(event_id,payment_method,amount) values (3,'eft',100),(3,'paystack',120);
insert into public.event_registrations(event_id,division) values (3,'eft'),(3,'paystack'),(4,'unmatched');
insert into public.payment_refunds(payment_id,event_registration_id,status,metadata,amount)
    select p.id,r.id,case p.payment_method when 'eft' then 'needs_attention' else 'processing' end,
        jsonb_build_object('manual_cancellation',p.payment_method='eft','method',p.payment_method,'cover_type','entry'),p.amount
    from public.payments p join public.event_registrations r on p.payment_method=r.division;
update public.payment_refunds set status='processed' where amount=120;
select pg_temp.check_true((select cancellation_refund_status is null from public.calendar where id=3),'early callback cannot close a batch');
update public.calendar set cancellation_refund_status='complete' where id in (3,4,5);
select pg_temp.check_true((select cancellation_refund_status='needs_attention' from public.calendar where id=3),'manual refund blocks archive');
select pg_temp.check_true((select cancellation_refund_status='needs_attention' from public.calendar where id=4),'unmatched paid registration blocks archive');
select pg_temp.check_true((select cancellation_refund_status='complete' from public.calendar where id=5),'no charges');
update public.payment_refunds set status='failed' where amount=120;
select id as refund from public.payment_refunds where amount=100 \gset
set local role authenticated;
set local test.actor='host';
select pg_temp.denied(format('select public.confirm_manual_cancellation_refund(3,%L,100,''ref'')',:'refund'),'Only an active');
set local test.actor='admin';
select pg_temp.denied(format('select public.confirm_manual_cancellation_refund(4,%L,100,''ref'')',:'refund'),'details changed');
select pg_temp.denied(format('select public.confirm_manual_cancellation_refund(3,%L,99,''ref'')',:'refund'),'details changed');
select public.confirm_manual_cancellation_refund(3,:'refund',100,'EFT 123');
select pg_temp.denied(format('select public.confirm_manual_cancellation_refund(3,%L,100,''ref'')',:'refund'),'details changed');
reset role;
select pg_temp.check_true((select cancellation_refund_status='needs_attention' from public.calendar where id=3),'failed online leg still blocks archive');
select pg_temp.check_true((select payment_status='refunded' and refund_amount=100 from public.event_registrations where division='eft'),'EFT repayment confirmed');
update public.payment_refunds set status='processing' where amount=120;
select pg_temp.check_true((select cancellation_refund_status='processing' from public.calendar where id=3),'retry underway');
update public.payment_refunds set status='processed' where amount=120;
select pg_temp.check_true((select event_status='cancelled' and cancellation_refund_status='complete' from public.calendar where id=3),'all cleared, can archive');
\ir ../supabase/migrations/20261220122151_historical_organiser_payment.sql
\ir historicalOrganiserPayment.sql
rollback;
