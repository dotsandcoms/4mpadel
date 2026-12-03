-- A fee can need review both before and after money was actually settled.
-- Only the exact successful and independently split-verified ledger qualifies.
create function private.native_club_fee_payment_verified(p_fee private.native_club_league_fees)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from public.payments p
    join private.payment_paystack_splits s on s.payment_id=p.id and s.reference=p.reference
    where p.id=p_fee.payment_id and p.event_id=p_fee.event_id and p.reference=p_fee.reference
      and p.payment_type='club_league_entry_fee' and p.status='success' and p.currency='ZAR'
      and p.amount=p_fee.amount_cents::numeric/100 and p.is_test=p_fee.is_test
      and s.event_id=p_fee.event_id and s.amount_cents=p_fee.amount_cents and s.verified_at is not null
      and s.domain=case when p_fee.is_test then 'test' else 'live' end
  )
$$;
revoke all on function private.native_club_fee_payment_verified(private.native_club_league_fees)
  from public,anon,authenticated,service_role;

-- This receipt is returned to the service checkout RPCs only. The player fee
-- reader has its own projection and retains its existing interface.
create or replace function private.native_club_fee_checkout_receipt(p_fee private.native_club_league_fees,p_initialize boolean)
returns jsonb language sql stable set search_path='' as $$
  select private.native_club_fee_receipt(p_fee)||jsonb_build_object(
    'payerEmail',(select lower(btrim(p.email)) from public.players p where p.id=p_fee.payer_id),
    'reference',p_fee.reference,'isTest',p_fee.is_test,
    'authorizationUrl',case when p_fee.status='pending' and private.native_club_fee_request_valid(p_fee)
      then p_fee.authorization_url end,
    'initialize',p_initialize,'verified',private.native_club_fee_payment_verified(p_fee))
    ||coalesce((select jsonb_build_object('split',jsonb_build_object('code',s.code,'retainedCents',s.retained_cents,'providerId',s.provider_id))
      from private.payment_paystack_splits s where s.reference=p_fee.reference),'{}'::jsonb)
$$;

create or replace function public.save_native_club_league_checkout_url(p_reference text,p_url text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_fee private.native_club_league_fees; v_event bigint;
begin
  perform private.native_club_fee_service_access();
  if p_url is null or char_length(p_url)>500
    or p_url !~ '^https://checkout\.paystack\.com/[A-Za-z0-9._~%-]+$' then
    raise exception 'Checkout link verification failed.' using errcode='22023';
  end if;
  select f.event_id into v_event from private.native_club_league_fees f where f.reference=p_reference;
  if not found then raise exception 'Checkout not found.' using errcode='22023'; end if;
  -- Provider initialization runs outside the database. Recheck the event and
  -- request under the same Calendar-then-fee lock used by cancellation.
  perform 1 from public.calendar c where c.id=v_event for no key update;
  select f.* into v_fee from private.native_club_league_fees f where f.reference=p_reference for update;
  if v_fee.id is null or v_fee.checkout_started_at is null then
    raise exception 'Checkout not found.' using errcode='22023';
  end if;
  if not private.native_club_fee_request_valid(v_fee) then
    return private.native_club_fee_checkout_receipt(v_fee,false);
  end if;
  if v_fee.authorization_url is not null and v_fee.authorization_url is distinct from p_url then
    raise exception 'The checkout link changed.' using errcode='40001';
  end if;
  if v_fee.status='pending' and v_fee.authorization_url is null then
    update private.native_club_league_fees set authorization_url=p_url where id=v_fee.id returning * into v_fee;
  end if;
  return private.native_club_fee_checkout_receipt(v_fee,false);
end $$;

-- Preserve the existing gateway binding and split-verification worker.
alter function public.confirm_native_club_league_checkout(text,jsonb) set schema private;
alter function private.confirm_native_club_league_checkout(text,jsonb) rename to settle_native_club_league_checkout;
revoke all on function private.settle_native_club_league_checkout(text,jsonb) from public,anon,authenticated,service_role;

create function public.confirm_native_club_league_checkout(p_reference text,p_gateway jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_receipt jsonb; v_fee private.native_club_league_fees;
begin
  perform private.native_club_fee_service_access();
  v_receipt:=private.settle_native_club_league_checkout(p_reference,p_gateway);
  select * into strict v_fee from private.native_club_league_fees where reference=p_reference;
  return v_receipt||jsonb_build_object('verified',private.native_club_fee_payment_verified(v_fee));
end $$;
revoke all on function public.confirm_native_club_league_checkout(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.confirm_native_club_league_checkout(text,jsonb) to service_role;
notify pgrst,'reload schema';
