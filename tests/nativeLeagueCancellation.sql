\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database() not in ('fourm_native_league_cancellation_test','fourm_native_club_league_refunds_test',
    'fourm_native_club_league_checkout_guard_test')
    or to_regclass('public.calendar') is not null then
    raise exception 'Use one of the explicitly named empty disposable native league cancellation databases';
  end if;
end $$;
\ir nativeClubLeagueFees.sql
\ir ../supabase/migrations/20260803_player_schedule_events.sql
alter table public.calendar add column featured_event boolean default true,add column featured_result boolean default true,
  add column is_spotlight boolean default true;
\ir ../supabase/migrations/20260824_event_cancellation.sql
\ir ../supabase/migrations/20261203100100_native_league_cancellation.sql

create function pg_temp.league_actor(p_email text,p_id integer) returns void language plpgsql as $$
begin
  perform set_config('club_score.email',p_email||'@example.invalid',false);
  perform set_config('club_fee.actor',md5(p_id::text)::uuid::text,false);
end $$;

insert into auth.users(id,email) values
 ('50000000-0000-4000-8000-000000000004','player-4@example.invalid'),
 ('50000000-0000-4000-8000-000000000005','player-5@example.invalid'),
 ('50000000-0000-4000-8000-000000000007','player-7@example.invalid');
insert into public.calendar(id,organisation_id,event_name,allow_payments) values
  (9007199254740997,'aaaaaaaa-1111-4111-8111-111111111111','Large Team League',true),
  (931,'aaaaaaaa-1111-4111-8111-111111111111','Completed Team League',true),
  (932,'aaaaaaaa-1111-4111-8111-111111111111','Completed Club League',true),
  (933,'aaaaaaaa-1111-4111-8111-111111111111','Legacy League',true),
  (934,'aaaaaaaa-1111-4111-8111-111111111111','Already Closed',false),
  (935,'aaaaaaaa-1111-4111-8111-111111111111','Parallel Team League',false);
update public.calendar set event_status='cancelled' where id=934;
insert into private.native_team_leagues(event_id,revision,state,signup_configured,signup_open,teams,fixtures) values
  (9007199254740997,8,'published',true,true,'[]','[{"id":"fixture","games":[{"winner":"home","score":"6-4"}]}]'),
  (931,5,'completed',true,false,'[]','[{"id":"season-final","games":[{"winner":"away","score":"6-2"}]}]'),
  (934,1,'draft',true,false,'[]','[]'),(935,1,'draft',true,false,'[]','[]');
insert into private.native_team_league_registration_requests(id,event_id,player_id,player_name,team_id,team_name,status,revision) values
  (md5('team-pending')::uuid,9007199254740997,1,'Private Name One',md5('team')::uuid,'Team','pending',2),
  (md5('team-approved')::uuid,9007199254740997,2,'Private Name Two',md5('team')::uuid,'Team','approved',3),
  (md5('team-declined')::uuid,9007199254740997,3,'Private Name Three',md5('team')::uuid,'Team','declined',6);
insert into private.native_club_leagues(event_id,revision,promote_count,rounds,published_revision,published_promote_count)
  values(932,1,1,'[{"number":1,"state":"completed","pools":[{"standings":[{"points":4}]}]}]',1,1);

-- Reuse the real, successfully settled first-round fee above. Start a second
-- round with independent successful, started, unstarted and unpaid amounts.
update private.native_club_leagues set
  rounds=jsonb_set(rounds,'{0,state}','"completed"')||'[{"number":2,"state":"draft","pools":[]}]',
  revision=revision+1,published_revision=revision+1
where event_id=921;
create temporary table saved_club_lifecycle as
  select s.rounds,(select to_jsonb(r) from private.native_club_signup_requests r where r.id=:'doubles_request') as request
  from private.native_club_leagues s where s.event_id=921;
insert into private.native_club_signup(event_id,round_number,entry_size,is_open) values (921,2,1,true);
insert into private.native_club_signup_requests(id,event_id,round_number,player_id,partner_id,players,status) values
  (md5('club-started')::uuid,921,2,4,null,'[{"id":"4"}]','approved'),
  (md5('club-unstarted')::uuid,921,2,5,null,'[{"id":"5"}]','approved'),
  (md5('club-due')::uuid,921,2,6,null,'[{"id":"6"}]','approved'),
  (md5('club-paid')::uuid,921,2,7,null,'[{"id":"7"}]','approved'),
  (md5('club-pending')::uuid,921,2,8,null,'[{"id":"8"}]','pending'),
  (md5('club-invited')::uuid,921,2,9,10,'[{"id":"9"},{"id":"10"}]','invited');
