\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_permission_boundary_test' or to_regclass('pg_temp.checks') is null then
    raise exception 'Run after the paid checkout fixture in the same disposable database session';
  end if;
end $$;
reset role;
select set_config('request.jwt.claims','{}',false);
\ir ../mobile/supabase/migrations/20261111055630_preserve_legacy_own_registration_retries.sql
\ir ../supabase/migrations/20261027072037_registration_withdrawn_partner_reentry.sql

-- Reuse the full existing checkout and payment fixture. Set up only the
-- additional source dependencies needed for exact native league claims.
alter table public.players add primary key(id);
update public.players set account_type='player' where id in (1,2,3);
insert into public.players(id,name,email,approved,account_type) values
 (4,'Player Four','actor4@example.test',true,'player');
create table public.draws(event_id bigint,status text);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202080000_native_team_league_captain_lineups.sql
\ir ../supabase/migrations/20261202083000_native_team_league_registration.sql
\ir ../supabase/migrations/20261202100000_native_team_league_draft_rosters.sql
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql
\ir ../supabase/migrations/20261202110000_native_team_league_pools.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql
\ir ../supabase/migrations/20261203000000_native_club_league.sql

begin;
update public.commerce_config set event_fee_percent=0;
insert into public.calendar(id,event_name,is_manual,is_league,is_visible,sanction_status,payment_method,allow_payments,
  start_date,end_date,registration_opens_at,registration_closes_at,entry_fee,weekly_payment_policy)
select id,'Isolated club signup '||id,true,id<>706,true,'approved',
  case when id=703 or id=706 then 'free' else 'platform' end,id<>703 and id<>706,
  current_date+3,current_date+6,now()-interval '1 day',now()+interval '2 days',
  case when id=703 or id=706 then 0 else 100 end,'allow_reserve'
from generate_series(701,706) as e(id);
update public.calendar set is_visible=false where id=704;
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,license_required)
select ('60000000-0000-0000-0000-'||lpad(id::text,12,'0'))::uuid,id,'Open',
  case when id=703 or id=706 then 0 else 100 end,15,false
from generate_series(701,706) as e(id);

create function pg_temp.signup_cart(p_event bigint,p_email text,p_owner text default null)
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('event_id',p_event,
    'division_id','60000000-0000-0000-0000-'||lpad(p_event::text,12,'0'),'division','Open',
    'email',p_email,'full_name',p_email,'registered_by',coalesce(p_owner,p_email),
    'partner_email',case when p_owner is not null then p_owner end,'payment_method','platform'))
$$;
create function pg_temp.signup_pay(p_event bigint,p_player bigint,p_reference text)
returns void language sql as $$
  insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
  values(p_player,p_event,100,'processing','event_entry_fee',p_reference,
    jsonb_build_object('source','manual_event','registrant_email','actor'||p_player||'@example.test',
      'covers',jsonb_build_array(jsonb_build_object('type','entry','email','actor'||p_player||'@example.test','division','Open')),
      'registration_rows',pg_temp.signup_cart(p_event,'actor'||p_player||'@example.test')))
$$;
create function pg_temp.expect_club_signup_denied(p_query text,p_label text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when insufficient_privilege then
    if sqlerrm='Club League entries are managed by the organiser.' then
      perform pg_temp.expect(true,p_label); return;
    end if;
    raise;
  end;
  raise exception 'FAIL: % was accepted',p_label;
end $$;

-- Capture originals before claiming their events.
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method,status)
values
 (702,'60000000-0000-0000-0000-000000000702','Open','actor1@example.test','Saved unpaid entrant','actor1@example.test','pending','eft','registered'),
 (703,'60000000-0000-0000-0000-000000000703','Open','actor1@example.test','Saved free entrant','actor1@example.test','paid','free','registered'),
 (703,'60000000-0000-0000-0000-000000000703','Open','actor3@example.test','Withdrawn entrant','actor3@example.test','paid','free','withdrawn');
