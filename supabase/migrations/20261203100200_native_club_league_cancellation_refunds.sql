-- Reserve exactly one whole-fee refund for each verified settlement in the cancelled round.
alter table public.payment_refunds drop constraint payment_refunds_reason_check;
alter table public.payment_refunds add constraint payment_refunds_reason_check check (reason in (
  'owner_withdraw','partner_withdraw','owner_removed_partner','admin_removal','admin_cash_refund',
  'division_switch','event_cancelled','division_cancelled','club_league_fee_cancelled'
));
alter table private.paystack_split_refund_claims drop constraint paystack_split_refund_claims_cover_type_check;
alter table private.paystack_split_refund_claims add constraint paystack_split_refund_claims_cover_type_check
  check (cover_type in ('entry','license','club_league_fee'));

create table private.native_club_league_cancel_refunds (
  fee_id uuid primary key references private.native_club_league_fees(id) on delete restrict,
  event_id bigint not null,
  round_number integer not null,
  refund_id uuid unique references public.payment_refunds(id) on delete restrict,
  issue text check (issue in ('settlement_review','refund_already_recorded')),
  attempted_at timestamptz,
  next_reconcile_at timestamptz,
  recovery_attempted_at timestamptz,
  foreign key (event_id,round_number) references private.native_league_cancellations(event_id,round_number) on delete restrict,
  check ((attempted_at is null)=(next_reconcile_at is null)),
  check (attempted_at is null or refund_id is not null),
  check (recovery_attempted_at is null or (attempted_at is not null and recovery_attempted_at>=attempted_at))
);
create index native_club_cancel_refunds_scope on private.native_club_league_cancel_refunds(event_id,round_number);
alter table private.native_club_league_cancel_refunds enable row level security;
revoke all on private.native_club_league_cancel_refunds from public,anon,authenticated,service_role;

create function private.reserve_native_club_cancellation_refund(p_fee private.native_club_league_fees) returns void
language plpgsql security definer set search_path='' as $$
declare
  cancellation private.native_league_cancellations;
  work private.native_club_league_cancel_refunds;
  split private.payment_paystack_splits;
  payment public.payments;
  refund uuid;
begin
  if p_fee.status not in ('paid','review','pending') or p_fee.checkout_started_at is null then return; end if;
  select * into cancellation from private.native_league_cancellations
    where event_id=p_fee.event_id and league_kind='club' and round_number=p_fee.round_number;
  if not found then return; end if;

  insert into private.native_club_league_cancel_refunds(fee_id,event_id,round_number)
    values(p_fee.id,p_fee.event_id,p_fee.round_number) on conflict(fee_id) do nothing;
  select * into strict work from private.native_club_league_cancel_refunds where fee_id=p_fee.id for update;
  if work.refund_id is not null then return; end if;

  select * into payment from public.payments where id=p_fee.payment_id;
  if payment.status is distinct from 'success' and p_fee.status='pending' then return; end if;
  select * into split from private.payment_paystack_splits where reference=p_fee.reference for update;
  if p_fee.status not in ('paid','review') or payment.status is distinct from 'success'
    or payment.id is distinct from split.payment_id or payment.event_id is distinct from p_fee.event_id
    or payment.player_id is distinct from p_fee.payer_id or payment.reference is distinct from p_fee.reference
    or payment.amount is distinct from p_fee.amount_cents::numeric/100 or payment.currency is distinct from 'ZAR'
    or payment.is_test is distinct from p_fee.is_test or payment.payment_method is distinct from 'paystack'
    or payment.payment_type is distinct from 'club_league_entry_fee' or payment.metadata->>'source' is distinct from 'native_club_league_fee'
    or payment.metadata->>'native_club_fee_id' is distinct from p_fee.id::text
    or payment.metadata->>'request_id' is distinct from p_fee.request_id::text
    or payment.metadata->>'round' is distinct from p_fee.round_number::text
    or payment.metadata->>'event_id' is distinct from p_fee.event_id::text
    or split.event_id is distinct from p_fee.event_id or split.verified_at is null
    or split.organisation_id is distinct from cancellation.organisation_id
    or split.domain is distinct from (case when p_fee.is_test then 'test' else 'live' end)
    or split.amount_cents is distinct from p_fee.amount_cents or split.fee_cents is null or split.fee_cents<0
    or split.organiser_cents is null or split.organiser_cents<0
    or split.organiser_cents+split.fee_cents+split.retained_cents is distinct from split.amount_cents then
    update private.native_club_league_cancel_refunds set issue='settlement_review' where fee_id=p_fee.id;
    return;
  end if;

  -- A previously recorded manual exception requires review and cannot get a second reservation.
  if exists(select 1 from public.payment_refunds r where r.payment_id=payment.id or r.paystack_reference=p_fee.reference)
    or exists(select 1 from private.paystack_split_refund_claims c where c.reference=p_fee.reference) then
    update private.native_club_league_cancel_refunds set issue='refund_already_recorded' where fee_id=p_fee.id;
    return;
  end if;

  insert into public.payment_refunds(payment_id,paystack_reference,amount,currency,status,reason,initiated_by,metadata)
  values(payment.id,p_fee.reference,p_fee.amount_cents::numeric/100,'ZAR','pending','club_league_fee_cancelled',cancellation.cancelled_by,
    jsonb_build_object('cover_type','club_league_fee','organisation_paystack_refund',true,'club_league_fee_id',p_fee.id,
      'club_league_round',p_fee.round_number,'original_settlement',jsonb_build_object(
        'organisationId',split.organisation_id,'organiserGrossCents',split.amount_cents-split.retained_cents,
        'retainedCents',split.retained_cents,'organiserNetCents',split.organiser_cents,'providerFeeCents',split.fee_cents)))
  returning id into refund;
  update private.native_club_league_cancel_refunds set refund_id=refund,issue=null where fee_id=p_fee.id;
