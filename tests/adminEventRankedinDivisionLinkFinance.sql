\ir ../supabase/migrations/20261204082306_preserve_rankedin_division_link_payment_review.sql

insert into public.calendar(id,event_name,slug,rankedin_id,is_manual,entry_fee)
values (85,'Linked class without a charge','linked-class-unpaid','8085',false,450),
  (86,'Linked class with a charge','linked-class-paid','8086',false,450),
  (87,'Linked classes with the same provider name','linked-class-ambiguous','8087',false,450),
  (89,'Same player in two differently named classes','linked-classes-isolated','8089',false,450);
insert into public.tournament_divisions(id,event_id,name,entry_fee,is_active)
values (pg_temp.transfer_division(85),85,'4M Open',405,true),
  (pg_temp.transfer_division(86),86,'4M Open',410,true),
  (pg_temp.transfer_division(87),87,'4M Open',415,true),
  (pg_temp.transfer_division(88),87,'4M Mixed',420,true),
  (pg_temp.transfer_division(89),89,'4M Open',425,true),
  (pg_temp.transfer_division(90),89,'4M Mixed',430,true);

create function pg_temp.linked_finance_roster(p_class text,p_empty_class text default null)
returns jsonb language sql immutable as $$
  select jsonb_build_object('totalPeople',2,'classes',jsonb_build_array(
    jsonb_build_object('classId',p_class,'totalEntries',1,'entries',
      '[{"entryId":"301","players":["R000000001","R000000002"],"guestProof":null,"guestIdentity":null}]'::jsonb))
    || case when p_empty_class is null then '[]'::jsonb else jsonb_build_array(
      jsonb_build_object('classId',p_empty_class,'totalEntries',0,'entries','[]'::jsonb)) end)
$$;

set role service_role;
do $$declare
  item record;
  review jsonb;
  receipt jsonb;
  checked_at timestamptz:=clock_timestamp();
begin
  for item in select * from (values
    (85,'8085','[{"classId":"8251","name":"RankedIn Open"}]'::jsonb,array['8251'],
      jsonb_build_array(jsonb_build_object('classId','8251','divisionId',pg_temp.transfer_division(85)))),
    (86,'8086','[{"classId":"8261","name":"RankedIn Open"}]'::jsonb,array['8261'],
      jsonb_build_array(jsonb_build_object('classId','8261','divisionId',pg_temp.transfer_division(86)))),
    (87,'8087','[{"classId":"8271","name":"RankedIn Doubles"},{"classId":"8272","name":"RankedIn Doubles"}]'::jsonb,
      array['8271','8272'],jsonb_build_array(jsonb_build_object('classId','8271','divisionId',pg_temp.transfer_division(87)),
        jsonb_build_object('classId','8272','divisionId',pg_temp.transfer_division(88)))),
    (89,'8089','[{"classId":"8291","name":"RankedIn Open"},{"classId":"8292","name":"RankedIn Mixed"}]'::jsonb,
      array['8291','8292'],jsonb_build_array(jsonb_build_object('classId','8291','divisionId',pg_temp.transfer_division(89)),
        jsonb_build_object('classId','8292','divisionId',pg_temp.transfer_division(90))))
  ) t(event_id,provider_id,classes,selected,links) loop
    review:=public.review_admin_event_rankedin_divisions(
      item.event_id,pg_temp.actor_id(),pg_temp.session_id(),item.provider_id,checked_at,item.classes);
    receipt:=public.apply_admin_event_rankedin_divisions(
      item.event_id,pg_temp.actor_id(),pg_temp.session_id(),item.provider_id,checked_at,item.classes,
      review->>'reviewToken',item.selected,item.links);
    assert jsonb_array_length(receipt->'saved')=cardinality(item.selected), receipt::text;
    assert not exists(select from jsonb_array_elements(receipt->'saved') saved where saved->>'action'<>'link');
  end loop;
end $$;
reset role;

do $$begin
  assert (select a.unambiguous from private.competition_rankedin_division_alias(85,pg_temp.transfer_division(85),'8085') a);
  assert not exists(select from private.competition_rankedin_division_alias(85,pg_temp.transfer_division(85),'8086'));
  assert not exists(select from private.competition_rankedin_division_alias(85,pg_temp.transfer_division(86),'8085'));
  assert not (select a.unambiguous from private.competition_rankedin_division_alias(87,pg_temp.transfer_division(87),'8087') a);
  assert not has_function_privilege('authenticated','private.competition_rankedin_division_alias(bigint,uuid,text)','execute');
