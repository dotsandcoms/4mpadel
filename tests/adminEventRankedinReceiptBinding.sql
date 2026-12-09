-- This is included by the disposable competition handover fixture.
alter table public.payments add column id uuid primary key default gen_random_uuid(),
  add column reference text,add column currency text;
alter table public.tournament_participants add column rankedin_participant_id text;
alter table public.event_registrations add column withdrawn_at timestamptz,
  add column refunded_at timestamptz,add column refund_amount numeric;
create table public.payment_refunds(payment_id uuid,event_registration_id uuid,paystack_reference text);
create table private.event_checkout_security_quotes(payment_id uuid);
\ir ../supabase/migrations/20261204083431_calendar_handover_payment_transfer_ledger.sql
\ir ../supabase/migrations/20261204083432_bind_verified_rankedin_manual_entry_receipts.sql
\ir ../supabase/migrations/20261204084458_share_rankedin_manual_receipt_proof.sql

insert into public.calendar(id,event_name,slug,rankedin_id,is_manual,entry_fee)
values (91,'Receipt link rehearsal','receipt-link-rehearsal','8091',false,410);
insert into public.tournament_divisions(id,event_id,name,entry_fee,is_active,rankedin_class_id)
values (pg_temp.transfer_division(91),91,'4M Open',435,true,'9311'),
  (pg_temp.transfer_division(92),91,'4M Mixed',445,true,'9312');
insert into private.rankedin_division_link_evidence(division_id,event_id,provider_id,class_id,class_name,class_name_unique)
values (pg_temp.transfer_division(91),91,'8091','9311','RankedIn Open',true);
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_email,partner_name,status,is_test,payment_status,payment_method)
values ('b0000000-0000-4000-8000-000000000091',91,pg_temp.transfer_division(91),'4M Open','Player 1',
  'player1@fixture.invalid','player2@fixture.invalid','Player 2','registered',false,'paid','cash'),
  ('b0000000-0000-4000-8000-000000000092',91,pg_temp.transfer_division(91),'4M Open','Player 2',
  'player2@fixture.invalid','player1@fixture.invalid','Player 1','registered',false,'paid','eft');
insert into public.tournament_participants(id,event_id,class_name,email,profile_id,is_paid,is_test,metadata,rankedin_participant_id)
values ('c0000000-0000-4000-8000-000000000091',91,'RankedIn Open','player1@fixture.invalid',1,true,false,
  '{"payment_method":"manual","manual_payment_id":"d0000000-0000-4000-8000-000000000091"}','5101'),
  ('c0000000-0000-4000-8000-000000000092',91,'RankedIn Open',null,2,true,false,
  '{"payment_method":"manual","manual_payment_id":"d0000000-0000-4000-8000-000000000092","registration_id":"b0000000-0000-4000-8000-000000000092"}','5102');
insert into public.payments(id,event_id,reference,amount,currency,payment_type,payment_method,status,metadata,player_id,is_test)
values ('d0000000-0000-4000-8000-000000000091',91,'MANUAL-RANKEDIN-d0000000-1000-4000-8000-000000000091',400,'ZAR',
  'event_entry_fee','manual','success',
  '{"source":"admin_rankedin_payment","participant_id":"c0000000-0000-4000-8000-000000000091","recorded_by":"93000000-0000-4000-8000-000000000001","note":"Original cash receipt"}',1,false),
  ('d0000000-0000-4000-8000-000000000092',91,'MANUAL-RANKEDIN-d0000000-1000-4000-8000-000000000092',420,'ZAR',
  'event_entry_fee','manual','success',
  '{"source":"admin_rankedin_payment","participant_id":"c0000000-0000-4000-8000-000000000092","recorded_by":"93000000-0000-4000-8000-000000000001","note":"Original EFT receipt"}',2,false);
create temp table receipt_link_original_payments as select * from public.payments where event_id=91;
create temp table receipt_link_original_participants as select * from public.tournament_participants where event_id=91;
create temp table receipt_link_original_registrations as select * from public.event_registrations where event_id=91;

create function pg_temp.receipt_link_roster() returns jsonb language sql immutable as $$
  select '{"totalPeople":4,"classes":[
    {"classId":"9311","totalEntries":1,"entries":[{"entryId":"9201","players":["R000000001","R000000002"],"guestProof":null,"guestIdentity":null}]},
    {"classId":"9312","totalEntries":1,"entries":[{"entryId":"9202","players":["R000000003","R000000004"],"guestProof":null,"guestIdentity":null}]}
  ]}'::jsonb