end $$;

create function private.queue_refunds_after_club_cancellation() returns trigger
language plpgsql security definer set search_path='' as $$
declare fee private.native_club_league_fees;
begin
  for fee in select f.* from private.native_club_league_fees f
    where f.event_id=new.event_id and f.round_number=new.round_number and f.checkout_started_at is not null
  loop
    perform private.reserve_native_club_cancellation_refund(fee);
  end loop;
  return new;
end $$;
create trigger queue_refunds_after_club_cancellation after insert on private.native_league_cancellations
  for each row when (new.league_kind='club') execute function private.queue_refunds_after_club_cancellation();

create function private.queue_late_club_cancellation_refund() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform private.reserve_native_club_cancellation_refund(new);
  return new;
end $$;
-- The original settlement routine locks Calendar and updates the fee after verifying the payment.
create trigger queue_late_club_cancellation_refund after update of status on private.native_club_league_fees
  for each row when (new.status in ('paid','review')) execute function private.queue_late_club_cancellation_refund();

-- Lease one dispatch at a time. Every repeat checks Paystack before considering
-- the single same-reference recovery attempt.
create function public.next_native_club_cancellation_refund(
  p_event bigint,p_round integer,p_organisation uuid,p_actor uuid,p_email text,
  p_live_ready boolean,p_test_ready boolean,p_exclude uuid[] default '{}',p_claim boolean default true
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  event public.calendar;
  cancellation private.native_league_cancellations;
  fee private.native_club_league_fees;
  selected record;
  candidate jsonb;
  processed integer;
  processing integer;
  needs_attention integer;
  pending integer;
  has_more boolean;
  run_at timestamptz:=clock_timestamp();
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required.' using errcode='42501'; end if;
  if p_round is null or p_round<1 or p_claim is null or p_live_ready is null or p_test_ready is null then
    raise exception 'Review the cancelled Club League round.' using errcode='22023';
  end if;
  perform 1 from auth.users u where u.id=p_actor and lower(btrim(u.email))=lower(btrim(p_email)) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=run_at) for share;
  if not found then raise exception 'An active account is required.' using errcode='42501'; end if;
  if p_organisation is null then
    if public.is_super_admin(p_email) is distinct from true then
      raise exception 'Platform administrator access is required.' using errcode='42501';
    end if;
  else
    perform 1 from public.organisations o where o.id=p_organisation and o.status='approved' for share;
    if not found then raise exception 'Current access to the host organisation is required.' using errcode='42501'; end if;
    if public.is_super_admin(p_email) is distinct from true then
      perform 1 from public.organisation_members m where m.organisation_id=p_organisation and m.role in ('owner','admin')
        and lower(btrim(m.user_email))=lower(btrim(p_email)) for share;
      if not found then raise exception 'Current organisation owner or administrator access is required.' using errcode='42501'; end if;
    end if;
  end if;
  -- Match the cancellation procedure's organisation-before-Calendar lock order.
  select * into event from public.calendar where id=p_event for no key update;
  if not found then raise exception 'The cancelled Club League was not found.' using errcode='P0002'; end if;
  if p_organisation is not null and p_organisation is distinct from event.organisation_id then
    raise exception 'Current access to the host organisation is required.' using errcode='42501';
  end if;
  select * into cancellation from private.native_league_cancellations
    where event_id=p_event and league_kind='club' and round_number=p_round;
  if not found or event.event_status is distinct from 'cancelled'
    or cancellation.organisation_id is distinct from event.organisation_id then
    raise exception 'The cancelled Club League scope could not be verified.' using errcode='40001';
  end if;

  -- Recover cancellations saved before this refund migration was installed.
  for fee in select f.* from private.native_club_league_fees f
    where f.event_id=p_event and f.round_number=p_round and f.checkout_started_at is not null
      and f.status in ('pending','paid','review')
      and not exists(select 1 from private.native_club_league_cancel_refunds q where q.fee_id=f.id)
  loop
    perform private.reserve_native_club_cancellation_refund(fee);
  end loop;

  if p_claim then
    select q.fee_id,q.refund_id,q.attempted_at,q.recovery_attempted_at,r.paystack_refund_id,
      r.status,s.reference,s.amount_cents,s.domain into selected
    from private.native_club_league_cancel_refunds q
    join public.payment_refunds r on r.id=q.refund_id
    join private.payment_paystack_splits s on s.payment_id=r.payment_id and s.reference=r.paystack_reference
    where q.event_id=p_event and q.round_number=p_round and q.issue is null and r.status<>'processed'
      and not(q.refund_id=any(coalesce(p_exclude,'{}')))
      and (q.next_reconcile_at is null or q.next_reconcile_at<=run_at)
      and ((s.domain='live' and p_live_ready) or (s.domain='test' and p_test_ready))
    order by q.attempted_at nulls first,q.fee_id limit 1 for update of q;
    if found then
      update private.native_club_league_cancel_refunds set attempted_at=coalesce(attempted_at,run_at),
        next_reconcile_at=run_at+interval '1 minute' where fee_id=selected.fee_id;
      candidate:=jsonb_build_object('refundId',selected.refund_id,'originalReference',selected.reference,'amountCents',selected.amount_cents,
        'domain',selected.domain,'mode',case when selected.attempted_at is null then 'submit'
          when selected.recovery_attempted_at is null and selected.paystack_refund_id is null
            and selected.status in ('pending','needs_attention') then 'recover'
          else 'reconcile' end);
    end if;
  end if;

  with states as (
    select case when r.status='processed' then 'processed'
      when q.issue is not null or r.status in ('failed','needs_attention') or
        (q.refund_id is not null and ((s.domain='live' and not p_live_ready) or (s.domain='test' and not p_test_ready) or s.domain is null))
        then 'attention'
      when q.attempted_at is not null then 'processing'
      else 'pending' end as state
    from private.native_club_league_cancel_refunds q left join public.payment_refunds r on r.id=q.refund_id
    left join private.payment_paystack_splits s on s.payment_id=r.payment_id and s.reference=r.paystack_reference
    where q.event_id=p_event and q.round_number=p_round
  ) select count(*) filter(where state='processed'),count(*) filter(where state='processing'),
    count(*) filter(where state='attention'),count(*) filter(where state='pending')
    into processed,processing,needs_attention,pending from states;
  select exists(
    select 1 from private.native_club_league_cancel_refunds q
    join public.payment_refunds r on r.id=q.refund_id
    join private.payment_paystack_splits s on s.payment_id=r.payment_id and s.reference=r.paystack_reference
    where q.event_id=p_event and q.round_number=p_round and q.attempted_at is null and q.issue is null
      and r.status='pending' and ((s.domain='live' and p_live_ready) or (s.domain='test' and p_test_ready))
  ) into has_more;
  return jsonb_build_object('eventId',p_event::text,'roundNumber',p_round,'status',case when needs_attention>0 then 'needs_attention'
    when processing+pending>0 then 'processing' else 'complete' end,'processed',processed,'processing',processing,
    'needsAttention',needs_attention,'pending',pending,'hasMore',has_more,'candidate',candidate);
