-- Record transfers that predate use of 4M results. The calendar is publicly
-- readable. Keep the bank reference and actor solely in the private receipt.
create table private.historical_organiser_payments (
    event_id bigint not null references public.calendar(id),
    organisation_id uuid not null,
    payment_reference text not null,
    entry jsonb not null,
    actor_id uuid not null,
    transaction_id bigint not null default txid_current(),
    primary key (event_id, payment_reference)
);
alter table private.historical_organiser_payments enable row level security;
revoke all on private.historical_organiser_payments from public, anon, authenticated, service_role;

create or replace function private.check_recorded_settlement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    previous jsonb := '[]';
    confirmation jsonb;
begin
    if tg_op='UPDATE' then
        previous := coalesce(old.organiser_interim_payments,'[]');
        confirmation := old.organiser_settlement_confirmation;
        if private.settlement_requires_sapa(old.sapa_status) and not private.settlement_requires_sapa(new.sapa_status)
            and (public.is_super_admin(auth.email()) is distinct from true or private.permission_actor_active() is distinct from true)
            and (old.finance_managed or old.start_date <= (now() at time zone 'Africa/Johannesburg')::date
                 or exists(select from public.payments where event_id=old.id)) then
            raise exception 'Only a Super Admin may remove this event’s SAPA payout review.' using errcode='42501';
        end if;
        if new.sapa_status is distinct from old.sapa_status and private.settlement_requires_sapa(new.sapa_status)
            and exists(select from private.event_paystack_routes where event_id=new.id) then
            raise exception 'Review automatic Paystack routing before assigning a SAPA tier.';
        end if;
    end if;
    if (new.organiser_settlement_confirmation is distinct from confirmation
        or coalesce(new.organiser_interim_payments,'[]') is distinct from previous)
        and (auth.uid() is null or private.permission_actor_active() is distinct from true
            or public.is_super_admin(auth.email()) is distinct from true) then
        raise exception 'Only a Super Admin may edit organiser payments.' using errcode='42501';
    end if;
    -- Only the private receipt written in this transaction may add one
    -- historical row. Never trust a client-supplied source or session flag.
    -- Existing manual entries may still be sorted or removed as before.
    if coalesce(new.organiser_interim_payments,'[]') is distinct from previous and
        (select coalesce(jsonb_agg(value order by value),'[]') from jsonb_array_elements(previous)
            where value->>'source'='historical') is distinct from
        (select coalesce(jsonb_agg(value order by value),'[]') from jsonb_array_elements(new.organiser_interim_payments)
            where value->>'source'='historical') then
        if tg_op='UPDATE' and new.organiser_settlement_confirmation is not distinct from confirmation
            and exists (
                select from private.historical_organiser_payments h
                where h.event_id=old.id and h.organisation_id=old.organisation_id
                    and h.actor_id=auth.uid() and h.transaction_id=txid_current()
                    and new.organiser_interim_payments=previous || jsonb_build_array(h.entry)
                    and not previous @> jsonb_build_array(h.entry)
            ) then
            return new;
        end if;
        raise exception 'Historical payment records are protected.' using errcode='42501';
    end if;
    -- A removal may correct an old record. Compare multisets so duplicate
    -- records, replacements and changes of amount still require clearance.
    if (new.organiser_settlement_confirmation is not null and new.organiser_settlement_confirmation is distinct from confirmation)
        or (coalesce(new.organiser_interim_payments,'[]') is distinct from previous and exists(
            select value from jsonb_array_elements(new.organiser_interim_payments)
            except all select value from jsonb_array_elements(previous)
        )) then
        perform private.require_event_settlement(new);
    end if;
    return new;
end $$;