set role authenticated;
select pg_temp.identity(1);
select public.reserve_event_registration_places(pg_temp.signup_cart(701,'actor1@example.test'));
select pg_temp.signup_pay(701,1,'club-paid-before-claim');
select public.reserve_event_registration_places(pg_temp.signup_cart(702,'actor2@example.test','actor1@example.test'));
select pg_temp.identity(3);
select public.reserve_event_registration_places(pg_temp.signup_cart(702,'actor3@example.test'));
reset role;
select set_config('request.jwt.claims','{}',false);
update private.event_checkout_holds set expires_at=now()-interval '1 minute' where event_id=702 and email='actor3@example.test';
create temp table original_club_hold as
select payment_id,expires_at from private.event_checkout_holds where event_id=701 and email='actor1@example.test';

create function pg_temp.club_claim_setup() returns jsonb language sql as $$
  select '{"promoteCount":0,"pools":[{"id":"20000000-1111-4111-8111-000000000001","name":"Private pool","entries":[
      {"id":"20000000-1111-4111-8111-000000000002","playerIds":["1","2"]},
      {"id":"20000000-1111-4111-8111-000000000003","playerIds":["3","4"]}
    ]}]}'::jsonb
$$;
set role authenticated;
select pg_temp.identity(9);
select public.manage_native_club_league(id,0,'save_setup',pg_temp.club_claim_setup()) from generate_series(701,704) id;
reset role;
select set_config('request.jwt.claims','{}',false);

-- Seed normal Team League policy and retain its exact old JSON for comparison.
insert into private.native_team_leagues(event_id,revision,state,teams,rules,fixtures,signup_configured,signup_open)
values(705,1,'draft','[{"id":"20000000-1111-4111-8111-000000000005","name":"Team East"},{"id":"20000000-1111-4111-8111-000000000006","name":"Team West"}]',
  '{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}','[]',true,true);
create temp table original_team_signup as select public.get_public_native_team_league_registration(705) response;
grant select on original_team_signup to anon;
\ir ../supabase/migrations/20261203030000_native_club_league_signup_guard.sql

set role anon;
select pg_temp.expect(public.get_public_native_team_league_registration(701) =
  '{"eventId":701,"format":"club","open":false,"teams":[]}'::jsonb,'claimed draft returns only exact closed signup marker');
select pg_temp.expect(public.get_public_native_club_league(701) is null,'closed marker does not release private rounds');
select pg_temp.expect(public.get_public_native_team_league_registration(704) is null,'hidden claim stays private');
select pg_temp.expect(public.get_public_native_team_league_registration(706) is null,'ordinary event keeps no native signup marker');
select pg_temp.expect((select response=public.get_public_native_team_league_registration(705) and response->'open'='true'
  and not(response?'format') from original_team_signup),'released Team League client retains exact response');
reset role;

set role authenticated;
select pg_temp.identity(2);
select pg_temp.expect_club_signup_denied($Q$select public.reserve_event_registration_places(pg_temp.signup_cart(701,'actor2@example.test'))$Q$,
  'fresh own hold is refused for claimed club');
select pg_temp.expect_club_signup_denied($Q$select pg_temp.signup_pay(701,2,'club-new-gateway-payment')$Q$,
  'fresh pending gateway payment is refused before money can be collected');
select pg_temp.expect_club_signup_denied($Q$select public.reserve_event_registration_places(pg_temp.signup_cart(702,'actor2@example.test'))$Q$,
  'foreign checkout cannot be reassigned to the entrant');
select pg_temp.expect_club_signup_denied($Q$select public.register_event_pay_later(pg_temp.signup_cart(701,'actor2@example.test'))$Q$,
  'generic register now pay later cannot add a Club League entrant');
select pg_temp.expect_club_signup_denied($Q$
  insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
  values(703,'60000000-0000-0000-0000-000000000703','Open','actor2@example.test','Blocked','actor2@example.test','paid','free')
$Q$,'fresh direct free registration is refused');
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
values(706,'60000000-0000-0000-0000-000000000706','Open','actor2@example.test','Control','actor2@example.test','paid','free');
select pg_temp.expect((select payment_status='paid' from public.event_registrations where event_id=706 and email='actor2@example.test'),
  'an ordinary event still accepts free entries');
