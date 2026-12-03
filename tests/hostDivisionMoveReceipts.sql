\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_host_division_move_receipts_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_host_division_move_receipts_test database.';
  end if;
end $$;
\ir adminHostDivisionMoves.sql

-- Use the real registration push trigger and a local sink. The reviewed
-- transaction's actual email receipts remain private and are never sent here.
alter table public.tournament_participants add column rankedin_participant_id text;
create temporary table host_move_push_fixture(recipient text,type text);
create function public.enqueue_push(p_email text,p_type text,p_title text,p_body text,p_path text,p_data jsonb default '{}')
returns uuid language plpgsql security definer as $$begin
  insert into pg_temp.host_move_push_fixture values(lower(trim(p_email)),p_type);
  return gen_random_uuid();
end $$;
\ir ../mobile/supabase/migrations/20260928110000_free_entry_push_copy.sql
create trigger notify_registration_change after update on public.event_registrations
for each row execute function public.notify_registration_change();

-- Repeat the prior authorised team move into a lower-priced division. Both
-- receipts keep their saved entry allocation, which the balance reader can use.
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit) values(md5('201-lower')::uuid,201,'Lower',200,12);
do $$declare token text; begin
  perform pg_temp.move_actor('owner');
  set local role authenticated;
  token:=pg_temp.host_review(201,array[md5('player-a')::uuid,md5('player-b')::uuid],md5('201-lower')::uuid)->>'reviewToken';
  assert pg_temp.host_confirm(201,array[md5('player-a')::uuid,md5('player-b')::uuid],md5('201-lower')::uuid,token) @> '{"moved":true}';
  reset role;
  assert (select amount=300 and metadata#>>'{covers,0,division}'='Open'
    and metadata#>>'{verified_entry_transfers,0,division}'='Lower'
    and metadata#>>'{division_entry_fees,Open}'='300' from public.payments where id=md5('verified-payer')::uuid);
  assert (select amount=420 and metadata#>>'{covers,0,division}'='Lower' and metadata#>>'{covers,1,type}'='license'
    and metadata#>>'{division_entry_fees,Lower}'='300' from public.payments where id=md5('legacy-payer')::uuid);
  assert (select count(*)=2 from pg_temp.host_move_push_fixture where type='division_changed');
end $$;

insert into public.calendar(id,organisation_id,event_name) values (221,md5('host')::uuid,'Receipt review fixture');
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit) values
 (md5('receipt-source')::uuid,221,'Updated source',300,12),
 (md5('receipt-target')::uuid,221,'Higher target',500,12);
insert into public.players(id,name,email) values(1001,'Shared Name','legacy-move@example.invalid');
insert into public.event_registrations(id,event_id,email,full_name,division,division_id,registered_by,payment_status) values
 (md5('exact-old-label')::uuid,221,'legacy-move@example.invalid','Shared Name','Previous source',md5('receipt-source')::uuid,
   'legacy-move@example.invalid','paid'),
 (md5('conflict-legacy')::uuid,221,'conflict-move@example.invalid','Conflicting allocation','Updated source',md5('receipt-source')::uuid,
   'conflict-move@example.invalid','paid'),
 (md5('balance-move')::uuid,221,'balance-move@example.invalid','Existing balance','Updated source',md5('receipt-source')::uuid,
   'balance-move@example.invalid','paid'),
 (md5('settled-balance-move')::uuid,221,'settled-balance@example.invalid','Settled balance','Updated source',md5('receipt-source')::uuid,
   'settled-balance@example.invalid','paid');
insert into public.tournament_participants(id,event_id,full_name,email,class_name,profile_id,is_paid,is_test,rankedin_participant_id,metadata) values
 (md5('exact-roster')::uuid,221,'Shared Name','LEGACY-MOVE@example.invalid','Previous source',1001,true,false,'prior-provider-record','{"proof":"retained"}'),
 (md5('different-roster')::uuid,221,'Shared Name','Someone-else@example.invalid','Updated source',null,true,false,null,'{}'),
 (md5('foreign-roster')::uuid,211,'Shared Name','legacy-move@example.invalid','Previous source',1001,true,false,null,'{}');
select set_config('request.jwt.claims','{"role":"service_role"}',false);
insert into public.payments(id,event_id,player_id,amount,reference,status,payment_method,metadata) values
 (md5('old-label-receipt')::uuid,221,1001,270,'old-label-receipt','success','eft',
  jsonb_build_object('source','manual_event_admin','registrant_email','different-payer@example.invalid','covers',
    jsonb_build_array(jsonb_build_object('type','entry','email','legacy-move@example.invalid','division','Previous source'),
      jsonb_build_object('type','license','email','legacy-move@example.invalid','license','temporary')),
    'division_entry_fees',jsonb_build_object('Previous source',240))),
 (md5('intended-conflict-receipt')::uuid,221,1001,300,'conflict-move-receipt','success','eft',
  jsonb_build_object('covers',jsonb_build_array(jsonb_build_object('type','entry','email','conflict-move@example.invalid','division','Updated source')),
    'division_entry_fees',jsonb_build_object('Updated source',300,'Higher target',500))),
 (md5('foreign-receipt-move')::uuid,211,1001,450,'foreign-move-receipt','success','eft',
  jsonb_build_object('covers',jsonb_build_array(jsonb_build_object('type','entry','email','legacy-move@example.invalid','division','Previous source')),
    'division_entry_fees',jsonb_build_object('Previous source',450))),
 (md5('foreign-cover-move')::uuid,221,1001,450,'foreign-cover-receipt','success','eft',
  jsonb_build_object('covers',jsonb_build_array(jsonb_build_object('type','entry','email','legacy-move@example.invalid','event_id',211,'division','Previous source')),
    'division_entry_fees',jsonb_build_object('Previous source',450))),
 (md5('saved-balance')::uuid,221,1001,40,'saved-entry-balance','processing','paystack',
  jsonb_build_object('source','native_entry_balance','registration_id',md5('balance-move')::uuid,'division','Updated source')),
 (md5('settled-balance')::uuid,221,1001,40,'settled-entry-balance','success','paystack',
  jsonb_build_object('source','native_entry_balance','registration_id',md5('settled-balance-move')::uuid,'division','Updated source','verified_balance',true));
create temporary table untouched_move_payments as
  select id,metadata,amount,reference,player_id,status from public.payments
  where id in (md5('foreign-cover-move')::uuid,md5('foreign-receipt-move')::uuid,md5('intended-conflict-receipt')::uuid,
    md5('saved-balance')::uuid,md5('settled-balance')::uuid);

create function pg_temp.confirm_receipt_move(p_entries uuid[]) returns jsonb language plpgsql as $$
declare token text:=pg_temp.host_review(221,p_entries,md5('receipt-target')::uuid)->>'reviewToken';
begin
  return pg_temp.host_confirm(221,p_entries,md5('receipt-target')::uuid,token);
end $$;
select pg_temp.move_actor('owner');
set role authenticated;
select pg_temp.confirm_receipt_move(array[md5('exact-old-label')::uuid])->>'moved';
select pg_temp.must_fail($$select pg_temp.confirm_receipt_move(array[md5('conflict-legacy')::uuid])$$,'conflicting division allocations');
select pg_temp.must_fail($$select pg_temp.confirm_receipt_move(array[md5('balance-move')::uuid])$$,'open payment');
select pg_temp.must_fail($$select pg_temp.confirm_receipt_move(array[md5('settled-balance-move')::uuid])$$,'separate balance payment');
reset role;

do $$begin
  assert (select class_name='Higher target' and is_paid=false and rankedin_participant_id='prior-provider-record'
    and profile_id=1001 and metadata->>'proof'='retained' from public.tournament_participants where id=md5('exact-roster')::uuid);
  assert (select class_name='Updated source' and is_paid=true from public.tournament_participants where id=md5('different-roster')::uuid);
  assert (select class_name='Previous source' and is_paid=true from public.tournament_participants where id=md5('foreign-roster')::uuid);
  assert (select amount=270 and status='success' and reference='old-label-receipt' and player_id=1001
    and metadata->>'registrant_email'='different-payer@example.invalid' and metadata#>>'{covers,1,type}'='license'
    and metadata#>>'{covers,0,division}'='Higher target' and metadata#>>'{division_entry_fees,Higher target}'='240'
    and metadata#>>'{division_entry_fees,Previous source}'='240' from public.payments where id=md5('old-label-receipt')::uuid);
  assert (select count(*)=3 from public.event_registrations where id=any(array[md5('conflict-legacy')::uuid,md5('balance-move')::uuid,md5('settled-balance-move')::uuid])
    and division='Updated source' and payment_status='paid');
  assert not exists(select 1 from public.tournament_participants where email in ('conflict-move@example.invalid','balance-move@example.invalid','settled-balance@example.invalid'));
  assert (select count(*)=3 from pg_temp.host_move_push_fixture where type='division_changed')
    and (select count(*)=1 from private.host_division_move_emails where event_id=221);
  assert not exists(select 1 from untouched_move_payments baseline join public.payments p using(id)
    where (p.metadata,p.amount,p.reference,p.player_id,p.status) is distinct from
      (baseline.metadata,baseline.amount,baseline.reference,baseline.player_id,baseline.status));
  assert not has_table_privilege('authenticated','public.payments','select');
  assert not has_function_privilege('authenticated','private.apply_host_division_move_receipts(bigint,uuid,uuid,uuid[],jsonb)','execute');
end $$;
\echo Host division move receipt and participant projection checks passed.
