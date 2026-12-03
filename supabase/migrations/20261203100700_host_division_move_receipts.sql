-- Runs inside the approved host move after registration and any existing
-- verified aliases commit to their new division, under the same Calendar lock.
create function private.host_division_move_entry_covers(p_metadata jsonb,p_original public.event_registrations,p_source_name text)
returns table(cover_ordinal integer,json_ordinal integer,cover jsonb)
language sql immutable set search_path='' as $$
  with entry_covers as (
    select row_number() over(order by item.ordinal)::integer cover_ordinal,item.ordinal::integer json_ordinal,item.cover
    from jsonb_array_elements(case when jsonb_typeof(p_metadata->'covers')='array'
      then p_metadata->'covers' else '[]'::jsonb end) with ordinality item(cover,ordinal)
    where item.cover->>'type'='entry'
  )
  select c.cover_ordinal,c.json_ordinal,c.cover from entry_covers c
  where lower(btrim(c.cover->>'email'))=lower(btrim(p_original.email))
    and (nullif(c.cover->>'registration_id','') is null or c.cover->>'registration_id'=p_original.id::text)
    and (c.cover->>'event_id' is null or c.cover->>'event_id'=p_original.event_id::text)
    and (case when nullif(c.cover->>'division_id','') is not null then c.cover->>'division_id'=p_original.division_id::text
      else c.cover->>'division' in (p_original.division,p_source_name) end)
$$;

