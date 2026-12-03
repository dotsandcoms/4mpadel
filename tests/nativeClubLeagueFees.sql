-- Extends the isolated Club League registration rehearsal in the same database.
\set ON_ERROR_STOP on
\ir nativeClubLeagueRegistration.sql

-- Exercise the installed routing and settlement functions with synthetic data.
alter table public.calendar add column event_name text,add column payment_method text,
  add column allow_payments boolean,add column organiser_interim_payments jsonb;
alter table public.event_registrations add column division_id uuid,add column division text,
  add column payment_status text,add column refund_amount numeric,add column refunded_at timestamptz,
  add column created_at timestamptz default now();
alter table public.tournament_divisions add column entry_fee numeric;
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean default false);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('club_fee.actor',true),'')::uuid
$$;
create function public.is_super_admin(text) returns boolean language sql stable as $$
  select $1='platform@example.invalid'
$$;
create function private.finance_event(p_event bigint) returns boolean language sql stable as $$
  select private.permission_actor_active() and (public.is_super_admin(auth.email()) or exists(
    select 1 from public.calendar c join public.organisation_members m on m.organisation_id=c.organisation_id
    where c.id=p_event and m.user_email=auth.email() and m.role in ('owner','admin')))
$$;
create function private.worker_write() returns boolean language sql stable as $$
  select current_setting('role',true) in ('service_role','none')
$$;
create function private.current_entry_fee(bigint,uuid,text) returns numeric language sql stable as $$
  select coalesce((select entry_fee from public.tournament_divisions where id=$2 and event_id=$1),500)
$$;
create table public.payments(
 id uuid primary key default gen_random_uuid(),player_id bigint,event_id bigint,amount numeric,currency text,
 status text,payment_type text,payment_method text,reference text unique,is_test boolean,metadata jsonb,
 created_at timestamptz default clock_timestamp()
);
create table public.payment_refunds(
 id uuid primary key default gen_random_uuid(),payment_id uuid,event_registration_id uuid,paystack_reference text,
 amount numeric,currency text,status text,reason text,metadata jsonb,processed_at timestamptz,paystack_refund_id text
);
create table public.commerce_config(id text,event_fee_percent numeric);
create table private.event_checkout_security_quotes(payment_id uuid primary key,original_amount numeric,required_amount numeric,license_amount numeric);
create schema banking_private;
create table banking_private.payout_requests(event_id bigint,amount numeric);
grant insert,update,delete,select on public.payments to authenticated;
insert into public.commerce_config values('default',2);
\ir ../supabase/migrations/20261126102552_organisation_paystack_subaccounts.sql
\ir ../supabase/migrations/20261127092020_isolate_organisation_paystack_checkout.sql
\ir ../supabase/migrations/20261203100000_native_club_league_fees.sql

