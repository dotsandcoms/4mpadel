begin;
set local lock_timeout = '3s';

-- Reserve an exact shortfall against an attested transfer on the existing
-- ledger. The original payment and checkout quote are read-only here.
create table private.host_division_move_balance_checkouts (
  registration_id uuid primary key references public.event_registrations(id) on delete restrict,
  payment_id uuid not null unique references public.payments(id) on delete restrict deferrable initially deferred,
  original_payment_id uuid not null references public.payments(id) on delete restrict,
  event_id bigint not null references public.calendar(id) on delete restrict,
  organisation_id uuid,
  division_id uuid not null,
  division_name text not null,
  event_name text not null,
  transfer_key text not null check (transfer_key ~ '^[a-f0-9]{64}$'),
  payer_actor_id uuid not null,
  payer_profile_id bigint,
  payer_email text not null,
  partner_email_hash text,
  payer_redacted boolean not null default false,
  platform text not null check (platform in ('native','web')),
  is_test boolean not null,
  uses_organiser_split boolean not null,
  price_cents bigint not null check (price_cents between 1 and 9007199254740991),
  credit_cents bigint not null check (credit_cents>0),
  amount_cents bigint not null check (amount_cents=price_cents-credit_cents and amount_cents>=100),
  reference text not null unique check (reference ~ '^MBAL-[a-f0-9]{48}$'),
  state text not null default 'pending' check (state in ('pending','paid','review')),
  initialization_nonce uuid unique,
  authorization_url text,
  gateway_transaction_id text check (gateway_transaction_id ~ '^[1-9][0-9]{0,19}$'),
  routing_review boolean not null default false,
  unique(is_test,gateway_transaction_id),
  check (authorization_url is null or initialization_nonce is not null),
  check (gateway_transaction_id is null or (initialization_nonce is not null and state in ('paid','review'))),
  check (not routing_review or (state='review' and uses_organiser_split and gateway_transaction_id is not null)),
  check (state<>'paid' or gateway_transaction_id is not null)
);
alter table private.host_division_move_balance_checkouts enable row level security;
revoke all on private.host_division_move_balance_checkouts from public,anon,authenticated,service_role;

create function private.require_host_division_move_balance_worker() returns void
language plpgsql stable set search_path='' as $$
begin
  if private.worker_write() is distinct from true then
    raise exception 'Verified payment worker required.' using errcode='42501';
  end if;
end $$;

create function private.host_division_move_balance_actor(p_actor uuid,p_email text) returns text
language plpgsql stable security definer set search_path='' as $$
declare v_email text:=nullif(lower(btrim(p_email)),'');
begin
  if p_actor is null or v_email is null or not exists (
    select 1 from auth.users u where u.id=p_actor and lower(btrim(u.email))=v_email
      and u.deleted_at is null and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until<=statement_timestamp())
  ) then
    raise exception 'An active payer account is required.' using errcode='42501';
  end if;
  return v_email;
end $$;

-- Match the account-routing lock order. The same Calendar row serializes
-- payment reservation, a subsequent move, and either kind of cancellation.
create function private.lock_host_division_move_balance_event(p_event bigint) returns public.calendar
language plpgsql security definer set search_path='' as $$
declare v_event public.calendar; v_organisation uuid;
begin
  select c.organisation_id into v_organisation from public.calendar c where c.id=p_event;
  perform 1 from public.organisations where id=v_organisation for share;
  select * into v_event from public.calendar where id=p_event for update;
  if v_event.id is null or v_event.organisation_id is distinct from v_organisation then
    raise exception 'The event payment route changed. Review the balance again.' using errcode='40001';
  end if;
  return v_event;
end $$;

create function private.host_division_move_balance_route(p_event public.calendar,p_is_test boolean)
returns private.organisation_paystack_accounts language sql stable set search_path='' as $$
  select a.* from private.event_paystack_routes r
  join public.organisations o on o.id=r.organisation_id and o.status='approved'
  join private.organisation_paystack_accounts a on a.organisation_id=r.organisation_id
  where r.event_id=p_event.id and r.organisation_id=p_event.organisation_id and not r.paused
    and p_event.paystack_subaccount_checkout is true
    and a.domain=case when p_is_test then 'test' else 'live' end
$$;

-- Treat a missing account as the 4M platform route only when there is no
-- evidence this event used an organiser destination. A paused or removed
-- organiser route must never silently switch to the primary account.
create function private.host_division_move_balance_platform(p_event public.calendar)
returns boolean language sql stable set search_path='' as $$
  select p_event.paystack_subaccount_checkout is false
    and (p_event.organisation_id is null
      or exists(select 1 from public.organisations where id=p_event.organisation_id and status='approved'))
    and not exists(select 1 from private.event_paystack_routes where event_id=p_event.id)
    and not exists(select 1 from private.payment_paystack_splits where event_id=p_event.id)
    and not exists(select 1 from private.paystack_routing_audit where event_id=p_event.id)
$$;

-- Return an exact verified allocation and a version that changes if the
-- registration is moved again, even if it returns to the same division.
create function private.reviewed_host_division_move_credit(p_entry public.event_registrations)
returns table(payment_id uuid,fee numeric,transfer_key text)
language sql stable set search_path='' as $$
  select t.payment_id,a.original_entry_fee,
    encode(sha256(convert_to(jsonb_build_array(t.payment_id,t.registration_id,t.cover_position,
      t.event_id,t.division_id,t.division,t.email,t.xmin::text,a.original_entry_fee,
      encode(q.cart_hash,'hex'))::text,'UTF8')),'hex')
  from private.verified_payment_entry_transfers t
  join private.reviewed_division_move_amounts a using(payment_id,registration_id)
  join public.payments p on p.id=t.payment_id
  join private.event_checkout_security_quotes q on q.payment_id=p.id
  where t.registration_id=p_entry.id and t.event_id=p_entry.event_id
    and t.division_id=p_entry.division_id and t.division=p_entry.division
    and t.email=lower(btrim(p_entry.email)) and p.event_id=p_entry.event_id
    and coalesce(p.is_test,false)=coalesce(p_entry.is_test,false) and p.amount>=a.original_entry_fee
    and p.status='success' and p.currency='ZAR' and p.payment_type='event_entry_fee'
    and p.payment_method='paystack' and p.metadata->>'source'='manual_event'
    and coalesce(p.metadata->>'registration_review_required','false')<>'true'
    and nullif(p.metadata->>'unallocated_credit_amount','') is null
    and q.cart_hash=sha256(convert_to(private.checkout_cart(p)::text,'UTF8'))
    and p.metadata->'reviewed_division_transfers' is not null
    and p.metadata->'reviewed_division_transfers'=private.reviewed_division_move_projection(p)
    and (select count(*) from private.verified_payment_entry_transfers other where other.registration_id=p_entry.id)=1