$$;
create function pg_temp.receipt_link_members() returns jsonb language sql immutable as $$
  select '[{"classId":"9311","entryId":"9201","className":"RankedIn Open","players":[
    {"providerPlayerId":"R000000001","participantId":"5101"},{"providerPlayerId":"R000000002","participantId":"5102"}]}]'::jsonb
$$;
create function pg_temp.review_receipt_fixture(p_members jsonb default pg_temp.receipt_link_members(),
  p_checked timestamptz default clock_timestamp(),p_closed boolean default true,p_session integer default 1)
returns jsonb language sql volatile as $$
  select public.review_admin_external_competition_receipt_links(91,pg_temp.actor_id(),pg_temp.session_id(p_session),
    '8091',p_checked,pg_temp.receipt_link_roster(),p_members,case when p_closed then p_checked end)
$$;
create function pg_temp.apply_receipt_fixture(p_receipts uuid[],p_token text default current_setting('fixture.receipt_link'),
  p_members jsonb default pg_temp.receipt_link_members(),p_session integer default 1)
returns jsonb language sql volatile as $$
  select public.apply_admin_external_competition_receipt_links(91,pg_temp.actor_id(),pg_temp.session_id(p_session),
    '8091',stamp,pg_temp.receipt_link_roster(),p_members,stamp,p_token,p_receipts)
  from (select clock_timestamp() stamp) checked
$$;

set role authenticated;
select pg_temp.expect_error($q$select pg_temp.review_receipt_fixture()$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.apply_receipt_fixture(array['d0000000-0000-4000-8000-000000000091'::uuid],repeat('a',64))$q$,'42501');
reset role;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.review_receipt_fixture(p_closed=>false)$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review_receipt_fixture(p_checked=>clock_timestamp()-interval '3 min')$q$,'40001');
select pg_temp.expect_error($q$select pg_temp.review_receipt_fixture(p_session=>4)$q$,'42501');
select pg_temp.expect_error($q$select pg_temp.review_receipt_fixture(jsonb_set(pg_temp.receipt_link_members(),'{0,players,0,providerPlayerId}','"R000000003"'))$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.review_receipt_fixture(jsonb_set(pg_temp.receipt_link_members(),'{0,entryId}','"404"'))$q$,'22023');
do $$declare review jsonb:=pg_temp.review_receipt_fixture();
begin
  assert review->>'eventId'='91' and review->>'providerId'='8091' and review->'moreAvailable'='false'::jsonb,review::text;
  assert jsonb_array_length(review->'links')=2 and not (review ? 'bindings'),review::text;
  assert review#>>'{links,0,receiptId}'='d0000000-0000-4000-8000-000000000091' and review#>>'{links,0,divisionName}'='4M Open',review::text;
  assert review#>>'{links,0,playerName}'='Player 1' and (review#>>'{links,0,amount}')::numeric=400,review::text;
  perform set_config('fixture.receipt_link',review->>'reviewToken',false);
end $$;
select pg_temp.expect_error($q$select pg_temp.apply_receipt_fixture(array['d0000000-0000-4000-8000-000000000091'::uuid,
  'd0000000-0000-4000-8000-000000000099'::uuid])$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_receipt_fixture(array['d0000000-0000-4000-8000-000000000091'::uuid,
  'd0000000-0000-4000-8000-000000000091'::uuid])$q$,'22023');
select pg_temp.expect_error($q$select pg_temp.apply_receipt_fixture(array['d0000000-0000-4000-8000-000000000091'::uuid],p_session=>11)$q$,'40001');
do $$begin
  assert jsonb_array_length(pg_temp.review_receipt_fixture(jsonb_set(pg_temp.receipt_link_members(),'{0,players,0,participantId}','"11234"'))->'links')=1;
end $$;
reset role;

update public.payments set metadata=metadata||'{"note":"Original transaction T123456789012345"}'
where id='d0000000-0000-4000-8000-000000000092';
insert into public.payment_refunds(payment_id) values ('d0000000-0000-4000-8000-000000000091');
set role service_role;
do $$begin assert pg_temp.review_receipt_fixture()->'links'='[]'::jsonb; end $$;
select pg_temp.expect_error($q$select pg_temp.apply_receipt_fixture(array['d0000000-0000-4000-8000-000000000091'::uuid])$q$,'40001');
reset role;
delete from public.payment_refunds;
update public.payments p set metadata=b.metadata from receipt_link_original_payments b where p.id=b.id;

insert into private.event_checkout_security_quotes values ('d0000000-0000-4000-8000-000000000092');
insert into private.verified_payment_entry_transfers(payment_id,registration_id,cover_position,event_id,division_id,division,email)
values ('d0000000-0000-4000-8000-000000000091','b0000000-0000-4000-8000-000000000091',1,91,
  pg_temp.transfer_division(91),'4M Open','player1@fixture.invalid');
