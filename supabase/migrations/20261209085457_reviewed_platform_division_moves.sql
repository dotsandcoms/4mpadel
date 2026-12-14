begin;
set local lock_timeout = '3s';

-- Reserve a new attestation field without changing the existing checkout cart,
-- payment guard, legacy transfer projections, or public worker move routine.
lock table public.payments in share row exclusive mode;
do $reviewed_division_move_install$
begin
    if exists (select from public.payments where metadata ? 'reviewed_division_transfers') then
        raise exception 'Review pre-existing division transfer metadata before reserving the field.';
    end if;
end
$reviewed_division_move_install$;

-- The shared ledger's shape is also used by Calendar handover. Extend the
-- reviewed move's proof separately so historical ledger and refund paths keep it.
create table private.reviewed_division_move_amounts (
    payment_id uuid not null,
    registration_id uuid not null,
    original_entry_fee numeric not null check (original_entry_fee between 0.01 and 99999999.99
        and original_entry_fee = round(original_entry_fee,2)),
    primary key(payment_id,registration_id),
    foreign key(payment_id,registration_id)
        references private.verified_payment_entry_transfers(payment_id,registration_id) on delete cascade
);
alter table private.reviewed_division_move_amounts enable row level security;
revoke all on private.reviewed_division_move_amounts from public,anon,authenticated,service_role;

create function private.reviewed_division_move_entry_cover(p_metadata jsonb)
returns table(cover jsonb, cover_position integer)
language sql immutable set search_path = '' as $$
    select c.value, row_number() over (order by c.ordinal)::integer
    from jsonb_array_elements(case when jsonb_typeof(p_metadata->'covers') = 'array'
        then p_metadata->'covers' else '[]'::jsonb end) with ordinality c(value,ordinal)
    where c.value->>'type' = 'entry'
$$;

create function private.reviewed_division_move_projection(p_payment public.payments)
returns jsonb language sql stable set search_path = '' as $$
    select jsonb_agg(jsonb_build_object(
        'version',1, 'registration_id',t.registration_id, 'cover_position',t.cover_position,
        'event_id',t.event_id, 'division_id',t.division_id, 'division',t.division,
        'original_division',c.cover->>'division', 'original_division_id',nullif(c.cover->>'division_id',''),
        'original_entry_fee',a.original_entry_fee
    ) order by t.cover_position)
    from private.verified_payment_entry_transfers t
    join private.event_checkout_security_quotes q on q.payment_id = t.payment_id
    join private.reviewed_division_move_amounts a on a.payment_id = t.payment_id and a.registration_id = t.registration_id
    join lateral private.reviewed_division_move_entry_cover(p_payment.metadata) c
        on c.cover_position = t.cover_position and lower(btrim(c.cover->>'email')) = t.email
        and coalesce(nullif(c.cover->>'event_id',''),p_payment.event_id::text) = p_payment.event_id::text
        and coalesce(nullif(c.cover->>'registration_id',''),t.registration_id::text) = t.registration_id::text
    where t.payment_id = p_payment.id and t.event_id = p_payment.event_id
      and p_payment.status = 'success' and p_payment.payment_method = 'paystack'
      and p_payment.payment_type = 'event_entry_fee' and p_payment.metadata->>'source' = 'manual_event'
      and q.currency = p_payment.currency and q.is_test = coalesce(p_payment.is_test,false)
      and q.cart_hash = sha256(convert_to(private.checkout_cart(p_payment)::text,'UTF8'))
      and t.division_id is not null and nullif(t.division,'') is not null
      and nullif(c.cover->>'division','') is not null
$$;

create function private.guard_reviewed_division_transfer_projection()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    projected jsonb;
begin
    if tg_op = 'INSERT' then
        if new.metadata ? 'reviewed_division_transfers' then
            raise exception 'A reviewed division transfer must originate from the roster service.' using errcode = '42501';
        end if;
        return null;
    end if;
    -- Keep unrelated existing checkout and worker writes on their current path.
    if (new.metadata->'reviewed_division_transfers') is not distinct from (old.metadata->'reviewed_division_transfers') then
        return null;
    end if;
    projected := private.reviewed_division_move_projection(new);
    if projected is null or (new.metadata->'reviewed_division_transfers') is distinct from projected then
        raise exception 'The reviewed division transfer does not match its verified payment.' using errcode = '42501';
    end if;
    return null;
