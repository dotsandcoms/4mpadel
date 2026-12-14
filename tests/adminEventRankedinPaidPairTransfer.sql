\ir ../supabase/migrations/20261204084537_stage_reviewed_rankedin_paid_pairs.sql

insert into public.calendar(id,event_name,slug,rankedin_id,is_manual,entry_fee)
values (97,'Paid pair staging rehearsal','paid-pair-staging','8097',false,450);
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit,is_active,rankedin_class_id,entries_close_at)
values (pg_temp.transfer_division(97),97,'4M Open',475,5,true,'9701',clock_timestamp()-interval '1 day');
insert into private.rankedin_division_link_evidence(division_id,event_id,provider_id,class_id,class_name,class_name_unique)
values (pg_temp.transfer_division(97),97,'8097','9701','RankedIn Open',true);
insert into public.tournament_participants(id,event_id,class_name,email,profile_id,is_paid,is_test,metadata,rankedin_participant_id)
select ('c0000000-0000-4000-8097-'||lpad(n::text,12,'0'))::uuid,97,'RankedIn Open',
  'player'||n||'@fixture.invalid',n,n<>2,false,
  case when n=2 then '{}'::jsonb else jsonb_build_object('payment_method','manual',
    'manual_payment_id','d0000000-0000-4000-8097-'||lpad(n::text,12,'0')) end,
  (5900+n)::text from generate_series(1,4) n;
insert into public.payments(id,event_id,reference,amount,currency,payment_type,payment_method,status,metadata,player_id,is_test)
select ('d0000000-0000-4000-8097-'||lpad(n::text,12,'0'))::uuid,97,
  'MANUAL-RANKEDIN-d0000000-1000-4000-8097-'||lpad(n::text,12,'0'),400+n,'ZAR','event_entry_fee','manual','success',
  jsonb_build_object('source','admin_rankedin_payment','participant_id','c0000000-0000-4000-8097-'||lpad(n::text,12,'0'),
    'recorded_by',pg_temp.actor_id(),'note','Recorded before tournament handover'),n,false
from unnest(array[1,3,4]) n;
create temp table paid_pair_original_payments as select * from public.payments where event_id=97;
create temp table paid_pair_original_participants as select * from public.tournament_participants where event_id=97;

create function pg_temp.paid_pair_roster() returns jsonb language sql immutable as $$
  select '{"totalPeople":4,"classes":[{"classId":"9701","totalEntries":2,"entries":[
    {"entryId":"9711","players":["R000000001","R000000002"],"guestProof":null,"guestIdentity":null},
    {"entryId":"9712","players":["R000000003","R000000004"],"guestProof":null,"guestIdentity":null}
  ]}]}'::jsonb
$$;
create function pg_temp.paid_pair_members() returns jsonb language sql immutable as $$
  select '[
    {"classId":"9701","entryId":"9711","className":"RankedIn Open","players":[
      {"providerPlayerId":"R000000001","participantId":"5901"},{"providerPlayerId":"R000000002","participantId":"5902"}]},
    {"classId":"9701","entryId":"9712","className":"RankedIn Open","players":[
      {"providerPlayerId":"R000000003","participantId":"5903"},{"providerPlayerId":"R000000004","participantId":"5904"}]}
  ]'::jsonb
$$;
create function pg_temp.select_paid_fixture_pair(p_entry text default '9711') returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('classId','9701','entryId',p_entry))
$$;
create function pg_temp.review_paid_pair_fixture(p_closed boolean default true,p_members jsonb default pg_temp.paid_pair_members(),
  p_checked timestamptz default clock_timestamp())
returns jsonb language sql volatile as $$
  select public.review_admin_external_competition_paid_pair_transfer(97,pg_temp.actor_id(),pg_temp.session_id(),
    '8097',p_checked,pg_temp.paid_pair_roster(),p_members,case when p_closed then p_checked end)
$$;
create function pg_temp.apply_paid_pair_fixture(p_pairs jsonb default pg_temp.select_paid_fixture_pair(),
  p_token text default current_setting('fixture.paid_pair_review'),p_session integer default 1,p_closed boolean default true)
