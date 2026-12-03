-- A higher-price move can leave a real paid credit on a pending entry. Keep
-- ordinary checkout from charging its full price before Finance reconciles it.
create table private.host_division_move_balance_reviews (
  registration_id uuid primary key references public.event_registrations(id) on delete cascade,
  event_id bigint not null references public.calendar(id) on delete cascade,
  target_division_id uuid not null,
  moved_at timestamptz not null default clock_timestamp()
);
alter table private.host_division_move_balance_reviews enable row level security;
revoke all on private.host_division_move_balance_reviews from public,anon,authenticated,service_role;

create function private.host_division_move_checkout_contacts(p_event bigint,p_metadata jsonb)
returns table(event_key text,division_key text,division_name text,email text)
language sql stable set search_path='' as $$
  select coalesce(nullif(item->>'event_id',''),p_event::text),nullif(item->>'division_id',''),
    nullif(lower(btrim(item->>'division')),''),nullif(lower(btrim(item->>'email')),'')
  from (
    select value item from jsonb_array_elements(case when jsonb_typeof(p_metadata->'registration_rows')='array'
      then p_metadata->'registration_rows' else '[]'::jsonb end)
    union
    select value from jsonb_array_elements(case when jsonb_typeof(p_metadata->'covers')='array'
      then p_metadata->'covers' else '[]'::jsonb end) where value->>'type'='entry'
  ) reviewed
$$;

-- The host move already holds Calendar. The existing checkout triggers take
-- the same Calendar lock before reserving a charge or a booking.
create function private.require_host_division_move_checkout_clear(p_event bigint,p_source uuid,p_target uuid,p_entries jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  if exists(
    select 1 from public.event_registrations r
    join private.event_checkout_holds h on h.event_id=r.event_id and h.email=lower(btrim(r.email))
    join public.payments p on p.id=h.payment_id
    where r.event_id=p_event and r.id in (select (e->>'id')::uuid from jsonb_array_elements(p_entries) e)
      and h.state='active' and h.expires_at>clock_timestamp() and p.status in ('pending','processing')
      and h.division_id in(p_source,p_target) and coalesce(p.is_test,false)=coalesce(r.is_test,false)
  ) or exists(
    select 1 from public.event_registrations r join public.payments p on p.event_id=r.event_id
    where r.event_id=p_event and r.id in (select (e->>'id')::uuid from jsonb_array_elements(p_entries) e)
      and p.payment_type='event_entry_fee' and p.status='processing' and p.payment_method='paystack'
      and coalesce(p.is_test,false)=coalesce(r.is_test,false)
      and p.metadata->>'source' in ('native_entry_balance','division_switch') and p.metadata->>'registration_id'=r.id::text
  ) then
    raise exception 'An affected player has an open payment. Reconcile that checkout before moving the entry.' using errcode='40001';
  end if;
end $$;

create function private.note_host_division_move_balance_review(p_event bigint,p_target uuid,p_entries jsonb)
returns void language sql security definer set search_path='' as $$
  insert into private.host_division_move_balance_reviews(registration_id,event_id,target_division_id)
  select r.id,r.event_id,r.division_id
  from jsonb_array_elements(p_entries) e join public.event_registrations r on r.id=(e->>'id')::uuid
  where r.event_id=p_event and r.division_id=p_target and r.payment_status='pending'
    and (e->>'payment_status'='paid' or exists(select 1 from private.host_division_move_balance_reviews h where h.registration_id=r.id))
  on conflict(registration_id) do update set event_id=excluded.event_id,target_division_id=excluded.target_division_id,moved_at=clock_timestamp()
$$;

create function private.prevent_full_host_division_move_checkout() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status not in ('pending','processing') or new.metadata->>'source' is distinct from 'manual_event'
    or new.payment_type is distinct from 'event_entry_fee' or new.payment_method is distinct from 'paystack' then
    return new;
  end if;
  -- The earlier cancellation trigger covers the same event locks on insert.
  if exists(
    select 1 from private.host_division_move_checkout_contacts(new.event_id,new.metadata) c
    join private.host_division_move_balance_reviews h on h.event_id::text=c.event_key
    join public.event_registrations r on r.id=h.registration_id and r.event_id=h.event_id
    where r.payment_status in ('pending','failed','unpaid') and lower(coalesce(r.status,'')) not in ('withdrawn','cancelled','canceled')
      and lower(btrim(r.email))=c.email and coalesce(r.is_test,false)=coalesce(new.is_test,false)
      and (c.division_key=r.division_id::text or (c.division_key is null and c.division_name=lower(btrim(r.division))))
  ) then
    raise exception 'This entry has an earlier payment. Contact the organiser to reconcile only the outstanding difference.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger guard_host_division_move_full_checkout before insert on public.payments
  for each row execute function private.prevent_full_host_division_move_checkout();

revoke all on function private.host_division_move_checkout_contacts(bigint,jsonb),
  private.require_host_division_move_checkout_clear(bigint,uuid,uuid,jsonb),private.note_host_division_move_balance_review(bigint,uuid,jsonb),
  private.prevent_full_host_division_move_checkout() from public,anon,authenticated,service_role;