insert into private.native_club_time_proposals(event_id,round_number,fixture_id,revision,side,status,starts_at,base_booking) values
  (921,1,md5('past-fixture')::uuid,9,'home','closed',clock_timestamp(),'[null,null,null]'),
  (921,2,md5('current-fixture')::uuid,2,'home','agreed',clock_timestamp(),'[null,null,null]');
insert into public.event_registrations(id,event_id,email,status,payment_status) values
  (md5('legacy-current')::uuid,921,'legacy-customer@example.invalid','registered','paid'),
  (md5('legacy-archived')::uuid,921,'legacy-archive@example.invalid','withdrawn','paid');
insert into public.player_schedule_events(event_id,user_email) values
  (921,'home@example.invalid'),(921,'away@example.invalid'),(9007199254740997,'team@example.invalid'),
  (932,'previous@example.invalid');
update private.event_paystack_routes set paused=false where event_id=921;

do $$begin
  assert (select relrowsecurity from pg_class where oid='private.native_league_cancellations'::regclass);
  assert not has_table_privilege('authenticated','private.native_league_cancellations','SELECT');
  assert not has_table_privilege('service_role','private.native_league_cancellations','INSERT');
  assert not has_function_privilege('anon','public.review_native_league_cancellation(bigint,uuid)','EXECUTE');
  assert not has_function_privilege('service_role','public.confirm_native_league_cancellation(bigint,text,text,uuid)','EXECUTE');
end $$;
set role authenticated;
select pg_temp.league_actor('owner',1);
select public.issue_native_club_league_fee(921,md5('club-started')::uuid,1,4,14000)->>'id' as current_started_fee \gset
select public.issue_native_club_league_fee(921,md5('club-unstarted')::uuid,1,5,15000)->>'id' as current_unstarted_fee \gset
select public.issue_native_club_league_fee(921,md5('club-due')::uuid,1,6,16000)->>'id' as current_due_fee \gset
select public.issue_native_club_league_fee(921,md5('club-paid')::uuid,1,7,17000)->>'id' as current_paid_fee \gset
reset role;
set role service_role;
select public.prepare_native_club_league_checkout(:'current_started_fee','50000000-0000-4000-8000-000000000004',
  'player-4@example.invalid',true)->>'reference' as current_started_reference \gset
select public.prepare_native_club_league_checkout(:'current_unstarted_fee','50000000-0000-4000-8000-000000000005',
  'player-5@example.invalid',true)->>'reference' as current_unstarted_reference \gset
select public.prepare_native_club_league_checkout(:'current_paid_fee','50000000-0000-4000-8000-000000000007',
  'player-7@example.invalid',true)->>'reference' as current_paid_reference \gset
select pg_temp.expect_fee(public.begin_native_club_league_checkout(:'current_paid_reference'),'newest-round paid checkout begins');
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'current_paid_reference',
  pg_temp.club_fee_gateway(:'current_paid_reference',17000))->>'status'='paid','newest-round payment is settled exactly');
reset role;

set role authenticated;
select pg_temp.league_actor('owner',1);
select pg_temp.expect_signup_error('select public.review_native_league_cancellation(921)','42501','%organisation%');
select pg_temp.expect_signup_error(
  $$select public.review_native_league_cancellation(921,'bbbbbbbb-2222-4222-8222-222222222222')$$,
  '42501','%Current league organisation%' );
select pg_temp.expect_signup_error(
  $$select public.review_native_league_cancellation(933,'aaaaaaaa-1111-4111-8111-111111111111')$$,
  'P0002','%no native league season%');
select pg_temp.expect_fee(
  public.review_native_league_cancellation(931,'aaaaaaaa-1111-4111-8111-111111111111') @>
    '{"state":"blocked","kind":"team","round":null,"reviewToken":null}'
  and public.review_native_league_cancellation(932,'aaaaaaaa-1111-4111-8111-111111111111') @>
    '{"state":"blocked","kind":"club","round":1,"reviewToken":null,"paidFees":0}'
  and public.review_native_league_cancellation(934,'aaaaaaaa-1111-4111-8111-111111111111') @>
    '{"state":"blocked","kind":"team","reviewToken":null}', 'completed leagues and prior generic cancellation are blocked');
select pg_temp.expect_fee(
  public.review_native_league_cancellation(921,'aaaaaaaa-1111-4111-8111-111111111111') @>
    '{"state":"ready","kind":"club","round":2,"approvedEntries":4,"pendingEntries":2,"paidFees":1,"startedFees":0,"legacyEntries":1}',
  'review counts exact active round and flags legacy entries independently');
select public.review_native_league_cancellation(921,'aaaaaaaa-1111-4111-8111-111111111111')->>'reviewToken' as before_checkout \gset
select pg_temp.league_actor('staff',3);
select pg_temp.expect_signup_error(
  $$select public.review_native_league_cancellation(921,'aaaaaaaa-1111-4111-8111-111111111111')$$,
  '42501','%owner or administrator%');