create function private.record_historical_organiser_payment(
    p_event_id bigint, p_organisation_id uuid, p_amount numeric, p_paid_at date,
    p_reference text, p_expected_payments jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
    e public.calendar;
    saved public.calendar;
    state jsonb;
    history jsonb;
    item jsonb;
    ref text := btrim(p_reference);
begin
    if auth.uid() is null or auth.email() is null or private.permission_actor_active() is distinct from true
        or public.is_super_admin(auth.email()) is distinct from true then
        raise exception 'Only an active Super Admin can record historical payments.' using errcode='42501';
    end if;
    if p_amount is null or p_amount not between 0.01 and 99999999.99 or p_amount<>round(p_amount,2)
        or p_paid_at is null or not isfinite(p_paid_at) or p_paid_at < date '0001-01-01'
        or p_paid_at > (statement_timestamp() at time zone 'Africa/Johannesburg')::date
        or ref is null or length(ref) not between 1 and 120 or ref ~ '[[:cntrl:]]' then
        raise exception 'Enter a valid amount, payment date and transfer reference.';
    end if;

    -- Use the same lock order as banking_private.manage. Never settle, reopen
    -- or otherwise change a payout request, even when the amount matches.
    perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text, 0));
    select * into e from public.calendar where id=p_event_id and organisation_id=p_organisation_id
        and is_manual and finance_managed for update;
    if not found then raise exception 'This event is unavailable for this organisation.'; end if;
    state := private.event_settlement_state(e);
    if state->>'stage' is distinct from 'Complete' or coalesce((state->>'days')::int,0)<1
        or state->>'draws' is distinct from '0' or state->>'finished_at' is not null
        or coalesce(state->>'hold','') not in ('','results','rankedin','signoff') then
        raise exception 'This event is not eligible for a historical payment.';
    end if;
    if exists (select from banking_private.payout_requests where event_id=e.id and status in ('pending','approved')) then
        raise exception 'This event has an open payout request.';
    end if;
    history := coalesce(e.organiser_interim_payments,'[]');
    if jsonb_typeof(history)<>'array' or history is distinct from p_expected_payments then
        raise exception 'Payout history changed. Refresh and check the recorded payments.' using errcode='40001';
    end if;
    if exists (select from private.historical_organiser_payments
        where event_id=e.id and lower(payment_reference)=lower(ref)) then
        raise exception 'This transfer reference is already recorded for this event.';
    end if;

    item := jsonb_build_object('id',gen_random_uuid(),'source','historical','note','Historical payment',
        'amount',p_amount,'paid_at',p_paid_at,'created_at',now());
    insert into private.historical_organiser_payments(event_id,organisation_id,payment_reference,entry,actor_id)
        values(e.id,e.organisation_id,ref,item,auth.uid());
    update public.calendar set organiser_interim_payments=history || jsonb_build_array(item)
        where id=e.id returning * into saved;
    -- Roll everything back if any calendar trigger also changed the event.
    if not found or saved.organiser_interim_payments is distinct from history || jsonb_build_array(item)
        or to_jsonb(saved)-'organiser_interim_payments' is distinct from to_jsonb(e)-'organiser_interim_payments' then
        raise exception 'This event changed during recording. No payment was recorded.';
    end if;
    perform public._insert_event_activity(e.id,auth.email(),'SUPER_ADMIN','historical_payment_recorded','FINANCE',
        'Recorded historical organiser payment of R '||round(p_amount,2)::text||' on '||p_paid_at::text,item);
    return item;
end $$;

create function private.historical_payment_reference(p_event_id bigint, p_record_id uuid)
returns text language plpgsql stable security definer set search_path='' as $$
begin
    if auth.uid() is null or auth.email() is null or private.permission_actor_active() is distinct from true
        or public.is_super_admin(auth.email()) is distinct from true then
        raise exception 'Super Admin access required.' using errcode='42501';
    end if;
    return (select payment_reference from private.historical_organiser_payments
        where event_id=p_event_id and entry->>'id'=p_record_id::text);
end $$;

create function public.record_historical_organiser_payment(
    p_event_id bigint, p_organisation_id uuid, p_amount numeric, p_paid_at date,
    p_reference text, p_expected_payments jsonb
) returns jsonb language sql security invoker set search_path='' as $$
    select private.record_historical_organiser_payment($1,$2,$3,$4,$5,$6)
$$;
create function public.historical_payment_reference(p_event_id bigint, p_record_id uuid)
returns text language sql stable security invoker set search_path='' as $$
    select private.historical_payment_reference($1,$2)
$$;

revoke all on function private.record_historical_organiser_payment(bigint,uuid,numeric,date,text,jsonb),
    public.record_historical_organiser_payment(bigint,uuid,numeric,date,text,jsonb),
    private.historical_payment_reference(bigint,uuid), public.historical_payment_reference(bigint,uuid)
    from public, anon, authenticated, service_role;
grant execute on function private.record_historical_organiser_payment(bigint,uuid,numeric,date,text,jsonb),
    public.record_historical_organiser_payment(bigint,uuid,numeric,date,text,jsonb),
    private.historical_payment_reference(bigint,uuid), public.historical_payment_reference(bigint,uuid)
    to authenticated;
notify pgrst, 'reload schema';
