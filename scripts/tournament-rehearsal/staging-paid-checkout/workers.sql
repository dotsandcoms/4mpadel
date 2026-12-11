-- The legacy trigger still handles unrelated events. This trigger handles
-- admitted fictional receipts and holds both places in the ledger transaction.
create function private.staging_reserve_paid_checkout_holds() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if private.is_staging_paid_checkout_event(new.event_id)
    and new.status in ('pending','processing') and new.payment_type='event_entry_fee' then
    perform private.reserve_checkout_holds(new.metadata->'registration_rows',new.metadata->>'registrant_email',new.id);
  end if;
  return new;
end
$$;

create trigger staging_reserve_paid_checkout_holds before insert on public.payments
  for each row execute function private.staging_reserve_paid_checkout_holds();

create trigger require_paid_online_registration before insert or update on public.event_registrations
  for each row execute function private.require_paid_online_registration();

create function public.finalize_paid_event_checkout(p_payment_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  saved public.payments;
  persisted jsonb;
  previous_claim text := current_setting('request.jwt.claim.role',true);
begin
  if auth.jwt()->>'role' is distinct from 'service_role' then
    raise exception 'Verified test payment worker required.' using errcode='42501';
  end if;
  select * into saved from public.payments where id=p_payment_id for update;
  if not found then raise exception 'Test checkout not found.' using errcode='22023'; end if;
  perform private.require_staging_paid_checkout(saved.event_id,saved.player_id,saved.is_test,saved.metadata);
  if not exists (select from private.event_checkout_security_quotes where payment_id=saved.id) then
    raise exception 'The verified test checkout quote is missing.' using errcode='22023';
  end if;
  -- The installed registration-code trigger reads the legacy role claim.
  -- Bridge only this authenticated worker call, then restore its prior context.
  perform set_config('request.jwt.claim.role','service_role',true);
  persisted := private.finalize_standard_event_checkout(p_payment_id);
  perform set_config('request.jwt.claim.role',coalesce(previous_claim,''),true);
  return persisted;
end
$$;

revoke all on function private.finance_event(bigint),private.worker_write(),private.current_entry_fee(bigint,uuid,text),
  private.checkout_cart(public.payments),private.validate_event_checkout(public.payments),private.guard_payment_integrity(),
  private.guard_registration_integrity(),private.sync_registration_partner_status(),private.canonical_checkout_contacts(jsonb,bigint),
  private.canonical_entry_contact(text,bigint),private.checkout_roster(bigint,uuid),private.assert_checkout_hold_capacity(bigint,uuid),
  private.reserve_checkout_holds(jsonb,text,uuid),private.staging_reserve_paid_checkout_holds(),private.require_paid_online_registration(),
  private.finalize_standard_event_checkout(uuid) from public,anon,authenticated,service_role;

revoke all on function public.finalize_paid_event_checkout(uuid),public.event_checkout_state(text),public.cancel_event_checkout(text)
  from public,anon,authenticated,service_role;
grant execute on function public.finalize_paid_event_checkout(uuid) to service_role;
grant execute on function public.event_checkout_state(text),public.cancel_event_checkout(text) to authenticated,service_role;
