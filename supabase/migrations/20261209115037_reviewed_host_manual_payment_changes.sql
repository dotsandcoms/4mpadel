begin;
set local lock_timeout = '3s';

create table private.host_manual_payment_changes (
    review_token text primary key check (review_token ~ '^[a-f0-9]{64}$'),
    event_id bigint not null references public.calendar(id) on delete cascade,
    organisation_id uuid not null,
    actor_id uuid not null,
    registration_id uuid not null,
    payment_id uuid not null,
    new_method text not null check (new_method in ('eft','cash','remove_comp')),
    note_fingerprint bytea not null check (octet_length(note_fingerprint) = 32),
    response jsonb not null,
    created_at timestamptz not null default clock_timestamp()
);
alter table private.host_manual_payment_changes enable row level security;
revoke all on private.host_manual_payment_changes from public,anon,authenticated,service_role;

create function public.host_manual_payment_changes_available(p_event bigint,p_organisation uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select public.host_manual_payments_available(p_event,p_organisation)
      and to_regclass('banking_private.payout_requests') is not null
      and to_regclass('public.draws') is not null
$$;

-- The original organiser receipt establishes lineage. A reviewed change can
-- update its effective method without replacing that initial confirmation.
create function private.host_effective_manual_payments(p_event bigint,p_organisation uuid)
returns table (registration_id uuid,payment_id uuid,method text)
language sql stable set search_path = '' as $$
    select c.registration_id,receipt.id,coalesce(change.new_method,c.method)
    from private.host_manual_payment_confirmations c
    join public.event_registrations entry on entry.id = c.registration_id and entry.event_id = c.event_id
    join public.payments receipt on receipt.id = c.payment_id and receipt.event_id = c.event_id
    left join private.host_manual_payment_changes change on change.review_token = receipt.metadata->>'host_payment_change_review'
      and change.event_id = c.event_id and change.organisation_id = c.organisation_id
      and change.registration_id = c.registration_id and change.payment_id = receipt.id
    where c.event_id = p_event and c.organisation_id = p_organisation
      and entry.status = 'registered' and entry.withdrawn_at is null and entry.payment_status = 'paid'
      and entry.refunded_at is null and coalesce(entry.refund_amount,0) = 0
      and not exists (select from public.payment_refunds rf where rf.event_registration_id = entry.id)
      and receipt.status = 'success' and receipt.payment_type = 'event_entry_fee'
      and receipt.currency = 'ZAR' and coalesce(receipt.is_test,false) = coalesce(entry.is_test,false)
      and receipt.metadata->>'registration_id' = entry.id::text
      and receipt.amount = (c.response->>'amountCents')::numeric / 100
      and (receipt.metadata->>'host_payment_change_review' is null or change.review_token is not null)
      and entry.payment_method = receipt.payment_method
      and (
        (c.method = 'comp' and change.review_token is null and receipt.payment_method = 'manual' and receipt.amount = 0
           and receipt.metadata @> '{"source":"admin_add_player","comp_entry":true,"marked_by_admin":true}'::jsonb)
        or (c.method in ('eft','cash') and receipt.payment_method = coalesce(change.new_method,c.method) and receipt.amount > 0
           and receipt.metadata @> '{"source":"manual_event_admin","collection_recipient":"organiser","marked_by_admin":true}'::jsonb)
      )
$$;

create or replace function public.host_recorded_manual_entry_payment_statuses(p_event bigint,p_organisation uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform private.host_division_move_scope(p_event,p_organisation,false);
    return (
        select coalesce(jsonb_agg(jsonb_build_object(
            'registrationId',effective.registration_id,'method',effective.method
        ) order by effective.registration_id),'[]'::jsonb)
        from (
            select p.registration_id,min(p.method) as method
            from private.host_effective_manual_payments(p_event,p_organisation) p
            group by p.registration_id
            having count(*) = 1
        ) effective
    );
end
$$;

create function private.host_manual_payment_change_plan(
    p_event bigint,p_organisation uuid,p_registration uuid,p_method text,p_epoch bigint,p_lock boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
    host_event public.calendar;
    entry public.event_registrations;
    division public.tournament_divisions;
    receipt public.payments;
    effective record;
    partner record;
    entry_version text;
    receipt_version text;
    partner_count integer;
begin
    if p_registration is null or p_method is null or p_method not in ('eft','cash','remove_comp') then
        raise exception 'Choose EFT, cash or remove the complimentary entry.' using errcode = '22023';
    end if;
    if not public.host_manual_payment_changes_available(p_event,p_organisation) then
        raise exception 'Payment changes are unavailable for this event.' using errcode = '42501';
    end if;
    if p_lock then
        -- Share the organiser banking and native tournament transaction locks.
        if not pg_try_advisory_xact_lock(hashtextextended(p_organisation::text,0))
          or not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
          or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
            raise exception 'The payment or tournament is changing. Check again in a moment.' using errcode = '55P03';
        end if;
    end if;
    host_event := private.host_division_move_scope(p_event,p_organisation,p_lock);
    if coalesce(to_jsonb(host_event)->'organiser_interim_payments','null'::jsonb) not in ('null'::jsonb,'[]'::jsonb)
      or exists (select from banking_private.payout_requests p where p.event_id = p_event and p.status in ('pending','paid')) then
        raise exception 'This event has a payout or recorded settlement. Contact 4M finance to correct the receipt.' using errcode = '40001';
    end if;

    if p_lock then
        select r.xmin::text into entry_version from public.event_registrations r
          where r.event_id = p_event and r.id = p_registration for update;
    else
        select r.xmin::text into entry_version from public.event_registrations r where r.event_id = p_event and r.id = p_registration;
    end if;
    select * into entry from public.event_registrations r where r.event_id = p_event and r.id = p_registration;
    if entry.id is null or entry_version is null then
        raise exception 'Choose an exact registered entry for this event.' using errcode = '40001';
    end if;
    select * into division from public.tournament_divisions d where d.event_id = p_event
      and (d.id = entry.division_id or (entry.division_id is null and d.name = entry.division));
    if p_lock and division.id is not null then
        select d.* into division from public.tournament_divisions d
          where d.id = division.id and d.event_id = p_event for share nowait;
    end if;
    if division.id is null or division.is_active is false or division.cancelled_at is not null
      or (entry.division_id is null and (select count(*) from public.tournament_divisions d
        where d.event_id = p_event and d.name = entry.division) <> 1)
      or nullif(btrim(entry.email),'') is null then
        raise exception 'Choose an active entry in a single division.' using errcode = '40001';
    end if;
    select p.* into effective from private.host_effective_manual_payments(p_event,p_organisation) p
    where p.registration_id = p_registration;
    if not found or (select count(*) from private.host_effective_manual_payments(p_event,p_organisation) p
        where p.registration_id = p_registration) <> 1
      or (p_method = 'remove_comp' and effective.method <> 'comp')
      or (p_method <> 'remove_comp' and (effective.method not in ('eft','cash') or effective.method = p_method))
      or exists (select from private.verified_payment_entry_transfers t where t.registration_id = p_registration) then
        raise exception 'The exact organiser receipt is unavailable or has already changed.' using errcode = '40001';
    end if;
    if p_lock then
        select p.xmin::text into receipt_version from public.payments p
          where p.id = effective.payment_id and p.event_id = p_event for update;
    else
        select p.xmin::text into receipt_version from public.payments p where p.id = effective.payment_id and p.event_id = p_event;
    end if;
    select * into receipt from public.payments p where p.id = effective.payment_id and p.event_id = p_event;
    if receipt_version is null
      or not exists (select from private.host_effective_manual_payments(p_event,p_organisation) p
        where p.registration_id = entry.id and p.payment_id = receipt.id and p.method = effective.method)
      or receipt.metadata->>'division_id' is distinct from division.id::text
      or lower(btrim(receipt.metadata->>'email')) is distinct from lower(btrim(entry.email)) then
        raise exception 'The receipt no longer matches this entry.' using errcode = '40001';
    end if;

    if p_method = 'remove_comp' then
        if exists (select from public.draws d where d.event_id = p_event and d.division_id = division.id
          and (d.status is distinct from 'archived' or d.published_at is not null or d.completed_at is not null)) then
            raise exception 'This division already has a draw. Contact 4M before removing the complimentary entry.' using errcode = '40001';
        end if;
        if p_lock then
            perform 1 from public.event_registrations r where r.event_id = p_event and r.id <> entry.id
              and (lower(btrim(r.email)) = lower(btrim(entry.partner_email))
                or lower(btrim(r.partner_email)) = lower(btrim(entry.email))) order by r.id for update nowait;
        end if;
        select count(*) into partner_count from public.event_registrations r
          where r.event_id = p_event and r.id <> entry.id and r.status is distinct from 'withdrawn'
            and (r.division_id = division.id or (r.division_id is null and r.division = division.name))
            and (lower(btrim(r.email)) in (lower(btrim(entry.email)),lower(btrim(entry.partner_email)))
              or lower(btrim(r.partner_email)) = lower(btrim(entry.email)));
        select r.id,r.xmin::text as row_version into partner from public.event_registrations r
          where r.event_id = p_event and r.id <> entry.id and r.status = 'registered'
            and r.withdrawn_at is null and coalesce(r.is_test,false) = coalesce(entry.is_test,false)
            and (r.division_id = division.id or (r.division_id is null and r.division = division.name))
            and lower(btrim(r.email)) = lower(btrim(entry.partner_email))
            and lower(btrim(r.partner_email)) = lower(btrim(entry.email))
            and lower(btrim(r.email)) <> lower(btrim(entry.email));
        if partner_count > 1 or (partner_count = 1 and partner.id is null) then
            raise exception 'Review the registration’s team links before removing the complimentary entry.' using errcode = '40001';
        end if;
    else
        select null::uuid as id,null::text as row_version into partner;
    end if;

    return jsonb_build_object('receiptId',receipt.id,'partnerId',partner.id,'divisionId',division.id,'scope',
        jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation,'registrationId',entry.id,
            'playerName',entry.full_name,'divisionId',division.id,'division',division.name,'method',p_method,
            'previousMethod',effective.method,'amountCents',round(receipt.amount*100)::bigint,
            'reviewToken',private.host_division_move_token(p_epoch,jsonb_build_array(
                'host-manual-payment-change-v1',auth.uid(),p_event,p_organisation,entry.id,entry_version,
                division.id,division.name,receipt.id,receipt_version,receipt.amount,effective.method,p_method,partner.id,partner.row_version
            ))));
end
$$;

create function public.review_host_manual_payment_change(p_event bigint,p_organisation uuid,p_registration uuid,p_method text)
returns jsonb language sql security definer set search_path = '' as $$
    select private.host_manual_payment_change_plan(p_event,p_organisation,p_registration,p_method,
        floor(extract(epoch from clock_timestamp()))::bigint,false)->'scope'
$$;

create function public.confirm_host_manual_payment_change(
    p_event bigint,p_organisation uuid,p_registration uuid,p_method text,p_review_token text,p_note text
)
returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
declare
    prior private.host_manual_payment_changes;
    host_event public.calendar;
    entry public.event_registrations;
    division public.tournament_divisions;
    reviewed jsonb;
    response jsonb;
    issued_at bigint;
    requested_at bigint := floor(extract(epoch from clock_timestamp()))::bigint;
    receipt_id uuid;
    note text := nullif(btrim(p_note,E' \t\r\n'),'');
    fingerprint bytea;
    saved_receipt public.payments;
begin
    if p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$'
      or p_method is null or p_method not in ('eft','cash','remove_comp')
      or note is null or char_length(note) > 2000 then
        raise exception 'Review the payment change and enter a note of up to 2,000 characters.' using errcode = '22023';
    end if;
    perform private.host_division_move_scope(p_event,p_organisation,false);
    if not pg_try_advisory_xact_lock(hashtextextended('host-manual-payment-change:'||p_review_token,0)) then
        raise exception 'The payment change is being saved. Check again in a moment.' using errcode = '55P03';
    end if;
    fingerprint := sha256(convert_to(note,'UTF8'));
    select * into prior from private.host_manual_payment_changes c where c.review_token = p_review_token;
    if found then
        perform private.host_division_move_scope(p_event,p_organisation,true);
        if prior.event_id = p_event and prior.organisation_id = p_organisation and prior.actor_id = auth.uid()
          and prior.registration_id = p_registration and prior.new_method = p_method and prior.note_fingerprint = fingerprint
          and prior.created_at > now()-interval '23 hours' then
            return prior.response;
        end if;
        raise exception 'This review is stale or belongs to a different payment change.' using errcode = '40001';
    end if;

    issued_at := ('x'||left(p_review_token,8))::bit(32)::bigint;
    if issued_at > requested_at or requested_at-issued_at > 300 then
        raise exception 'The payment review expired. Review the change again.' using errcode = '40001';
    end if;
    reviewed := private.host_manual_payment_change_plan(p_event,p_organisation,p_registration,p_method,issued_at,true);
    if reviewed#>>'{scope,reviewToken}' is distinct from p_review_token then
        raise exception 'The entry or receipt changed. Review the payment again.' using errcode = '40001';
    end if;
    receipt_id := (reviewed->>'receiptId')::uuid;

    update public.payments p
        set payment_method = case when p_method = 'remove_comp' then p.payment_method else p_method end,
            status = case when p_method = 'remove_comp' then 'cancelled' else p.status end,
            metadata = p.metadata || jsonb_build_object('host_payment_change_review',p_review_token,
                'host_payment_change_note',note,'host_payment_changed_at',clock_timestamp())
      where p.id = receipt_id and p.event_id = p_event and p.status = 'success'
      returning p.* into saved_receipt;
    if not found or saved_receipt.metadata->>'host_payment_change_review' is distinct from p_review_token
      or saved_receipt.amount * 100 is distinct from (reviewed#>>'{scope,amountCents}')::numeric then
        raise exception 'The exact organiser receipt could not be updated.' using errcode = '40001';
    end if;

    if p_method = 'remove_comp' then
        host_event := private.host_division_move_scope(p_event,p_organisation,true);
        select * into strict entry from public.event_registrations r where r.id = p_registration and r.event_id = p_event;
        select * into strict division from public.tournament_divisions d where d.id = (reviewed->>'divisionId')::uuid and d.event_id = p_event;
        -- The selected comp is now cancelled inside this transaction. Any
        -- other claim rolls back that cancellation and leaves both rows paid.
        if saved_receipt.status is distinct from 'cancelled'
          or private.host_manual_payment_has_claim(host_event,entry,division) then
            raise exception 'Another payment or checkout covers this entry. Ask 4M finance to review it.' using errcode = '40001';
        end if;
        update public.event_registrations r set payment_status = 'pending',payment_method = null
          where r.id = p_registration and r.event_id = p_event returning r.* into entry;
        if not found or entry.payment_status is distinct from 'pending' or entry.payment_method is not null then
            raise exception 'The exact entry could not be returned to pending.' using errcode = '40001';
        end if;
        if reviewed->>'partnerId' is not null then
            update public.event_registrations r set partner_payment_status = 'pending'
              where r.id = (reviewed->>'partnerId')::uuid and r.event_id = p_event
                and r.partner_payment_status is distinct from 'pending';
        end if;
    else
        if saved_receipt.status is distinct from 'success' or saved_receipt.payment_method is distinct from p_method then
            raise exception 'The exact organiser receipt method could not be updated.' using errcode = '40001';
        end if;
        update public.event_registrations r set payment_method = p_method
          where r.id = p_registration and r.event_id = p_event returning r.* into entry;
        if not found or entry.payment_status is distinct from 'paid' or entry.payment_method is distinct from p_method then
            raise exception 'The exact entry payment method could not be updated.' using errcode = '40001';
        end if;
    end if;

    insert into public.event_activity_log(event_id,actor_email,actor_role,action,category,summary,details)
    values(p_event,auth.email(),'ORGANISER',
        case when p_method = 'remove_comp' then 'admin.unmarked_paid' else 'payment.method_corrected' end,'FINANCE',
        case when p_method = 'remove_comp' then 'Removed a complimentary entry' else 'Corrected a host entry payment method' end,
        jsonb_build_object('registration_id',p_registration,'payment_id',receipt_id,'division',entry.division,
            'previous_method',reviewed#>>'{scope,previousMethod}','method',p_method,'note',note));

    response := (reviewed->'scope')||'{"recorded":true}'::jsonb;
    insert into private.host_manual_payment_changes(
        review_token,event_id,organisation_id,actor_id,registration_id,payment_id,new_method,note_fingerprint,response
    ) values(p_review_token,p_event,p_organisation,auth.uid(),p_registration,receipt_id,p_method,fingerprint,response);
    return response;
end
$$;

revoke all on function private.host_effective_manual_payments(bigint,uuid),
    private.host_manual_payment_change_plan(bigint,uuid,uuid,text,bigint,boolean),
    public.host_manual_payment_changes_available(bigint,uuid),
    public.review_host_manual_payment_change(bigint,uuid,uuid,text),
    public.confirm_host_manual_payment_change(bigint,uuid,uuid,text,text,text)
from public,anon,authenticated,service_role;
grant execute on function public.host_manual_payment_changes_available(bigint,uuid),
    public.review_host_manual_payment_change(bigint,uuid,uuid,text),
    public.confirm_host_manual_payment_change(bigint,uuid,uuid,text,text,text)
to authenticated;

notify pgrst,'reload schema';
commit;
