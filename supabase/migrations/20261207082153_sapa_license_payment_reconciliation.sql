create table public.sapa_license_payments (
  id uuid primary key,
  paid_on date not null,
  amount_cents integer not null check (amount_cents > 0),
  bank_reference text check (char_length(bank_reference) between 1 and 120),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now()
);

create table public.sapa_license_payment_allocations (
  payment_id uuid not null references public.sapa_license_payments(id),
  purchase_month date not null check (extract(day from purchase_month) = 1),
  amount_cents integer not null check (amount_cents > 0),
  primary key (payment_id, purchase_month)
);

alter table public.sapa_license_payments enable row level security;
alter table public.sapa_license_payment_allocations enable row level security;
-- All access goes through the two license-admin RPCs below.
revoke all on table public.sapa_license_payments, public.sapa_license_payment_allocations
  from public, anon, authenticated, service_role;

create index sapa_license_payments_paid_on_idx on public.sapa_license_payments(paid_on);
create index sapa_license_allocations_month_idx
  on public.sapa_license_payment_allocations(purchase_month, payment_id);

create function public.record_sapa_license_payment(
  p_id uuid, p_paid_on date, p_amount_cents integer, p_reference text, p_allocations jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_reference text := nullif(btrim(p_reference), '');
  v_today date := public.license_today();
  v_allocations jsonb;
  v_inserted uuid;
begin
  if not public.can_manage_licenses() then
    raise exception 'Licenses permission required' using errcode = '42501';
  end if;
  if p_id is null or p_paid_on is null or p_paid_on not between date '2026-01-01' and v_today
    or p_amount_cents is null or p_amount_cents <= 0 or char_length(v_reference) > 120 then
    raise exception 'Enter a valid payment date, amount and bank reference' using errcode = '22023';
  end if;

  if jsonb_typeof(p_allocations) is distinct from 'array' then
    raise exception 'Allocate the payment to at least one purchase month' using errcode = '22023';
  end if;
  if jsonb_array_length(p_allocations) not between 1 and 120 then
    raise exception 'Allocate the payment to between 1 and 120 purchase months' using errcode = '22023';
  end if;

  select jsonb_agg(to_jsonb(a) order by a.purchase_month)
  into v_allocations
  from jsonb_to_recordset(p_allocations) as a(purchase_month date, amount_cents integer)
  having count(*) = count(distinct a.purchase_month)
    and bool_and(a.purchase_month >= date '2026-01-01' and a.purchase_month <= v_today
      and extract(day from a.purchase_month) = 1)
    and count(a.amount_cents) = count(*)
    and min(a.amount_cents) > 0
    and sum(a.amount_cents) = p_amount_cents;

  if v_allocations is null then
    raise exception 'Use each purchase month once and allocate the full amount paid' using errcode = '22023';
  end if;

  insert into public.sapa_license_payments(id, paid_on, amount_cents, bank_reference, recorded_by)
  values (p_id, p_paid_on, p_amount_cents, v_reference, auth.uid())
  on conflict (id) do nothing
  returning id into v_inserted;

  if v_inserted is not null then
    insert into public.sapa_license_payment_allocations(payment_id, purchase_month, amount_cents)
    select p_id, a.purchase_month, a.amount_cents
    from jsonb_to_recordset(v_allocations) as a(purchase_month date, amount_cents integer);
  elsif not exists (
    select 1 from public.sapa_license_payments p
    where p.id = p_id and p.paid_on = p_paid_on and p.amount_cents = p_amount_cents
      and p.recorded_by = auth.uid() and p.bank_reference is not distinct from v_reference
      and v_allocations = (
        select jsonb_agg(to_jsonb(a) - 'payment_id' order by a.purchase_month)
        from public.sapa_license_payment_allocations a where a.payment_id = p.id
      )
  ) then
    raise exception 'This payment was already saved with different details. Refresh and check the payment record.'
      using errcode = '23505';
  end if;

  return p_id;
end;
$$;

create function public.sapa_license_reconciliation(p_year integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := public.license_today();
  v_start date;
  v_end date;
  v_rate_cents constant integer := 20000;
  v_result jsonb;
begin
  if not public.can_manage_licenses() then
    raise exception 'Licenses permission required' using errcode = '42501';
  end if;
  if p_year is null or p_year not between 2026 and extract(year from v_today) then
    raise exception 'Choose a valid purchase year' using errcode = '22023';
  end if;
  v_start := make_date(p_year, 1, 1);
  v_end := least(make_date(p_year, 12, 31), v_today);

  with months as (
    select month::date
    from generate_series(v_start::timestamp, date_trunc('month', v_end::timestamp), interval '1 month') as month
  ), sales_by_year as (
    select date_trunc('month', s.purchased_on::timestamp)::date as month, s.license_year,
      count(*) filter (where s.kind = 'new_full') as new_full,
      count(*) filter (where s.kind = 'renewal') as renewals,
      count(*) filter (where s.has_refund) as refunded,
      count(*) as total
    from private.license_federation_sales s
    where s.kind in ('new_full', 'renewal') and s.purchased_on between v_start and v_end
    group by 1, 2
  ), sales_by_month as (
    select s.month, sum(s.new_full) as new_full, sum(s.renewals) as renewals, sum(s.total) as total,
      sum(s.refunded) as refunded,
      jsonb_agg(to_jsonb(s) - 'month' order by s.license_year) as license_years
    from sales_by_year s group by s.month
  ), allocations_by_month as (
    select a.purchase_month, sum(a.amount_cents) as paid_cents
    from public.sapa_license_payment_allocations a
    where a.purchase_month between v_start and v_end
    group by a.purchase_month
  ), monthly as (
    select m.month, coalesce(s.new_full, 0) as new_full, coalesce(s.renewals, 0) as renewals,
      coalesce(s.total, 0) as total, coalesce(s.refunded, 0) as refunded,
      coalesce(s.license_years, '[]'::jsonb) as license_years,
      coalesce(s.total, 0) * v_rate_cents as due_cents, coalesce(a.paid_cents, 0) as paid_cents,
      coalesce(s.total, 0) * v_rate_cents - coalesce(a.paid_cents, 0) as balance_cents
    from months m
    left join sales_by_month s using (month)
    left join allocations_by_month a on a.purchase_month = m.month
  ), payments as (
    select p.id, p.paid_on, p.amount_cents, p.bank_reference, p.recorded_at,
      (select jsonb_agg(to_jsonb(a) - 'payment_id' order by a.purchase_month)
       from public.sapa_license_payment_allocations a where a.payment_id = p.id) as allocations
    from public.sapa_license_payments p
    where p.paid_on between v_start and v_end or exists (
      select 1 from public.sapa_license_payment_allocations a
      where a.payment_id = p.id and a.purchase_month between v_start and v_end
    )
  )
  select jsonb_build_object(
    'year', p_year, 'through', v_end, 'rate_cents', v_rate_cents,
    'months', coalesce((select jsonb_agg(to_jsonb(m) order by m.month desc) from monthly m), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.paid_on desc, p.recorded_at desc, p.id)
      from payments p), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.record_sapa_license_payment(uuid, date, integer, text, jsonb),
  public.sapa_license_reconciliation(integer) from public, anon, authenticated, service_role;
grant execute on function public.record_sapa_license_payment(uuid, date, integer, text, jsonb),
  public.sapa_license_reconciliation(integer) to authenticated;

notify pgrst, 'reload schema';