create function pg_temp.expect_fee(ok boolean,message text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Club League fees: %',message; end if;
end $$;
create function pg_temp.club_fee_gateway(p_reference text,p_amount integer,p_code text default 'ACCT_clubfixture')
returns jsonb language sql as $$
  select jsonb_build_object('reference',p_reference,'amount',p_amount,'domain','test','currency','ZAR','status','success',
    'subaccount',jsonb_build_object('subaccount_code',p_code),
    'fees_split',jsonb_build_object('integration',round(p_amount*.02),'paystack',150,'subaccount',p_amount-round(p_amount*.02)-150))
$$;

insert into auth.users(id,email) values
 ('50000000-0000-4000-8000-000000000001','player-1@example.invalid'),
 ('50000000-0000-4000-8000-000000000002','player-2@example.invalid'),
 ('50000000-0000-4000-8000-000000000003','player-3@example.invalid');
insert into public.calendar(id,organisation_id,event_name,payment_method,allow_payments,registration_opens_at,registration_closes_at)
values (921,'aaaaaaaa-1111-4111-8111-111111111111','Club Doubles','platform',true,now()-interval '1 day',now()+interval '1 day'),
       (922,'aaaaaaaa-1111-4111-8111-111111111111','Club Singles','platform',true,now()-interval '1 day',now()+interval '1 day');

select pg_temp.expect_fee(
  not has_table_privilege('authenticated','private.native_club_league_fees','select')
  and not has_table_privilege('service_role','private.native_club_league_fees','insert')
  and not has_function_privilege('anon','public.get_my_native_club_league_fee(bigint)','execute')
  and not has_function_privilege('authenticated','public.confirm_native_club_league_checkout(text,jsonb)','execute')
  and has_function_privilege('service_role','public.begin_native_club_league_checkout(text)','execute'),
  'RPC-only table and distinct player, organiser and worker access');

set role authenticated;
select set_config('club_score.email','owner@example.invalid',false);
select pg_temp.signup_admin(921,'configure','{"entrySize":2,"open":true}');
select pg_temp.signup_admin(922,'configure','{"entrySize":1,"open":true}');
select set_config('club_score.email','player-1@example.invalid',false);
select pg_temp.signup_player(921,'request',2);
select set_config('club_score.email','player-2@example.invalid',false);
select pg_temp.signup_player(921,'accept');
select set_config('club_score.email','player-3@example.invalid',false);
select pg_temp.signup_player(922,'request');
select set_config('club_score.email','owner@example.invalid',false);
select (public.get_native_club_league_registration(921)#>>'{requests,0,id}') AS doubles_request \gset
select (public.get_native_club_league_registration(922)#>>'{requests,0,id}') AS singles_request \gset
select pg_temp.signup_admin(921,'approve',jsonb_build_object('id',:'doubles_request','revision',2));
select pg_temp.signup_admin(922,'approve',jsonb_build_object('id',:'singles_request','revision',1));
select pg_temp.expect_fee(public.get_native_club_league_fees(921)->'fees'='[]', 'approval never charges a fee');
select pg_temp.expect_signup_error(
  format('select public.issue_native_club_league_fee(921,%L,3,2,32100)',:'doubles_request'),
  '42501','%Paystack settlement%');
reset role;

-- The fixture pins the same real route rows the existing setup creates.
insert into private.organisation_paystack_accounts(organisation_id,code,provider_id,domain,business_name,updated_by)
values ('aaaaaaaa-1111-4111-8111-111111111111','ACCT_clubfixture',78,'test','Fixture Club',
 '50000000-0000-4000-8000-000000000001');
insert into private.event_paystack_routes(event_id,organisation_id,paused) values
 (921,'aaaaaaaa-1111-4111-8111-111111111111',true),
 (922,'aaaaaaaa-1111-4111-8111-111111111111',false);
set role authenticated;
select pg_temp.expect_signup_error(
  format('select public.issue_native_club_league_fee(921,%L,3,2,32100)',:'doubles_request'),
  '42501','%Paystack settlement%');
reset role;
update private.event_paystack_routes set paused=false where event_id=921;
insert into public.event_registrations(id,event_id,email,partner_email,status) values
 ('b0000000-0000-4000-8000-000000000021',921,'older-booking@example.invalid','player-2@example.invalid','registered');
set role authenticated;
select pg_temp.expect_signup_error(
  format('select public.issue_native_club_league_fee(921,%L,3,2,32100)',:'doubles_request'),
  '23505','%already has a booking%');
reset role;
update public.event_registrations set status='withdrawn' where event_id=921;
set role authenticated;
select pg_temp.expect_signup_error(
  format('select public.issue_native_club_league_fee(921,%L,2,2,32100)',:'doubles_request'),
  '40001','%approved Club League entry changed%');
select pg_temp.expect_signup_error(
  format('select public.issue_native_club_league_fee(921,%L,3,3,32100)',:'doubles_request'),
  '22023','%payer from the exact approved entry%');
select set_config('club_score.email','foreign@example.invalid',false);
select pg_temp.expect_signup_error(
  format('select public.issue_native_club_league_fee(921,%L,3,2,32100)',:'doubles_request'),
  '42501','%Event finance access%');
select set_config('club_score.email','owner@example.invalid',false);
select public.issue_native_club_league_fee(921,:'doubles_request',3,2,32100)->>'id' AS doubles_fee \gset
select pg_temp.expect_fee(
  public.issue_native_club_league_fee(921,:'doubles_request',3,2,32100)->>'id'=:'doubles_fee',
  'same reviewed submission is idempotent');
select pg_temp.expect_fee(public.get_native_club_league_fees(921)->'fees'->0 @>
  '{"amountCents":32100,"payerId":"2","payerName":"Fixture Player 2","entryName":"Fixture Player 1 / Fixture Player 2","status":"due"}',
  'administrator sees the exact fee and approved entrant names');

select public.issue_native_club_league_fee(922,:'singles_request',2,3,20000)->>'id' AS cancelled_fee \gset
select pg_temp.expect_fee(public.void_native_club_league_fee(922,:'cancelled_fee')->>'status'='void','unstarted fee can be waived');
select public.issue_native_club_league_fee(922,:'singles_request',2,3,21300)->>'id' AS singles_fee \gset
select pg_temp.expect_fee(:'singles_fee'<>:'cancelled_fee','corrected fee is separate from prior audit history');
select set_config('club_score.email','player-3@example.invalid',false);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) is null,'outsider cannot see the doubles fee');
select set_config('club_score.email','player-1@example.invalid',false);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) @> '{"status":"due","canPay":false}',
  'partner can see the status but cannot pay on this quote');
