\set ON_ERROR_STOP on
begin;

create function pg_temp.assert_existing_checkout_rows() returns void language plpgsql as $$
begin
 assert not exists(select from paid_existing_registrations b left join public.event_registrations r using(id)
   where b.row is distinct from to_jsonb(r)::text or b.version is distinct from r.xmin::text),
   'A pre-existing paid or unpaid registration was changed';
 assert not exists(select from paid_existing_payments b left join public.payments p using(id)
   where b.row is distinct from to_jsonb(p)::text or b.version is distinct from p.xmin::text),
   'A pre-existing payment was changed';
end
$$;
create function pg_temp.expect_checkout_error(statement text,expected_state text,scenario text) returns void language plpgsql as $$
begin
 begin
   execute statement;
 exception when others then
   if sqlstate<>expected_state then
     raise exception '% returned % instead of %: %',scenario,sqlstate,expected_state,sqlerrm;
   end if;
   return;
 end;
 raise exception '% was accepted',scenario;
end
$$;

do $access$
declare
  actor text;
  relation regclass;
  signature text;
begin
  perform pg_temp.assert_existing_checkout_rows();
  assert (select count(*) from public.payments)=(select count(*) from paid_existing_payments);
  assert (select count(*) from public.event_registrations)=(select count(*) from paid_existing_registrations);
  assert not exists(select from private.event_checkout_holds);
  assert not exists(select from private.event_checkout_security_quotes);
  assert not exists(select from private.native_checkout_references);

  foreach actor in array array['anon','authenticated','service_role'] loop
    foreach relation in array array['private.event_checkout_holds','private.event_checkout_policy',
      'private.event_checkout_security_quotes','private.security_release_state','private.native_checkout_references']::regclass[] loop
      assert (select relrowsecurity from pg_class where oid=relation),format('%s was not protected by RLS',relation);
      assert not has_any_column_privilege(actor,relation,'SELECT,INSERT,UPDATE,REFERENCES');
      assert not has_table_privilege(actor,relation,'DELETE,TRUNCATE,TRIGGER');
    end loop;
    foreach signature in array array['private.is_staging_paid_checkout_event(bigint)',
      'private.require_staging_paid_checkout(bigint,bigint,boolean,jsonb)','private.require_staging_paid_checkout_open(bigint,jsonb)',
      'private.native_checkout_gateway_reference(text)',
      'private.reserve_checkout_holds(jsonb,text,uuid)','private.finalize_standard_event_checkout(uuid)'] loop
      assert not has_function_privilege(actor,signature,'EXECUTE'),format('%s can call %s',actor,signature);
    end loop;
    foreach signature in array array['public.resolve_native_checkout_reference(text)','public.save_native_checkout_url(text,text)',
      'public.prepare_native_checkout_payment(text,text,bigint,bigint,numeric,boolean,jsonb)',
      'public.payment_verification_context(text)','public.finalize_paid_event_checkout(uuid)'] loop
      assert has_function_privilege(actor,signature,'EXECUTE')=(actor='service_role'),format('Unexpected %s access to %s',actor,signature);
    end loop;
    foreach signature in array array['public.event_checkout_state(text)','public.cancel_event_checkout(text)'] loop
      assert has_function_privilege(actor,signature,'EXECUTE')=(actor<>'anon'),format('Unexpected %s access to %s',actor,signature);
    end loop;
  end loop;
end
$access$;
\echo Existing paid, pending online and EFT records and private permissions verified.

create temp table paid_fixture_cart as
select jsonb_build_object(
 'source','manual_event','is_test',true,'event_id',f.event_id,'registrant_email',f.payer_email,'staging_payer_auth_id',f.payer_actor,
 'solo_link_updates','[]'::jsonb,'registration_rows',jsonb_agg(jsonb_build_object(
   'event_id',f.event_id,'division_id',f.division_id,'division','Men Open','access_grant_id',f.access_grant,
   'email',r.email,'full_name',r.name,'partner_email',r.partner_email,'partner_name',r.partner_name,
   'status','registered','payment_status','pending','payment_method','platform','registered_by',f.payer_email) order by r.email),
 'covers',jsonb_agg(jsonb_build_object('type','entry','event_id',f.event_id,'email',r.email,'division','Men Open') order by r.email)
) as metadata
from paid_fixture f cross join lateral (values
 (f.payer_email,'Fictional paid rehearsal player 001',f.teammate_email,'Fictional paid rehearsal player 002'),
 (f.teammate_email,'Fictional paid rehearsal player 002',f.payer_email,'Fictional paid rehearsal player 001')
) r(email,name,partner_email,partner_name)
group by f.event_id,f.payer_email,f.payer_actor;
grant select on paid_fixture_cart to authenticated,service_role;

