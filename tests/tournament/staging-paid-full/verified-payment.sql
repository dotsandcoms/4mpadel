\set ON_ERROR_STOP on
\getenv fixture_access_code FOURM_PAID_STAGING_ACCESS_CODE
begin;

create temporary table paid_full_checkout on commit drop as
select c.id event_id,d.id division_id,d.name division,u.id payer_auth_id,u.email payer_email,profile.id payer_player_id,
  'rehearsal-'||substr(c.slug,length('paid-rehearsal-')+1)||'-002@example.test' teammate_email,
  (select s.id from auth.sessions s where s.user_id=u.id) payer_session,
  'MOBILE-'||left(u.id::text,8)||'-'||gen_random_uuid()::text app_ref,
  'MOBILE-PAID-FULL-17949878596810000000042'::text provider_ref,
  d.entry_fee*2+round(d.entry_fee*2*coalesce(commerce.event_fee_percent,0)/100,2) amount,
  null::uuid access_grant
from public.calendar c join public.tournament_divisions d on d.event_id=c.id
join auth.users u on u.id=:'fixture_payer_id'::uuid join public.players profile on profile.email=u.email
cross join public.commerce_config commerce
where c.id=:'fixture_event_id'::bigint and d.id=:'fixture_division_id'::uuid and commerce.id='default';

grant select on paid_full_checkout to authenticated,service_role;
select event_id as registration_event, set_config('request.jwt.claims',jsonb_build_object(
  'role','authenticated','sub',payer_auth_id,'email',payer_email,'session_id',payer_session)::text,true) as fixture_claims
from paid_full_checkout \gset
set local role authenticated;
select public.unlock_event_registration($1::bigint,$2::text) as reviewed_grant
\bind :registration_event :fixture_access_code
\gset
reset role;
update paid_full_checkout set access_grant=:'reviewed_grant'::uuid;

create temporary table paid_full_cart on commit drop as
select jsonb_build_object(
  'source','manual_event','is_test',true,'event_id',c.event_id,'registrant_email',c.payer_email,
  'staging_payer_auth_id',c.payer_auth_id,'solo_link_updates','[]'::jsonb,
  'registration_rows',jsonb_agg(jsonb_build_object(
    'event_id',c.event_id,'division_id',c.division_id,'division',c.division,'email',p.email,'full_name',p.name,
    'partner_email',teammate.email,'partner_name',teammate.name,'registered_by',c.payer_email,
    'access_grant_id',c.access_grant,'status','registered','payment_status','pending','payment_method','platform') order by p.email),
  'covers',jsonb_agg(jsonb_build_object('type','entry','event_id',c.event_id,'email',p.email,'division',c.division) order by p.email)
) metadata
from paid_full_checkout c join public.players p on p.email in (c.payer_email,c.teammate_email)
join public.players teammate on teammate.email=case p.email when c.payer_email then c.teammate_email else c.payer_email end
group by c.event_id,c.payer_email,c.payer_auth_id;
grant select on paid_full_cart to service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true) as fixture_worker \gset
set local role service_role;
select (public.prepare_native_checkout_payment(c.app_ref,c.provider_ref,c.payer_player_id,c.event_id,c.amount,true,p.metadata)->>'id')::uuid as saved_payment
from paid_full_checkout c cross join paid_full_cart p \gset
reset role;

do $$ begin
  assert (select count(*)=2 and bool_and(state='active') from private.event_checkout_holds h
    where h.event_id=(select event_id from paid_full_checkout));
  assert not exists(select from public.event_registrations where event_id=(select event_id from paid_full_checkout));
end $$;

set local role service_role;
do $$ begin
  assert (select public.payment_verification_context(provider_ref)=jsonb_build_object(
    'reference',provider_ref,'currency','ZAR','amount',amount,'is_test',true) from paid_full_checkout);
end $$;
-- Model the provider's already verified success inside the real ledger worker boundary.
update public.payments set status='success' where id=:'saved_payment'::uuid and is_test is true and status='processing';
select public.finalize_paid_event_checkout(:'saved_payment'::uuid) as finalized_payment \gset
select public.finalize_paid_event_checkout(:'saved_payment'::uuid) as repeated_payment \gset
reset role;
select set_config('fourm.full_fixture_finalized', :'finalized_payment', true) as finalized_context \gset
select set_config('fourm.full_fixture_repeated', :'repeated_payment', true) as repeated_context \gset
do $$ begin
  assert (current_setting('fourm.full_fixture_finalized')::jsonb->>'persisted')::boolean;
  assert jsonb_array_length(current_setting('fourm.full_fixture_finalized')::jsonb->'savedRows')=2;
  assert not (current_setting('fourm.full_fixture_repeated')::jsonb->>'persisted')::boolean;
  assert (select count(*)=2 and bool_and(is_test and payment_status='paid') from public.event_registrations
    where event_id=(select event_id from paid_full_checkout));
end $$;

create table paid_full_test.original_payment as
select c.event_id, p.id payment_id, to_jsonb(p) receipt, p.xmin::text receipt_version,
  (select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id)
    from public.event_registrations r where r.event_id=c.event_id) paid_rows
from paid_full_checkout c join public.payments p on p.id=:'saved_payment'::uuid;
commit;
\echo PASS: verified one simulated receipt, converted two private holds, and persisted exactly two paid registrations