create temporary table existing_verified_transfer as
select to_jsonb(t) as data,t.xmin::text as row_version from private.verified_payment_entry_transfers t;
\ir ../supabase/migrations/20261204083431_calendar_handover_payment_transfer_ledger.sql
do $$begin
  assert (select count(*)=1 and bool_and(to_jsonb(t)=previous.data and t.xmin::text=previous.row_version)
    from private.verified_payment_entry_transfers t cross join existing_verified_transfer previous);
end $$;
set role service_role;
do $$begin assert pg_temp.review_receipt_fixture()->'links'='[]'::jsonb; end $$;
reset role;
delete from private.event_checkout_security_quotes;
delete from private.verified_payment_entry_transfers;

select dblink_connect('fixture_receipt_writer',format('dbname=%I user=%I port=%s host=%L',
  current_database(),current_user,current_setting('port'),split_part(current_setting('unix_socket_directories'),',',1)));
select dblink_exec('fixture_receipt_writer','begin');
select dblink_exec('fixture_receipt_writer','lock table public.payment_refunds in row exclusive mode');
set role service_role;
select pg_temp.expect_error($q$select pg_temp.apply_receipt_fixture(array['d0000000-0000-4000-8000-000000000091'::uuid])$q$,'40001');
reset role;
select dblink_exec('fixture_receipt_writer','rollback');
select dblink_disconnect('fixture_receipt_writer');
set role service_role;
do $$declare
  first uuid:='d0000000-0000-4000-8000-000000000091';
  second uuid:='d0000000-0000-4000-8000-000000000092';
  receipt jsonb;
  review jsonb;
begin
  receipt:=pg_temp.apply_receipt_fixture(array[first]);
  assert jsonb_array_length(receipt->'linked')=1 and receipt#>>'{linked,0,receiptId}'=first::text;
  review:=pg_temp.review_receipt_fixture();
  assert jsonb_array_length(review->'links')=1 and review#>>'{links,0,receiptId}'=second::text;
  receipt:=pg_temp.apply_receipt_fixture(array[second],review->>'reviewToken');
  assert jsonb_array_length(receipt->'linked')=1 and receipt#>>'{linked,0,receiptId}'=second::text;
  assert pg_temp.review_receipt_fixture()->'links'='[]'::jsonb;
end $$;
select pg_temp.expect_error($q$select pg_temp.apply_receipt_fixture(array['d0000000-0000-4000-8000-000000000091'::uuid])$q$,'40001');
reset role;
do $$begin
  assert (select count(*)=2 from public.payments where event_id=91);
  assert (select count(*)=2 from public.tournament_participants where event_id=91);
  assert not exists(select from public.payments p join receipt_link_original_payments b using(id)
    where to_jsonb(p)-'metadata' is distinct from to_jsonb(b)-'metadata'
      or p.metadata-'registration_id' is distinct from b.metadata-'registration_id');
  assert not exists(select from public.tournament_participants p join receipt_link_original_participants b using(id)
    where to_jsonb(p)-'metadata' is distinct from to_jsonb(b)-'metadata'
      or p.metadata-'registration_id' is distinct from b.metadata-'registration_id');
  assert not exists(select * from receipt_link_original_registrations except select * from public.event_registrations where event_id=91);
  assert (select count(*)=2 from public.tournament_audit where event_id=91 and action='registration.rankedin_receipt_link');
end $$;

-- The unrelated unresolved pair stayed outside the receipt action. Complete it
-- separately to prove the original full handover now accepts the bound receipts.
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_email,partner_name,status,is_test,payment_status)
values ('b0000000-0000-4000-8000-000000000093',91,pg_temp.transfer_division(92),'4M Mixed','Player 3',
  'player3@fixture.invalid','player4@fixture.invalid','Player 4','registered',false,'pending');
set role authenticated;
select set_config('fixture.receipt_handover',public.review_admin_event_competition_handover(91)->>'reviewToken',false);
reset role;
set role service_role;
select pg_temp.external_clearance(91,current_setting('fixture.receipt_handover'),pg_temp.receipt_link_roster());
reset role;
set role authenticated;
do $$begin
  assert public.confirm_admin_event_competition_handover(91,current_setting('fixture.receipt_handover'))->>'state'='complete';
end $$;
reset role;
select 'Verified existing audited RankedIn manual receipts bind to already-paid mirrored 4M registrations without changing payment or entry facts' as result;
