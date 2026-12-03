-- A cancellation changes entry eligibility before the refund worker loads its
-- targets. Keep the worker claim independent of pending provider settlements.
create table private.event_cancellation_operations (
  event_id bigint primary key references public.calendar(id) on delete cascade,
  operation_id uuid not null unique default gen_random_uuid(),
  division_id uuid references public.tournament_divisions(id) on delete restrict,
  actor text not null,
  started_at timestamptz not null default clock_timestamp()
);
alter table private.event_cancellation_operations enable row level security;
revoke all on private.event_cancellation_operations from public, anon, authenticated, service_role;

-- The caller must already hold the event row lock. A verified late payment
-- may have recorded needs_attention while the worker was processing.
create function private.set_event_cancellation_refund_status(
  p_event bigint, p_division uuid, p_refund_status text
) returns text language plpgsql security definer set search_path='' as $$
declare v_status text;
begin
  if p_division is null then
    update public.calendar
      set cancellation_refund_status = case when cancellation_refund_status='needs_attention'
        then 'needs_attention' else p_refund_status end
      where id=p_event returning cancellation_refund_status into v_status;
  else
    update public.tournament_divisions
      set cancellation_refund_status = case when cancellation_refund_status='needs_attention'
        then 'needs_attention' else p_refund_status end
      where id=p_division and event_id=p_event returning cancellation_refund_status into v_status;
  end if;
  return v_status;
end $$;
revoke all on function private.set_event_cancellation_refund_status(bigint,uuid,text)
  from public, anon, authenticated, service_role;

