\set ON_ERROR_STOP on
do $handoff$
declare
  f paid_handoff_fixture.scope;
  original paid_handoff_fixture.before;
  player_no integer;
  pairing integer;
  contact_prefix text;
  player_email text;
  expected_partner_email text;
begin
  select * into strict f from paid_handoff_fixture.scope;
  select * into strict original from paid_handoff_fixture.before;
  assert paid_handoff_fixture.preserved_records()=original.protected,
    'Handoff changed existing registrations, payments, holds, quotes, access records or an unrelated record';
  assert (select to_jsonb(c)-array['registration_access','registration_closes_at','allow_payments_after_close']=original.calendar
    and c.registration_access='public' and c.registration_closes_at<clock_timestamp() and c.allow_payments_after_close is false
    from public.calendar c where c.id=f.event_id),'Handoff must only change public access and payment/registration closing fields';
  assert (select to_jsonb(d)-'entries_close_at'=original.division and d.entries_close_at<clock_timestamp()
    from public.tournament_divisions d where d.id=f.division_id),'Handoff must close entries without changing division settings';
  assert (select count(*)=1 and bool_and(status='success' and is_test)
    from public.payments where event_id=f.event_id),'Complimentary entries must not generate a receipt';
  assert (select count(*)=8 and bool_and(is_test and status='registered' and division_id=f.division_id and division='Men Open')
    from public.event_registrations where event_id=f.event_id),'The exact eight-player roster must be available';
  assert (select count(*)=2 and bool_and(payment_status='paid' and partner_payment_status='paid' and access_grant_id=f.access_grant)
    from public.event_registrations where event_id=f.event_id and email in (f.payer_email,f.teammate_email)),
    'The original verified pair and its code grant must remain in place';
  contact_prefix:='rehearsal-'||substr(f.slug,length('paid-rehearsal-')+1)||'-';
  for player_no in 3..8 loop
    pairing:=case when player_no%2=1 then player_no+1 else player_no-1 end;
    player_email:=contact_prefix||lpad(player_no::text,3,'0')||'@example.test';
    expected_partner_email:=contact_prefix||lpad(pairing::text,3,'0')||'@example.test';
    assert exists(select from public.event_registrations r where r.event_id=f.event_id
      and r.email=player_email and r.partner_email=expected_partner_email
      and r.full_name='Fictional paid rehearsal player '||lpad(player_no::text,3,'0')
      and r.partner_name='Fictional paid rehearsal player '||lpad(pairing::text,3,'0')
      and r.payment_status='comped' and r.partner_payment_status='comped'
      and r.payment_method='manual' and r.registered_by=f.organiser_email),
      format('Player %s needs exactly their complimentary reciprocal entry',player_no);
  end loop;
end
$handoff$;

do $closed$
declare payment public.payments;
begin
  select * into strict payment from public.payments where event_id=(select event_id from paid_handoff_fixture.scope);
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  begin
    perform public.prepare_native_checkout_payment('MOBILE-00000000-11112222-0000-4000-8000-000000000001',
      'MOBILE-PAID-STAGING-CLOSED-17949878596810000000055',payment.player_id,payment.event_id,payment.amount,true,payment.metadata);
    raise exception 'A closed public tournament accepted a fresh payment attempt';
  exception when insufficient_privilege then null;
  end;
end
$closed$;
\echo Verified the paid pair, three complimentary teams and closed public registration.