select set_config('club_score.email','player-2@example.invalid',false);
select set_config('club_fee.actor','50000000-0000-4000-8000-000000000002',false);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) @> '{"status":"due","canPay":true}',
  'payer can start the exact quote');
select pg_temp.expect_signup_error(
  $$insert into public.payments(reference,payment_type,metadata)
    values('CLUB-00000000-0000-0000-0000-000000000000','club_league_entry_fee','{"native_club_fee_id":"forged"}')$$,
  '42501','%verified checkout%');
reset role;

set role service_role;
select pg_temp.expect_signup_error(
  format('select public.prepare_native_club_league_checkout(%L,%L,%L,true)',
    :'doubles_fee','50000000-0000-4000-8000-000000000001','player-1@example.invalid'),
  '42501','%unavailable%');
select pg_temp.expect_signup_error(
  format('select public.prepare_native_club_league_checkout(%L,%L,%L,false)',
    :'doubles_fee','50000000-0000-4000-8000-000000000002','player-2@example.invalid'),
  '42501','%paused%');
select public.prepare_native_club_league_checkout(:'doubles_fee','50000000-0000-4000-8000-000000000002',
  'player-2@example.invalid',true)->>'reference' AS doubles_reference \gset
select pg_temp.expect_fee(public.prepare_native_club_league_checkout(:'doubles_fee','50000000-0000-4000-8000-000000000002',
  'player-2@example.invalid',true) @> jsonb_build_object('reference',:'doubles_reference','initialize',true,
    'split','{"code":"ACCT_clubfixture","retainedCents":642,"providerId":78}'::jsonb),
  'repeated preflight pins the exact Paystack split and saved total without starting a second checkout');
select pg_temp.expect_signup_error(
  format('select public.confirm_native_club_league_checkout(%L,%L)',:'doubles_reference',
    pg_temp.club_fee_gateway(:'doubles_reference',32100)), '22023','%does not match%');
select set_config('club_fee.begin_ref',:'doubles_reference',false);
reset role;
do $$declare
  conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  command text:=format('select public.begin_native_club_league_checkout(%L)',current_setting('club_fee.begin_ref'));
  follower_pid integer; blocked boolean:=false;
begin
  perform dblink_connect('fee_lead',conn);
  perform dblink_connect('fee_follow',conn);
  select pid into follower_pid from dblink('fee_follow','select pg_backend_pid()') t(pid integer);
  perform dblink_exec('fee_lead','begin');
  perform dblink_exec('fee_lead','set local role service_role');
  assert (select claimed from dblink('fee_lead',command) t(claimed boolean));
  perform dblink_exec('fee_follow','set role service_role');
  assert dblink_send_query('fee_follow',command)=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit;end if;
    perform pg_sleep(.01);
  end loop;
  assert blocked,'Parallel provider initialization did not wait for the existing claim';
  perform dblink_exec('fee_lead','commit');
  assert not (select claimed from dblink_get_result('fee_follow') t(claimed boolean));
  perform dblink_disconnect('fee_lead');
  perform dblink_disconnect('fee_follow');
end $$;
set role service_role;
select pg_temp.expect_fee(not public.begin_native_club_league_checkout(:'doubles_reference'),'repeated checkout cannot start again');
select pg_temp.expect_signup_error(
  format('select public.save_native_club_league_checkout_url(%L,%L)',:'doubles_reference',
    'https://checkout.paystack.com.example.invalid/abc'), '22023','%link verification%');
select pg_temp.expect_fee(public.save_native_club_league_checkout_url(:'doubles_reference','https://checkout.paystack.com/testclubquote')
  @> jsonb_build_object('reference',:'doubles_reference','initialize',false,'authorizationUrl','https://checkout.paystack.com/testclubquote'),
  'resumable provider URL is saved only for its exact claim');