returns jsonb language sql volatile as $$
  select public.apply_admin_external_competition_paid_pair_transfer(97,pg_temp.actor_id(),pg_temp.session_id(p_session),
    '8097',stamp,pg_temp.paid_pair_roster(),pg_temp.paid_pair_members(),case when p_closed then stamp end,p_token,p_pairs)
  from (select clock_timestamp() stamp) checked
$$;

set role authenticated;
select pg_temp.expect_error($q$select pg_temp.review_paid_pair_fixture()$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.apply_paid_pair_fixture(p_token=>repeat('a',64))$q$,'42501');
reset role;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.review_paid_pair_fixture(false)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review_paid_pair_fixture(p_checked=>clock_timestamp()-interval '3 minutes')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review_paid_pair_fixture(p_members=>jsonb_set(pg_temp.paid_pair_members(),'{0,entryId}','"9191"'))$q$,'22023');
do $$declare review jsonb:=pg_temp.review_paid_pair_fixture();
begin
  assert review->>'eventId'='97' and review->>'providerId'='8097' and review->'moreAvailable'='false'::jsonb,review::text;
  assert not(review ? 'bindings') and not(review ? 'available') and jsonb_array_length(review->'entries')=2,review::text;
  assert review#>>'{entries,0,entryId}'='9711' and review#>>'{entries,0,divisionName}'='4M Open',review::text;
  assert review#>'{entries,0,payments,0}'='{"status":"paid","receiptReference":"MANUAL-RANKEDIN-d0000000-1000-4000-8097-000000000001","amount":401,"currency":"ZAR"}'::jsonb,review::text;
  assert review#>'{entries,0,payments,1}'='{"status":"pending"}'::jsonb,review::text;
  assert review#>>'{entries,1,payments,1,status}'='paid',review::text;
  perform set_config('fixture.paid_pair_review',review->>'reviewToken',false);
end $$;
select pg_temp.expect_error($q$select pg_temp.apply_paid_pair_fixture(pg_temp.select_paid_fixture_pair('9720'))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_paid_pair_fixture(pg_temp.select_paid_fixture_pair()||pg_temp.select_paid_fixture_pair())$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_paid_pair_fixture(p_session=>11)$q$,'40001');
reset role;

insert into public.payment_refunds(payment_id) values ('d0000000-0000-4000-8097-000000000003');
set role service_role;
do $$declare review jsonb:=pg_temp.review_paid_pair_fixture();
begin
  assert jsonb_array_length(review->'entries')=1 and review#>>'{entries,0,entryId}'='9711',review::text;
end $$;
select pg_temp.expect_error($q$select pg_temp.apply_paid_pair_fixture()$q$,'40001');
reset role;
delete from public.payment_refunds where payment_id='d0000000-0000-4000-8097-000000000003';

-- A paid flag without any exact receipt on the pending side holds the pair.
update public.tournament_participants set is_paid=true where event_id=97 and rankedin_participant_id='5902';
set role service_role;
do $$declare review jsonb:=pg_temp.review_paid_pair_fixture();
begin
  assert jsonb_array_length(review->'entries')=1 and review#>>'{entries,0,entryId}'='9712',review::text;
end $$;
reset role;
update public.tournament_participants set is_paid=false where event_id=97 and rankedin_participant_id='5902';

-- A receipt outside the exact audited lane still prevents a pending result.
insert into public.payments(event_id,payment_type,payment_method,status,amount,currency,metadata,player_id,is_test)
values (97,'event_entry_fee','paystack','processing',400,'ZAR','{"participant_id":"c0000000-0000-4000-8097-000000000002"}',2,false);
set role service_role;
do $$declare review jsonb:=pg_temp.review_paid_pair_fixture();
begin
  assert jsonb_array_length(review->'entries')=1 and review#>>'{entries,0,entryId}'='9712',review::text;
end $$;
reset role;
delete from public.payments where event_id=97 and payment_method='paystack';

-- The review respects capacity and batches available pairs in provider order.
update public.tournament_divisions set entry_limit=1 where id=pg_temp.transfer_division(97);
set role service_role;
do $$declare review jsonb:=pg_temp.review_paid_pair_fixture();
begin
  assert jsonb_array_length(review->'entries')=1 and review#>>'{entries,0,entryId}'='9711',review::text;