set local role authenticated;
do $player$
declare f paid_fixture; cart jsonb;
begin
  select * into strict f from paid_fixture;
  select metadata into strict cart from paid_fixture_cart;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.payer_actor,'session_id',f.payer_actor,
    'email',f.payer_email,'role','authenticated')::text,true);
  assert public.event_access_grant_valid(f.event_id,f.access_grant);
  assert not public.event_access_grant_valid(f.event_id,f.other_grant);
  perform pg_temp.expect_checkout_error(format('select public.reserve_event_registration_places(%L::jsonb)',
    cart->'registration_rows'),'42501','Direct pending registrations before verified payment');
  assert not exists(select from public.event_registrations where event_id=f.event_id);
end
$player$;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true) as claims \gset

set local role service_role;
do $receipt$
declare
  f paid_fixture;
  cart jsonb;
  wrong_access jsonb;
  payment jsonb;
  binding jsonb;
  reference_map jsonb;
  completed jsonb;
  payment_id uuid;
  access_expires_at timestamptz;
  legacy_claim text := current_setting('request.jwt.claim.role',true);
  app_ref constant text := 'MOBILE-00000000-222c0756-5180-4cb4-9bd7-5e6db9a2a647';
  provider_ref constant text := 'MOBILE-PAID-STAGING-FIXTURE-17949878596810000000042';
  retry_ref constant text := 'MOBILE-PAID-STAGING-RENAMED-17949878596820000000042';
  url constant text := 'https://checkout.example.test/named-fixture';
begin
  select * into strict f from paid_fixture;
  select metadata into strict cart from paid_fixture_cart;
  wrong_access:=jsonb_set(cart,'{registration_rows,0,access_grant_id}',to_jsonb(f.other_grant));
  perform pg_temp.expect_checkout_error(format(
   'select public.prepare_native_checkout_payment(%L,%L,%s,%s,210,true,%L::jsonb)',
   app_ref,provider_ref,f.payer_player,f.event_id,wrong_access),'42501','A code grant issued to the teammate');

  reset role;
  select expires_at into strict access_expires_at from public.event_access_grants where id=f.access_grant;
  update public.event_access_grants set expires_at=now()-interval '1 second' where id=f.access_grant;
  set local role service_role;
  perform pg_temp.expect_checkout_error(format(
   'select public.prepare_native_checkout_payment(%L,%L,%s,%s,210,true,%L::jsonb)',
   app_ref,provider_ref,f.payer_player,f.event_id,cart),'42501','An expired code grant at checkout creation');
  reset role;
  update public.event_access_grants set expires_at=access_expires_at where id=f.access_grant;
  set local role service_role;

  perform pg_temp.expect_checkout_error(format(
   'select public.prepare_native_checkout_payment(%L,%L,%s,%s,209,true,%L::jsonb)',
   app_ref,provider_ref,f.payer_player,f.event_id,cart),'22023','An amount below the server quote');
  perform pg_temp.expect_checkout_error(format(
   'select public.prepare_native_checkout_payment(%L,%L,%s,%s,210,false,%L::jsonb)',
   app_ref,provider_ref,f.payer_player,f.event_id,cart),'42501','A real-mode payment for the enrolled test event');
  perform pg_temp.expect_checkout_error(format(
   'select public.prepare_native_checkout_payment(%L,%L,%s,942001,210,true,%L::jsonb)',
   app_ref,provider_ref,f.payer_player,cart),'42501','A test checkout for an unrelated event');
  perform pg_temp.expect_checkout_error(format(
   'select public.finalize_paid_event_checkout(id) from public.payments where reference=%L',
   'fixture-before-paid'),'42501','A legacy captured payment through the rehearsal finalizer');
  perform pg_temp.expect_checkout_error(format('select public.payment_verification_context(%L)','fixture-before-paid'),
    '22023','An unrelated receipt through the rehearsal verification RPC');
  assert public.resolve_native_checkout_reference(app_ref) is null;
  assert not exists(select from public.payments where event_id=f.event_id);
  reset role;
  assert not exists(select from private.event_checkout_holds);
  assert not exists(select from private.event_checkout_security_quotes);
  set local role service_role;

  payment:=public.prepare_native_checkout_payment(app_ref,provider_ref,f.payer_player,f.event_id,210,true,cart);
  payment_id:=(payment->>'id')::uuid;
  assert payment->>'reference'=provider_ref and (payment->>'event_id')::bigint=f.event_id;
  assert payment->>'status'='processing' and (payment->>'is_test')::boolean;
  assert public.prepare_native_checkout_payment(app_ref,retry_ref,f.payer_player,f.event_id,210,true,cart)=payment;
  reset role;
  assert (select count(*)=2 and bool_and(h.state='active' and h.expires_at>now()
    and h.payment_id=(payment->>'id')::uuid and h.division_id=f.division_id and h.owner_email=f.payer_email)
    from private.event_checkout_holds h where h.event_id=f.event_id);
  set local role service_role;
  reference_map:=jsonb_build_object('app_reference',app_ref,'gateway_reference',provider_ref,'event_id',f.event_id);
  assert public.resolve_native_checkout_reference(app_ref)=reference_map;
  assert public.resolve_native_checkout_reference(provider_ref)=reference_map;
  assert public.resolve_native_checkout_reference(retry_ref) is null;
  assert public.save_native_checkout_url(provider_ref,url)=url;
  assert public.save_native_checkout_url(provider_ref,'https://checkout.example.test/retry')=url;
  assert public.save_native_checkout_url('fixture-before-paid',url) is null;
  assert not exists(select from public.event_registrations where event_id=f.event_id);

  binding:=public.payment_verification_context(provider_ref);
  assert binding=jsonb_build_object('reference',provider_ref,'currency','ZAR','amount',210,'is_test',true);
  perform pg_temp.expect_checkout_error(format('select public.finalize_paid_event_checkout(%L)',payment_id),
    'P0001','Finalization before provider verification');
  perform pg_temp.expect_checkout_error(format('update public.payments set amount=211 where id=%L',payment_id),
    '22023','Changing a checkout after its quote is bound');

  -- This is the worker write after the provider verification. No gateway or
  -- browser endpoint is called from the disposable database.
  update public.payments set status='success' where id=payment_id and status='processing';
  reset role;
  update public.event_access_grants set expires_at=now()-interval '1 second' where id=f.access_grant;
  set local role service_role;
  perform pg_temp.expect_checkout_error(format('select public.finalize_paid_event_checkout(%L)',payment_id),
    '42501','An expired code grant at finalization');
  assert not exists(select from public.event_registrations where event_id=f.event_id);
  assert current_setting('request.jwt.claim.role',true) is not distinct from legacy_claim;
  reset role;
  update public.event_access_grants set expires_at=access_expires_at where id=f.access_grant;
  set local role service_role;
  completed:=public.finalize_paid_event_checkout(payment_id);
  assert completed->'persisted'='true'::jsonb and jsonb_array_length(completed->'savedRows')=2;
  assert current_setting('request.jwt.claim.role',true) is not distinct from legacy_claim;
  assert public.finalize_paid_event_checkout(payment_id)=jsonb_build_object('savedRows','[]'::jsonb,'persisted',false);
  assert (select count(*) from public.payments where event_id=f.event_id)=1;
  assert (select count(*)=2 and bool_and(payment_status='paid' and partner_payment_status='paid'
    and status='registered' and is_test and access_grant_id=f.access_grant and registered_by=f.payer_email)
    from public.event_registrations where event_id=f.event_id and division_id=f.division_id);