select pg_temp.league_actor('expired',4);
select pg_temp.expect_signup_error(
  $$select public.review_native_league_cancellation(921,'aaaaaaaa-1111-4111-8111-111111111111')$$,
  '42501','%active organiser%');
select pg_temp.league_actor('foreign',5);
select pg_temp.expect_signup_error(
  $$select public.review_native_league_cancellation(921,'bbbbbbbb-2222-4222-8222-222222222222')$$,
  '42501','%outside the reviewed organisation%');
reset role;

set role service_role;
select pg_temp.expect_fee(public.begin_native_club_league_checkout(:'current_started_reference'),'expense can start before cancellation');
reset role;
set role authenticated;
select pg_temp.league_actor('owner',1);
select pg_temp.expect_signup_error(format(
  $$select public.confirm_native_league_cancellation(921,%L,null,'aaaaaaaa-1111-4111-8111-111111111111')$$,
  :'before_checkout'),'40001','%payment evidence changed%');
select public.review_native_league_cancellation(921,'aaaaaaaa-1111-4111-8111-111111111111')->>'reviewToken' as club_token \gset
select pg_temp.league_actor('admin',2);
select pg_temp.expect_signup_error(format(
  $$select public.confirm_native_league_cancellation(921,%L,null,'aaaaaaaa-1111-4111-8111-111111111111')$$,
  :'club_token'),'40001','%payment evidence changed%');
reset role;

-- Concurrent provider initiation on a merely reserved fee must wait for the
-- exact league cancellation. It never starts after the Calendar lock releases.
select set_config('fixture.club_token',:'club_token',false);
select set_config('fixture.unstarted_reference',:'current_unstarted_reference',false);
do $$declare
  conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  v_receipt jsonb;
  follower_pid integer; blocked boolean:=false;
begin
  perform dblink_connect('league_canceller',conn);
  perform dblink_connect('league_init',conn);
  select pid into follower_pid from dblink('league_init','select pg_backend_pid()') t(pid integer);
  perform dblink_exec('league_canceller','begin');
  perform dblink_exec('league_canceller','set local role authenticated');
  perform dblink_exec('league_canceller',$q$set local club_score.email='owner@example.invalid'$q$);
  perform dblink_exec('league_canceller',format('set local club_fee.actor=%L',md5('1')::uuid));
  select receipt into v_receipt from dblink('league_canceller',format(
    $q$select public.confirm_native_league_cancellation(921,%L,' Rain disruption ','aaaaaaaa-1111-4111-8111-111111111111')$q$,
    current_setting('fixture.club_token'))) t(receipt jsonb);
  assert v_receipt @> '{"state":"cancelled","round":2,"reason":"Rain disruption","paidFees":1,"startedFees":1,"legacyEntries":1}';
  perform dblink_exec('league_init','set role service_role');
  assert dblink_send_query('league_init',format('select public.begin_native_club_league_checkout(%L)',current_setting('fixture.unstarted_reference')))=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit;end if;
    perform pg_sleep(.01);
  end loop;
  assert blocked,'Provider checkout should wait for the Calendar cancellation lock.';
  perform dblink_exec('league_canceller','commit');
  assert not (select started from dblink_get_result('league_init') t(started boolean));
  perform dblink_disconnect('league_canceller');
  perform dblink_disconnect('league_init');
end $$;

select pg_temp.expect_fee(
  (select event_status='cancelled' and cancelled_at is not null and cancelled_by='owner@example.invalid'
    and cancellation_reason='Rain disruption' and cancellation_refund_status='needs_attention'
    and not allow_payments and not featured_event and not featured_result and not is_spotlight
    from public.calendar where id=921)
  and (select receipt->>'cancelledAt' is not null and league_kind='club' and round_number=2
    from private.native_league_cancellations where event_id=921)
  and (select rounds=(select rounds from saved_club_lifecycle) from private.native_club_leagues where event_id=921)
  and (select to_jsonb(r)=(select request from saved_club_lifecycle)
    from private.native_club_signup_requests r where r.id=:'doubles_request')
  and (select status='success' from public.payments where reference=:'doubles_reference')
  and (select status='success' from public.payments where reference=:'current_paid_reference')
  and (select status='registered' and payment_status='paid' from public.event_registrations where id=md5('legacy-current')::uuid),
  'closing the league preserves published results, earlier requests and payments and exact legacy registration');
select pg_temp.expect_fee(
  (select not is_open and revision=2 from private.native_club_signup where event_id=921 and round_number=2)
  and (select count(*)=6 from private.native_club_signup_requests where event_id=921 and round_number=2 and status='withdrawn' and revision=2)
  and (select status='closed' and revision=3 from private.native_club_time_proposals where event_id=921 and round_number=2)
  and (select status='closed' and revision=9 from private.native_club_time_proposals where event_id=921 and round_number=1)
  and not exists(select 1 from public.player_schedule_events where event_id=921)
  and exists(select 1 from public.player_schedule_events where event_id=932), 'retire approvals, invites and schedules only in the applicable scope');