$$;

-- Only the exact original entry cover can authorize a shortfall charge.
-- Unquoted, adjusted or competing payments remain in reconciliation.
create function private.host_division_move_balance_quote(
  p_entry public.event_registrations,p_ignore_attempt uuid default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_event public.calendar;
  v_division public.tournament_divisions;
  v_route private.organisation_paystack_accounts;
  v_old_payment public.payments;
  v_split private.payment_paystack_splits;
  v_credit record;
  v_price numeric;
  v_result jsonb;
  v_count bigint;
  v_exact_partner bigint;
  v_partner_email text:=nullif(lower(btrim(p_entry.partner_email)),'');
begin
  if not exists(select 1 from private.reviewed_division_move_amounts a where a.registration_id=p_entry.id) then
    return null;
  end if;
  select * into v_event from public.calendar where id=p_entry.event_id;
  select * into v_division from public.tournament_divisions where id=p_entry.division_id and event_id=p_entry.event_id;
  v_result:=jsonb_build_object('eventId',p_entry.event_id::text,'registrationId',p_entry.id::text,
    'divisionId',p_entry.division_id::text,
    'division',coalesce(p_entry.division,'Division'),'eventName',coalesce(v_event.event_name,'Event'),
    'state','review','priceCents',null,'paidCents',null,'dueCents',null,'originalPaymentId',null,'requiresSplit',true);

  if v_event.id is null or v_division.id is null or v_division.name is distinct from p_entry.division
    or v_division.is_active is false or v_division.cancelled_at is not null
    or v_event.is_manual is distinct from true or v_event.allow_payments is distinct from true
    or coalesce(v_event.payment_method,'platform')<>'platform'
    or v_event.cancelled_at is not null or v_event.event_status in ('cancelled','canceled','withdrawn','completed','finished')
    or p_entry.status is distinct from 'registered' or p_entry.payment_status is distinct from 'pending'
    or (select count(*) from public.players player where lower(btrim(player.email))=lower(btrim(p_entry.email))
        and player.approved is true and player.account_type='player')<>1
    or coalesce(v_event.end_date,v_event.start_date)<(statement_timestamp() at time zone 'Africa/Johannesburg')::date
    or (not v_event.allow_payments_after_close and coalesce(v_division.entries_close_at,v_event.registration_closes_at)<=statement_timestamp()) then
    return v_result;
  end if;
  v_route:=private.host_division_move_balance_route(v_event,coalesce(p_entry.is_test,false));
  v_price:=private.current_entry_fee(v_event.id,v_division.id,v_division.name);
  if (v_route.code is null and private.host_division_move_balance_platform(v_event) is distinct from true)
    or v_price is null or v_price<=0 or v_price*100>9007199254740991
    or v_price<>round(v_price,2) then return v_result; end if;
  v_result:=v_result||jsonb_build_object('priceCents',(v_price*100)::bigint,'requiresSplit',v_route.code is not null);

  -- The installed partner badge trigger also sees name-only legacy rows.
  -- Refuse charge allocation if that trigger would tag any unrelated entry.
  select count(*),count(*) filter(where r.status='registered' and r.division_id=p_entry.division_id
    and coalesce(r.is_test,false)=coalesce(p_entry.is_test,false)
    and lower(btrim(r.email))=v_partner_email and lower(btrim(r.partner_email))=lower(btrim(p_entry.email)))
  into v_count,v_exact_partner from public.event_registrations r
  where r.id<>p_entry.id and r.event_id=p_entry.event_id and r.status is distinct from 'withdrawn'
    and (r.division_id=p_entry.division_id or (r.division_id is null and lower(btrim(r.division))=lower(btrim(p_entry.division))))
    and (lower(btrim(r.partner_email))=lower(btrim(p_entry.email)) or lower(btrim(r.email))=v_partner_email);
  if v_count<>(case when v_partner_email is null then 0 else 1 end) or v_count<>v_exact_partner then return v_result; end if;

  select * into v_credit from private.reviewed_host_division_move_credit(p_entry);
  if not found or v_credit.fee<=0 or v_credit.fee>=v_price
    or (v_price-v_credit.fee)*100<100 then return v_result; end if;
  select * into v_old_payment from public.payments where id=v_credit.payment_id;
  select * into v_split from private.payment_paystack_splits where payment_id=v_credit.payment_id;
  if (v_old_payment.metadata->'organisation_paystack_required'='true'::jsonb and v_split.reference is null)
    or (v_split.reference is not null and (
      v_split.reference is distinct from v_old_payment.reference or v_split.event_id is distinct from v_event.id
      or v_split.organisation_id is distinct from v_event.organisation_id or v_split.domain is distinct from v_route.domain
      or v_split.verified_at is null
    )) then return v_result; end if;

  -- Do not guess the available credit when another transfer, balance or refund
  -- also changed this entry or the shared original payment.
  if exists(select 1 from public.payment_refunds r
      where r.event_registration_id=p_entry.id or r.payment_id=v_old_payment.id or r.paystack_reference=v_old_payment.reference)
    or exists(select 1 from public.payments p where p.event_id=p_entry.event_id
      and p.id is distinct from p_ignore_attempt and p.id<>v_old_payment.id
      and p.status in ('pending','processing','success','refunded')
      and coalesce(p.is_test,false)=coalesce(p_entry.is_test,false)
      and (p.metadata->>'registration_id'=p_entry.id::text
        or (p.payment_type='event_entry_fee' and exists (
          select from private.host_division_move_checkout_contacts(p.event_id,p.metadata) contact
          where contact.event_key=p_entry.event_id::text and contact.email=lower(btrim(p_entry.email))
            and (contact.division_key=p_entry.division_id::text or contact.division_name=lower(btrim(p_entry.division)))
        )))) then
    return v_result;
  end if;

  return v_result||jsonb_build_object('state','due','originalPaymentId',v_old_payment.id,'transferKey',v_credit.transfer_key,
    'paidCents',(v_credit.fee*100)::bigint,'dueCents',((v_price-v_credit.fee)*100)::bigint);
end $$;

-- Keep the reviewed partner identity without retaining an extra raw contact.
create function private.host_division_move_balance_partner_hash(p_email text)
returns text language sql stable set search_path='' as $$
  select encode(extensions.hmac(convert_to(jsonb_build_array('4m-reviewed-balance-partner-v1',
      lower(btrim(p_email)))::text,'UTF8'),key.secret,'sha256'),'hex')
  from private.host_division_move_review_key key
  where key.singleton and nullif(btrim(p_email),'') is not null
$$;

create function private.host_division_move_balance_is_current(p_checkout private.host_division_move_balance_checkouts)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  v_entry public.event_registrations;
  v_event public.calendar;
  v_account private.organisation_paystack_accounts;
  v_split private.payment_paystack_splits;
  v_quote jsonb;
begin
  select * into v_entry from public.event_registrations where id=p_checkout.registration_id and event_id=p_checkout.event_id;
  select * into v_event from public.calendar where id=p_checkout.event_id;
  if v_entry.id is null or v_event.organisation_id is distinct from p_checkout.organisation_id
    or v_entry.division_id is distinct from p_checkout.division_id
    or v_entry.division is distinct from p_checkout.division_name
    or lower(btrim(v_entry.email)) is distinct from p_checkout.payer_email
    or private.host_division_move_balance_partner_hash(v_entry.partner_email) is distinct from p_checkout.partner_email_hash
    or p_checkout.payer_redacted
    or coalesce(v_entry.is_test,false) is distinct from p_checkout.is_test
    or not exists(select 1 from auth.users u where u.id=p_checkout.payer_actor_id
      and lower(btrim(u.email))=p_checkout.payer_email and u.deleted_at is null and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until<=statement_timestamp())) then
    return false;
  end if;
  v_account:=private.host_division_move_balance_route(v_event,p_checkout.is_test);
  select * into v_split from private.payment_paystack_splits s where s.payment_id=p_checkout.payment_id and s.reference=p_checkout.reference;
  if p_checkout.uses_organiser_split and (v_split.event_id is distinct from p_checkout.event_id or v_account.code is null
    or (v_split.organisation_id,v_split.code,v_split.provider_id,v_split.domain,v_split.amount_cents,v_split.retained_cents)
      is distinct from (p_checkout.organisation_id,v_account.code,v_account.provider_id,v_account.domain,p_checkout.amount_cents,0::bigint)) then
    return false;
  elsif not p_checkout.uses_organiser_split and (v_split.reference is not null
      or private.host_division_move_balance_platform(v_event) is distinct from true) then
    return false;
  end if;
  v_quote:=private.host_division_move_balance_quote(v_entry,p_checkout.payment_id);
  return v_quote->>'state'='due'
    and (v_quote->>'originalPaymentId')::uuid=p_checkout.original_payment_id
    and v_quote->>'transferKey'=p_checkout.transfer_key
    and (v_quote->>'priceCents')::bigint=p_checkout.price_cents
    and (v_quote->>'paidCents')::bigint=p_checkout.credit_cents
    and (v_quote->>'dueCents')::bigint=p_checkout.amount_cents;