end
$receipt$;
reset role;

do $$ begin
  assert (select count(*)=2 and bool_and(state='converted' and payment_id is not null)
    from private.event_checkout_holds where event_id=(select event_id from paid_fixture));
  assert (select count(*) from private.native_checkout_references)=1;
  assert (select count(*) from private.event_checkout_security_quotes)=1;
  perform pg_temp.assert_existing_checkout_rows();
end $$;

-- An ordinary processing payment must still use the legacy registration
-- trigger outside the enrolled fixture and must never create a staged hold.
set local role service_role;
insert into public.payments(player_id,event_id,amount,status,payment_type,reference,metadata)
values(4,942001,105,'processing','event_entry_fee','fixture-after-legacy',
 '{"source":"manual_event","registrant_email":"actor4@example.test",
 "covers":[{"type":"entry","email":"actor4@example.test","division":"Open"}],
 "registration_rows":[{"event_id":942001,"division_id":"60000000-0000-0000-0000-000000942001","division":"Open",
 "email":"actor4@example.test","registered_by":"actor4@example.test","full_name":"Legacy post-install","payment_method":"platform"}]}');
reset role;
do $$ begin
  assert (select count(*)=1 and bool_and(status='registered' and payment_status='pending' and not is_test)
    from public.event_registrations where event_id=942001 and email='actor4@example.test');
  assert not exists(select from private.event_checkout_holds where event_id=942001);
  assert not exists(select from private.event_checkout_security_quotes q join public.payments p on p.id=q.payment_id where p.event_id=942001);
  perform pg_temp.assert_existing_checkout_rows();
end $$;
commit;
\echo Fake named payment verified two paid registrations with one receipt and no changes to existing records.
\echo A new ordinary checkout still reserves through the legacy registration path.