end $$;
reset role;
update public.tournament_divisions set entry_limit=5 where id=pg_temp.transfer_division(97);

select dblink_connect('fixture_paid_pair_writer',format('dbname=%I user=%I port=%s host=%L',
  current_database(),current_user,current_setting('port'),split_part(current_setting('unix_socket_directories'),',',1)));
select dblink_exec('fixture_paid_pair_writer','begin');
select dblink_exec('fixture_paid_pair_writer','lock table public.payment_refunds in row exclusive mode');
set role service_role;
select pg_temp.expect_error($q$select pg_temp.apply_paid_pair_fixture()$q$,'40001');
reset role;
select dblink_exec('fixture_paid_pair_writer','rollback');
select dblink_disconnect('fixture_paid_pair_writer');

set role service_role;
do $$declare applied jsonb:=pg_temp.apply_paid_pair_fixture();
begin
  assert applied='{"eventId":"97","providerId":"8097","transferred":1,"remaining":1}'::jsonb,applied::text;
  assert applied=public.read_admin_external_competition_paid_pair_transfer_receipt(97,pg_temp.actor_id(),pg_temp.session_id(),
    '8097',current_setting('fixture.paid_pair_review'),pg_temp.select_paid_fixture_pair());
  assert applied=pg_temp.apply_paid_pair_fixture(p_closed=>false);
end $$;
select pg_temp.expect_error($q$select pg_temp.apply_paid_pair_fixture(pg_temp.select_paid_fixture_pair('9712'))$q$,'40001');
reset role;
do $$begin
  assert (select count(*)=2 from public.event_registrations where event_id=97);
  assert (select payment_status='paid' and payment_method='manual' and partner_payment_status='pending'
    from public.event_registrations where event_id=97 and email='player1@fixture.invalid');
  assert (select payment_status='pending' and payment_method is null and partner_payment_status='paid'
    from public.event_registrations where event_id=97 and email='player2@fixture.invalid');
  assert (select metadata->>'registration_id'=(select id::text from public.event_registrations
    where event_id=97 and email='player2@fixture.invalid') and is_paid is false
    from public.tournament_participants where event_id=97 and rankedin_participant_id='5902');
end $$;

set role service_role;
do $$declare
  review jsonb:=pg_temp.review_paid_pair_fixture();
  receipt jsonb;
begin
  assert jsonb_array_length(review->'entries')=1 and review#>>'{entries,0,entryId}'='9712';
  receipt:=pg_temp.apply_paid_pair_fixture(pg_temp.select_paid_fixture_pair('9712'),review->>'reviewToken');
  assert receipt='{"eventId":"97","providerId":"8097","transferred":1,"remaining":0}'::jsonb,receipt::text;
  assert pg_temp.review_paid_pair_fixture()->'entries'='[]'::jsonb;
end $$;
reset role;
do $$begin
  assert (select count(*)=4 from public.event_registrations where event_id=97);
  assert (select count(*)=3 from public.payments where event_id=97);
  assert (select count(*)=4 from public.tournament_participants where event_id=97);
  assert not exists(select from public.payments p join paid_pair_original_payments b using(id)
    where to_jsonb(p)-'metadata' is distinct from to_jsonb(b)-'metadata'
      or p.metadata-'registration_id' is distinct from b.metadata-'registration_id');
  assert not exists(select from public.tournament_participants p join paid_pair_original_participants b using(id)
    where to_jsonb(p)-'metadata' is distinct from to_jsonb(b)-'metadata'
      or p.metadata-'registration_id' is distinct from b.metadata-'registration_id');
  assert (select count(*)=2 from public.tournament_audit where event_id=97 and action='registration.rankedin_paid_transfer');
end $$;

set role authenticated;
select set_config('fixture.paid_pair_handover',public.review_admin_event_competition_handover(97)->>'reviewToken',false);
reset role;
set role service_role;
select pg_temp.external_clearance(97,current_setting('fixture.paid_pair_handover'),pg_temp.paid_pair_roster());
reset role;
set role authenticated;
do $$begin
  assert public.confirm_admin_event_competition_handover(97,current_setting('fixture.paid_pair_handover'))->>'state'='complete';
end $$;
reset role;
select 'Verified missing paid pairs stage with the exact prior receipts and complete native handover' as result;
