-- Each attendee pays for both sides of one team through the checked cart.
insert into auth.users(id,email,email_confirmed_at)
select test_fixture.actor(n),'operator-'||n||'@example.invalid',now()
from generate_series(31,38) n;
insert into auth.sessions(id,user_id)
select test_fixture.session(n),test_fixture.actor(n) from generate_series(31,38) n;

create function test_fixture.composed_paid_entry(p_pair integer) returns uuid
language sql stable as $$
  select id from public.event_registrations
  where event_id=940051 and division_id=test_fixture.draw_object(251)
    and email='operator-'||(29+2*p_pair)||'@example.invalid'
$$;

set local role authenticated;
do $entry$
declare
  payer integer;
  cart jsonb;
  covers jsonb;
  receipt_reference text;
begin
  for payer in select generate_series(31,37,2) loop
    perform test_fixture.claims(payer,payer);
    select jsonb_agg(jsonb_build_object(
      'event_id',940051,'division_id',test_fixture.draw_object(251),'division','Men Open',
      'email','operator-'||player||'@example.invalid','full_name','Combined player '||(player+2970),
      'partner_email','operator-'||(2*payer+1-player)||'@example.invalid',
      'partner_name','Combined player '||(2*payer+2971-player),
      'registered_by',auth.email(),'payment_method','platform') order by player),
      jsonb_agg(jsonb_build_object('type','entry','email','operator-'||player||'@example.invalid',
        'division','Men Open') order by player)
    into cart,covers from generate_series(payer,payer+1) player;
    receipt_reference:='fixture-combined-payment-'||payer;
    perform public.reserve_event_registration_places(cart);
    insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
    values (payer+2970,940051,210,'processing','event_entry_fee',receipt_reference,
      jsonb_build_object('source','manual_event','registrant_email',auth.email(),'registration_rows',cart,'covers',covers));
    assert public.event_checkout_state(receipt_reference)->>'state'='awaiting_payment';
    perform test_fixture.expect_state(format('select public.finalize_paid_event_checkout(
      (select id from public.payments where reference=%L))',receipt_reference),'42501');
  end loop;
end
$entry$;
reset role;

set local role anon;
do $$ begin
  assert not exists(select from public.event_registrations_public where event_id=940051),
    'Unpaid holds must stay out of the public roster';
end $$;
reset role;

-- Simulate the verified receipt boundary without contacting Paystack.
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true) as claims \gset
do $receipt$
declare
  receipt public.payments;
  saved jsonb;
begin
  for receipt in select * from public.payments where event_id=940051 order by reference loop
    assert (public.payment_verification_context(receipt.reference)->>'amount')::numeric=210;
    update public.payments set status='success' where id=receipt.id;
    saved:=public.finalize_paid_event_checkout(receipt.id);
    assert (saved->>'persisted')::boolean and jsonb_array_length(saved->'savedRows')=2;
    assert not (public.finalize_paid_event_checkout(receipt.id)->>'persisted')::boolean;
  end loop;
end
$receipt$;
reset role;

do $$ begin
  assert (select count(*)=4 from public.payments where event_id=940051 and status='success');
  assert (select count(*)=8 and bool_and(payment_status='paid' and partner_payment_status='paid')
    from public.event_registrations where event_id=940051 and division_id=test_fixture.draw_object(251));
end $$;
set local role anon;
do $$ begin
  assert (select count(*)=8 from public.event_registrations_public where event_id=940051 and payment_status='paid');
end $$;
reset role;
update public.calendar set registration_closes_at=now()-interval '1 second' where id=940051;
\echo Passed four paid team checkouts and reciprocal public registrations.