end
$$;

create trigger guard_reviewed_division_transfer_projection
after insert or update of metadata on public.payments
for each row execute function private.guard_reviewed_division_transfer_projection();

create function private.reviewed_platform_move_actor()
returns boolean language sql stable set search_path = '' as $$
    select auth.uid() is not null and public.account_is_active() is true and exists (
        select from public.admin_sidebar_permissions p
        where lower(btrim(p.email)) = lower(btrim(auth.email())) and p.role = 'super_admin'
    )
$$;

create function private.reviewed_platform_move_event(p_event public.calendar)
returns boolean language sql stable set search_path = '' as $$
    select p_event.id is not null and to_jsonb(p_event)->>'cancelled_at' is null
        and coalesce(lower(p_event.event_status),'') not in ('cancelled','canceled','withdrawn','finished','completed','archived')
$$;

create function private.reviewed_division_move_dependencies()
returns boolean language sql stable set search_path = '' as $$
    select to_regprocedure('private.move_registration_division(uuid[],uuid,boolean)') is not null
        and to_regprocedure('private.checkout_cart(public.payments)') is not null
        and to_regprocedure('private.current_entry_fee(bigint,uuid,text)') is not null
        and to_regprocedure('private.host_division_move_checkout_contacts(bigint,jsonb)') is not null
        and to_regclass('private.event_checkout_security_quotes') is not null
        and to_regclass('private.event_checkout_holds') is not null
        and to_regclass('private.verified_payment_entry_transfers') is not null
        and to_regclass('private.reviewed_division_move_amounts') is not null
        and exists (
            select from pg_trigger t where t.tgrelid = 'public.payments'::regclass
              and t.tgname = 'guard_reviewed_division_transfer_projection' and t.tgenabled in ('O','A')
        )
$$;

create function public.admin_reviewed_division_moves_available(p_event_id bigint)
returns boolean language sql stable security definer set search_path = '' as $$
    select private.reviewed_platform_move_actor()
        and exists (
            select from public.calendar c where c.id = p_event_id and private.reviewed_platform_move_event(c)
        )
        and private.reviewed_division_move_dependencies()
$$;

create function private.reviewed_platform_move_entry(p_entry public.event_registrations)
returns jsonb language sql immutable set search_path = '' as $$
    select jsonb_build_object('id',p_entry.id,'email',lower(btrim(p_entry.email)),
        'division',p_entry.division,'division_id',p_entry.division_id,'status',p_entry.status,
        'payment_status',p_entry.payment_status,'partner_email',lower(btrim(coalesce(p_entry.partner_email,''))))
$$;

-- The saved quote authenticates the cart and the total, not the division fee
-- map. An initial transfer requires a single exact original division in the
-- receipt, so its paid entry component cannot be reassigned among classes.
create function private.original_reviewed_division_entry_fee(
    p_receipt public.payments, p_cover jsonb, p_origin public.tournament_divisions
) returns numeric language plpgsql stable set search_path = '' as $$
declare
    quote private.event_checkout_security_quotes;
    component numeric;
    stated_component text;
    service_percent numeric;
    entry_count integer;
    expected_total numeric;
