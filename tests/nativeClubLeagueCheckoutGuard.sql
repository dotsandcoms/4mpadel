\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_native_club_league_checkout_guard_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_native_club_league_checkout_guard_test database';
  end if;
end $$;
\ir nativeLeagueCancellation.sql
\ir ../supabase/migrations/20261203100400_guard_cancelled_club_league_checkout.sql

insert into public.calendar(id,organisation_id,event_name,payment_method,allow_payments,paystack_subaccount_checkout)
values (941,'aaaaaaaa-1111-4111-8111-111111111111','Checkout timing','platform',true,true),
  (942,'aaaaaaaa-1111-4111-8111-111111111111','Unverified settlement','platform',true,true);
insert into private.event_paystack_routes(event_id,organisation_id) values
  (941,'aaaaaaaa-1111-4111-8111-111111111111'),(942,'aaaaaaaa-1111-4111-8111-111111111111');
set role authenticated;
select pg_temp.league_actor('owner',1);
select pg_temp.signup_admin(941,'configure','{"entrySize":1,"open":true}');
select pg_temp.signup_admin(942,'configure','{"entrySize":1,"open":true}');
reset role;
insert into private.native_club_signup_requests(id,event_id,round_number,player_id,players,status) values
  (md5('racing-link')::uuid,941,1,4,'[{"id":"4"}]','approved'),
  (md5('stored-link')::uuid,941,1,5,'[{"id":"5"}]','approved'),
  (md5('settlement-review')::uuid,942,1,7,'[{"id":"7"}]','approved');

set role authenticated;
select public.issue_native_club_league_fee(941,md5('racing-link')::uuid,1,4,14000)->>'id' as racing_fee \gset
select public.issue_native_club_league_fee(941,md5('stored-link')::uuid,1,5,15000)->>'id' as stored_fee \gset
select public.issue_native_club_league_fee(942,md5('settlement-review')::uuid,1,7,17000)->>'id' as reviewed_fee \gset
reset role;
set role service_role;
select public.prepare_native_club_league_checkout(:'racing_fee','50000000-0000-4000-8000-000000000004',
  'player-4@example.invalid',true)->>'reference' as racing_reference \gset
select public.prepare_native_club_league_checkout(:'stored_fee','50000000-0000-4000-8000-000000000005',
  'player-5@example.invalid',true)->>'reference' as stored_reference \gset
select public.prepare_native_club_league_checkout(:'reviewed_fee','50000000-0000-4000-8000-000000000007',
  'player-7@example.invalid',true)->>'reference' as reviewed_reference \gset
select pg_temp.expect_fee(public.begin_native_club_league_checkout(:'racing_reference')
  and public.begin_native_club_league_checkout(:'stored_reference')
  and public.begin_native_club_league_checkout(:'reviewed_reference'),'begin three separate fixture checkouts');
select pg_temp.expect_fee(public.save_native_club_league_checkout_url(:'stored_reference','https://checkout.paystack.com/storedCard')
  @> '{"authorizationUrl":"https://checkout.paystack.com/storedCard","verified":false}', 'active event still saves a safe provider link');
reset role;

set role authenticated;
select public.review_native_league_cancellation(941,'aaaaaaaa-1111-4111-8111-111111111111')->>'reviewToken' as guard_token \gset
reset role;
select set_config('fixture.racing_reference',:'racing_reference',false);
select set_config('fixture.guard_token',:'guard_token',false);
do $$declare
  conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  follower_pid integer; blocked boolean:=false;