select pg_temp.expect_signup_error(
  format('select public.confirm_native_club_league_checkout(%L,%L)',:'doubles_reference',
    pg_temp.club_fee_gateway(:'doubles_reference',32099)), '22023','%does not match%');
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'doubles_reference',
  pg_temp.club_fee_gateway(:'doubles_reference',32100,'ACCT_other'))->>'status'='review',
  'a mismatched provider settlement never marks the fee paid');
reset role;
select pg_temp.expect_fee((select status from public.payments where reference=:'doubles_reference')='pending'
  and (select paused from private.event_paystack_routes where event_id=921),'routing mismatch pauses the event and the receipt stays pending');
select pg_temp.expect_signup_error(
  format('update public.payments set status=%L where reference=%L','success',:'doubles_reference'),
  '22023','%Verify the Club League fee settlement%');
select pg_temp.expect_signup_error(
  'delete from public.calendar where id=921','23503','%Review the Club League fees%');
set role service_role;
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'doubles_reference',
  pg_temp.club_fee_gateway(:'doubles_reference',32100))->>'status'='paid',
  'correct provider settlement records successful exact payment');
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'doubles_reference',
  pg_temp.club_fee_gateway(:'doubles_reference',32100))->>'status'='paid',
  'callback and webhook repeat the same receipt');
select public.prepare_native_club_league_checkout(:'singles_fee','50000000-0000-4000-8000-000000000003',
  'player-3@example.invalid',true)->>'reference' AS unused_reference \gset
reset role;
set role authenticated;
select set_config('club_score.email','owner@example.invalid',false);
select pg_temp.expect_fee(public.get_native_club_league_fees(922)->'fees'->0 @> '{"status":"pending","canVoid":true}',
  'unsuccessful checkout preflight leaves a reserved fee waivable');
select pg_temp.expect_fee(public.void_native_club_league_fee(922,:'singles_fee') @> '{"status":"void","canVoid":false}',
  'the organiser can waive a reservation before provider initialization');
select public.issue_native_club_league_fee(922,:'singles_request',2,3,21300)->>'id' AS replacement_fee \gset
reset role;
set role service_role;
select pg_temp.expect_fee(not public.begin_native_club_league_checkout(:'unused_reference'),'voided reservation cannot reach the provider');
select public.prepare_native_club_league_checkout(:'replacement_fee','50000000-0000-4000-8000-000000000003',
  'player-3@example.invalid',true)->>'reference' AS singles_reference \gset
select pg_temp.expect_fee(public.begin_native_club_league_checkout(:'singles_reference'),'second fee independently starts');
reset role;

set role authenticated;
select set_config('club_score.email','player-1@example.invalid',false);
select set_config('club_fee.actor','50000000-0000-4000-8000-000000000001',false);
select pg_temp.expect_fee(public.get_my_native_club_league_fee(921) @> '{"status":"paid","canPay":false}'
  and not (public.get_my_native_club_league_fee(921)?'reference'),'nonpayer never sees the reference');
select pg_temp.expect_signup_error(
  format('update public.payments set status=%L where reference=%L','refunded',:'doubles_reference'),
  '42501','%verified checkout%');
select set_config('club_score.email','owner@example.invalid',false);
select pg_temp.expect_signup_error(format('select public.void_native_club_league_fee(921,%L)',:'doubles_fee'),
  '40001','%with no checkout attempt%');
select pg_temp.signup_admin(922,'decline',jsonb_build_object('id',:'singles_request','revision',2));
reset role;

set role service_role;
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'singles_reference',
  pg_temp.club_fee_gateway(:'singles_reference',21300))->>'status'='review',
  'valid payment that arrives after its approved request is withdrawn needs review');
reset role;
select pg_temp.expect_fee(
  (select status='success' and metadata->>'club_fee_review_required'='true' from public.payments where reference=:'singles_reference')
  and (select status='declined' from private.native_club_signup_requests where id=:'singles_request')
  and (select count(*)=1 from public.event_registrations where event_id in (921,922))
  and (select count(*)=2 from public.payments where payment_type='club_league_entry_fee' and status='success')
  and (select status='cancelled' from public.payments where reference=:'unused_reference'),
  'late verified funds stay visible once and cannot recreate or mark a generic booking paid');
select 'Native Club League fee and Paystack settlement checks passed' as result;
