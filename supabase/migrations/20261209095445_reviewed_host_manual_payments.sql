begin;
set local lock_timeout = '3s';

-- A completed request is a receipt for an action, never a second financial
-- allocation. Store only the note fingerprint and the authorised response.
create table private.host_manual_payment_confirmations (
    review_token text primary key check (review_token ~ '^[a-f0-9]{64}$'),
    event_id bigint not null references public.calendar(id) on delete cascade,
    organisation_id uuid not null,
    actor_id uuid not null,
    registration_id uuid not null,
    payment_id uuid not null,
    method text not null check (method in ('eft','cash','comp')),
    note_fingerprint bytea not null check (octet_length(note_fingerprint) = 32),
    response jsonb not null,
    created_at timestamptz not null default clock_timestamp()
);
create index host_manual_payment_confirmations_entry
    on private.host_manual_payment_confirmations(event_id,registration_id);
alter table private.host_manual_payment_confirmations enable row level security;
revoke all on private.host_manual_payment_confirmations from public,anon,authenticated,service_role;

create function public.host_manual_payments_available(p_event bigint,p_organisation uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
    if to_regprocedure('private.host_division_move_scope(bigint,uuid,boolean)') is null
      or to_regprocedure('private.permission_actor_active()') is null
      or to_regprocedure('private.host_division_move_token(bigint,jsonb)') is null
      or to_regprocedure('private.host_division_move_checkout_contacts(bigint,jsonb)') is null
      or to_regprocedure('private.reviewed_division_move_entry_cover(jsonb)') is null
      or to_regprocedure('extensions.hmac(bytea,bytea,text)') is null
      or to_regclass('private.event_checkout_holds') is null
      or to_regclass('private.host_division_move_review_key') is null
      or to_regclass('private.verified_payment_entry_transfers') is null
      or to_regclass('public.payment_refunds') is null
      or to_regclass('public.event_activity_log') is null
      or not exists (select from private.host_division_move_review_key where singleton)
      or not exists (
          select from pg_trigger where tgrelid = 'public.payments'::regclass
              and tgname = 'guard_host_manual_payment_checkout' and tgenabled in ('O','A')
      ) then
        return false;
    end if;
    perform private.host_division_move_scope(p_event,p_organisation,false);
    return true;
exception when insufficient_privilege then
    return false;
end
$$;

-- Some older receipts store a JSON object inside a JSON string. An invalid
-- string provides no attribution and is never treated as an editable receipt.
create function private.host_manual_payment_metadata(p_value jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
begin
    if jsonb_typeof(p_value) = 'string' then
        p_value := (p_value#>>'{}')::jsonb;
    end if;
    return case when jsonb_typeof(p_value) = 'object' then p_value else '{}'::jsonb end;
exception when invalid_text_representation then
    return '{}'::jsonb;
end
$$;

create function private.host_manual_payment_has_claim(p_event public.calendar,p_entry public.event_registrations,p_division public.tournament_divisions)
returns boolean language sql stable set search_path = '' as $$
    select exists (
        select from private.verified_payment_entry_transfers t
        where t.registration_id = p_entry.id
    ) or exists (
        select from public.payment_refunds f
        where f.event_registration_id = p_entry.id
    ) or exists (
        select from private.event_checkout_holds h
        where h.event_id = p_entry.event_id and h.state = 'active' and h.expires_at > clock_timestamp()
          and (h.division_id = p_division.id or (h.division_id is null and h.division = p_division.name))
          and (lower(btrim(h.email)) = lower(btrim(p_entry.email))
            or lower(btrim(h.owner_email)) = lower(btrim(p_entry.email)))
    ) or exists (
        select from public.payments p
        join public.calendar source on source.id = p.event_id
        cross join lateral (select private.host_manual_payment_metadata(p.metadata) as data) meta
        cross join lateral (values (meta.data),(private.host_manual_payment_metadata(meta.data#>'{original_trx,metadata}'))) layer(data)
        where (p.event_id = p_entry.event_id or (p_event.is_weekly is true
             and source.organisation_id = p_event.organisation_id
             and to_jsonb(p_event)->>'series_id' is not null
             and to_jsonb(source)->>'series_id' = to_jsonb(p_event)->>'series_id'))
          and p.payment_type = 'event_entry_fee' and p.status in ('pending','processing','success','refunded')
          and coalesce(p.is_test,false) = coalesce(p_entry.is_test,false)
          and (
            layer.data->>'registration_id' = p_entry.id::text
            or exists (
                select from private.reviewed_division_move_entry_cover(layer.data) c
                where coalesce(nullif(c.cover->>'event_id',''),p.event_id::text) = p_entry.event_id::text
                  and (c.cover->>'registration_id' = p_entry.id::text
                    or (lower(btrim(c.cover->>'email')) = lower(btrim(p_entry.email))
                      and (c.cover->>'division_id' = p_division.id::text
                        or lower(btrim(c.cover->>'division')) in (lower(btrim(p_division.name)),lower(btrim(p_entry.division)))
                        or (nullif(c.cover->>'division_id','') is null and nullif(c.cover->>'division','') is null))))
            )
            or (p.status in ('pending','processing') and exists (
                select from private.host_division_move_checkout_contacts(p.event_id,layer.data) c
                where c.event_key = p_entry.event_id::text and c.email = lower(btrim(p_entry.email))
                  and (c.division_key = p_division.id::text
                    or c.division_name in (lower(btrim(p_division.name)),lower(btrim(p_entry.division)))
                    or (c.division_key is null and c.division_name is null))
            ))
            -- Old confirmed p.payer records without itemised covers are
            -- ambiguous, so do not treat them as permission to record cash.
            or (p.event_id = p_entry.event_id
              and not exists (select from private.reviewed_division_move_entry_cover(meta.data))
              and not exists (select from private.reviewed_division_move_entry_cover(
                private.host_manual_payment_metadata(meta.data#>'{original_trx,metadata}')))
              and (
                lower(btrim(p_entry.email)) in (lower(btrim(layer.data->>'email')),lower(btrim(layer.data->>'registrant_email')))
                or exists (select from public.players payer
                  where payer.id = p.player_id and lower(btrim(payer.email)) = lower(btrim(p_entry.email)))
              )
              and (layer.data->>'division_id' = p_division.id::text
                or lower(btrim(layer.data->>'division')) in (lower(btrim(p_division.name)),lower(btrim(p_entry.division)))
                or (nullif(layer.data->>'division_id','') is null and nullif(layer.data->>'division','') is null)))
          )
    )
$$;

create function private.host_manual_payment_plan(
    p_event bigint,p_organisation uuid,p_registration uuid,p_method text,p_epoch bigint,p_lock boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
    host_event public.calendar;
    entry public.event_registrations;
    division public.tournament_divisions;
    partner public.event_registrations;
    other RECORD;
    entry_version text;
    partner_version text;
    partner_id uuid;
    amount numeric;
    review_token text;
begin
    if p_registration is null or p_method is null or p_method not in ('eft','cash','comp') then
        raise exception 'Choose EFT, cash or a complimentary entry.' using errcode = '22023';
    end if;
    if not public.host_manual_payments_available(p_event,p_organisation) then
        raise exception 'Recorded payments are unavailable for this event.' using errcode = '42501';
    end if;
    host_event := private.host_division_move_scope(p_event,p_organisation,p_lock);

    select * into entry from public.event_registrations r where r.id = p_registration and r.event_id = p_event;
    select * into strict division from public.tournament_divisions d where d.event_id = p_event
      and (d.id = entry.division_id or (entry.division_id is null and d.name = entry.division));
    if p_lock then
        select * into strict division from public.tournament_divisions d where d.id = division.id
          and d.event_id = p_event for share nowait;
        perform 1 from public.event_registrations r where r.event_id = p_event order by r.id for update;
        perform 1 from public.payments p join public.calendar source on source.id = p.event_id
          where p.event_id = p_event or (host_event.is_weekly is true and source.organisation_id = p_organisation
            and to_jsonb(host_event)->>'series_id' is not null
            and to_jsonb(source)->>'series_id' = to_jsonb(host_event)->>'series_id')
          order by p.id for update of p;
    end if;
    select r.xmin::text into entry_version from public.event_registrations r
      where r.id = p_registration and r.event_id = p_event;
    select * into entry from public.event_registrations r where r.id = p_registration and r.event_id = p_event;
    if entry.id is null or (entry.division_id is distinct from division.id
        and (entry.division_id is not null or entry.division is distinct from division.name))
      or division.is_active is false or division.cancelled_at is not null
      or entry.status is distinct from 'registered' or entry.withdrawn_at is not null
      or entry.refunded_at is not null or coalesce(entry.refund_amount,0) <> 0
      or coalesce(lower(entry.payment_status),'') not in ('','pending','failed','unpaid')
      or nullif(btrim(entry.email),'') is null then
        raise exception 'The selected registration is no longer eligible for a recorded payment.' using errcode = '40001';
    end if;

    -- The installed registration status trigger sees peers in the same
    -- division who point to this address. Refuse inconsistent links.
    for other in select r.id,r.email,r.partner_email,r.division_id,r.xmin::text as row_version
        from public.event_registrations r where r.id <> entry.id and r.event_id = p_event
          and r.status is distinct from 'withdrawn'
          and (r.division_id = division.id or ((r.division_id is null or entry.division_id is null)
            and lower(btrim(r.division)) = lower(btrim(division.name))))
          and (lower(btrim(r.email)) in (lower(btrim(entry.email)),lower(btrim(entry.partner_email)))
              or lower(btrim(r.partner_email)) = lower(btrim(entry.email)))
        order by r.id
    loop
        if partner_id is not null or (other.division_id is not null and other.division_id <> division.id)
          or lower(btrim(other.email)) is distinct from lower(btrim(entry.partner_email))
          or lower(btrim(other.partner_email)) is distinct from lower(btrim(entry.email))
          or lower(btrim(other.email)) = lower(btrim(entry.email)) then
            raise exception 'Review the registration’s existing team links before recording this payment.' using errcode = '40001';
        end if;
        partner_id := other.id;
        partner_version := other.row_version;
    end loop;
    if partner_id is not null then
        select * into partner from public.event_registrations where id = partner_id and event_id = p_event;
        if partner.status is distinct from 'registered' or partner.withdrawn_at is not null
          or coalesce(partner.is_test,false) is distinct from coalesce(entry.is_test,false) then
            raise exception 'Review the registration’s existing team links before recording this payment.' using errcode = '40001';
        end if;
    end if;

    amount := case when p_method = 'comp' then 0 else division.entry_fee end;
    if amount is null or amount <> round(amount,2) or amount > 99999999.99
      or (p_method <> 'comp' and amount <= 0) then
        raise exception 'A positive division fee is required for EFT or cash.' using errcode = '22023';
    end if;
    if private.host_manual_payment_has_claim(host_event,entry,division) then
        raise exception 'An existing payment, refund or checkout needs review for this entry.' using errcode = '40001';
    end if;

    review_token := private.host_division_move_token(p_epoch,jsonb_build_array(
        'host-manual-payment-v1',auth.uid(),p_event,p_organisation,p_registration,p_method,entry_version,
        host_event.event_status,division.id,division.name,division.entry_fee,partner_id,partner_version,amount
    ));
    return jsonb_build_object(
        'scope',jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation,
            'registrationId',entry.id,'playerName',coalesce(nullif(btrim(entry.full_name),''),'Player'),
            'divisionId',division.id,'division',division.name,'method',p_method,
            'amountCents',round(amount*100)::bigint,'reviewToken',review_token),
        'partnerId',partner_id);
exception when no_data_found or too_many_rows then
    raise exception 'The selected registration must identify one exact division.' using errcode = '40001';
end
$$;

create function public.review_host_manual_payment(p_event bigint,p_organisation uuid,p_registration uuid,p_method text)
returns jsonb language sql security definer set search_path = '' as $$
    select private.host_manual_payment_plan(p_event,p_organisation,p_registration,p_method,
        floor(extract(epoch from clock_timestamp()))::bigint,false)->'scope'
$$;

create function public.record_host_manual_payment(
    p_event bigint,p_organisation uuid,p_registration uuid,p_method text,p_review_token text,p_note text
)
returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
declare
    prior private.host_manual_payment_confirmations;
    plan jsonb;
    response jsonb;
    entry public.event_registrations;
    issued_at bigint;
    requested_at bigint := floor(extract(epoch from clock_timestamp()))::bigint;
    note text := nullif(btrim(p_note,E' \t\r\n'),'');
    note_fingerprint bytea;
    receipt_id uuid;
    saved_entry public.event_registrations;
    receipt_reference text;
    payment_amount numeric;
    stored_method text;
    payment_meta jsonb;
begin
    if p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$'
      or note is null or char_length(note) > 2000
      or p_method is null or p_method not in ('eft','cash','comp') then
        raise exception 'Review EFT, cash or comp and enter a payment note of up to 2,000 characters.' using errcode = '22023';
    end if;
    perform private.host_division_move_scope(p_event,p_organisation,false);
    if not pg_try_advisory_xact_lock(hashtextextended('host-manual-payment:'||p_review_token,0)) then
        raise exception 'This payment is already being recorded. Retry in a moment.' using errcode = '55P03';
    end if;

    note_fingerprint := sha256(convert_to(note,'UTF8'));
    select * into prior from private.host_manual_payment_confirmations c where c.review_token = p_review_token;
    if found then
        perform private.host_division_move_scope(p_event,p_organisation,true);
        if prior.event_id = p_event and prior.organisation_id = p_organisation and prior.actor_id = auth.uid()
          and prior.registration_id = p_registration and prior.method = p_method
          and prior.note_fingerprint = note_fingerprint and prior.created_at > now()-interval '23 hours' then
            return prior.response;
        end if;
        raise exception 'This review is stale or belongs to a different payment.' using errcode = '40001';
    end if;

    issued_at := ('x'||left(p_review_token,8))::bit(32)::bigint;
    if issued_at > requested_at or requested_at-issued_at > 300 then
        raise exception 'The payment review expired. Review the payment again.' using errcode = '40001';
    end if;
    plan := private.host_manual_payment_plan(p_event,p_organisation,p_registration,p_method,issued_at,true);
    if plan#>>'{scope,reviewToken}' is distinct from p_review_token then
        raise exception 'The reviewed entry or division fee changed. Review the payment again.' using errcode = '40001';
    end if;
    select * into strict entry from public.event_registrations where id = p_registration and event_id = p_event;

    payment_amount := (plan#>>'{scope,amountCents}')::numeric/100;
    stored_method := case when p_method = 'comp' then 'manual' else p_method end;
    receipt_reference := case when p_method = 'comp' then 'MANUAL-ADMIN-COMP-' else 'MANUAL-ADMIN-' end||entry.id;
    if exists (select from public.payments p where p.reference = receipt_reference) then
        receipt_reference := 'MANUAL-ADMIN-HOST-'||entry.id||'-'||right(p_review_token,20);
    end if;
    payment_meta := jsonb_build_object(
        'source',case when p_method = 'comp' then 'admin_add_player' else 'manual_event_admin' end,
        'email',entry.email,'division',entry.division,'division_id',plan#>>'{scope,divisionId}',
        'registration_id',entry.id,'marked_by_admin',true,'note',note,'payment_note',note
    ) || case when p_method = 'comp' then '{"free_entry":true,"comp_entry":true}'::jsonb
        else '{"collection_recipient":"organiser"}'::jsonb end;

    insert into public.payments (id,event_id,amount,currency,status,payment_type,payment_method,reference,is_test,metadata)
        values (gen_random_uuid(),p_event,payment_amount,'ZAR','success','event_entry_fee',stored_method,receipt_reference,
          coalesce(entry.is_test,false),payment_meta)
        returning id into receipt_id;
    update public.event_registrations set payment_status = 'paid',payment_method = stored_method
      where id = entry.id and event_id = p_event returning * into saved_entry;
    if saved_entry.id is null or saved_entry.payment_status is distinct from 'paid'
      or saved_entry.payment_method is distinct from stored_method or saved_entry.division_id is distinct from entry.division_id
      or saved_entry.division is distinct from entry.division
      or lower(btrim(saved_entry.email)) is distinct from lower(btrim(entry.email)) then
        raise exception 'The exact registration could not be updated.' using errcode = '40001';
    end if;
    if plan->>'partnerId' is not null then
        update public.event_registrations set partner_payment_status = 'paid'
          where id = (plan->>'partnerId')::uuid and event_id = p_event
            and partner_payment_status is distinct from 'paid';
    end if;

    insert into public.event_activity_log(event_id,actor_email,actor_role,action,category,summary,details)
    values(p_event,auth.email(),'ORGANISER',
        case when p_method = 'comp' then 'admin.comped_entry' else 'admin.marked_paid' end,'ADMIN',
        case when p_method = 'comp' then 'Recorded a complimentary entry' else 'Recorded a host entry payment' end,
        jsonb_build_object('registration_id',entry.id,'payment_id',receipt_id,'division',entry.division,
            'method',p_method,'amount',payment_amount,'note',note)
            || case when p_method = 'comp' then '{"free_entry":true}'::jsonb
                else '{"collection_recipient":"organiser"}'::jsonb end);
    response := (plan->'scope')||'{"recorded":true}'::jsonb;
    insert into private.host_manual_payment_confirmations(
      review_token,event_id,organisation_id,actor_id,registration_id,payment_id,method,note_fingerprint,response
    ) values(p_review_token,p_event,p_organisation,auth.uid(),p_registration,receipt_id,p_method,note_fingerprint,response);
    return response;
end
$$;

-- The roster can show an effective recorded method without reading finance.
create function public.host_recorded_manual_entry_payment_statuses(p_event bigint,p_organisation uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform private.host_division_move_scope(p_event,p_organisation,false);
    return (
        select coalesce(jsonb_agg(jsonb_build_object(
            'registrationId',effective.registration_id,'method',effective.method
        ) order by effective.registration_id),'[]'::jsonb)
        from (
            select c.registration_id,min(c.method) as method
            from private.host_manual_payment_confirmations c
            join public.event_registrations entry on entry.id = c.registration_id and entry.event_id = c.event_id
            join public.payments receipt on receipt.id = c.payment_id and receipt.event_id = c.event_id
            where c.event_id = p_event and c.organisation_id = p_organisation
              and entry.status = 'registered' and entry.withdrawn_at is null and entry.payment_status = 'paid'
              and entry.refunded_at is null and coalesce(entry.refund_amount,0) = 0
              and not exists (select from public.payment_refunds rf where rf.event_registration_id = entry.id)
              and receipt.status = 'success' and receipt.payment_type = 'event_entry_fee'
              and receipt.currency = 'ZAR' and coalesce(receipt.is_test,false) = coalesce(entry.is_test,false)
              and receipt.metadata->>'registration_id' = entry.id::text
              and entry.payment_method = receipt.payment_method
              and (
                (c.method = 'comp' and receipt.payment_method = 'manual' and receipt.amount = 0
                   and receipt.metadata @> '{"source":"admin_add_player","comp_entry":true}'::jsonb)
                or (c.method in ('eft','cash') and receipt.payment_method = c.method and receipt.amount > 0
                   and receipt.metadata @> '{"source":"manual_event_admin","collection_recipient":"organiser"}'::jsonb)
              )
            group by c.registration_id
            having count(*) = 1
        ) effective
    );
end
$$;

-- An older client can prepare a checkout while the organiser records an
-- offline receipt. Re-check actual charged positions under the same event
-- locks. Uncharged partner rows and unrelated receipts stay available.
create function private.guard_host_manual_payment_checkout()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    checkout_source text := new.metadata->>'source';
    charge_positions jsonb;
begin
    if new.payment_type is distinct from 'event_entry_fee'
      or new.payment_method is distinct from 'paystack'
      or coalesce(new.status,'') not in ('pending','processing')
      or coalesce(checkout_source,'') not in ('manual_event','native_entry_balance') then
        return new;
    end if;
    select coalesce(jsonb_agg(c.cover),'[]'::jsonb) into charge_positions
      from private.reviewed_division_move_entry_cover(new.metadata) c;

    perform 1 from public.calendar where id in (
        select new.event_id
        union
        select case when contact.event_key ~ '^[1-9][0-9]{0,18}$'
            and (length(contact.event_key) < 19 or contact.event_key <= '9223372036854775807')
            then contact.event_key::bigint end
        from private.host_division_move_checkout_contacts(new.event_id,new.metadata) contact
    ) order by id for update;

    if exists (
        select
        from private.host_manual_payment_confirmations confirmation
        join public.payments receipt on receipt.id = confirmation.payment_id and receipt.event_id = confirmation.event_id
          and receipt.status = 'success' and receipt.payment_type = 'event_entry_fee'
          and coalesce(receipt.is_test,false) = coalesce(new.is_test,false)
        join public.event_registrations entry on entry.id = confirmation.registration_id and entry.event_id = confirmation.event_id
          and entry.status = 'registered' and entry.payment_status = 'paid'
          and coalesce(entry.is_test,false) = coalesce(new.is_test,false)
        where (checkout_source = 'native_entry_balance' and entry.event_id = new.event_id
             and new.metadata->>'registration_id' = entry.id::text)
          or exists (
            select from jsonb_array_elements(charge_positions) charge
            where coalesce(nullif(charge->>'event_id',''),new.event_id::text) = entry.event_id::text
              and (charge->>'registration_id' = entry.id::text
                or (lower(btrim(charge->>'email')) = lower(btrim(entry.email))
                  and (charge->>'division_id' = entry.division_id::text
                    or lower(btrim(charge->>'division')) = lower(btrim(entry.division)))))
          )
    ) then
        raise exception 'The organiser has already recorded payment for this entry.' using errcode = '23514';
    end if;
    return new;
end
$$;
create trigger guard_host_manual_payment_checkout before insert on public.payments
for each row execute function private.guard_host_manual_payment_checkout();

revoke all on function private.host_manual_payment_metadata(jsonb),
    private.host_manual_payment_has_claim(public.calendar,public.event_registrations,public.tournament_divisions),
    private.host_manual_payment_plan(bigint,uuid,uuid,text,bigint,boolean),
    private.guard_host_manual_payment_checkout(),
    public.host_manual_payments_available(bigint,uuid),
    public.host_recorded_manual_entry_payment_statuses(bigint,uuid),
    public.review_host_manual_payment(bigint,uuid,uuid,text),
    public.record_host_manual_payment(bigint,uuid,uuid,text,text,text)
    from public,anon,authenticated,service_role;
grant execute on function public.host_manual_payments_available(bigint,uuid),
    public.host_recorded_manual_entry_payment_statuses(bigint,uuid),
    public.review_host_manual_payment(bigint,uuid,uuid,text),
    public.record_host_manual_payment(bigint,uuid,uuid,text,text,text) to authenticated;

notify pgrst,'reload schema';
commit;