end $$;

insert into public.tournament_participants(id,event_id,class_name,email,profile_id,is_paid,is_test,metadata)
values ('c0000000-0000-4000-8000-000000000085',85,'RankedIn Open',null,1,false,false,'{"source":"rankedin"}'),
  ('c0000000-0000-4000-8000-000000000086',86,'RankedIn Open','player1@fixture.invalid',1,true,false,'{"source":"rankedin"}'),
  ('c0000000-0000-4000-8000-000000000087',87,'RankedIn Doubles','player1@fixture.invalid',1,true,false,'{"source":"rankedin"}'),
  ('c0000000-0000-4000-8000-000000000089',89,'RankedIn Open','player1@fixture.invalid',1,false,false,'{"source":"rankedin"}');
create temporary table linked_finance_unpaid_before as select * from public.tournament_participants where event_id=85;
insert into public.payments(event_id,amount,receipt,payment_type,payment_method,status,metadata,is_test)
values(89,425,'rankedin-alias-scoped-receipt','event_entry_fee','manual','success',
  '{"registration_rows":[{"email":"player1@fixture.invalid","division":"RankedIn Open"}]}',false);

set role service_role;
do $$declare
  checked_at timestamptz:=clock_timestamp();
  review jsonb;
  roster jsonb:='{"totalPeople":3,"classes":[
    {"classId":"8291","totalEntries":1,"entries":[{"entryId":"901","players":["R000000001","R000000002"],"guestProof":null,"guestIdentity":null}]},
    {"classId":"8292","totalEntries":1,"entries":[{"entryId":"902","players":["R000000001","R000000003"],"guestProof":null,"guestIdentity":null}]}
  ]}'::jsonb;
begin
  review:=public.review_admin_external_competition_roster_transfer(
    89,pg_temp.actor_id(),pg_temp.session_id(),'8089',checked_at,roster,null,checked_at);
  assert review->>'blocked'='1' and jsonb_array_length(review->'entries')=1
    and review#>>'{entries,0,classId}'='8292', review::text;
end $$;

do $$declare
  checked_at timestamptz:=clock_timestamp();
  review jsonb;
  receipt jsonb;
  roster jsonb:=pg_temp.linked_finance_roster('8251');
begin
  review:=public.review_admin_external_competition_roster_transfer(
    86,pg_temp.actor_id(),pg_temp.session_id(),'8086',checked_at,pg_temp.linked_finance_roster('8261'),null,checked_at);
  assert review->>'blocked'='1' and jsonb_array_length(review->'entries')=0, review::text;
  review:=public.review_admin_external_competition_roster_transfer(
    85,pg_temp.actor_id(),pg_temp.session_id(),'8085',checked_at,roster,null,checked_at);
  assert review->>'blocked'='0' and jsonb_array_length(review->'entries')=1, review::text;
  receipt:=public.apply_admin_external_competition_roster_transfer(
    85,pg_temp.actor_id(),pg_temp.session_id(),'8085',checked_at,roster,null,review->>'transferToken',checked_at);
  assert receipt='{"eventId":"85","providerId":"8085","transferred":1,"remaining":0}'::jsonb,receipt::text;
end $$;
reset role;

update public.tournament_participants set is_paid=false where event_id=86;
insert into public.payments(event_id,amount,receipt,payment_type,payment_method,status,metadata,is_test)
values(86,410,'rankedin-alias-paid-receipt','event_entry_fee','manual','success',
  '{"participant_id":"c0000000-0000-4000-8000-000000000086","registration_rows":[{"email":"player1@fixture.invalid","division":"RankedIn Open"}]}',false);

set role service_role;
do $$declare
  checked_at timestamptz:=clock_timestamp();
  review jsonb;
begin
  review:=public.review_admin_external_competition_roster_transfer(
    86,pg_temp.actor_id(),pg_temp.session_id(),'8086',checked_at,pg_temp.linked_finance_roster('8261'),null,checked_at);
  assert review->>'blocked'='1' and jsonb_array_length(review->'entries')=0, review::text;
end $$;
reset role;

-- Model separately reconciled native payments. The handover must confirm exact
-- links without changing either the participant evidence or the receipt.
insert into public.event_registrations(id,event_id,division_id,division,full_name,email,partner_email,partner_name,status,is_test,payment_status)
values ('b0000000-0000-4000-8000-000000000086',86,pg_temp.transfer_division(86),'4M Open','Player 1',
  'player1@fixture.invalid','player2@fixture.invalid','Player 2','registered',false,'paid'),
  ('b0000000-0000-4000-8000-000000000087',87,pg_temp.transfer_division(87),'4M Open','Player 1',
  'player1@fixture.invalid','player2@fixture.invalid','Player 2','registered',false,'paid');