select pg_temp.expect_fee(
  (select status='void' from private.native_club_league_fees where id=:'current_due_fee')
  and (select status='void' from private.native_club_league_fees where id=:'current_unstarted_fee')
  and (select status='cancelled' from public.payments where reference=:'current_unstarted_reference')
  and (select status='pending' from private.native_club_league_fees where id=:'current_started_fee'),
  'void due and reserved but unstarted Club fees while preserving the in-progress checkout');
set role service_role;
select pg_temp.expect_fee(
  public.confirm_native_club_league_checkout(:'current_started_reference',
    pg_temp.club_fee_gateway(:'current_started_reference',14000))->>'status'='review',
  'a real late successful settlement is saved for exact finance review');
reset role;
select pg_temp.expect_fee(
  (select status='success' and metadata->>'club_fee_review_required'='true'
    from public.payments where reference=:'current_started_reference')
  and (select cancellation_refund_status='needs_attention' from public.calendar where id=921)
  and not exists(select 1 from public.payment_refunds),'cancellation preserves verified obligations rather than fabricating refunds');

set role authenticated;
select pg_temp.league_actor('owner',1);
select pg_temp.expect_fee(
  public.confirm_native_league_cancellation(921,:'club_token','Rain disruption','aaaaaaaa-1111-4111-8111-111111111111')
    =public.review_native_league_cancellation(921,'aaaaaaaa-1111-4111-8111-111111111111'),
  'exact repeat returns the frozen historical receipt even after late settlement');
select pg_temp.expect_signup_error(format(
  $$select public.confirm_native_league_cancellation(921,%L,'another reason','aaaaaaaa-1111-4111-8111-111111111111')$$,
  :'club_token'),'40001','%already cancelled%');
select pg_temp.expect_signup_error(
  $$select public.manage_native_club_league(921,3,'generate')$$,'42501','%active native%');
select pg_temp.league_actor('platform',6);
select pg_temp.expect_fee(
  public.review_native_league_cancellation(9007199254740997) @>
    '{"eventId":"9007199254740997","kind":"team","pendingEntries":1,"approvedEntries":1,"paidFees":0,"round":null,"state":"ready"}',
  'platform scope observes exact bigint and Team season approvals');
select public.review_native_league_cancellation(9007199254740997)->>'reviewToken' as previous_team_token \gset
reset role;
-- The visible totals remain the same, but this is a different reviewed list.
update private.native_team_league_registration_requests set id=md5('team-pending-replacement')::uuid
  where id=md5('team-pending')::uuid;
set role authenticated;
select pg_temp.expect_signup_error(format(
  $$select public.confirm_native_league_cancellation(9007199254740997,%L,'Unsafe courts')$$,:'previous_team_token'),
  '40001','%payment evidence changed%');
select public.review_native_league_cancellation(9007199254740997)->>'reviewToken' as team_token \gset
select pg_temp.expect_fee(
  public.confirm_native_league_cancellation(9007199254740997,:'team_token','Unsafe courts') @> '{"state":"cancelled","round":null}',
  'platform cancellation closes the exact Team season');
reset role;
select pg_temp.expect_fee(
  (select not signup_open and state='published' and revision=9
    and fixtures='[{"id":"fixture","games":[{"winner":"home","score":"6-4"}]}]'::jsonb
    from private.native_team_leagues where event_id=9007199254740997)
  and (select count(*)=2 from private.native_team_league_registration_requests where event_id=9007199254740997 and status='withdrawn')
  and (select status='declined' and revision=6 from private.native_team_league_registration_requests where id=md5('team-declined')::uuid)
  and (select cancellation_refund_status='complete' from public.calendar where id=9007199254740997)
  and not exists(select 1 from public.player_schedule_events where event_id=9007199254740997),
  'Team cancellation preserves fixtures and previous declined entry and removes schedule markers');
select pg_temp.expect_signup_error($$update public.calendar set allow_payments=true where id=921$$,
  '23514','%cannot be reopened%');
select pg_temp.expect_signup_error($$insert into public.player_schedule_events(event_id,user_email) values(921,'late@example.invalid')$$,
  '23514','%cannot be added to a schedule%');
update public.calendar set event_name='Updated display name' where id=921;
select pg_temp.expect_fee((select receipt->>'eventName'='Club Doubles' from private.native_league_cancellations where event_id=921),
  'later metadata edits cannot change the recorded cancellation receipt');

\echo Native league cancellation lifecycle checks passed.
