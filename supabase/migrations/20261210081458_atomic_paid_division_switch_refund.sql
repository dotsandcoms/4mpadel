-- Commit the entry move, unchanged checkout receipt association and refund
-- record together. Only the verified Edge worker may dispatch the refund.
create function public.move_paid_division_with_refund(
    p_event_id bigint,
    p_registration_id uuid,
    p_expected_email text,
    p_source_division_id uuid,
    p_source_division text,
    p_target_division_id uuid,
    p_payment_id uuid,
    p_refund_amount numeric,
    p_actor text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    event public.calendar;
    entry public.event_registrations;
    target public.tournament_divisions;
    source public.tournament_divisions;
    payment public.payments;
    refund public.payment_refunds;
    transfer jsonb;
    transfers jsonb;
    cover_position integer;
    matching_covers integer;
    refund_amount numeric;
    reserved numeric;
    reference text;
    method text;
    cash boolean;
    address text := lower(btrim(p_expected_email));
begin
    if not private.worker_write() then
        raise exception 'A verified payment worker is required.' using errcode = '42501';
    end if;

    select * into event from public.calendar where id = p_event_id for update;
    if event.id is null or event.is_manual is distinct from true or event.event_status = 'cancelled' then
        raise exception 'This event is unavailable for division switches.' using errcode = '22023';
    end if;
    select * into entry from public.event_registrations where id = p_registration_id and event_id = event.id for update;
    if entry.id is null or entry.status = 'withdrawn' or entry.payment_status is distinct from 'paid'
        or entry.division_id is distinct from p_source_division_id or entry.division is distinct from p_source_division
        or lower(btrim(entry.email)) is distinct from address then
        raise exception 'The paid entry has changed. Refresh before switching.' using errcode = '22023';
    end if;

    select * into source from public.tournament_divisions
    where event_id = event.id and ((entry.division_id is not null and id = entry.division_id)
        or (entry.division_id is null and name = entry.division))
    order by id limit 1 for share;
    select * into target from public.tournament_divisions
    where event_id = event.id and id = p_target_division_id for share;
    if source.id is null or target.id is null or source.id = target.id
        or target.is_active = false or target.cancelled_at is not null
        or coalesce(target.entries_close_at,event.registration_closes_at) <= clock_timestamp() then
        raise exception 'Choose an available target division.' using errcode = '22023';
    end if;
    refund_amount := round(coalesce(source.entry_fee,0) - coalesce(target.entry_fee,0),2);
    if refund_amount <= 0 or refund_amount is distinct from p_refund_amount then
        raise exception 'Division pricing changed. Review the new entry fee.' using errcode = '22023';
    end if;

    select * into payment from public.payments
    where id = p_payment_id and event_id = event.id and status = 'success' for update;
    if payment.id is null or payment.currency is distinct from 'ZAR'
        or coalesce(payment.amount,0) < refund_amount
        or coalesce(payment.is_test,false) <> coalesce(entry.is_test,false)
        or jsonb_typeof(payment.metadata->'covers') is distinct from 'array' then
        raise exception 'Finance must verify the original entry payment before switching.' using errcode = '22023';
    end if;
    transfers := coalesce(nullif(payment.metadata->'verified_entry_transfers','null'::jsonb),'[]'::jsonb);
    if jsonb_typeof(transfers) <> 'array' then
        raise exception 'Finance must verify the original entry payment before switching.' using errcode = '22023';
    end if;

    with covers as (
        select value, row_number() over(order by position) as slot
        from jsonb_array_elements(payment.metadata->'covers') with ordinality as items(value,position)
        where value->>'type' = 'entry'
    )
    select count(*), min(c.slot)::integer into matching_covers, cover_position
    from covers c
    left join lateral (
        select value from jsonb_array_elements(transfers)
        where value->>'cover_position' = c.slot::text
    ) as prior on true
    where lower(btrim(c.value->>'email')) = address
        and (prior.value is null and c.value->>'division' = entry.division
            or prior.value->>'registration_id' = entry.id::text
                and prior.value->>'event_id' = event.id::text
                and lower(btrim(prior.value->>'email')) = address
                and (prior.value->>'division_id' = entry.division_id::text
                    or (entry.division_id is null and prior.value->>'division_id' is null
                        and prior.value->>'division' = entry.division)));
    if matching_covers <> 1 then
        raise exception 'Finance must verify the exact entry covered by the original payment.' using errcode = '22023';
    end if;

    method := coalesce(nullif(lower(btrim(payment.payment_method)),''),'paystack');
    cash := method in ('cash','manual');
    reference := coalesce(nullif(btrim(payment.metadata->>'parent_reference'),''),payment.reference);
    if not cash and (method <> 'paystack' or nullif(btrim(reference),'') is null or reference like 'LIC-%') then
        raise exception 'Finance must verify the original refund method before switching.' using errcode = '22023';
    end if;
    select coalesce(sum(f.amount),0) into reserved
    from public.payment_refunds f
    where f.payment_id = payment.id and f.status is distinct from 'failed';
    if reserved + refund_amount > payment.amount then
        raise exception 'The fee difference exceeds the remaining amount on the original payment.' using errcode = '22023';
    end if;

    perform private.move_registration_division(array[entry.id],target.id,false);

    -- Keep verified checkout covers immutable. The existing receipt readers use
    -- the exact original cover position to follow a registration after a move.
    transfer := jsonb_build_object('cover_position',cover_position,'event_id',event.id,
        'registration_id',entry.id,'email',address,'division',target.name,'division_id',target.id);
    select coalesce(jsonb_agg(value order by position),'[]'::jsonb) into transfers
    from jsonb_array_elements(transfers) with ordinality as items(value,position)
    where value->>'cover_position' is distinct from cover_position::text;
    update public.payments p
    set metadata = p.metadata || jsonb_build_object(
        'verified_entry_transfers',transfers || jsonb_build_array(transfer),
        'division_entry_fees',
            (case when jsonb_typeof(p.metadata->'division_entry_fees') = 'object'
                then p.metadata->'division_entry_fees' else '{}'::jsonb end)
            || jsonb_build_object(target.name,target.entry_fee))
    where p.id = payment.id
    returning * into payment;

    refund.id := gen_random_uuid();
    insert into public.payment_refunds(id,payment_id,event_registration_id,paystack_reference,amount,currency,
        status,reason,initiated_by,metadata,processed_at)
    values(refund.id,payment.id,entry.id,reference,refund_amount,'ZAR',
        case when cash then 'processed' else 'pending' end,'division_switch',p_actor,
        jsonb_build_object('cover_type','entry','kind','division_switch_delta','method',method,
            'source_division_id',source.id,'target_division_id',target.id)
        || case when not cash and (payment.metadata->'organisation_paystack_required') is distinct from 'true'::jsonb
            and nullif(payment.metadata->'organisation_paystack','null'::jsonb) is null
            then jsonb_build_object('division_switch_refund_reference','4MDSREF-' || refund.id::text) else '{}'::jsonb end,
        case when cash then clock_timestamp() end)
    returning * into refund;

    return jsonb_build_object('refund',to_jsonb(refund),
        'payment',jsonb_build_object('id',payment.id,'reference',payment.reference,'amount',payment.amount,
            'currency',payment.currency,'is_test',payment.is_test,'status',payment.status,
            'payment_method',payment.payment_method,'metadata',payment.metadata));
end $$;

create function public.apply_paid_division_switch_refund(p_refund_id uuid, p_gateway jsonb, p_status text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    refund public.payment_refunds;
    provider_id text := p_gateway->>'id';
    refund_reference text;
    transaction_reference text;
    transaction_id text;
    saved_status text := case when p_status = 'pending' then 'processing' else p_status end;
begin
    if not private.worker_write() then
        raise exception 'A verified payment worker is required.' using errcode = '42501';
    end if;
    if p_status is null or p_status not in ('pending','processing','processed','failed','needs_attention')
        or coalesce(provider_id,'') !~ '^[1-9][0-9]*$' then return false; end if;

    select * into refund from public.payment_refunds
    where id = p_refund_id and reason = 'division_switch' for update;
    if refund.id is null or refund.metadata->>'division_switch_refund_reference' is distinct from '4MDSREF-' || refund.id::text
        or nullif(refund.metadata->>'division_switch_transaction_id','') is null then return false; end if;

    refund_reference := coalesce(nullif(p_gateway->>'refund_reference',''),
        case when p_gateway->>'reference' like '4MDSREF-%' then p_gateway->>'reference' end);
    transaction_reference := coalesce(nullif(p_gateway->>'transaction_reference',''),p_gateway#>>'{transaction,reference}');
    transaction_id := case when jsonb_typeof(p_gateway->'transaction') = 'object' then p_gateway#>>'{transaction,id}'
        else p_gateway->>'transaction' end;
    if (refund_reference is null and refund.paystack_refund_id is distinct from provider_id)
        or (refund_reference is not null and refund_reference is distinct from refund.metadata->>'division_switch_refund_reference')
        or (refund.paystack_refund_id is not null and refund.paystack_refund_id is distinct from provider_id)
        or (transaction_reference is null and transaction_id is null)
        or (transaction_reference is not null and transaction_reference is distinct from refund.paystack_reference)
        or (transaction_id is not null and transaction_id is distinct from refund.metadata->>'division_switch_transaction_id')
        or coalesce(p_gateway->>'domain','') not in ('live','test')
        or p_gateway->>'domain' is distinct from refund.metadata->>'division_switch_domain'
        or p_gateway->>'currency' is distinct from 'ZAR'
        or (p_gateway->>'amount')::numeric is distinct from round(refund.amount * 100)
        then return false; end if;

    if refund.status = 'processed' or (refund.status = 'failed' and saved_status <> 'processed') then return true; end if;
    update public.payment_refunds f
    set status = saved_status, paystack_refund_id = provider_id,
        processed_at = case when saved_status in ('processed','failed') then coalesce(f.processed_at,clock_timestamp())
            else f.processed_at end
    where f.id = refund.id;
    return true;
exception when invalid_text_representation or numeric_value_out_of_range then return false;
end $$;

revoke all on function public.move_paid_division_with_refund(bigint,uuid,text,uuid,text,uuid,uuid,numeric,text),
    public.apply_paid_division_switch_refund(uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.move_paid_division_with_refund(bigint,uuid,text,uuid,text,uuid,uuid,numeric,text),
    public.apply_paid_division_switch_refund(uuid,jsonb,text) to service_role;
notify pgrst,'reload schema';