begin
    select * into quote from private.event_checkout_security_quotes q where q.payment_id = p_receipt.id;
    select count(*) into entry_count from private.reviewed_division_move_entry_cover(p_receipt.metadata);
    if entry_count < 1 or quote.payment_id is null or exists (
        select from private.reviewed_division_move_entry_cover(p_receipt.metadata) c
        where coalesce(nullif(c.cover->>'event_id',''),p_origin.event_id::text) is distinct from p_origin.event_id::text
          or c.cover->>'division' is distinct from p_cover->>'division'
          or coalesce(nullif(c.cover->>'division_id',''),p_origin.id::text) is distinct from p_origin.id::text
    ) then
        raise exception 'The receipt contains more than one original division and needs a payment review.' using errcode = '22023';
    end if;
    if nullif(p_cover->>'division','') is null then
        raise exception 'The receipt has no original division.' using errcode = '22023';
    end if;

    stated_component := p_receipt.metadata->'division_entry_fees'->>(p_cover->>'division');
    if (stated_component ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$') is not true then
        raise exception 'The original fee is missing from the verified payment.' using errcode = '22023';
    end if;
    component := round(private.current_entry_fee(p_origin.event_id,p_origin.id,p_origin.name),2);
    select least(100,greatest(0,coalesce(c.event_fee_percent,0))) into service_percent
        from public.commerce_config c where c.id = 'default';
    expected_total := entry_count * (component + round(component * service_percent / 100,2)) + quote.license_amount;
    if component is null or component <= 0 or component is distinct from stated_component::numeric
      or expected_total is distinct from quote.required_amount
      or quote.original_amount < quote.required_amount
      or p_receipt.amount < entry_count * component then
        raise exception 'The original fee cannot be confirmed from the verified checkout.' using errcode = '22023';
    end if;
    return component;
end
$$;

create function private.reviewed_platform_move_payment(
    p_entry public.event_registrations, p_source public.tournament_divisions, p_target public.tournament_divisions, p_apply boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
    receipt public.payments;
    allocation private.verified_payment_entry_transfers;
    entry_email text := lower(btrim(p_entry.email));
    entry_cover jsonb;
    slot integer;
    hits integer;
    paid_receipt uuid;
    component numeric;
    has_previous boolean;
    payment_digest text;
begin
    if exists (
        select from public.payment_refunds f where f.event_registration_id = p_entry.id
    ) then
        raise exception 'Review the existing entry refund before moving this player.' using errcode = '22023';
    end if;

    for receipt in
        select p.* from public.payments p
        where p.event_id = p_entry.event_id and coalesce(p.is_test,false) = coalesce(p_entry.is_test,false)
          and p.status in ('success','pending','processing') and p.amount > 0
          and p.payment_type = 'event_entry_fee'
          and (
            exists (select from private.verified_payment_entry_transfers t
                where t.payment_id = p.id and t.registration_id = p_entry.id)
            or p.metadata->>'registration_id' = p_entry.id::text
            or p.metadata#>>'{original_trx,metadata,registration_id}' = p_entry.id::text
            or exists (
                select from private.host_division_move_checkout_contacts(p.event_id,p.metadata) c
                where c.event_key = p.event_id::text and c.email = entry_email
                  and (c.division_key = p_source.id::text
                    or (c.division_key is null and (c.division_name is null
                       or c.division_name in (lower(btrim(p_entry.division)),lower(btrim(p_source.name)))))
                    or ((p.status in ('pending','processing') or (
                        p.metadata->>'source' = 'manual_event' and p.metadata->>'registrations_persisted' is distinct from 'true'
                    )) and (c.division_key = p_target.id::text or c.division_name in (
                        lower(btrim(p_target.name)),lower(btrim(p_source.name)),lower(btrim(p_entry.division))
                    ))))
            )
            or exists (
                select from private.host_division_move_checkout_contacts(p.event_id,p.metadata#>'{original_trx,metadata}') c
                where c.event_key = p.event_id::text and c.email = entry_email
                  and (c.division_key = p_source.id::text
                    or (c.division_key is null and (c.division_name is null
                       or c.division_name in (lower(btrim(p_entry.division)),lower(btrim(p_source.name)))))
                    or ((p.status in ('pending','processing') or (
                        p.metadata->>'source' = 'manual_event' and p.metadata->>'registrations_persisted' is distinct from 'true'
                    )) and (c.division_key = p_target.id::text or c.division_name in (
                        lower(btrim(p_target.name)),lower(btrim(p_source.name)),lower(btrim(p_entry.division))
                    ))))
            )
            or (
                not exists (select from private.reviewed_division_move_entry_cover(p.metadata))
                and (entry_email in (lower(btrim(p.metadata->>'email')),lower(btrim(p.metadata->>'registrant_email')))
                   or exists (select from public.players o where o.id = p.player_id and lower(btrim(o.email)) = entry_email))
            )
          )
        order by p.id
    loop
        select * into allocation from private.verified_payment_entry_transfers t
          where t.payment_id = receipt.id and t.registration_id = p_entry.id for update;
        has_previous := allocation.payment_id is not null;
        select count(*),min(c.cover_position) into hits,slot
        from private.reviewed_division_move_entry_cover(receipt.metadata) c
        where lower(btrim(c.cover->>'email')) = entry_email
          and coalesce(nullif(c.cover->>'event_id',''),p_entry.event_id::text) = p_entry.event_id::text
          and coalesce(nullif(c.cover->>'registration_id',''),p_entry.id::text) = p_entry.id::text
          and (
              (has_previous and c.cover_position = allocation.cover_position)
              or (not has_previous and (
                  nullif(c.cover->>'division_id','') = p_source.id::text
                  or (nullif(c.cover->>'division_id','') is null and c.cover->>'division' in (p_source.name,p_entry.division))
              ))
          );

        -- A settled protected one-player checkout can contain a second registration
        -- row without actually paying for that partner.
        if hits = 0 and not has_previous and receipt.status = 'success'
          and coalesce(p_entry.payment_status,'') <> 'paid'
          and (receipt.metadata->>'registration_id') is distinct from p_entry.id::text
          and (receipt.metadata#>>'{original_trx,metadata,registration_id}') is distinct from p_entry.id::text
          and exists (select from private.reviewed_division_move_entry_cover(receipt.metadata))
          and exists (
              select from private.event_checkout_security_quotes q
              where q.payment_id = receipt.id
                and q.cart_hash = sha256(convert_to(private.checkout_cart(receipt)::text,'UTF8'))
          )
          and not exists (
              select from private.reviewed_division_move_entry_cover(receipt.metadata) c
              where lower(btrim(c.cover->>'email')) = entry_email
          ) then continue; end if;

        if paid_receipt is not null or hits <> 1 or (not has_previous and p_entry.payment_status is distinct from 'paid')
          or receipt.status is distinct from 'success' or receipt.payment_method is distinct from 'paystack'
          or receipt.currency is distinct from 'ZAR' or receipt.metadata->>'source' is distinct from 'manual_event'
          or receipt.metadata->>'registration_review_required' = 'true'
          or (not has_previous and receipt.metadata->>'registrations_persisted' is distinct from 'true')
          or coalesce(jsonb_typeof(receipt.metadata->'verified_entry_transfers'),'null') not in ('null','array')
          or (case when jsonb_typeof(receipt.metadata->'verified_entry_transfers') = 'array'
              then jsonb_array_length(receipt.metadata->'verified_entry_transfers') > 0 else false end)
          or (has_previous and (allocation.event_id is distinct from p_entry.event_id
            or allocation.email is distinct from entry_email or allocation.division_id is distinct from p_entry.division_id
            or allocation.division is distinct from p_entry.division))
          or not exists (
            select from private.event_checkout_security_quotes q where q.payment_id = receipt.id
              and q.currency = receipt.currency and q.is_test = coalesce(receipt.is_test,false)
              and q.cart_hash = sha256(convert_to(private.checkout_cart(receipt)::text,'UTF8'))
          )
          or exists (
            select from public.payment_refunds f where f.payment_id = receipt.id or f.paystack_reference = receipt.reference
          )
          or exists (
            select from private.verified_payment_entry_transfers t
            where t.payment_id = receipt.id and t.cover_position = slot and t.registration_id <> p_entry.id
          ) then
            raise exception 'The entry needs an exact, settled and verified payment review before moving.' using errcode = '22023';
        end if;

        if has_previous then
            select a.original_entry_fee into component from private.reviewed_division_move_amounts a
              where a.payment_id = receipt.id and a.registration_id = p_entry.id;
            if not found then
                raise exception 'The existing allocation requires a separate payment review.' using errcode = '22023';
            end if;
            if p_apply then
                update private.verified_payment_entry_transfers
                set division_id = p_target.id, division = p_target.name
                where payment_id = receipt.id and registration_id = p_entry.id;
            end if;
        else
            select c.cover into entry_cover from private.reviewed_division_move_entry_cover(receipt.metadata) c where c.cover_position = slot;
            if (entry_cover->>'registration_id') is distinct from p_entry.id::text
              and (receipt.metadata->>'registration_id') is distinct from p_entry.id::text
              and exists (
                select from public.event_registrations previous
                where previous.event_id = p_entry.event_id and previous.id <> p_entry.id
                  and lower(btrim(previous.email)) = entry_email
                  and (previous.division_id = p_source.id
                    or (previous.division_id is null and previous.division in (p_source.name,p_entry.division))
                    or previous.division like '__archived__/%')
              ) then
                raise exception 'A prior entry makes this payment allocation ambiguous. Review the receipt before moving.' using errcode = '22023';
            end if;
            component := private.original_reviewed_division_entry_fee(receipt,entry_cover,p_source);
            if p_apply then
                insert into private.verified_payment_entry_transfers (
                    payment_id,registration_id,cover_position,event_id,division_id,division,email
                ) values (receipt.id,p_entry.id,slot,p_entry.event_id,p_target.id,p_target.name,entry_email);
                insert into private.reviewed_division_move_amounts(payment_id,registration_id,original_entry_fee)
                  values (receipt.id,p_entry.id,component);
            end if;
        end if;
        paid_receipt := receipt.id;
        payment_digest := encode(sha256(convert_to(jsonb_build_array(
            receipt.id,slot,component,private.checkout_cart(receipt))::text,'UTF8')),'hex');
    end loop;

    if paid_receipt is null and p_entry.payment_status = 'paid'
      and coalesce(lower(p_entry.payment_method),'') not in ('free','comp','complimentary') then
        raise exception 'Review the original payment before moving this paid entry.' using errcode = '22023';
    end if;
    if paid_receipt is null and exists (
        select from private.verified_payment_entry_transfers t where t.registration_id = p_entry.id
    ) then
        raise exception 'The existing verified allocation needs a payment review before moving.' using errcode = '22023';
    end if;
    return jsonb_build_object('payment_id',paid_receipt,'original_entry_fee',component,'payment_digest',payment_digest);
end
$$;

-- Only separately authorised wrappers may reach this core. The dry run takes
-- the same roster/payment locks and checks the same quoted amounts without writes.
create function private.reviewed_registration_division_move(
    p_event_id bigint, p_target_division_id uuid, p_entries jsonb, p_source_fee numeric, p_target_fee numeric,
    p_staying_entry jsonb, p_apply boolean, p_actor_role text
)
returns jsonb language plpgsql set search_path = '' set lock_timeout = '3s' as $$
declare
    move_event public.calendar;
    source_division public.tournament_divisions;
    target_division public.tournament_divisions;
    moving_first public.event_registrations;
    moving_entry public.event_registrations;
    partner public.event_registrations;
    entry_ids uuid[];
    staying_id uuid;
    reviewed_ids uuid[];
    current_entries jsonb;
    receipt public.payments;
    current_receipt public.payments;
    receipts uuid[] := array[]::uuid[];
    payment_id uuid;
    projected jsonb;
    committed_entries jsonb;
    planned_entries jsonb := '[]'::jsonb;
    payment_review jsonb;
    paid_amount numeric;
begin
    if p_actor_role is null or p_actor_role not in ('ADMIN','ORGANISER') then
        raise exception 'The move requires an approved actor scope.' using errcode = '42501';
    end if;
    p_staying_entry := nullif(p_staying_entry,'null'::jsonb);
    if jsonb_typeof(p_entries) is distinct from 'array' or octet_length(p_entries::text) > 8192
      or octet_length(p_staying_entry::text) > 4096 then
        raise exception 'Review one active entry or one linked team.' using errcode = '22023';
    end if;
    if jsonb_array_length(p_entries) not between 1 and 2
      or (p_staying_entry is not null and (jsonb_array_length(p_entries) <> 1
          or jsonb_typeof(p_staying_entry) is distinct from 'object')) then
        raise exception 'Review one active entry or one linked team.' using errcode = '22023';
    end if;
    select array_agg((j.value->>'id')::uuid order by j.ordinal) into entry_ids
      from jsonb_array_elements(p_entries) with ordinality j(value,ordinal);
    staying_id := (p_staying_entry->>'id')::uuid;
    reviewed_ids := entry_ids || case when staying_id is null then array[]::uuid[] else array[staying_id] end;
    if cardinality(reviewed_ids) <> (select count(distinct id) from unnest(reviewed_ids) id) then
        raise exception 'Review distinct registrations from this event.' using errcode = '22023';
    end if;

    select * into move_event from public.calendar where id = p_event_id for update;
    if not private.reviewed_platform_move_event(move_event) then
        raise exception 'The reviewed event is unavailable or finished.' using errcode = '40001';
    end if;
    if not private.reviewed_division_move_dependencies() then
        raise exception 'The reviewed division move service is unavailable.' using errcode = '55000';
    end if;

    select * into moving_first from public.event_registrations r where r.id = entry_ids[1] and r.event_id = p_event_id;
    select * into strict source_division from public.tournament_divisions d
      where d.event_id = p_event_id and (d.id = moving_first.division_id
          or (moving_first.division_id is null and d.name = moving_first.division));
    perform 1 from public.tournament_divisions d
      where d.event_id = p_event_id and d.id in (source_division.id,p_target_division_id) order by d.id for update nowait;
    -- Read the values after obtaining both division locks.
    select * into source_division from public.tournament_divisions where event_id = p_event_id and id = source_division.id;
    select * into target_division from public.tournament_divisions where event_id = p_event_id and id = p_target_division_id;
    if source_division.id is null or target_division.id is null or source_division.id = target_division.id
      or source_division.cancelled_at is not null or source_division.is_active is false
      or target_division.cancelled_at is not null or target_division.is_active is false
      or coalesce(source_division.entry_fee,0) is distinct from p_source_fee
      or coalesce(target_division.entry_fee,0) is distinct from p_target_fee then
        raise exception 'The reviewed divisions or fees changed. Refresh before moving.' using errcode = '40001';
    end if;

    perform 1 from public.event_registrations r where r.event_id = p_event_id order by r.id for update;
    select * into moving_first from public.event_registrations r where r.id = entry_ids[1] and r.event_id = p_event_id;
    select jsonb_agg(private.reviewed_platform_move_entry(r) order by selected.ordinal) into current_entries
      from unnest(entry_ids) with ordinality selected(id,ordinal)
      join public.event_registrations r on r.id = selected.id and r.event_id = p_event_id
      where r.status = 'registered' and coalesce(r.payment_status,'') not in ('refunded','partially_refunded')
        and coalesce(r.refund_amount,0) = 0 and r.refunded_at is null and r.withdrawn_at is null
        and nullif(btrim(r.email),'') is not null
        and (r.division_id = source_division.id or (r.division_id is null and r.division = source_division.name))
        and r.division_id is not distinct from moving_first.division_id;
    if current_entries is distinct from p_entries then
        raise exception 'The reviewed entries changed. Refresh before moving.' using errcode = '40001';
    end if;

    select * into partner from public.event_registrations r
      where r.event_id = p_event_id and r.id = coalesce(staying_id,entry_ids[2]) and r.status = 'registered'
        and r.division_id is not distinct from moving_first.division_id
        and (r.division_id is not null or r.division = moving_first.division);
    if (p_staying_entry is not null and (partner.id is null
        or p_staying_entry is distinct from private.reviewed_platform_move_entry(partner)))
      or (cardinality(reviewed_ids) = 2 and (partner.id is null
        or lower(btrim(moving_first.email)) = lower(btrim(partner.email))
        or lower(btrim(moving_first.partner_email)) is distinct from lower(btrim(partner.email))
        or lower(btrim(partner.partner_email)) is distinct from lower(btrim(moving_first.email))))
      or (cardinality(reviewed_ids) = 1 and (nullif(btrim(moving_first.partner_email),'') is not null
        or nullif(btrim(moving_first.partner_name),'') is not null)) then
        raise exception 'Review the exact linked players before moving an entry.' using errcode = '40001';
    end if;

    if exists (
        select from public.event_registrations r
        join public.event_registrations m on m.id = any(entry_ids)
        where r.event_id = p_event_id and not (r.id = any(reviewed_ids))
          and ((r.division_id is not distinct from moving_first.division_id
              and (r.division_id is not null or r.division = moving_first.division)
              and lower(btrim(r.partner_email)) = lower(btrim(m.email)))
            or ((r.division_id = target_division.id or (r.division_id is null and r.division = target_division.name))
              and r.status is distinct from 'withdrawn'
              and lower(btrim(m.email)) in (lower(btrim(r.email)),lower(btrim(r.partner_email)))))
    ) then
        raise exception 'A moving player has another entry or reservation. Refresh the roster.' using errcode = '40001';
    end if;
    perform 1 from public.draws d where d.event_id = p_event_id and d.division_id in (source_division.id,target_division.id)
      order by d.id for update nowait;
    if exists (
        select from public.draws d where d.event_id = p_event_id and d.division_id in (source_division.id,target_division.id)
          and d.status in ('published','in_progress','completed')
    ) then
        raise exception 'A published draw locks the reviewed division.' using errcode = '22023';
    end if;
    if exists (
        select from private.event_checkout_holds h join public.event_registrations r on r.id = any(entry_ids)
        where h.event_id = p_event_id and h.state = 'active' and h.expires_at > clock_timestamp()
          and (h.division_id in (source_division.id,target_division.id)
            or (h.division_id is null and h.division in (source_division.name,target_division.name)))
          and lower(btrim(r.email)) in (lower(btrim(h.email)),lower(btrim(h.owner_email)))
    ) then
        raise exception 'Wait for the existing checkout to finish before moving this player.' using errcode = '22023';
    end if;

    perform 1 from public.payments p where p.event_id = p_event_id order by p.id for update;
    for moving_entry in select r.* from unnest(entry_ids) with ordinality selected(id,ordinal)
      join public.event_registrations r on r.id=selected.id order by selected.ordinal loop
        payment_review := private.reviewed_platform_move_payment(moving_entry,source_division,target_division,p_apply);
        payment_id := (payment_review->>'payment_id')::uuid;
        paid_amount := (payment_review->>'original_entry_fee')::numeric;
        if payment_id is not null then receipts := array_append(receipts,payment_id); end if;
        if not p_apply then
            planned_entries := planned_entries || jsonb_build_array(jsonb_build_object(
                'id',moving_entry.id, 'paymentDigest',payment_review->>'payment_digest',
                'payment_status',case
                    when paid_amount is not null then case when paid_amount >= p_target_fee then 'paid' else 'pending' end
                    when p_target_fee > p_source_fee and moving_entry.payment_status = 'paid' then 'pending'
                    else moving_entry.payment_status end));
        end if;
    end loop;
    if not p_apply then return jsonb_build_object('entries',planned_entries); end if;
    perform private.move_registration_division(entry_ids,p_target_division_id,true);

    -- A second move can bring a pending entry back within the original
    -- verified fee. Reconcile the roster status from that original credit.
    update public.event_registrations r
    set payment_status = case when a.original_entry_fee >= p_target_fee then 'paid' else 'pending' end
    from private.reviewed_division_move_amounts a
    where r.event_id = p_event_id and r.id = any(entry_ids) and r.id = a.registration_id
      and a.payment_id = any(receipts)
      and r.payment_status is distinct from (case when a.original_entry_fee >= p_target_fee then 'paid' else 'pending' end);
    if cardinality(entry_ids) = 2 then
        update public.event_registrations r set partner_payment_status = teammate.payment_status
        from public.event_registrations teammate
        where r.id = any(entry_ids) and teammate.id = any(entry_ids) and r.id <> teammate.id
          and r.event_id = p_event_id and teammate.event_id = p_event_id
          and r.partner_payment_status is distinct from teammate.payment_status;
    end if;

    for receipt in select p.* from public.payments p where p.id = any(receipts) order by p.id loop
        projected := private.reviewed_division_move_projection(receipt);
        if jsonb_array_length(projected) is distinct from (
            select count(*)::integer from private.verified_payment_entry_transfers t where t.payment_id = receipt.id
        ) then
            raise exception 'The payment has an allocation that needs separate review.' using errcode = '22023';
        end if;
        update public.payments p set metadata = jsonb_set(p.metadata,'{reviewed_division_transfers}',projected)
          where p.id = receipt.id returning p.* into current_receipt;
        if (to_jsonb(receipt)-'metadata') is distinct from (to_jsonb(current_receipt)-'metadata')
          or (receipt.metadata-'reviewed_division_transfers') is distinct from (current_receipt.metadata-'reviewed_division_transfers')
          or (current_receipt.metadata->'reviewed_division_transfers') is distinct from projected then
            raise exception 'The original verified receipt changed unexpectedly.' using errcode = '40001';
        end if;
    end loop;

    insert into public.event_activity_log (event_id,actor_email,actor_role,action,category,summary,details)
    values (p_event_id,auth.email(),p_actor_role,'admin.moved_entries','ADMIN',
        format('Moved %s from %s to %s',case when cardinality(entry_ids) = 1 then 'a player' else 'a team' end,
            source_division.name,target_division.name),
        jsonb_build_object('registration_ids',entry_ids,'staying_registration_id',staying_id,
            'from_division',source_division.name,'from_division_id',source_division.id,
            'to_division',target_division.name,'to_division_id',target_division.id,
            'source_fee',p_source_fee,'target_fee',p_target_fee));

    select jsonb_agg(jsonb_build_object('id',r.id,'payment_status',r.payment_status) order by selected.ordinal)
      into committed_entries
      from unnest(entry_ids) with ordinality selected(id,ordinal)
      join public.event_registrations r on r.id = selected.id and r.event_id = p_event_id
      where r.division_id = p_target_division_id and r.division = target_division.name;
    if jsonb_array_length(committed_entries) is distinct from cardinality(entry_ids) then
        raise exception 'The reviewed destination entries could not be confirmed.' using errcode = '40001';
    end if;
    return jsonb_build_object('entries',committed_entries);
exception
    when no_data_found or too_many_rows then
        raise exception 'The reviewed event or source division changed. Refresh before moving.' using errcode = '40001';
end
$$;

create function public.admin_reviewed_move_registration_division(
    p_event_id bigint, p_target_division_id uuid, p_entries jsonb, p_source_fee numeric, p_target_fee numeric,
    p_staying_entry jsonb default null
)
returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
begin
    if not private.reviewed_platform_move_actor() then
        raise exception 'A verified platform super-admin is required to move entries.' using errcode = '42501';
    end if;
    perform 1 from public.admin_sidebar_permissions p
    where lower(btrim(p.email)) = lower(btrim(auth.email())) and p.role = 'super_admin' for share;
    if not found then raise exception 'Your platform permissions changed.' using errcode = '42501'; end if;

    return private.reviewed_registration_division_move(
        p_event_id,p_target_division_id,p_entries,p_source_fee,p_target_fee,p_staying_entry,true,'ADMIN'
    );
end
$$;

revoke all on function private.reviewed_division_move_entry_cover(jsonb),
    private.reviewed_division_move_projection(public.payments),
    private.guard_reviewed_division_transfer_projection(),
    private.reviewed_platform_move_actor(), private.reviewed_platform_move_event(public.calendar),
    private.reviewed_division_move_dependencies(),
    private.reviewed_registration_division_move(bigint,uuid,jsonb,numeric,numeric,jsonb,boolean,text),
    private.reviewed_platform_move_entry(public.event_registrations),
    private.original_reviewed_division_entry_fee(public.payments,jsonb,public.tournament_divisions),
    private.reviewed_platform_move_payment(public.event_registrations,public.tournament_divisions,public.tournament_divisions,boolean),
    public.admin_reviewed_division_moves_available(bigint),
    public.admin_reviewed_move_registration_division(bigint,uuid,jsonb,numeric,numeric,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function public.admin_reviewed_division_moves_available(bigint),
    public.admin_reviewed_move_registration_division(bigint,uuid,jsonb,numeric,numeric,jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
