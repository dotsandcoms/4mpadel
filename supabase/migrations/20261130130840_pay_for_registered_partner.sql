-- A partner payment covers one saved registration and reserves no new places.
create function private.pending_checkout_partner(p public.payments) returns public.event_registrations
language sql stable security definer set search_path='' as $$
    select partner.*
    from public.event_registrations own
    join public.event_registrations partner
        on partner.event_id=own.event_id and partner.id<>own.id
        and lower(trim(partner.email))=lower(trim(own.partner_email))
        and lower(trim(partner.partner_email))=lower(trim(own.email))
        and case when own.division_id is not null and partner.division_id is not null
            then own.division_id=partner.division_id else own.division=partner.division end
    join public.calendar event on event.id=own.event_id
    where own.id=(p.metadata #>> '{covers,0,payer_registration_id}')::uuid
        and partner.id=(p.metadata #>> '{covers,0,registration_id}')::uuid
        and own.event_id=p.event_id and lower(trim(own.email))=lower(trim(p.metadata->>'registrant_email'))
        and own.status='registered' and own.payment_status='paid'
        and partner.status='registered' and partner.payment_status in ('pending','unpaid','failed')
        and lower(trim(partner.email))=lower(trim(p.metadata #>> '{covers,0,email}'))
        and lower(trim(partner.email))<>lower(trim(own.email))
        and partner.division=p.metadata #>> '{covers,0,division}'
        and event.is_manual and coalesce(event.payment_method,'platform')='platform'
        and event.allow_payments is distinct from false and event.event_status is distinct from 'cancelled'
        and (event.sanction_status is null or event.sanction_status not in ('pending','rejected'));
$$;

create function private.guard_partner_checkout() returns trigger
language plpgsql security definer set search_path='' as $$
declare
    partner_payment boolean := new.metadata #>> '{covers,0,payer_registration_id}' is not null;
    partner public.event_registrations;
    base numeric;
    fee_percent numeric;
begin
    if new.payment_type is distinct from 'event_entry_fee' or new.payment_method is distinct from 'paystack'
        or new.metadata->>'source' is distinct from 'manual_event' or new.status not in ('processing','pending')
        or jsonb_typeof(new.metadata->'covers') is distinct from 'array' then
        return new;
    end if;

    -- Use the same event lock order as the registration hold and finalization routines.
    perform 1 from public.calendar where id in (
        select new.event_id union
        select coalesce(nullif(item.value->>'event_id','')::bigint,new.event_id)
        from jsonb_array_elements(new.metadata->'covers') item where item.value->>'type'='entry'
    ) order by id for update;

    if partner_payment then
        if jsonb_array_length(new.metadata->'covers')<>1
            or new.metadata #>> '{covers,0,type}' is distinct from 'entry'
            or coalesce(nullif(new.metadata #>> '{covers,0,event_id}','')::bigint,new.event_id)<>new.event_id
            or coalesce(new.metadata->'registration_rows','[]'::jsonb)<>'[]'::jsonb
            or coalesce(new.metadata->'solo_link_updates','[]'::jsonb)<>'[]'::jsonb then
            raise exception 'Choose one existing partner entry.';
        end if;
        partner := private.pending_checkout_partner(new);
        if partner.id is null then raise exception 'This partner entry is no longer available for payment.'; end if;
        perform public.assert_event_registration_payments_open(jsonb_build_array(to_jsonb(partner)));

        base := private.current_entry_fee(partner.event_id,partner.division_id,partner.division);
        select least(100,greatest(0,coalesce(event_fee_percent,0))) into fee_percent
        from public.commerce_config where id='default';
        if base is null or base<=0 or fee_percent is null
            or new.amount is distinct from round(base,2)+round(base*fee_percent/100,2) then
            raise exception 'The entry fee changed. Refresh the event and try again.';
        end if;
    end if;

    -- A player and their partner may arrive here through different checkout clients.
    if exists (
        select 1
        from public.payments prior
        cross join lateral jsonb_array_elements(case when jsonb_typeof(prior.metadata->'covers')='array'
            then prior.metadata->'covers' else '[]'::jsonb end) old_cover
        join jsonb_array_elements(new.metadata->'covers') item on
            coalesce(nullif(old_cover.value->>'event_id','')::bigint,prior.event_id)
                =coalesce(nullif(item.value->>'event_id','')::bigint,new.event_id)
            and lower(trim(old_cover.value->>'email'))=lower(trim(item.value->>'email'))
            and old_cover.value->>'division'=item.value->>'division'
        where prior.event_id in (
            select related.id from public.calendar origin
            join public.calendar related on related.id=origin.id
                or (origin.is_weekly and related.series_id=origin.series_id)
            where origin.id=new.event_id
        )
        and prior.id<>new.id and prior.is_test is not distinct from new.is_test
        and prior.payment_type='event_entry_fee' and prior.payment_method='paystack'
        and prior.metadata->>'source'='manual_event' and (partner_payment or prior.metadata #>> '{covers,0,payer_registration_id}' is not null)
        and old_cover.value->>'type'='entry' and item.value->>'type'='entry'
        and (
            (prior.status in ('processing','pending') and prior.created_at>clock_timestamp()-interval '30 minutes')
            or (prior.status='success' and coalesce(prior.metadata->>'registration_review_required','false')<>'true'
                and (coalesce(prior.metadata->>'registrations_persisted','false')<>'true'
                    or (prior.metadata #>> '{covers,0,payer_registration_id}' is not null and exists (
                        select 1 from public.event_registrations r
                        where r.id::text=old_cover.value->>'registration_id'
                            and r.event_id=coalesce(nullif(item.value->>'event_id','')::bigint,new.event_id)
                            and r.status='registered' and r.payment_status='paid'
                            and r.division=item.value->>'division'
                    ))))
        )
    ) then
        raise exception 'This entry already has a payment in progress or has been paid. Refresh its status before trying again.';
    end if;
    return new;
end $$;

revoke all on function private.pending_checkout_partner(public.payments), private.guard_partner_checkout()
    from public,anon,authenticated,service_role;
create trigger guard_partner_checkout before insert on public.payments
    for each row execute function private.guard_partner_checkout();

-- Leave the existing finalizer in place for all existing web and native checkout carts.
alter function public.finalize_paid_event_checkout(uuid) set schema private;
alter function private.finalize_paid_event_checkout(uuid) rename to finalize_standard_event_checkout;
revoke all on function private.finalize_standard_event_checkout(uuid) from public,anon,authenticated,service_role;

create function public.finalize_paid_event_checkout(p_payment_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
    p public.payments;
    partner public.event_registrations;
begin
    if not private.worker_write() then raise exception 'Verified payment worker required.' using errcode='42501'; end if;
    select * into p from public.payments where id=p_payment_id and metadata->>'source'='manual_event'
        and metadata #>> '{covers,0,payer_registration_id}' is not null for update;
    if not found then return private.finalize_standard_event_checkout(p_payment_id); end if;
    if p.status is distinct from 'success' then raise exception 'Verify payment before confirming registration.'; end if;
    if p.metadata->>'registrations_persisted'='true' then return jsonb_build_object('savedRows','[]'::jsonb,'persisted',false); end if;
    if p.metadata->>'registration_review_required'='true' then
        return jsonb_build_object('savedRows','[]'::jsonb,'persisted',false,'needsReview',true);
    end if;

    perform 1 from public.calendar where id=p.event_id for update;
    perform 1 from public.event_registrations
        where id in ((p.metadata #>> '{covers,0,payer_registration_id}')::uuid,(p.metadata #>> '{covers,0,registration_id}')::uuid)
        order by id for update;
    partner := private.pending_checkout_partner(p);
    if partner.id is null then
        update public.payments set metadata=metadata||jsonb_build_object(
            'registration_review_required',true,'registration_review_reason','partner_entry_changed') where id=p.id;
        return jsonb_build_object('savedRows','[]'::jsonb,'persisted',false,'needsReview',true);
    end if;

    update public.event_registrations set payment_status='paid',payment_method='paystack'
        where id=partner.id returning * into partner;
    update public.payments set metadata=metadata||jsonb_build_object('registrations_persisted',true) where id=p.id;
    return jsonb_build_object('savedRows',jsonb_build_array(to_jsonb(partner)),'persisted',true);
end $$;

revoke all on function public.finalize_paid_event_checkout(uuid) from public,anon,authenticated,service_role;
grant execute on function public.finalize_paid_event_checkout(uuid) to service_role;
notify pgrst,'reload schema';