end $$;

create function private.host_division_move_balance_receipt(p_checkout private.host_division_move_balance_checkouts)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_current boolean; v_split jsonb; v_paid bigint;
begin
  v_current:=p_checkout.state='pending' and private.host_division_move_balance_is_current(p_checkout) is true;
  select jsonb_build_object('code',s.code,'retainedCents',s.retained_cents,'providerId',s.provider_id) into v_split
    from private.payment_paystack_splits s where s.payment_id=p_checkout.payment_id and s.reference=p_checkout.reference;
  v_paid:=case when p_checkout.state='paid' then p_checkout.price_cents else p_checkout.credit_cents end;
  return jsonb_build_object('eventId',p_checkout.event_id::text,'registrationId',p_checkout.registration_id::text,
    'divisionId',p_checkout.division_id::text,'division',p_checkout.division_name,'eventName',p_checkout.event_name,
    'priceCents',p_checkout.price_cents,'paidCents',v_paid,
    'dueCents',case when p_checkout.state='paid' then 0 when v_current then p_checkout.amount_cents end,
    'amountCents',p_checkout.amount_cents,'state',case when p_checkout.state='pending' and not v_current then 'review' else p_checkout.state end,
    'reference',p_checkout.reference,'nonce',p_checkout.initialization_nonce,'platform',p_checkout.platform,'payerEmail',p_checkout.payer_email,
    'isTest',p_checkout.is_test,'requiresSplit',p_checkout.uses_organiser_split,'verified',p_checkout.gateway_transaction_id is not null,
    'canPayBalance',v_current and (p_checkout.initialization_nonce is null or p_checkout.authorization_url is not null),
    'initialize',v_current and p_checkout.initialization_nonce is null,
    'authorizationUrl',case when v_current then p_checkout.authorization_url end,'split',v_split);
end $$;