update public.tournament_participants set metadata=metadata||jsonb_build_object('registration_id',r.id),is_paid=true
from public.event_registrations r where r.event_id in (86,87) and tournament_participants.event_id=r.event_id;
set role authenticated;
select set_config('fixture.linked_finance_85',public.review_admin_event_competition_handover(85)->>'reviewToken',false);
select set_config('fixture.linked_finance_86',public.review_admin_event_competition_handover(86)->>'reviewToken',false);
select set_config('fixture.linked_finance_87',public.review_admin_event_competition_handover(87)->>'reviewToken',false);
reset role;
set role service_role;
select pg_temp.external_clearance(85,current_setting('fixture.linked_finance_85'),pg_temp.linked_finance_roster('8251'));
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  86,current_setting('fixture.linked_finance_86'),pg_temp.linked_finance_roster('8261'))$q$,'40001','registration_payment_review');
reset role;
update public.payments set metadata=metadata||'{"registration_id":"b0000000-0000-4000-8000-000000000086",
  "verified_entry_transfers":[{"registration_id":"b0000000-0000-4000-8000-000000000086"}]}'
where receipt='rankedin-alias-paid-receipt';
set role service_role;
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  86,current_setting('fixture.linked_finance_86'),pg_temp.linked_finance_roster('8261'))$q$,'40001','registration_payment_review');
reset role;
update public.payments set metadata=(metadata-'verified_entry_transfers')||'{"unallocated_credit_amount":410}'
where receipt='rankedin-alias-paid-receipt';
set role service_role;
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  86,current_setting('fixture.linked_finance_86'),pg_temp.linked_finance_roster('8261'))$q$,'40001','registration_payment_review');
reset role;
update public.payments set metadata=metadata-'unallocated_credit_amount' where receipt='rankedin-alias-paid-receipt';
create temporary table linked_finance_paid_before as select * from public.tournament_participants where event_id=86;
create temporary table linked_finance_receipt_before as select * from public.payments where event_id=86;
set role service_role;
select pg_temp.external_clearance(86,current_setting('fixture.linked_finance_86'),pg_temp.linked_finance_roster('8261'));
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  87,current_setting('fixture.linked_finance_87'),pg_temp.linked_finance_roster('8271','8272'))$q$,'40001','registration_payment_review');
reset role;
update public.tournament_participants set is_paid=false where event_id=87;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.external_clearance(
  87,current_setting('fixture.linked_finance_87'),pg_temp.linked_finance_roster('8271','8272'))$q$,'40001','registration_roster_review');
reset role;
set role authenticated;
do $$begin
  assert public.confirm_admin_event_competition_handover(85,current_setting('fixture.linked_finance_85'))->>'state'='complete';
  assert public.confirm_admin_event_competition_handover(86,current_setting('fixture.linked_finance_86'))->>'state'='complete';
end $$;
reset role;
do $$begin
  assert (select is_manual and rankedin_id is null from public.calendar where id=85);
  assert (select is_manual and rankedin_id is null from public.calendar where id=86);
  assert (select is_manual is false and rankedin_id='8087' from public.calendar where id=87);
  assert (select entry_fee=405 from public.tournament_divisions where id=pg_temp.transfer_division(85));
  assert (select entry_fee=410 from public.tournament_divisions where id=pg_temp.transfer_division(86));
  assert (select count(*)=2 from public.event_registrations where event_id=85 and payment_status='pending');
  assert (select count(*)=1 from public.event_registrations where event_id=86 and payment_status='paid');
  assert not exists(select * from linked_finance_unpaid_before except select * from public.tournament_participants where event_id=85);
  assert not exists(select * from linked_finance_paid_before except select * from public.tournament_participants where event_id=86);
  assert not exists(select * from linked_finance_receipt_before except select * from public.payments where event_id=86);
end $$;
update public.tournament_divisions set is_active=false where id=pg_temp.transfer_division(89);
do $$begin
  assert not exists(select from private.competition_rankedin_division_alias(89,pg_temp.transfer_division(89),'8089'));
end $$;
select 'Verified differently named RankedIn classes preserve exact roster and payment reconciliation' as result;