create function private.apply_host_division_move_receipts(p_event bigint,p_source uuid,p_target uuid,p_entries uuid[],p_original_entries jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  source_division public.tournament_divisions;
  target_division public.tournament_divisions;
  moved public.event_registrations;
  prior public.event_registrations;
  original jsonb;
  projection_ids uuid[];
  receipt public.payments;
  saved_receipt public.payments;
  receipt_ids uuid[];
  cover_positions bigint[];
  legacy_cover jsonb;
  price_by_division jsonb;
  moved_metadata jsonb;
  old_price text;
  saved_allocation numeric;
  target_price text;
  linked_profile bigint;
begin
  select * into source_division from public.tournament_divisions where id=p_source and event_id=p_event;
  select * into target_division from public.tournament_divisions where id=p_target and event_id=p_event;
  if source_division.id is null or target_division.id is null or p_source=p_target
    or jsonb_typeof(p_original_entries) is distinct from 'array'
    or cardinality(p_entries)<1 or cardinality(p_entries)>2
    or cardinality(p_entries) is distinct from (select count(*) from public.event_registrations r
      where r.id=any(p_entries) and r.event_id=p_event and r.division_id=p_target
        and r.division=target_division.name and lower(coalesce(r.status,'')) not in ('withdrawn','cancelled','canceled')) then
    raise exception 'The reviewed division move changed. Refresh the event before moving entries.' using errcode='40001';
  end if;

  for moved in select r.* from public.event_registrations r where r.id=any(p_entries) and r.event_id=p_event order by r.id
  loop
    select item into strict original from jsonb_array_elements(p_original_entries) item where item->>'id'=moved.id::text;
    if nullif(btrim(moved.email),'') is null or lower(btrim(moved.email)) is distinct from original->>'email'
      or (nullif(original->>'division_id','') is not null and original->>'division_id' is distinct from p_source::text)
      or (nullif(original->>'division_id','') is null and original->>'division' is distinct from source_division.name) then
      raise exception 'The moved registration no longer matches the reviewed player and source division.' using errcode='40001';
    end if;
    prior:=moved;
    prior.division_id:=source_division.id;
    prior.division:=original->>'division';

    -- Installed balance receipts are pinned to the saved division label.
    -- A separate adjustment must finish or be reconciled before moving it.
    if exists(select 1 from public.payments p where p.event_id=p_event and p.payment_type='event_entry_fee'
      and p.metadata->>'source'='native_entry_balance' and p.metadata->>'registration_id'=moved.id::text
      and coalesce(p.is_test,false)=coalesce(moved.is_test,false) and p.status in ('processing','success')) then
      raise exception 'This entry has a separate balance payment. Review it in Event Manager before moving.' using errcode='40001';
    end if;
    -- A registration binding can find a contactless projection. Otherwise use
    -- exact email and class, never a player-name or wildcard match.
    select array_agg(candidate.id order by candidate.id) into projection_ids from (
      select p.id from public.tournament_participants p
      where p.event_id=p_event and coalesce(p.is_test,false)=coalesce(moved.is_test,false)
        and lower(btrim(p.class_name)) in (lower(btrim(prior.division)),lower(btrim(source_division.name)),lower(btrim(target_division.name)))
        and ((p.metadata->>'registration_id'=moved.id::text
          and (nullif(btrim(p.email),'') is null or lower(btrim(p.email))=lower(btrim(moved.email))))
        or (nullif(p.metadata->>'registration_id','') is null and lower(btrim(p.email))=lower(btrim(moved.email))))
      order by p.id for update
    ) candidate;
    if coalesce(cardinality(projection_ids),0)>1 or exists(
      select 1 from public.tournament_participants p where p.event_id=p_event
        and coalesce(p.is_test,false)=coalesce(moved.is_test,false)
        and (p.metadata->>'registration_id'=moved.id::text
          or (lower(btrim(p.class_name))=lower(btrim(target_division.name)) and lower(btrim(p.email))=lower(btrim(moved.email))))
        and not (p.id=any(coalesce(projection_ids,'{}')))
    ) then
      raise exception 'There are conflicting participant records for this entry. Review the roster before moving.' using errcode='40001';
    end if;

    select case when count(*)=1 then min(p.id) end into linked_profile from public.players p
    where p.approved is true and p.account_type='player' and lower(btrim(p.email))=lower(btrim(moved.email));
    if projection_ids is null then
      insert into public.tournament_participants(event_id,full_name,email,class_name,profile_id,is_paid,is_test,last_synced_at,metadata)
      values(p_event,coalesce(nullif(btrim(moved.full_name),''),'Player'),moved.email,target_division.name,linked_profile,
        coalesce(moved.payment_status='paid',false),coalesce(moved.is_test,false),now(),
        jsonb_build_object('source','event_registration','registration_id',moved.id));
    else
      update public.tournament_participants p set
        class_name=target_division.name,email=moved.email,full_name=coalesce(nullif(btrim(moved.full_name),''),p.full_name),
        profile_id=coalesce(p.profile_id,linked_profile),is_paid=coalesce(moved.payment_status='paid',false),last_synced_at=now(),
        metadata=case when p.metadata is null or jsonb_typeof(p.metadata)='object'
          then coalesce(p.metadata,'{}')||jsonb_build_object('registration_id',moved.id) else p.metadata end
      where p.id=projection_ids[1] and p.event_id=p_event;
    end if;

    -- A first move of a paid quoted cover may not have had an alias yet. The
    -- same durable transfer and projection used by verified replacements keeps
    -- the original quote, prices, cover position, and payment identity intact.
    if exists(select 1 from private.verified_payment_entry_transfers t
      where t.event_id=p_event and t.registration_id=moved.id) then continue; end if;
    for receipt in select p.* from public.payments p
      join private.event_checkout_security_quotes q on q.payment_id=p.id
      where p.event_id=p_event and p.status='success' and p.payment_method='paystack' and p.payment_type='event_entry_fee'
        and p.currency='ZAR' and p.metadata->>'source'='manual_event' and p.amount>0
        and coalesce(p.is_test,false)=coalesce(moved.is_test,false)
        and exists(select 1 from private.host_division_move_entry_covers(p.metadata,prior,source_division.name))
        and not exists(select 1 from private.verified_payment_entry_transfers t where t.payment_id=p.id and t.registration_id=moved.id)
      order by p.id for update of p
    loop
      if exists(select 1 from private.verified_payment_entry_transfers t where t.event_id=p_event and t.registration_id=moved.id) then
        raise exception 'More than one verified receipt matches this entry. Review the payments before moving.' using errcode='40001';
      end if;
      if not exists(select 1 from private.event_checkout_security_quotes q where q.payment_id=receipt.id
        and q.cart_hash=sha256(convert_to(private.checkout_cart(receipt)::text,'UTF8'))) then
        raise exception 'The original checkout changed. Review the payment before moving.' using errcode='40001';
      end if;
      select array_agg(pos.cover_ordinal::bigint) into cover_positions
      from private.host_division_move_entry_covers(receipt.metadata,prior,source_division.name) pos;
      if cardinality(cover_positions)<>1 or exists(select 1 from private.verified_payment_entry_transfers t
        where t.payment_id=receipt.id and t.cover_position=cover_positions[1]) then
        raise exception 'The verified receipt needs one exact entry cover before moving.' using errcode='40001';
      end if;
      insert into private.verified_payment_entry_transfers(payment_id,registration_id,cover_position,event_id,division_id,division,email)
      values(receipt.id,moved.id,cover_positions[1]::integer,p_event,p_target,target_division.name,lower(btrim(moved.email)));
      update public.payments p set metadata=p.metadata where p.id=receipt.id and p.event_id=p_event;
    end loop;
    if exists(select 1 from private.verified_payment_entry_transfers t
      where t.event_id=p_event and t.registration_id=moved.id) then continue; end if;

    -- Legacy covers have no immutable quote. Use the actual saved allocation
    -- and leave every other cover, price, payment state and payer field intact.
    -- The historic map has one price per division, so a conflict needs review.
    select array_agg(candidate.id order by candidate.id) into receipt_ids from (
      select p.id from public.payments p
      where p.event_id=p_event and p.status='success' and p.payment_type='event_entry_fee' and p.currency='ZAR' and p.amount>0
        and coalesce(p.is_test,false)=coalesce(moved.is_test,false)
        and coalesce(p.metadata->>'source','') not in ('native_entry_balance','division_switch')
        and nullif(p.metadata->>'parent_reference','') is null
        and exists(select 1 from private.host_division_move_entry_covers(p.metadata,prior,source_division.name))
      order by p.id for update
    ) candidate;
    if receipt_ids is null then continue; end if;
    if cardinality(receipt_ids)<>1 then
      raise exception 'More than one original receipt matches this entry. Review the payments before moving.' using errcode='40001';
    end if;
    select * into strict receipt from public.payments p where p.id=receipt_ids[1] and p.event_id=p_event for update;
    if (receipt.payment_method='paystack' and receipt.metadata->>'source'='manual_event')
      or exists(select 1 from private.event_checkout_security_quotes q where q.payment_id=receipt.id)
      or exists(select 1 from private.verified_payment_entry_transfers t where t.payment_id=receipt.id)
      or exists(select 1 from private.payment_paystack_splits s where s.payment_id=receipt.id or s.reference=receipt.reference) then
      raise exception 'The original receipt needs verification before moving. Review the payment in Event Manager.' using errcode='40001';
    end if;
    select array_agg(c.json_ordinal::bigint), (array_agg(c.cover))[1] into cover_positions,legacy_cover
    from private.host_division_move_entry_covers(receipt.metadata,prior,source_division.name) c;
    if cardinality(cover_positions) is distinct from 1 then
      raise exception 'The legacy receipt needs one exact entry cover before moving.' using errcode='40001';
    end if;
    price_by_division:=receipt.metadata->'division_entry_fees';
    old_price:=price_by_division->>coalesce(nullif(legacy_cover->>'division',''),source_division.name);
    target_price:=price_by_division->>target_division.name;
    if old_price is null or old_price !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then
      raise exception 'The legacy receipt has no exact saved entry allocation. Review the payment before moving.' using errcode='40001';
    end if;
    saved_allocation:=old_price::numeric;
    if saved_allocation>receipt.amount or (price_by_division?target_division.name
      and case when coalesce(target_price,'') ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then target_price::numeric<>saved_allocation else true end) then
      raise exception 'The legacy receipt has conflicting division allocations. Review the payment before moving.' using errcode='40001';
    end if;
    moved_metadata:=receipt.metadata||jsonb_build_object(
      'covers',jsonb_set(receipt.metadata->'covers',array[(cover_positions[1]-1)::text],
        legacy_cover||jsonb_build_object('division',target_division.name,'division_id',p_target)),
      'division_entry_fees',case when price_by_division?target_division.name then price_by_division
        else price_by_division||jsonb_build_object(target_division.name,saved_allocation) end);
    update public.payments p set metadata=moved_metadata where p.id=receipt.id and p.event_id=p_event returning p.* into saved_receipt;
    if not found or saved_receipt.metadata is distinct from moved_metadata
      or (saved_receipt.id,saved_receipt.event_id,saved_receipt.player_id,saved_receipt.amount,saved_receipt.reference,saved_receipt.currency,
          saved_receipt.status,saved_receipt.payment_method,saved_receipt.payment_type,saved_receipt.is_test)
        is distinct from (receipt.id,receipt.event_id,receipt.player_id,receipt.amount,receipt.reference,receipt.currency,
          receipt.status,receipt.payment_method,receipt.payment_type,receipt.is_test) then
      raise exception 'The original payer or receipt changed. Review the payment before moving.' using errcode='40001';
    end if;
  end loop;
end $$;

revoke all on function private.host_division_move_entry_covers(jsonb,public.event_registrations,text),
  private.apply_host_division_move_receipts(bigint,uuid,uuid,uuid[],jsonb) from public,anon,authenticated,service_role;