select pg_temp.identity(3);
select pg_temp.expect_club_signup_denied($Q$select public.reserve_event_registration_places(pg_temp.signup_cart(702,'actor3@example.test'))$Q$,
  'expired pre-claim hold cannot turn into a new booking');
select pg_temp.expect_club_signup_denied($Q$update public.event_registrations set status='registered' where event_id=703 and email='actor3@example.test'$Q$,
  'legacy withdrawn entry cannot be revived after claim');
select pg_temp.identity(1);
select pg_temp.expect_club_signup_denied($Q$
  insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
  values(703,'60000000-0000-0000-0000-000000000703','Open','ACTOR1@example.test','Different key','actor1@example.test','paid','free')
  on conflict(event_id,email,division) do update set full_name=excluded.full_name
$Q$,'a case-variant cannot create a second physical registration key');
insert into public.event_registrations(event_id,division_id,division,email,full_name,registered_by,payment_status,payment_method)
values(703,'60000000-0000-0000-0000-000000000703','Open','actor1@example.test','Retried free entry','actor1@example.test','paid','free')
on conflict(event_id,email,division) do update set full_name=excluded.full_name;
select pg_temp.expect((select count(*)=1 and min(full_name)='Retried free entry' from public.event_registrations where event_id=703 and email='actor1@example.test'),
  'exact same-key retry updates the existing free registration');
select public.reserve_event_registration_places(pg_temp.signup_cart(701,'actor1@example.test'));
select pg_temp.expect_club_signup_denied($Q$select pg_temp.signup_pay(701,1,'club-retry-with-different-payment')$Q$,
  'retry cannot overwrite a bound pre-claim payment');
select public.reserve_event_registration_places(pg_temp.signup_cart(702,'actor2@example.test','actor1@example.test'));
select pg_temp.expect((public.register_event_pay_later(pg_temp.signup_cart(702,'actor2@example.test','actor1@example.test'))#>>'{0,payment_status}')='pending',
  'the same owner can complete an active pre-claim pay-later hold');
select pg_temp.signup_pay(702,1,'club-existing-balance');
select pg_temp.expect(public.event_checkout_state('club-paid-before-claim')->>'state'='awaiting_payment',
  'pre-claim payment remains bound and awaiting payment');

-- A worker cannot reserve fresh generic paid capacity but can settle verified
-- money and reconcile already authorised checkouts using the unchanged RPC.
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
select pg_temp.expect_club_signup_denied($Q$select pg_temp.signup_pay(701,2,'club-new-gateway-worker-payment')$Q$,
  'worker-created new checkout also cannot take Club League entries');
update public.payments set status='success' where reference in ('club-paid-before-claim','club-existing-balance');
select pg_temp.expect((public.finalize_paid_event_checkout((select id from public.payments where reference='club-paid-before-claim'))->>'persisted')::boolean,
  'verified pre-claim payment persists the original entry');
select pg_temp.expect((public.finalize_paid_event_checkout((select id from public.payments where reference='club-existing-balance'))->>'persisted')::boolean,
  'verified balance payment preserves the existing registration');
select pg_temp.expect(not (public.finalize_paid_event_checkout((select id from public.payments where reference='club-paid-before-claim'))->>'persisted')::boolean,
  'finalization retry stays idempotent after club claim');
reset role;
select set_config('request.jwt.claims','{}',false);
select pg_temp.expect((select count(*)=2 and bool_and(payment_status='paid' and status='registered') from public.event_registrations
  where event_id in(701,702) and email='actor1@example.test'),'only the original verified paid registrations settle');
select pg_temp.expect((select h.payment_id=o.payment_id and h.expires_at=o.expires_at
  from private.event_checkout_holds h cross join original_club_hold o where h.event_id=701 and h.email='actor1@example.test'),
  'pre-claim retry never replaces checkout ID or extends its expiry');
select pg_temp.expect(not exists(select 1 from public.payments where reference in('club-new-gateway-payment','club-new-gateway-worker-payment','club-retry-with-different-payment')),
  'blocked checkout left no payment ledger row');
select 'Native Club signup guard DB: '||count(*)||' combined assertions passed' from checks;
rollback;