begin
  perform dblink_connect('guard_canceller',conn);
  perform dblink_connect('guard_saver',conn);
  select pid into follower_pid from dblink('guard_saver','select pg_backend_pid()') t(pid integer);
  perform dblink_exec('guard_canceller','begin');
  perform dblink_exec('guard_canceller','set local role authenticated');
  perform dblink_exec('guard_canceller',$q$set local club_score.email='owner@example.invalid'$q$);
  perform dblink_exec('guard_canceller',format('set local club_fee.actor=%L',md5('1')::uuid));
  assert (select result from dblink('guard_canceller',format(
    $q$select public.confirm_native_league_cancellation(941,%L,null,'aaaaaaaa-1111-4111-8111-111111111111')$q$,
    current_setting('fixture.guard_token'))) t(result jsonb)) @> '{"state":"cancelled","startedFees":2}';
  perform dblink_exec('guard_saver','set role service_role');
  assert dblink_send_query('guard_saver',format(
    $q$select public.save_native_club_league_checkout_url(%L,'https://checkout.paystack.com/lateCard')$q$,
    current_setting('fixture.racing_reference')))=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit;end if;
    perform pg_sleep(.01);
  end loop;
  assert blocked,'The checkout URL worker must wait for the Calendar cancellation.';
  perform dblink_exec('guard_canceller','commit');
  assert (select result from dblink_get_result('guard_saver') t(result jsonb))
    @> '{"authorizationUrl":null,"status":"pending","verified":false}';
  perform dblink_disconnect('guard_canceller');
  perform dblink_disconnect('guard_saver');
end $$;
select pg_temp.expect_fee((select authorization_url is null from private.native_club_league_fees where id=:'racing_fee')
  and (select authorization_url='https://checkout.paystack.com/storedCard'
    from private.native_club_league_fees where id=:'stored_fee'),
  'unreleased URL never reaches storage and existing link remains in audit records');

set role service_role;
select pg_temp.expect_fee(
  public.get_native_club_league_checkout(:'stored_fee','50000000-0000-4000-8000-000000000004',
    'player-4@example.invalid') is null
  and public.get_native_club_league_checkout(:'stored_fee','50000000-0000-4000-8000-000000000005',
    'player-5@example.invalid') @> '{"authorizationUrl":null,"verified":false}'
  and public.get_native_club_league_checkout_by_reference(:'stored_reference') @> '{"authorizationUrl":null,"verified":false}'
  and public.save_native_club_league_checkout_url(:'stored_reference','https://checkout.paystack.com/storedCard') @>
    '{"authorizationUrl":null,"verified":false}', 'stored link stays closed and only the original payer may verify');
select pg_temp.expect_signup_error(
  format('select public.confirm_native_club_league_checkout(%L,%L)',:'racing_reference',
    pg_temp.club_fee_gateway(:'racing_reference',13999)),'22023','%does not match%');
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'racing_reference',
  pg_temp.club_fee_gateway(:'racing_reference',14000)) @> '{"status":"review","verified":true}',
  'late successful payment is verified and recorded without reviving entry');
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'reviewed_reference',
  pg_temp.club_fee_gateway(:'reviewed_reference',17000,'ACCT_wrong')) @> '{"status":"review","verified":false}',
  'a split mismatch marks review while funds are still unverified');
select pg_temp.expect_fee(public.get_native_club_league_checkout_by_reference(:'reviewed_reference')
  @> '{"status":"review","verified":false}', 'the service look-up distinguishes unverified review');
reset role;
select pg_temp.expect_fee((select status='pending' from public.payments where reference=:'reviewed_reference')
  and (select status='withdrawn' from private.native_club_signup_requests where id=md5('racing-link')::uuid),
  'no ineligible payment is marked successful and late settlement changes no signup');
set role service_role;
select pg_temp.expect_fee(public.confirm_native_club_league_checkout(:'reviewed_reference',
  pg_temp.club_fee_gateway(:'reviewed_reference',17000)) @> '{"status":"paid","verified":true}',
  'the review state can settle once exact split evidence arrives');
select pg_temp.expect_fee(public.get_native_club_league_checkout_by_reference(:'reviewed_reference')
  @> '{"status":"paid","verified":true}', 'subsequent look-up returns exact settled evidence');
reset role;

\echo Native Club League checkout cancellation guard checks passed.
