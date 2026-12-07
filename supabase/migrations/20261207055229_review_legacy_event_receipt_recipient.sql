begin;

-- Attribute an existing manual receipt without changing its method or allocation.
create function private.admin_correct_event_receipt_recipient(
  p_event bigint,p_payment uuid,p_actor uuid,p_recipient text,p_note text,p_expected jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  event_row public.calendar;
  receipt public.payments;
  saved public.payments;
  entry public.event_registrations;
  entry_id text;
  meta jsonb;
  revised jsonb;
  note text:=btrim(coalesce(p_note,''));
begin
  if p_actor is null or auth.uid() is distinct from p_actor
    or private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true
    or public.can_manage_event(p_event) is distinct from true then
    raise exception 'Current platform super-admin access is required for this event.' using errcode='42501';
  end if;
  if coalesce(p_recipient,'') not in ('4m','organiser') or char_length(note) not between 1 and 2000 then
    raise exception 'Choose the recipient and enter a note of up to 2,000 characters.' using errcode='22023';
  end if;
  if note ~ '\yT[0-9]{10,}\y' then
    raise exception 'Review Paystack references in Payments.' using errcode='22023';
  end if;

  select c.* into event_row from public.calendar c where c.id=p_event and c.is_manual is true for share nowait;
  if event_row.id is null then raise exception 'Choose a 4M-hosted event.' using errcode='42501'; end if;
  select p.* into receipt from public.payments p where p.id=p_payment and p.event_id=p_event for update nowait;
  if receipt.id is null or receipt.status is distinct from 'success' or receipt.payment_type is distinct from 'event_entry_fee'
    or not coalesce(receipt.amount>0 and receipt.amount<'Infinity'::numeric,false)
    or receipt.is_test is true or coalesce(receipt.payment_method,'') not in ('manual','eft','cash','external') then
    raise exception 'Choose a successful manual entry receipt in this event.' using errcode='22023';
  end if;
  if jsonb_build_object('amount',receipt.amount,'method',receipt.payment_method,'reference',receipt.reference,
    'metadata',receipt.metadata,'is_test',receipt.is_test) is distinct from p_expected then
    raise exception 'The receipt changed. Reopen it before saving.' using errcode='40001';
  end if;

  meta:=coalesce(receipt.metadata,'{}'::jsonb);
  if jsonb_typeof(meta)='string' then
    begin meta:=(meta#>>'{}')::jsonb;
    exception when invalid_text_representation then
      raise exception 'The receipt metadata needs review.' using errcode='22023';
    end;
  end if;
  if jsonb_typeof(meta) is distinct from 'object' then
    raise exception 'The receipt metadata needs review.' using errcode='22023';
  end if;
  if coalesce(meta->>'is_test','false')<>'false' or coalesce(meta->>'free_entry','false')<>'false'
    or coalesce(meta->>'comp_entry','false')<>'false' or coalesce(receipt.reference,'') like 'MANUAL-ADMIN-COMP-%'
    or coalesce(meta->>'source','') in ('admin_add_player','manual_event','division_switch','native_event','native_entry_balance')
    or nullif(btrim(meta->>'paystack_ref'),'') is not null or meta ? 'organisation_paystack'
    or coalesce(receipt.reference,'') ~* '^(T[0-9]{10,}$|MOBILE-|PAYSTACK-|LIC-)'
    or concat_ws(' ',meta->>'note',meta->>'payment_note') ~ '\yT[0-9]{10,}\y'
    or meta->>'license_type' in ('full','temporary')
    or (meta->'covers') @> '[{"type":"license"}]'::jsonb
    or exists(select 1 from private.event_checkout_security_quotes q where q.payment_id=p_payment)
    or exists(select 1 from private.event_license_quotes q where q.payment_id=p_payment)
    or (event_row.organiser_settlement_confirmation->'receipt_links') @> jsonb_build_array(jsonb_build_object('payment_id',p_payment)) then
    raise exception 'This receipt needs a different reconciliation workflow.' using errcode='22023';
  end if;
  if nullif(receipt.reference,'') is not null and exists (
    select 1 from public.payments p
    cross join lateral (select case
      when jsonb_typeof(p.metadata)='string' and pg_input_is_valid(p.metadata#>>'{}','jsonb') then (p.metadata#>>'{}')::jsonb
      else p.metadata end as data) other
    where p.event_id=p_event and p.id<>p_payment and p.status in ('success','refunded')
      and (p.reference=receipt.reference or p.payment_type='event_entry_fee' and (
        other.data->>'paystack_ref'=receipt.reference
        or (event_row.organiser_settlement_confirmation->'receipt_links') @> jsonb_build_array(
          jsonb_build_object('payment_id',p.id,'reference',receipt.reference))
      ))
  ) then
    raise exception 'Reconcile the shared receipt reference in Payments.' using errcode='22023';
  end if;

  entry_id:=coalesce(nullif(meta->>'registration_id',''),substring(receipt.reference from '^MANUAL-ADMIN-([0-9a-fA-F-]{36})$'));
  if entry_id is not null then
    if entry_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      raise exception 'The receipt registration link needs review.' using errcode='22023';
    end if;
    select r.* into entry from public.event_registrations r where r.id=entry_id::uuid and r.event_id=p_event for share nowait;
    if entry.id is null then raise exception 'The receipt registration link needs review.' using errcode='22023'; end if;
  end if;
  if entry.refunded_at is not null or coalesce(entry.refund_amount,0)>0 or entry.payment_status='refunded'
    or exists (select 1 from public.payment_refunds r where r.status is distinct from 'failed'
      and (r.payment_id=p_payment or r.paystack_reference=receipt.reference or r.event_registration_id=entry.id)) then
    raise exception 'This receipt has a refund record. Review it in Payments.' using errcode='22023';
  end if;

  revised:=meta||jsonb_build_object('collection_recipient',p_recipient,'note',note,'payment_note',note);
  if revised=meta then raise exception 'The recipient and note already match this receipt.' using errcode='22023'; end if;
  update public.payments p set metadata=revised where p.id=p_payment and p.event_id=p_event returning p.* into strict saved;
  if saved.metadata is distinct from revised or (to_jsonb(saved)-'metadata') is distinct from (to_jsonb(receipt)-'metadata') then
    raise exception 'The correction would also change unreviewed payment information.';
  end if;
  perform public._insert_event_activity(p_event,auth.email(),'SUPER_ADMIN','payment_recipient_updated','FINANCE',
    'Corrected the collection recipient on a manual entry receipt',jsonb_build_object('payment_id',p_payment,
      'registration_id',entry.id,'previous_collection_recipient',meta->>'collection_recipient','collection_recipient',p_recipient,'note',note));
  return jsonb_build_object('eventId',p_event,'paymentId',saved.id,'recipient',p_recipient,'note',note);
end;
$$;

revoke all on function private.admin_correct_event_receipt_recipient(bigint,uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.admin_correct_event_receipt_recipient(bigint,uuid,uuid,text,text,jsonb) to authenticated;

create function public.admin_correct_event_receipt_recipient(
  p_event bigint,p_payment uuid,p_actor uuid,p_recipient text,p_note text,p_expected jsonb
) returns jsonb language sql security invoker set search_path='' as $$
  select private.admin_correct_event_receipt_recipient(p_event,p_payment,p_actor,p_recipient,p_note,p_expected);
$$;
revoke all on function public.admin_correct_event_receipt_recipient(bigint,uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.admin_correct_event_receipt_recipient(bigint,uuid,uuid,text,text,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