create function public.claim_event_cancellation_operation(
  p_event bigint, p_division uuid, p_actor text, p_reason text,
  p_expected_organisation uuid, p_expected_split boolean, p_require_scoped_host boolean,
  p_expected_division_name text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_event public.calendar;
  v_division public.tournament_divisions;
  v_existing private.event_cancellation_operations;
  v_operation uuid;
  v_actor text:=lower(btrim(p_actor));
  v_split_organisation uuid;
  v_platform boolean;
  v_now timestamptz;
begin
  if p_event is null or p_event<=0 or coalesce(v_actor,'')='' or p_expected_split is null
    or p_require_scoped_host is null or (p_division is null and p_expected_division_name is not null)
    or (p_require_scoped_host and (p_expected_organisation is null
      or (p_division is not null and p_expected_division_name is null))) then
    raise exception 'Review the event and exact cancellation scope first.' using errcode='22023';
  end if;

  select * into v_event from public.calendar where id=p_event for update;
  if not found then
    raise exception 'Event not found.' using errcode='P0002';
  end if;
  if v_event.organisation_id is distinct from p_expected_organisation
    or coalesce(v_event.paystack_subaccount_checkout,false) is distinct from p_expected_split then
    raise exception 'The event host or refund routing changed. Review the current event.' using errcode='40001';
  end if;
  if v_event.is_manual is distinct from true then
    raise exception 'Only events with 4M registration can be cancelled here.' using errcode='22023';
  end if;

  -- The Edge function authenticates the actor before invoking this service RPC.
  -- Recheck the current account and strict organisation scope under row locks.
  perform 1 from auth.users u
    where lower(btrim(u.email))=v_actor and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=clock_timestamp())
    for share;
  if not found then
    raise exception 'An active account is required.' using errcode='42501';
  end if;
  v_platform:=coalesce(public.is_super_admin(v_actor),false);

  if p_require_scoped_host then
    perform 1 from public.organisations where id=v_event.organisation_id and status='approved' for share;
    if not found then
      raise exception 'The current organiser must be an approved organisation.' using errcode='42501';
    end if;
    if not v_platform then
      perform 1 from public.organisation_members m where m.organisation_id=v_event.organisation_id
        and lower(btrim(m.user_email))=v_actor and m.role in ('owner','admin') for share;
      if not found then
        raise exception 'Current organisation owner or administrator access is required.' using errcode='42501';
      end if;
    end if;
  end if;

  if p_expected_split then
    select r.organisation_id into v_split_organisation from private.event_paystack_routes r
      where r.event_id=p_event for share;
    if not found or (p_require_scoped_host and v_split_organisation is distinct from v_event.organisation_id)
      or not coalesce(public.paystack_split_staff_permission(p_event,v_actor),false) then
      raise exception 'Current access to the event refund account is required.' using errcode='42501';
    end if;
    if not v_platform then
      perform 1 from public.organisation_members m where m.organisation_id=v_split_organisation
        and lower(btrim(m.user_email))=v_actor and m.role in ('owner','admin') for share;
      if not found then
        raise exception 'Current access to the event refund account is required.' using errcode='42501';
      end if;
    end if;
  end if;

  if exists(select 1 from private.native_team_leagues where event_id=p_event)
    or exists(select 1 from private.native_club_leagues where event_id=p_event) then
    raise exception 'League entries need a separate cancellation and refund review.' using errcode='22023';
  end if;
  if v_event.cancelled_at is not null or v_event.event_status in ('cancelled','canceled','withdrawn') then
    raise exception 'This event is already cancelled. Review its refund status.' using errcode='40001';
  end if;
  if p_division is not null then
    select * into v_division from public.tournament_divisions
      where id=p_division and event_id=p_event for update;
    if not found then
      raise exception 'The selected division is no longer part of this event.' using errcode='40001';
    end if;
    if p_expected_division_name is not null and v_division.name is distinct from p_expected_division_name then
      raise exception 'The division name changed. Review the current division.' using errcode='40001';
    end if;
    if v_division.cancelled_at is not null then
      raise exception 'This division is already cancelled. Review its refund status.' using errcode='40001';
    end if;
    if exists (
      select 1 from public.tournament_divisions d
        where d.event_id=p_event and d.id<>p_division and d.name=v_division.name
    ) and exists (
      select 1 from public.event_registrations r where r.event_id=p_event
        and r.division_id is null and r.division=v_division.name and r.status is distinct from 'withdrawn'
    ) then
      raise exception 'Some entries share a division name. Assign them to the correct divisions before cancelling.'
        using errcode='40001';
    end if;
  end if;

  v_now:=clock_timestamp();
  select * into v_existing from private.event_cancellation_operations where event_id=p_event;
  if found then
    if v_existing.started_at>v_now-interval '15 minutes' then
      raise exception 'Another cancellation is still being processed for this event.' using errcode='40001';
    end if;
    -- An interrupted worker cannot resume an already-cancelled scope. A later
    -- compatible cancellation may free its abandoned claim for this event.
    perform private.set_event_cancellation_refund_status(p_event,v_existing.division_id,'needs_attention');
    delete from private.event_cancellation_operations where event_id=p_event;
  end if;

  insert into private.event_cancellation_operations(event_id,division_id,actor,started_at)
    values(p_event,p_division,v_actor,v_now) returning operation_id into v_operation;
  if p_division is null then
    update public.calendar set event_status='cancelled', cancelled_at=v_now, cancelled_by=v_actor,
      cancellation_reason=nullif(btrim(p_reason),''), cancellation_refund_status='processing',
      featured_event=false, featured_result=false, is_spotlight=false, allow_payments=false
      where id=p_event;
  else
    update public.tournament_divisions set is_active=false, cancelled_at=v_now, cancelled_by=v_actor,
      cancellation_reason=nullif(btrim(p_reason),''), cancellation_refund_status='processing'
      where id=p_division and event_id=p_event;
  end if;

  return jsonb_build_object('eventId',p_event::text,'divisionId',p_division::text,
    'divisionName',v_division.name,'operationId',v_operation::text);
end $$;

create function public.finish_event_cancellation_operation(
  p_event bigint, p_operation uuid, p_refund_status text
) returns text language plpgsql security definer set search_path='' as $$
declare v_operation private.event_cancellation_operations; v_effective_status text;
begin
  if p_event is null or p_event<=0 or p_operation is null or p_refund_status is null
    or p_refund_status not in ('processing','complete','needs_attention') then
    raise exception 'A valid cancellation operation and refund status are required.' using errcode='22023';
  end if;

  perform 1 from public.calendar where id=p_event for update;
  select * into v_operation from private.event_cancellation_operations
    where event_id=p_event and operation_id=p_operation;
  if not found then return null; end if;

  v_effective_status:=private.set_event_cancellation_refund_status(p_event,v_operation.division_id,
    case when v_operation.started_at<=clock_timestamp()-interval '15 minutes' then 'needs_attention'
      else p_refund_status end);
  delete from private.event_cancellation_operations where event_id=p_event and operation_id=p_operation;
  return v_effective_status;