create function public.review_host_division_move_balance(
  p_registration uuid,p_actor uuid,p_email text,p_is_test boolean default false
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_email text; v_entry public.event_registrations; v_checkout private.host_division_move_balance_checkouts;
  v_quote jsonb;
begin
  perform private.require_host_division_move_balance_worker();
  v_email:=private.host_division_move_balance_actor(p_actor,p_email);
  select * into v_entry from public.event_registrations where id=p_registration and lower(btrim(email))=v_email;
  if not found or p_is_test is distinct from coalesce(v_entry.is_test,false) then
    raise exception 'This entry is unavailable for the current payer.' using errcode='42501';
  end if;
  v_quote:=private.host_division_move_balance_quote(v_entry);
  if v_quote is null then return null; end if;
  select * into v_checkout from private.host_division_move_balance_checkouts where registration_id=p_registration;
  if found then
    if v_checkout.payer_actor_id is distinct from p_actor or v_checkout.payer_email is distinct from v_email
      or (v_checkout.state='pending' and (v_entry.division_id is distinct from v_checkout.division_id
        or v_entry.division is distinct from v_checkout.division_name)) then
      return (v_quote-array['originalPaymentId','transferKey'])||jsonb_build_object('state','review','dueCents',null,
        'canPayBalance',false,'reference',null,'nonce',null,'amountCents',null,'authorizationUrl',null,'initialize',false,'verified',false,
        'isTest',p_is_test,'payerEmail',v_email,'platform',null,'split',null);
    end if;
    return private.host_division_move_balance_receipt(v_checkout);
  end if;
  if v_entry.payment_status='paid' then return null; end if;
  return (v_quote-array['originalPaymentId','transferKey'])||jsonb_build_object('amountCents',null,'reference',null,'nonce',null,'authorizationUrl',null,
    'initialize',false,'isTest',p_is_test,'payerEmail',v_email,'platform',null,'verified',false,
    'canPayBalance',v_quote->>'state'='due','split',null);
end $$;

create function public.get_my_host_division_move_balances(p_event bigint,p_is_test boolean default false)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or private.permission_actor_active() is distinct from true then
    raise exception 'An active payer session is required.' using errcode='42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('registrationId',r.id::text,'state',state.value,
      'canPayBalance',state.value in ('due','pending') and (b.registration_id is null
        or b.initialization_nonce is null or b.authorization_url is not null)) order by r.id),'[]'::jsonb)
    from public.event_registrations r
    left join private.host_division_move_balance_checkouts b on b.registration_id=r.id and b.payer_actor_id=auth.uid()
      and b.payer_email=lower(btrim(auth.email())) and b.division_id=r.division_id
    cross join lateral (select case when b.state='paid' and r.payment_status='paid' then 'paid'
      when b.state='pending' and private.host_division_move_balance_is_current(b) then 'pending'
      when exists(select 1 from private.host_division_move_balance_checkouts prior where prior.registration_id=r.id) then 'review'
      else coalesce(private.host_division_move_balance_quote(r)->>'state','review') end value) state
    where r.event_id=p_event and coalesce(r.is_test,false)=p_is_test
      and lower(btrim(r.email))=lower(btrim(auth.email()))
      and lower(coalesce(r.status,'')) not in ('withdrawn','cancelled','canceled')
      and (exists(select from private.host_division_move_balance_checkouts prior where prior.registration_id=r.id)
        or (r.payment_status is distinct from 'paid' and exists (
          select from private.reviewed_division_move_amounts credit where credit.registration_id=r.id
        )))
  );
end $$;

-- Keep the sole new receipt's covered entry immutable across provider retries.
create function private.reviewed_host_division_move_balance_cover(p_checkout private.host_division_move_balance_checkouts)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_array(jsonb_build_object('type','entry','email',p_checkout.payer_email,
    'event_id',p_checkout.event_id,'registration_id',p_checkout.registration_id,
    'division_id',p_checkout.division_id,'division',p_checkout.division_name))
$$;