end $$;

create unique index one_club_cancellation_refund_claim on private.paystack_split_refund_claims(reference)
  where cover_type='club_league_fee';

-- Preserve the existing entry and licence implementation. Club fees use their own
-- whole-payment claim instead of treating the retained component as a licence.
alter function public.claim_paystack_split_refund(text,uuid,bigint,boolean) rename to claim_legacy_paystack_split_refund;
alter function public.claim_legacy_paystack_split_refund(text,uuid,bigint,boolean) set schema private;
revoke all on function private.claim_legacy_paystack_split_refund(text,uuid,bigint,boolean) from public,anon,authenticated,service_role;
create function public.claim_paystack_split_refund(p_reference text,p_refund_id uuid,p_amount_cents bigint,p_funding_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  split private.payment_paystack_splits;
  refund public.payment_refunds;
  work private.native_club_league_cancel_refunds;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required.' using errcode='42501'; end if;
  if p_reference not like 'CLUB-%' then
    return private.claim_legacy_paystack_split_refund(p_reference,p_refund_id,p_amount_cents,p_funding_confirmed);
  end if;
  select * into work from private.native_club_league_cancel_refunds where refund_id=p_refund_id;
  if not found or work.attempted_at is null or work.issue is not null then
    raise exception 'Review the original Club League fee reservation before refunding.' using errcode='42501';
  end if;
  select * into refund from public.payment_refunds where id=p_refund_id;
  select * into split from private.payment_paystack_splits where reference=p_reference for update;
  if split.verified_at is null or (split.domain='live' and p_funding_confirmed is distinct from true)
    or split.domain not in ('live','test') then
    raise exception 'This refund needs Paystack funding review before it can be sent.' using errcode='42501';
  end if;
  if refund.payment_id is distinct from split.payment_id or refund.paystack_reference is distinct from p_reference
    or refund.currency is distinct from 'ZAR' or refund.event_registration_id is not null
    or refund.reason is distinct from 'club_league_fee_cancelled' or refund.metadata->>'cover_type' is distinct from 'club_league_fee'
    or refund.amount*100 is distinct from p_amount_cents or p_amount_cents is distinct from split.amount_cents
    or split.event_id is distinct from work.event_id or not exists(select 1 from private.native_club_league_fees f
      where f.id=work.fee_id and f.event_id=work.event_id and f.round_number=work.round_number and f.reference=p_reference
      and f.payment_id=split.payment_id and f.amount_cents=p_amount_cents) then
    raise exception 'The refund does not match the whole settled Club League fee.' using errcode='22023';
  end if;
  if exists(select 1 from private.paystack_split_refund_claims c where c.reference=p_reference
    and (c.refund_id,c.amount_cents,c.cover_type) is distinct from (p_refund_id,p_amount_cents,'club_league_fee')) then
    raise exception 'A prior refund is already recorded for this Club League fee.' using errcode='40001';
  end if;
  insert into private.paystack_split_refund_claims(refund_id,reference,amount_cents,cover_type)
    values(p_refund_id,p_reference,p_amount_cents,'club_league_fee') on conflict(refund_id) do nothing;
  return jsonb_build_object('reference','ORGREF-'||p_refund_id::text,'domain',split.domain,
    'fundedBy',case when split.retained_cents>0 then 'organiser_and_4m' else 'organiser' end);
end $$;

alter function public.apply_paystack_split_refund(uuid,jsonb,text) rename to apply_legacy_paystack_split_refund;
alter function public.apply_legacy_paystack_split_refund(uuid,jsonb,text) set schema private;
revoke all on function private.apply_legacy_paystack_split_refund(uuid,jsonb,text) from public,anon,authenticated,service_role;
create function public.apply_paystack_split_refund(p_refund_id uuid,p_gateway jsonb,p_status text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  claim private.paystack_split_refund_claims;
  split private.payment_paystack_splits;
  provider_id text:=p_gateway->>'id';
  transaction_ref text:=coalesce(p_gateway->'transaction'->>'reference',p_gateway->>'transaction_reference');
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required.' using errcode='42501'; end if;
  select * into claim from private.paystack_split_refund_claims where refund_id=p_refund_id;
  if claim.cover_type is distinct from 'club_league_fee' then
    return private.apply_legacy_paystack_split_refund(p_refund_id,p_gateway,p_status);
  end if;
  select * into strict split from private.payment_paystack_splits where reference=claim.reference;
  if p_status is null or p_status not in ('pending','processing','processed','failed','needs_attention')
    or coalesce(provider_id,'') !~ '^[1-9][0-9]{0,19}$'
    or (transaction_ref is not null and transaction_ref is distinct from split.reference)
    or coalesce(p_gateway->>'refund_reference',p_gateway->>'reference') is distinct from 'ORGREF-'||p_refund_id::text
    or p_gateway->>'domain' is distinct from split.domain or p_gateway->>'currency' is distinct from 'ZAR'
    or (p_gateway->>'amount')::bigint is distinct from claim.amount_cents then return false; end if;

  update public.payment_refunds r set paystack_refund_id=provider_id,status=p_status,
    processed_at=case when p_status in ('processed','failed') then coalesce(r.processed_at,clock_timestamp()) else r.processed_at end,
    metadata=coalesce(r.metadata,'{}')||jsonb_build_object('refund_funded_by',
      case when split.retained_cents>0 then 'organiser_and_4m' else 'organiser' end)
  where r.id=p_refund_id and (r.paystack_refund_id is null or r.paystack_refund_id=provider_id)
    and (transaction_ref=split.reference or r.paystack_refund_id=provider_id)
    and r.status is distinct from 'processed' and (p_status<>'pending' or r.status in ('pending','needs_attention'));
  return found;
exception when invalid_text_representation or numeric_value_out_of_range or unique_violation then return false;
end $$;

-- A worker disappearing before or after a Paystack POST leaves the stable claim in place.
-- Record an ambiguous outcome only when an exact provider response has not won the race.
create function public.note_native_club_cancellation_refund_ambiguity(p_refund_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required.' using errcode='42501'; end if;
  update public.payment_refunds r set status='needs_attention'
    where r.id=p_refund_id and r.status='pending' and r.paystack_refund_id is null
    and exists(select 1 from private.native_club_league_cancel_refunds q where q.refund_id=r.id and q.attempted_at is not null);
end $$;

-- The service calls this only after Paystack returned an empty list for the
-- exact ORGREF and verified the original transaction is still successful.
-- Take the refund row lock so callback evidence already saved by another
-- worker takes precedence over the one available recovery attempt.
create function public.claim_native_club_cancellation_refund_recovery(p_refund_id uuid,p_reference text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service access required.' using errcode='42501';
  end if;
  perform 1 from public.payment_refunds r
  join public.payments p on p.id=r.payment_id and p.reference=r.paystack_reference
  join private.paystack_split_refund_claims c on c.refund_id=r.id and c.reference=p.reference
  join private.payment_paystack_splits s on s.payment_id=p.id and s.reference=c.reference
  where r.id=p_refund_id and r.paystack_reference=p_reference and r.reason='club_league_fee_cancelled'
    and r.paystack_refund_id is null and r.status in ('pending','needs_attention')
    and p.status='success' and c.cover_type='club_league_fee' and c.amount_cents=r.amount*100
    and s.verified_at is not null
  for update of r;
  if not found then return false; end if;
  update private.native_club_league_cancel_refunds
    set recovery_attempted_at=clock_timestamp()
    where refund_id=p_refund_id and attempted_at is not null and issue is null and recovery_attempted_at is null;
  return found;
end $$;

revoke all on function private.reserve_native_club_cancellation_refund(private.native_club_league_fees),
  private.queue_refunds_after_club_cancellation(),private.queue_late_club_cancellation_refund()
  from public,anon,authenticated,service_role;
revoke all on function public.next_native_club_cancellation_refund(bigint,integer,uuid,uuid,text,boolean,boolean,uuid[],boolean),
  public.claim_paystack_split_refund(text,uuid,bigint,boolean),public.apply_paystack_split_refund(uuid,jsonb,text),
  public.note_native_club_cancellation_refund_ambiguity(uuid),
  public.claim_native_club_cancellation_refund_recovery(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.next_native_club_cancellation_refund(bigint,integer,uuid,uuid,text,boolean,boolean,uuid[],boolean),
  public.claim_paystack_split_refund(text,uuid,bigint,boolean),public.apply_paystack_split_refund(uuid,jsonb,text),
  public.note_native_club_cancellation_refund_ambiguity(uuid),
  public.claim_native_club_cancellation_refund_recovery(uuid,text) to service_role;
notify pgrst,'reload schema';