end $$;

revoke all on function public.claim_event_cancellation_operation(bigint,uuid,text,text,uuid,boolean,boolean,text),
  public.finish_event_cancellation_operation(bigint,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.claim_event_cancellation_operation(bigint,uuid,text,text,uuid,boolean,boolean,text),
  public.finish_event_cancellation_operation(bigint,uuid,text) to service_role;

-- Recovery records the need for review without issuing a second refund request.
create function private.expire_event_cancellation_operations()
returns integer language plpgsql security definer set search_path='' as $$
declare
  v_cutoff timestamptz:=clock_timestamp()-interval '15 minutes';
  v_claim record;
  v_division uuid;
  v_count integer:=0;
begin
  for v_claim in
    select o.event_id,o.operation_id from private.event_cancellation_operations o
    join public.calendar c on c.id=o.event_id
    where o.started_at<=v_cutoff order by o.event_id limit 100 for update of c skip locked
  loop
    delete from private.event_cancellation_operations where event_id=v_claim.event_id
      and operation_id=v_claim.operation_id and started_at<=v_cutoff returning division_id into v_division;
    if not found then continue; end if;
    perform private.set_event_cancellation_refund_status(v_claim.event_id,v_division,'needs_attention');
    v_count:=v_count+1;
  end loop;
  return v_count;
end $$;
revoke all on function private.expire_event_cancellation_operations() from public, anon, authenticated, service_role;

do $$begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('expire-event-cancellation-operations','* * * * *','select private.expire_event_cancellation_operations()');
  end if;
end $$;

create function private.is_closed_cancellation_scope(p_event bigint,p_division uuid,p_name text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.calendar c where c.id=p_event
    and (c.cancelled_at is not null or c.event_status in ('cancelled','canceled','withdrawn')))
  or exists(select 1 from public.tournament_divisions d where d.event_id=p_event and d.cancelled_at is not null
    and (d.id=p_division or (p_division is null and d.name=p_name)))
$$;
revoke all on function private.is_closed_cancellation_scope(bigint,uuid,text)
  from public, anon, authenticated, service_role;

-- Direct table writers and old clients can otherwise add or reactivate a
-- registration after the worker has taken its list. Withdrawals and normal
-- refund metadata writes are still allowed.
create function private.guard_event_cancellation_entries()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_moved boolean:=false;
begin
  if new.status='withdrawn' then return new; end if;
  if tg_op='UPDATE' then
    v_moved:=row(new.event_id,new.division_id,new.division) is distinct from row(old.event_id,old.division_id,old.division);
    if not v_moved and old.status is distinct from 'withdrawn'
      and not (lower(btrim(coalesce(new.payment_status,''))) in ('paid','comped','complimentary','waived')
        and lower(btrim(coalesce(old.payment_status,''))) not in ('paid','comped','complimentary','waived')) then
      return new;
    end if;
    -- An UPDATE already holds the entry lock. Avoid waiting behind a checkout
    -- which locks the event first and may still need that same entry.
    perform 1 from public.calendar where id in (new.event_id,old.event_id) order by id for share nowait;
    if v_moved and old.status is distinct from 'withdrawn'
      and private.is_closed_cancellation_scope(old.event_id,old.division_id,old.division) then
      raise exception 'Entries in a cancelled event or division cannot be moved.' using errcode='23514';
    end if;
  else
    perform 1 from public.calendar where id=new.event_id for share;
  end if;
  if private.is_closed_cancellation_scope(new.event_id,new.division_id,new.division) then
    raise exception 'This event or division is cancelled and closed to entries.' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_event_cancellation_entries() from public, anon, authenticated, service_role;
create trigger guard_event_cancellation_entries
before insert or update of event_id,division_id,division,status,payment_status on public.event_registrations
for each row execute function private.guard_event_cancellation_entries();

-- A verified receipt that reaches checkout after cancellation stays in the
-- finance ledger, with its registration holds released and an explicit review
-- flag. Use the same payment-then-Calendar lock order as the installed finalizer.
alter function public.finalize_paid_event_checkout(uuid) set schema private;
alter function private.finalize_paid_event_checkout(uuid) rename to finalize_checkout_before_cancellation_guard;
revoke all on function private.finalize_checkout_before_cancellation_guard(uuid)
  from public, anon, authenticated, service_role;

create function private.event_cancellation_checkout_entries(p_event bigint,p_metadata jsonb)
returns table(event_id bigint,division_id uuid,division_name text)
language sql immutable set search_path='' as $$
  select coalesce(nullif(item->>'event_id','')::bigint,p_event),
    nullif(item->>'division_id','')::uuid,item->>'division'
  from (
    select value as item from jsonb_array_elements(case when jsonb_typeof(p_metadata->'registration_rows')='array'
      then p_metadata->'registration_rows' else '[]'::jsonb end)
    union
    select value as item from jsonb_array_elements(case when jsonb_typeof(p_metadata->'covers')='array'
      then p_metadata->'covers' else '[]'::jsonb end) where value->>'type'='entry'
  ) entries
  union
  select p_event,null,null
$$;
revoke all on function private.event_cancellation_checkout_entries(bigint,jsonb)
  from public, anon, authenticated, service_role;

-- Keep the existing RLS-aware payment deadline preflight so installed clients
-- can also close an already-open payment page for a cancelled division.
create or replace function public.assert_event_registration_payments_open(p_rows jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare v_entry jsonb; v_cancelled boolean; v_past_deadline boolean;
begin
  if coalesce(jsonb_typeof(p_rows),'')<>'array' or jsonb_array_length(p_rows)>60 then
    raise exception 'Choose valid registration entries';
  end if;
  for v_entry in select value from jsonb_array_elements(p_rows) loop
    select bool_or(c.cancelled_at is not null or c.event_status in ('cancelled','canceled','withdrawn') or d.cancelled_at is not null),
      bool_or(not c.allow_payments_after_close and coalesce(d.entries_close_at,c.registration_closes_at)<=clock_timestamp())
    into v_cancelled,v_past_deadline
    from public.calendar c left join public.tournament_divisions d
      on d.event_id=c.id and (d.id=nullif(v_entry->>'division_id','')::uuid or
        (nullif(v_entry->>'division_id','') is null and lower(btrim(d.name))=lower(btrim(v_entry->>'division'))))
    where c.id=(v_entry->>'event_id')::bigint;
    if v_cancelled then
      raise exception 'This event or division is cancelled and closed to payments.' using errcode='23514';
    end if;
    if v_past_deadline then
      raise exception 'Payments have closed. Contact the organiser about your outstanding entry fees.';
    end if;
  end loop;
end $$;

create function private.guard_cancelled_event_checkout_hold()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.state is distinct from 'active' then return new; end if;
  if tg_op='UPDATE' then
    perform 1 from public.calendar where id=new.event_id for share nowait;
  else
    perform 1 from public.calendar where id=new.event_id for share;
  end if;
  if private.is_closed_cancellation_scope(new.event_id,new.division_id,new.division) then
    raise exception 'This event or division is cancelled and closed to checkout.' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_cancelled_event_checkout_hold() from public, anon, authenticated, service_role;
create trigger guard_cancelled_event_checkout_hold
before insert or update of event_id,division_id,division,state on private.event_checkout_holds
for each row execute function private.guard_cancelled_event_checkout_hold();

create function private.guard_cancelled_event_payment_initiation()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_scope jsonb:=new.metadata; v_entry public.event_registrations;
begin
  if coalesce(new.status,'') not in ('pending','processing') then return new; end if;
  if new.metadata->>'source'='native_entry_balance' then
    select * into v_entry from public.event_registrations where event_id=new.event_id
      and id=(new.metadata->>'registration_id')::uuid;
    v_scope:=jsonb_build_object('registration_rows',jsonb_build_array(to_jsonb(v_entry)));
  elsif new.metadata->>'source' is distinct from 'manual_event' then
    return new;
  end if;

  -- Insertions have no existing payment row lock. Take the same ordered
  -- Calendar locks as the legacy checkout guard and the finalizer.
  perform 1 from public.calendar c where c.id in (
    select event_id from private.event_cancellation_checkout_entries(new.event_id,v_scope)
  ) order by c.id for update;
  if exists(select 1 from private.event_cancellation_checkout_entries(new.event_id,v_scope) e
    where private.is_closed_cancellation_scope(e.event_id,e.division_id,e.division_name)) then
    raise exception 'This event or division is cancelled and closed to payments.' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_cancelled_event_payment_initiation()
  from public, anon, authenticated, service_role;
create trigger guard_cancelled_event_payment_initiation before insert on public.payments
for each row execute function private.guard_cancelled_event_payment_initiation();

create function public.finalize_paid_event_checkout(p_payment_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_payment public.payments; v_scope record; v_cancelled boolean:=false;
begin
  if not private.worker_write() then
    raise exception 'Verified payment worker required.' using errcode='42501';
  end if;
  select * into v_payment from public.payments where id=p_payment_id and status='success'
    and metadata->>'source'='manual_event' for update;
  if not found or v_payment.metadata->>'registrations_persisted'='true'
    or v_payment.metadata->>'registration_review_required'='true' then
    return private.finalize_checkout_before_cancellation_guard(p_payment_id);
  end if;

  perform 1 from public.calendar c where c.id in (
    select event_id from private.event_cancellation_checkout_entries(v_payment.event_id,v_payment.metadata)
  ) order by c.id for update;
  for v_scope in
    select distinct c.id as event_id,
      case when c.cancelled_at is not null or c.event_status in ('cancelled','canceled','withdrawn')
        then null else d.id end as division_id
    from private.event_cancellation_checkout_entries(v_payment.event_id,v_payment.metadata) e
    join public.calendar c on c.id=e.event_id
    left join public.tournament_divisions d on d.event_id=e.event_id and d.cancelled_at is not null
      and (d.id=e.division_id or (e.division_id is null and d.name=e.division_name))
    where c.cancelled_at is not null or c.event_status in ('cancelled','canceled','withdrawn') or d.id is not null
  loop
    if v_payment.is_test is distinct from true then
      perform private.set_event_cancellation_refund_status(v_scope.event_id,v_scope.division_id,'needs_attention');
    end if;
    v_cancelled:=true;
  end loop;
  if not v_cancelled then
    return private.finalize_checkout_before_cancellation_guard(p_payment_id);
  end if;

  update public.payments set metadata=metadata||jsonb_build_object(
    'registration_review_required',true,'registration_review_reason','event_or_division_cancelled') where id=p_payment_id;
  update private.event_checkout_holds set state='expired' where payment_id=p_payment_id and state='active';
  return jsonb_build_object('savedRows','[]'::jsonb,'persisted',false,'needsReview',true);
end $$;
revoke all on function public.finalize_paid_event_checkout(uuid) from public, anon, authenticated, service_role;
grant execute on function public.finalize_paid_event_checkout(uuid) to service_role;

-- Installed app top-ups have no registration finalizer. Preserve their
-- independently verified receipt and surface the same cancellation review.
create function private.flag_cancelled_event_balance_payment()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_entry public.event_registrations; v_event public.calendar; v_division uuid;
begin
  if new.status is distinct from 'success' or new.is_test is true
    or new.metadata->>'source' is distinct from 'native_entry_balance'
    or new.metadata->>'verified_balance' is distinct from 'true'
    or (old.status='success' and old.metadata->>'verified_balance'='true') then return new; end if;

  select * into v_event from public.calendar where id=new.event_id for update;
  if not found then return new; end if;
  select * into v_entry from public.event_registrations where event_id=new.event_id
    and id=(new.metadata->>'registration_id')::uuid;
  if not found then return new; end if;

  if v_event.cancelled_at is not null or v_event.event_status in ('cancelled','canceled','withdrawn') then
    perform private.set_event_cancellation_refund_status(new.event_id,null,'needs_attention');
  else
    for v_division in select d.id from public.tournament_divisions d where d.event_id=new.event_id
      and d.cancelled_at is not null and (d.id=v_entry.division_id or (v_entry.division_id is null and d.name=v_entry.division))
    loop
      perform private.set_event_cancellation_refund_status(new.event_id,v_division,'needs_attention');
    end loop;
  end if;
  return new;
end $$;
revoke all on function private.flag_cancelled_event_balance_payment() from public, anon, authenticated, service_role;
create trigger flag_cancelled_event_balance_payment
after update of status,metadata on public.payments
for each row execute function private.flag_cancelled_event_balance_payment();

notify pgrst,'reload schema';