create function public.prepare_host_division_move_balance(
  p_registration uuid,p_actor uuid,p_email text,p_is_test boolean,p_accepted_cents bigint,
  p_platform text default 'native',p_funding_confirmed boolean default false
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare
  v_email text; v_event public.calendar; v_entry public.event_registrations;
  v_checkout private.host_division_move_balance_checkouts;
  v_account private.organisation_paystack_accounts; v_quote jsonb;
  v_event_id bigint; v_due bigint; v_profile bigint;
begin
  perform private.require_host_division_move_balance_worker();
  v_email:=private.host_division_move_balance_actor(p_actor,p_email);
  if p_is_test is null or p_accepted_cents is null or p_accepted_cents<100
    or p_platform is null or p_platform not in ('native','web') then
    raise exception 'Review the exact entry balance and payment amount.' using errcode='22023';
  end if;
  select r.event_id into v_event_id from public.event_registrations r
    where r.id=p_registration and lower(btrim(r.email))=v_email;
  if not found then raise exception 'This entry is unavailable for the current payer.' using errcode='42501'; end if;
  v_event:=private.lock_host_division_move_balance_event(v_event_id);
  select * into v_entry from public.event_registrations where id=p_registration and event_id=v_event.id
    and lower(btrim(email))=v_email for update;
  if v_entry.id is null or p_is_test is distinct from coalesce(v_entry.is_test,false) then
    raise exception 'This entry is unavailable for the current payer.' using errcode='42501';
  end if;

  select * into v_checkout from private.host_division_move_balance_checkouts where registration_id=p_registration for update;
  if found then
    if v_checkout.payer_actor_id is distinct from p_actor or v_checkout.payer_email is distinct from v_email then
      raise exception 'This checkout belongs to another account.' using errcode='42501';
    end if;
    if v_checkout.amount_cents is distinct from p_accepted_cents
      or v_checkout.platform is distinct from p_platform or v_checkout.is_test is distinct from p_is_test
      or (v_checkout.state='pending' and private.host_division_move_balance_is_current(v_checkout) is distinct from true) then
      raise exception 'The saved balance changed. Ask the organiser to review this payment.' using errcode='40001';
    end if;
    if v_checkout.state='pending' and v_checkout.uses_organiser_split
      and not p_is_test and p_funding_confirmed is distinct from true then
      raise exception 'The organiser’s online settlement is unavailable.' using errcode='42501';
    end if;
    return private.host_division_move_balance_receipt(v_checkout);
  end if;

  v_quote:=private.host_division_move_balance_quote(v_entry);
  if v_quote->>'state'='due' then
    -- Freeze the exact original evidence before quoting money. Re-evaluate after
    -- waiting for any prior transaction that was finishing that payment.
    perform 1 from public.payments where id=(v_quote->>'originalPaymentId')::uuid for share;
    v_quote:=private.host_division_move_balance_quote(v_entry);
  end if;
  v_due:=(v_quote->>'dueCents')::bigint;
  if v_quote->>'state' is distinct from 'due' or v_due is distinct from p_accepted_cents then
    raise exception 'The balance could not be verified or has changed. Review it before paying.' using errcode='40001';
  end if;
  v_account:=private.host_division_move_balance_route(v_event,p_is_test);
  if (v_account.code is null and private.host_division_move_balance_platform(v_event) is distinct from true)
    or (v_account.code is not null and not p_is_test and p_funding_confirmed is distinct from true) then
    raise exception 'The organiser’s online settlement is unavailable.' using errcode='42501';
  end if;

  select case when count(*)=1 then min(p.id) end into v_profile from public.players p
    where lower(btrim(p.email))=v_email and p.approved is true and p.account_type='player';
  if v_profile is null then
    raise exception 'An approved player profile is required for this balance.' using errcode='42501';
  end if;
  insert into private.host_division_move_balance_checkouts(registration_id,payment_id,original_payment_id,event_id,organisation_id,
    division_id,division_name,event_name,transfer_key,payer_actor_id,payer_profile_id,payer_email,partner_email_hash,platform,is_test,uses_organiser_split,
    price_cents,credit_cents,amount_cents,reference)
  values(p_registration,gen_random_uuid(),(v_quote->>'originalPaymentId')::uuid,v_event.id,v_event.organisation_id,
    v_entry.division_id,v_entry.division,coalesce(v_event.event_name,'Event'),v_quote->>'transferKey',p_actor,v_profile,v_email,
    private.host_division_move_balance_partner_hash(v_entry.partner_email),p_platform,p_is_test,v_account.code is not null,
    (v_quote->>'priceCents')::bigint,(v_quote->>'paidCents')::bigint,v_due,
    'MBAL-'||replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),16))
  returning * into v_checkout;
  insert into public.payments(id,player_id,event_id,amount,currency,status,payment_type,payment_method,reference,is_test,metadata)
  values(v_checkout.payment_id,v_profile,v_event.id,v_due::numeric/100,'ZAR','processing','event_entry_fee','paystack',
    v_checkout.reference,p_is_test,jsonb_build_object('source','native_entry_balance','host_move_balance',true,
      'host_move_balance_destination',case when v_checkout.uses_organiser_split then 'organiser' else 'platform' end,
      'user_id',p_actor,'registrant_email',v_email,'registration_id',p_registration,'event_id',v_event.id,
      'event_name',v_checkout.event_name,'division_id',v_entry.division_id,'division',v_entry.division,
      'covers',private.reviewed_host_division_move_balance_cover(v_checkout),
      'division_entry_fees',jsonb_build_object(v_entry.division,v_due::numeric/100)));
  -- Like an existing protected division top-up, the entire difference is the
  -- organiser's entry charge and carries no additional platform fee or licence.
  if v_checkout.uses_organiser_split then
    insert into private.payment_paystack_splits(reference,payment_id,organisation_id,event_id,code,domain,provider_id,amount_cents,retained_cents)
    values(v_checkout.reference,v_checkout.payment_id,v_event.organisation_id,v_event.id,v_account.code,v_account.domain,
      v_account.provider_id,v_due,0);
  end if;
  return private.host_division_move_balance_receipt(v_checkout);
end $$;

create function public.get_host_division_move_balance_checkout(p_reference text,p_actor uuid,p_email text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_checkout private.host_division_move_balance_checkouts; v_email text;
begin
  perform private.require_host_division_move_balance_worker();
  v_email:=private.host_division_move_balance_actor(p_actor,p_email);
  select * into v_checkout from private.host_division_move_balance_checkouts where reference=p_reference;
  if not found then return null; end if;
  if v_checkout.payer_actor_id is distinct from p_actor or v_checkout.payer_email is distinct from v_email then
    raise exception 'This checkout belongs to another account.' using errcode='42501';
  end if;
  return private.host_division_move_balance_receipt(v_checkout);
end $$;

create function public.get_host_division_move_balance_checkout_by_reference(p_reference text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_checkout private.host_division_move_balance_checkouts;
begin
  perform private.require_host_division_move_balance_worker();
  select * into v_checkout from private.host_division_move_balance_checkouts where reference=p_reference;
  if not found then return null; end if;
  return private.host_division_move_balance_receipt(v_checkout);
end $$;

create function public.begin_host_division_move_balance(
  p_reference text,p_actor uuid,p_email text,p_funding_confirmed boolean default false
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare v_checkout private.host_division_move_balance_checkouts; v_email text;
begin
  perform private.require_host_division_move_balance_worker();
  v_email:=private.host_division_move_balance_actor(p_actor,p_email);
  select * into v_checkout from private.host_division_move_balance_checkouts where reference=p_reference;
  if not found then return null; end if;
  if v_checkout.payer_actor_id is distinct from p_actor or v_checkout.payer_email is distinct from v_email
    or (v_checkout.uses_organiser_split and not v_checkout.is_test and p_funding_confirmed is distinct from true) then
    raise exception 'This checkout is unavailable for the current payer and route.' using errcode='42501';
  end if;
  perform private.lock_host_division_move_balance_event(v_checkout.event_id);
  select * into strict v_checkout from private.host_division_move_balance_checkouts where reference=p_reference for update;
  if v_checkout.state<>'pending' or v_checkout.initialization_nonce is not null
    or private.host_division_move_balance_is_current(v_checkout) is distinct from true then return null; end if;
  update private.host_division_move_balance_checkouts set initialization_nonce=gen_random_uuid()
    where registration_id=v_checkout.registration_id returning * into v_checkout;
  return jsonb_build_object('nonce',v_checkout.initialization_nonce);
end $$;

create function public.save_host_division_move_balance_url(p_reference text,p_nonce uuid,p_url text)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare v_checkout private.host_division_move_balance_checkouts;
begin
  perform private.require_host_division_move_balance_worker();
  if p_url is null or char_length(p_url)>500 or p_url !~ '^https://checkout\.paystack\.com/[A-Za-z0-9._~%-]+$' then
    raise exception 'Checkout link verification failed.' using errcode='22023';
  end if;
  select * into v_checkout from private.host_division_move_balance_checkouts where reference=p_reference;
  if not found then raise exception 'Checkout unavailable.' using errcode='22023'; end if;
  perform private.lock_host_division_move_balance_event(v_checkout.event_id);
  select * into strict v_checkout from private.host_division_move_balance_checkouts where reference=p_reference for update;
  if p_nonce is null or p_nonce is distinct from v_checkout.initialization_nonce then
    raise exception 'The checkout attempt changed.' using errcode='40001';
  end if;
  if v_checkout.state='pending' and private.host_division_move_balance_is_current(v_checkout) is true then
    if v_checkout.authorization_url is not null and v_checkout.authorization_url is distinct from p_url then
      raise exception 'The saved checkout link changed.' using errcode='40001';
    elsif v_checkout.authorization_url is null then
      update private.host_division_move_balance_checkouts set authorization_url=p_url
        where registration_id=v_checkout.registration_id returning * into v_checkout;
    end if;
  end if;
  return private.host_division_move_balance_receipt(v_checkout);
end $$;

create function public.confirm_host_division_move_balance(p_reference text,p_gateway jsonb)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare
  v_checkout private.host_division_move_balance_checkouts;
  v_payment public.payments;
  v_event public.calendar;
  v_entry public.event_registrations;
  v_split private.payment_paystack_splits;
  v_gateway_id text:=p_gateway->>'id';
  v_domain text;
  v_current boolean;
  v_partner_id uuid;
  v_routing_review boolean := false;
begin
  perform private.require_host_division_move_balance_worker();
  select * into v_checkout from private.host_division_move_balance_checkouts where reference=p_reference;
  if not found then raise exception 'Checkout unavailable.' using errcode='22023'; end if;
  v_event:=private.lock_host_division_move_balance_event(v_checkout.event_id);
  select * into strict v_checkout from private.host_division_move_balance_checkouts where reference=p_reference for update;
  select * into strict v_payment from public.payments where id=v_checkout.payment_id for update;
  select * into v_split from private.payment_paystack_splits s where s.payment_id=v_checkout.payment_id and s.reference=p_reference;
  v_domain:=case when v_checkout.is_test then 'test' else 'live' end;
  if v_checkout.initialization_nonce is null or v_payment.reference is distinct from v_checkout.reference
    or v_payment.event_id is distinct from v_checkout.event_id or v_payment.player_id is distinct from v_checkout.payer_profile_id
    or v_payment.amount is distinct from v_checkout.amount_cents::numeric/100
    or v_payment.currency is distinct from 'ZAR' or v_payment.is_test is distinct from v_checkout.is_test
    or v_payment.payment_type is distinct from 'event_entry_fee' or v_payment.payment_method is distinct from 'paystack'
    or (v_checkout.uses_organiser_split and (v_split.event_id is distinct from v_checkout.event_id
      or v_split.organisation_id is distinct from v_checkout.organisation_id or v_split.domain is distinct from v_domain
      or v_split.amount_cents is distinct from v_checkout.amount_cents or v_split.retained_cents is distinct from 0))
    or (not v_checkout.uses_organiser_split and (v_split.reference is not null
      or nullif(btrim(p_gateway->>'subaccount_code'),'') is not null
      or coalesce(jsonb_strip_nulls(p_gateway->'subaccount'),'null') not in ('null'::jsonb,'{}'::jsonb,'0'::jsonb)
      or coalesce(jsonb_strip_nulls(p_gateway->'split'),'null') not in ('null'::jsonb,'{}'::jsonb)
      or coalesce(p_gateway#>'{fees_split,subaccount}','null') not in ('null'::jsonb,'0'::jsonb,'"0"'::jsonb)
      or coalesce(p_gateway#>'{fees_split,subaccounts}','null') not in ('null'::jsonb,'[]'::jsonb,'{}'::jsonb)))
    or p_gateway->>'reference' is distinct from v_checkout.reference or p_gateway->>'status' is distinct from 'success'
    or p_gateway->>'currency' is distinct from 'ZAR' or p_gateway->>'domain' is distinct from v_domain
    or p_gateway->'amount' is distinct from to_jsonb(v_checkout.amount_cents) or v_gateway_id is null or v_gateway_id !~ '^[1-9][0-9]{0,19}$'
    or (not v_checkout.payer_redacted and lower(btrim(p_gateway#>>'{customer,email}')) is distinct from v_checkout.payer_email)
    or p_gateway#>>'{metadata,source}' is distinct from 'native_entry_balance'
    or p_gateway#>'{metadata,host_move_balance}' is distinct from 'true'::jsonb
    or p_gateway#>>'{metadata,user_id}' is distinct from v_checkout.payer_actor_id::text
    or p_gateway#>>'{metadata,event_id}' is distinct from v_checkout.event_id::text
    or p_gateway#>>'{metadata,registration_id}' is distinct from v_checkout.registration_id::text
    or p_gateway#>>'{metadata,nonce}' is distinct from v_checkout.initialization_nonce::text then
    raise exception 'The verified transaction does not match this entry balance.' using errcode='22023';
  end if;
  if v_checkout.gateway_transaction_id is not null then
    if v_checkout.gateway_transaction_id is distinct from v_gateway_id then
      raise exception 'The original balance transaction changed.' using errcode='40001';
    end if;
    return private.host_division_move_balance_receipt(v_checkout);
  end if;
  perform 1 from public.event_registrations r where r.event_id=v_checkout.event_id and (r.id=v_checkout.registration_id
    or (v_checkout.partner_email_hash is not null
      and private.host_division_move_balance_partner_hash(r.email)=v_checkout.partner_email_hash)
    or lower(btrim(r.partner_email))=v_checkout.payer_email)
    order by r.id for update;
  perform 1 from public.payments where id=v_checkout.original_payment_id for share;
  select * into v_entry from public.event_registrations where id=v_checkout.registration_id and event_id=v_checkout.event_id;
  v_current:=private.host_division_move_balance_is_current(v_checkout) is true;
  if v_checkout.uses_organiser_split then
    v_routing_review:=public.verify_paystack_organisation_split(p_reference,p_gateway) is distinct from 'verified';
  end if;
  v_current:=v_current and not v_routing_review;
  update private.host_division_move_balance_checkouts set state=case when v_current then 'paid' else 'review' end,
    gateway_transaction_id=v_gateway_id,routing_review=v_routing_review
    where registration_id=v_checkout.registration_id returning * into v_checkout;
  -- An authenticated capture with a mismatched split is held for Finance,
  -- never projected as settled money or entry credit by the routing guard.
  update public.payments set status=case when v_routing_review then 'processing' else 'success' end,
    metadata=metadata||case when v_current
      then '{"verified_balance":true}'::jsonb
      else jsonb_build_object('host_move_balance_review_required',true,
        'registration_review_required',true,'unallocated_credit_amount',v_checkout.amount_cents::numeric/100)
      end
    where id=v_checkout.payment_id;
  if v_current then
    update public.event_registrations set payment_status='paid',payment_method='paystack' where id=v_entry.id;
    if v_checkout.partner_email_hash is not null then
      select case when count(*)=1 then (array_agg(r.id order by r.id))[1] end into v_partner_id
        from public.event_registrations r where r.event_id=v_entry.event_id and r.division_id=v_entry.division_id
          and r.id<>v_entry.id and r.status='registered' and coalesce(r.is_test,false)=v_checkout.is_test
          and lower(btrim(r.email))=lower(btrim(v_entry.partner_email))
          and lower(btrim(r.partner_email))=v_checkout.payer_email;
      update public.event_registrations set partner_payment_status='paid' where id=v_partner_id;
    end if;
  elsif not v_checkout.is_test then
    if v_event.cancelled_at is not null or v_event.event_status='cancelled' then
      update public.calendar set cancellation_refund_status='needs_attention' where id=v_event.id;
    elsif exists(select 1 from public.tournament_divisions d where d.event_id=v_event.id
      and d.id=v_checkout.division_id and d.cancelled_at is not null) then
      update public.tournament_divisions set cancellation_refund_status='needs_attention'
        where event_id=v_event.id and id=v_checkout.division_id;
    end if;
  end if;
  return private.host_division_move_balance_receipt(v_checkout);
end $$;

-- An installed balance client cannot create a global checkout for a marked
-- registration or write credit without the exact server-side reservation.
create function private.guard_host_division_move_balance_payment() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_checkout private.host_division_move_balance_checkouts;
  v_captured boolean;
  v_verified jsonb;
  v_held jsonb;
begin
  if tg_op='UPDATE' and old.metadata->'host_move_balance'='true'::jsonb
    and new.metadata->'host_move_balance' is distinct from 'true'::jsonb then
    raise exception 'The protected balance payment is immutable.' using errcode='42501';
  end if;
  if new.metadata->'host_move_balance' is distinct from 'true'::jsonb then
    if exists (
      select from private.host_division_move_balance_checkouts c
      where c.payment_id=new.id or c.reference=new.reference
    ) then
      raise exception 'The protected balance payment is immutable.' using errcode='42501';
    end if;
    -- Legacy MBAL references can still settle. A new full-fee balance attempt
    -- for a reviewed entry must start through the protected reservation.
    if tg_op='INSERT' and new.metadata->>'source'='native_entry_balance' and exists (
      select from private.reviewed_division_move_amounts a
      join private.verified_payment_entry_transfers t using(payment_id,registration_id)
      where t.registration_id::text=new.metadata->>'registration_id' and t.event_id=new.event_id
    ) then
      raise exception 'Use the verified division balance checkout for this entry.' using errcode='42501';
    end if;
    return new;
  end if;
  select * into v_checkout from private.host_division_move_balance_checkouts where payment_id=new.id;
  if not found then
    raise exception 'The protected balance payment is immutable.' using errcode='42501';
  end if;

  -- Older clients expire aged processing payments in event-wide updates.
  -- Keep this exact claim resumable while other rows expire normally.
  if tg_op='UPDATE' and old.status='processing' and new.status='abandoned'
    and (to_jsonb(new)-'status') is not distinct from (to_jsonb(old)-'status') then
    return old;
  end if;

  -- Account deletion can redact contact but cannot change the recorded
  -- amount, reference, state or settlement classification.
  if tg_op='UPDATE' and to_regprocedure('private.account_deletion_context()') is not null then
    if private.account_deletion_context()
      and (to_jsonb(new)-array['metadata','player_id']) is not distinct from (to_jsonb(old)-array['metadata','player_id'])
      and (new.player_id is null or new.player_id is not distinct from old.player_id)
      and (new.metadata->>'registrant_email'='[deleted]' or (new.player_id is null and old.player_id is not null)) then
      update private.host_division_move_balance_checkouts set
        payer_email='[deleted]',payer_profile_id=new.player_id,payer_redacted=true
        where payment_id=new.id returning * into v_checkout;
      new.metadata:=new.metadata||jsonb_build_object(
        'source',old.metadata->'source','host_move_balance',old.metadata->'host_move_balance',
        'host_move_balance_destination',old.metadata->'host_move_balance_destination',
        'registration_id',old.metadata->'registration_id','event_id',old.metadata->'event_id',
        'division_id',old.metadata->'division_id','division',old.metadata->'division','user_id',old.metadata->'user_id',
        'division_entry_fees',old.metadata->'division_entry_fees','registrant_email','[deleted]',
        'covers',private.reviewed_host_division_move_balance_cover(v_checkout));
    end if;
  end if;

  if new.metadata->>'source' is distinct from 'native_entry_balance'
    or new.metadata->>'host_move_balance_destination' is distinct from
      (case when v_checkout.uses_organiser_split then 'organiser' else 'platform' end)
    or new.metadata->>'registration_id' is distinct from v_checkout.registration_id::text
    or new.metadata->>'event_id' is distinct from v_checkout.event_id::text
    or new.metadata->>'division_id' is distinct from v_checkout.division_id::text
    or new.metadata->>'division' is distinct from v_checkout.division_name
    or new.metadata->'covers' is distinct from private.reviewed_host_division_move_balance_cover(v_checkout)
    or new.metadata->'division_entry_fees' is distinct from jsonb_build_object(v_checkout.division_name,v_checkout.amount_cents::numeric/100)
    or new.metadata->>'user_id' is distinct from v_checkout.payer_actor_id::text
    or lower(btrim(new.metadata->>'registrant_email')) is distinct from v_checkout.payer_email
    or new.event_id is distinct from v_checkout.event_id or new.reference is distinct from v_checkout.reference
    or new.player_id is distinct from v_checkout.payer_profile_id
    or new.is_test is distinct from v_checkout.is_test or new.currency is distinct from 'ZAR'
    or new.payment_type is distinct from 'event_entry_fee' or new.payment_method is distinct from 'paystack'
    or new.amount is distinct from v_checkout.amount_cents::numeric/100 then
    raise exception 'The protected balance payment is immutable.' using errcode='42501';
  end if;
  v_captured:=v_checkout.gateway_transaction_id is not null;
  v_verified:=case when v_captured and v_checkout.state='paid' then 'true'::jsonb end;
  v_held:=case when v_captured and v_checkout.state='review' then 'true'::jsonb end;
  -- Only the checkout claim classifies a captured payment as entry credit or
  -- held cash. Finance may record a refund without rewriting that classification.
  if (not v_captured and new.status is distinct from 'processing')
    or (v_captured and v_checkout.routing_review and new.status is distinct from 'processing')
    or (v_captured and not v_checkout.routing_review and coalesce(new.status,'') not in ('success','refunded'))
    or (tg_op='INSERT' and v_captured)
    or (tg_op='UPDATE' and old.status='refunded' and new.status is distinct from 'refunded')
    or (tg_op='UPDATE' and new.status='refunded' and coalesce(old.status,'') not in ('success','refunded'))
    or new.metadata->'verified_balance' is distinct from v_verified
    or new.metadata->'host_move_balance_review_required' is distinct from v_held
    or new.metadata->'registration_review_required' is distinct from v_held
    or new.metadata->'unallocated_credit_amount' is distinct from
      (case when v_held is not null then to_jsonb(v_checkout.amount_cents::numeric/100) end) then
    raise exception 'The protected balance settlement state is immutable.' using errcode='42501';
  end if;
  return new;
end $$;
create trigger guard_host_division_move_balance_payment before insert or update on public.payments
for each row execute function private.guard_host_division_move_balance_payment();

-- A primary-account capture started before the event adopted a Paystack
-- subaccount remains verifiable cash. The pinned claim allows only its held
-- receipt through the existing routing gate, even if the new route was
-- backdated. An ordinary payment without that exact claim remains blocked.
create function private.is_held_primary_host_division_balance(p_payment public.payments)
returns boolean language sql stable set search_path='' as $$
  select p_payment.status in ('success','refunded') and p_payment.metadata->>'host_move_balance_review_required'='true'
    and p_payment.metadata->>'verified_balance' is distinct from 'true' and exists(
      select 1 from private.host_division_move_balance_checkouts c where c.payment_id=p_payment.id
        and not c.uses_organiser_split and c.state='review' and c.gateway_transaction_id is not null
        and c.event_id=p_payment.event_id and c.reference=p_payment.reference
        and c.amount_cents=p_payment.amount*100 and c.is_test=p_payment.is_test
    )
$$;
do $$
declare v_definition text:=pg_get_functiondef('private.guard_paystack_organisation_split()'::regprocedure);
  v_existing text:='IF r.event_id IS NULL OR (tg_op=''UPDATE'' AND old.created_at<r.starts_at';
  v_replacement text:='IF (tg_op=''UPDATE'' AND private.is_held_primary_host_division_balance(new)) OR r.event_id IS NULL OR (tg_op=''UPDATE'' AND old.created_at<r.starts_at';
begin
  if strpos(v_definition,v_existing)=0 then
    raise exception 'Review the installed Paystack routing guard before enabling moved-entry platform balances.';
  end if;
  execute replace(v_definition,v_existing,v_replacement);
end $$;

revoke all on function private.require_host_division_move_balance_worker(),private.host_division_move_balance_actor(uuid,text),
  private.lock_host_division_move_balance_event(bigint),private.host_division_move_balance_route(public.calendar,boolean),
  private.host_division_move_balance_platform(public.calendar),
  private.reviewed_host_division_move_credit(public.event_registrations),
  private.reviewed_host_division_move_balance_cover(private.host_division_move_balance_checkouts),
  private.host_division_move_balance_quote(public.event_registrations,uuid),
  private.host_division_move_balance_partner_hash(text),
  private.host_division_move_balance_is_current(private.host_division_move_balance_checkouts),
  private.host_division_move_balance_receipt(private.host_division_move_balance_checkouts),
  private.guard_host_division_move_balance_payment(),private.is_held_primary_host_division_balance(public.payments)
  from public,anon,authenticated,service_role;
revoke all on function public.review_host_division_move_balance(uuid,uuid,text,boolean),
  public.get_my_host_division_move_balances(bigint,boolean),
  public.prepare_host_division_move_balance(uuid,uuid,text,boolean,bigint,text,boolean),
  public.get_host_division_move_balance_checkout(text,uuid,text),public.get_host_division_move_balance_checkout_by_reference(text),
  public.begin_host_division_move_balance(text,uuid,text,boolean),public.save_host_division_move_balance_url(text,uuid,text),
  public.confirm_host_division_move_balance(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.get_my_host_division_move_balances(bigint,boolean) to authenticated;
grant execute on function public.review_host_division_move_balance(uuid,uuid,text,boolean),
  public.prepare_host_division_move_balance(uuid,uuid,text,boolean,bigint,text,boolean),
  public.get_host_division_move_balance_checkout(text,uuid,text),public.get_host_division_move_balance_checkout_by_reference(text),
  public.begin_host_division_move_balance(text,uuid,text,boolean),public.save_host_division_move_balance_url(text,uuid,text),
  public.confirm_host_division_move_balance(text,jsonb) to service_role;
notify pgrst,'reload schema';

commit;
