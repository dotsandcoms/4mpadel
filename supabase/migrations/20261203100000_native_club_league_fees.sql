-- Optional fees bind to a reviewed Club League request and a single payer.
-- Existing approvals and legacy event registrations are never billed implicitly.

-- The existing non-tournament branch must compile for the dedicated ledger
-- type. Its subquery alias shadows a PL/pgSQL split variable. Rename only that
-- alias and retain the installed guard and its grants.
do $$
declare definition text:=pg_get_functiondef('private.guard_paystack_organisation_split()'::regprocedure);
  repaired text;
begin
  repaired:=replace(definition,$old$SELECT 1 FROM private.payment_paystack_splits s
            JOIN public.payments parent ON parent.id=s.payment_id
            WHERE s.reference=new.metadata->>'parent_reference' AND parent.event_id=new.event_id
                AND s.verified_at IS NOT NULL$old$,$new$SELECT 1 FROM private.payment_paystack_splits bound_split
            JOIN public.payments parent ON parent.id=bound_split.payment_id
            WHERE bound_split.reference=new.metadata->>'parent_reference' AND parent.event_id=new.event_id
                AND bound_split.verified_at IS NOT NULL$new$);
  if repaired=definition then
    raise exception 'Review the installed Paystack ledger guard before enabling Club League fees.';
  end if;
  execute repaired;
end $$;

create table private.native_club_league_fees (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null check (event_id>0),
  request_id uuid not null,
  round_number integer not null check (round_number>0),
  participant_ids bigint[] not null check (cardinality(participant_ids) between 1 and 2),
  payer_id bigint not null check (payer_id>0 and payer_id=any(participant_ids)),
  amount_cents integer not null check (amount_cents>0),
  status text not null default 'due' check (status in ('due','pending','paid','void','review')),
  issued_at timestamptz not null default clock_timestamp(),
  payment_id uuid unique references public.payments(id) on delete restrict,
  reference text unique check (reference ~ '^CLUB-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'),
  is_test boolean,
  payer_actor_id uuid,
  checkout_started_at timestamptz,
  authorization_url text,
  check (
    (status in ('due','void') and payment_id is null and reference is null and is_test is null and payer_actor_id is null
      and checkout_started_at is null and authorization_url is null)
    or (status in ('pending','paid','review','void') and payment_id is not null and reference is not null and is_test is not null and payer_actor_id is not null)
  ),
  check (status<>'void' or checkout_started_at is null),
  check ((status not in ('paid','review') and authorization_url is null) or checkout_started_at is not null)
);
create unique index native_club_league_fee_active_request on private.native_club_league_fees(request_id) where status<>'void';
create index native_club_league_fee_event on private.native_club_league_fees(event_id,round_number,issued_at desc);
alter table private.native_club_league_fees enable row level security;
revoke all on private.native_club_league_fees from public,anon,authenticated,service_role;

create function private.native_club_fee_calendar_open(p_event public.calendar) returns boolean
language sql stable set search_path='' as $$
  select private.native_club_league_calendar_public(p_event)
    and p_event.allow_payments is true and coalesce(p_event.payment_method,'platform')='platform'
$$;

create function private.native_club_fee_route_active(p_event public.calendar) returns boolean
language sql stable set search_path='' as $$
  select p_event.paystack_subaccount_checkout is true and exists(
    select 1 from private.event_paystack_routes r
    join private.organisation_paystack_accounts a on a.organisation_id=r.organisation_id
    where r.event_id=p_event.id and r.organisation_id=p_event.organisation_id and not r.paused
  )
$$;

create function private.native_club_fee_pinned_route_active(p_fee private.native_club_league_fees,p_event public.calendar)
returns boolean language sql stable set search_path='' as $$
  select p_event.paystack_subaccount_checkout is true and exists(
    select 1 from private.payment_paystack_splits s
    join private.event_paystack_routes r on r.event_id=s.event_id and r.organisation_id=s.organisation_id and not r.paused
    join private.organisation_paystack_accounts a on a.organisation_id=s.organisation_id
    where s.reference=p_fee.reference and s.event_id=p_event.id and s.organisation_id=p_event.organisation_id
      and (s.code,s.provider_id,s.domain)=(a.code,a.provider_id,a.domain)
  )
$$;

create function private.native_club_fee_has_legacy_booking(p_event bigint,p_participants bigint[]) returns boolean
language sql stable set search_path='' as $$
  select exists(
    select 1 from public.event_registrations r
    where r.event_id=p_event and lower(coalesce(r.status,'')) not in ('withdrawn','cancelled','canceled')
      and (to_jsonb(r)->>'player_id'=any(select member::text from unnest(p_participants) member)
        or exists(select 1 from public.players p where p.id=any(p_participants)
          and nullif(lower(btrim(p.email)),'') in (lower(btrim(r.email)),lower(btrim(r.partner_email)))))
  )
$$;

create function private.native_club_fee_request_valid(p_fee private.native_club_league_fees)
returns boolean language sql stable set search_path='' as $$
  select exists(
    select 1
    from private.native_club_signup_requests r join public.calendar c on c.id=r.event_id
    where r.id=p_fee.request_id and r.event_id=p_fee.event_id and r.round_number=p_fee.round_number
      and r.status='approved' and r.merged_into is null
      and array_remove(array[r.player_id,r.partner_id],null)=p_fee.participant_ids
      and private.native_club_fee_calendar_open(c)
      and not private.native_club_fee_has_legacy_booking(c.id,p_fee.participant_ids)
  )
$$;

create function private.native_club_fee_receipt(p_fee private.native_club_league_fees) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('eventId',p_fee.event_id::text,'id',p_fee.id,'requestId',p_fee.request_id,
    'round',p_fee.round_number,'payerId',p_fee.payer_id::text,'amountCents',p_fee.amount_cents,'status',p_fee.status)
$$;

create function private.native_club_fee_admin_receipt(p_fee private.native_club_league_fees) returns jsonb
language sql stable set search_path='' as $$
  select private.native_club_fee_receipt(p_fee)||jsonb_strip_nulls(jsonb_build_object(
    'payerName',coalesce((select nullif(btrim(p.name),'') from public.players p where p.id=p_fee.payer_id),'Former player'),
    'entryName',(select string_agg(coalesce(nullif(btrim(p.name),''),'Former player'),' / ' order by m.position)
      from unnest(p_fee.participant_ids) with ordinality m(player_id,position)
      left join public.players p on p.id=m.player_id),
    'canVoid',p_fee.status='due' or (p_fee.status='pending' and p_fee.checkout_started_at is null),
    'paymentReference',case when p_fee.status<>'void' then p_fee.reference end))
$$;

create function private.native_club_fee_admin_access(p_event bigint) returns void
language plpgsql stable set search_path='' as $$
begin
  if private.finance_event(p_event) is distinct from true
    or not exists(select 1 from private.native_club_leagues s where s.event_id=p_event) then
    raise exception 'Event finance access is required for Club League fees.' using errcode='42501';
  end if;
end $$;

create function public.get_native_club_league_fees(p_event bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.native_club_fee_admin_access(p_event);
  return jsonb_build_object('eventId',p_event::text,'fees',coalesce((
    select jsonb_agg(private.native_club_fee_admin_receipt(f) order by f.round_number desc,f.issued_at desc,f.id)
    from private.native_club_league_fees f where f.event_id=p_event),'[]'::jsonb));
end $$;

create function public.issue_native_club_league_fee(
  p_event bigint,p_request uuid,p_expected_revision integer,p_payer bigint,p_amount_cents integer
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  event public.calendar; current_round jsonb; request private.native_club_signup_requests;
  participants bigint[]; fee private.native_club_league_fees;
begin
  if p_request is null or p_expected_revision is null or p_expected_revision<1
    or p_payer is null or p_amount_cents is null or p_amount_cents<=0 then
    raise exception 'Review the exact entry, payer and fee.' using errcode='22023';
  end if;
  perform private.native_club_fee_admin_access(p_event);
  event:=private.native_club_league_event(p_event,true);
  if private.native_club_fee_calendar_open(event) is distinct from true then
    raise exception 'Enable 4M online payments for the public Club League first.' using errcode='42501';
  end if;
  if not private.native_club_fee_route_active(event) then
    raise exception 'Enable the organiser’s Paystack settlement for this Club League first.' using errcode='42501';
  end if;
  select s.rounds->-1 into current_round from private.native_club_leagues s where s.event_id=p_event for update;
  select r.* into request from private.native_club_signup_requests r
    where r.id=p_request and r.event_id=p_event and r.round_number=(current_round->>'number')::integer for update;
  if request.id is null or request.status<>'approved' or request.merged_into is not null
     or request.revision<>p_expected_revision then
    raise exception 'The approved Club League entry changed. Refresh and review it.' using errcode='40001';
  end if;
  select f.* into fee from private.native_club_league_fees f where f.request_id=request.id and f.status<>'void' for update;
  if found then
    if fee.payer_id=p_payer and fee.amount_cents=p_amount_cents then return private.native_club_fee_admin_receipt(fee); end if;
    raise exception 'This entry already has a fee. Review that fee before changing anything.' using errcode='40001';
  end if;
  if current_round->>'state' is distinct from 'draft' then
    raise exception 'Issue the fee before publishing this Club League round.' using errcode='22023';
  end if;
  participants:=array_remove(array[request.player_id,request.partner_id],null);
  if not p_payer=any(participants) then
    raise exception 'Choose a payer from the exact approved entry.' using errcode='22023';
  end if;
  perform 1 from public.players p where p.id=any(participants) order by p.id for share;
  if not exists(select 1 from public.players p where p.id=p_payer and private.native_club_signup_player_eligible(p)) then
    raise exception 'Choose an eligible player to pay this fee.' using errcode='42501';
  end if;
  if private.native_club_fee_has_legacy_booking(p_event,participants) then
    raise exception 'An entrant already has a booking for this event. Review that booking before charging a fee.' using errcode='23505';
  end if;
  -- If a player has already been charged for this event, require reconciliation
  -- before taking money again from a replacement or repeated round request.
  if exists(select 1 from private.native_club_league_fees f
    where f.event_id=p_event and f.status<>'void' and f.participant_ids && participants) then
    raise exception 'An entrant already has a fee for this Club League.' using errcode='23505';
  end if;
  insert into private.native_club_league_fees(event_id,request_id,round_number,participant_ids,payer_id,amount_cents)
  values(p_event,request.id,request.round_number,participants,p_payer,p_amount_cents) returning * into fee;
  return private.native_club_fee_admin_receipt(fee);
end $$;

create function public.void_native_club_league_fee(p_event bigint,p_fee uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare fee private.native_club_league_fees;
begin
  perform private.native_club_fee_admin_access(p_event);
  perform 1 from public.calendar c where c.id=p_event for no key update;
  select f.* into fee from private.native_club_league_fees f where f.id=p_fee and f.event_id=p_event for update;
  if fee.id is null or fee.status not in ('due','pending','void') or fee.checkout_started_at is not null then
    raise exception 'Only a fee with no checkout attempt can be voided.' using errcode='40001';
  end if;
  if fee.status in ('due','pending') then
    update private.native_club_league_fees set status='void' where id=fee.id returning * into fee;
    if fee.payment_id is not null then
      update public.payments set status='cancelled' where id=fee.payment_id and status='pending';
      if not found then raise exception 'The saved checkout changed. Review it before voiding.' using errcode='40001'; end if;
    end if;
  end if;
  return private.native_club_fee_admin_receipt(fee);
end $$;

create function public.get_my_native_club_league_fee(p_event bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor_player bigint:=private.native_team_league_registration_player(false);
  fee private.native_club_league_fees; event public.calendar;
begin
  if actor_player is null then return null; end if;
  select f.* into fee from private.native_club_league_fees f join public.calendar c on c.id=f.event_id
  where f.event_id=p_event and actor_player=any(f.participant_ids) and private.native_club_league_calendar_public(c)
  order by (f.status<>'void') desc,f.round_number desc,f.issued_at desc,f.id limit 1;
  if fee.id is null then return null; end if;
  select c.* into event from public.calendar c where c.id=fee.event_id;
  return private.native_club_fee_receipt(fee)||jsonb_strip_nulls(jsonb_build_object(
    'canPay',fee.payer_id=actor_player and private.native_club_fee_request_valid(fee)
      and ((fee.status='due' and private.native_club_fee_route_active(event))
      or (fee.status='pending' and (fee.authorization_url is not null or fee.checkout_started_at is null)
        and fee.payer_actor_id=auth.uid() and private.native_club_fee_pinned_route_active(fee,event))),
    'reference',case when fee.status<>'void' and fee.payer_id=actor_player and fee.payer_actor_id=auth.uid() then fee.reference end));
end $$;

-- Generic player and organiser ledger writes may not create or alter this
-- entry-linked payment namespace. Account redaction uses the trusted worker path.
create function private.guard_native_club_fee_payment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.payment_type='club_league_entry_fee' and old.status='pending' and new.status='cancelled'
    and (to_jsonb(new)-'status')=(to_jsonb(old)-'status') and exists(
      select 1 from private.native_club_league_fees f
      where f.payment_id=old.id and f.reference=old.reference and f.status='void' and f.checkout_started_at is null
    ) then return new; end if;
  if tg_op<>'DELETE' and (
      new.payment_type='club_league_entry_fee' or new.reference like 'CLUB-%'
      or new.metadata->>'source'='native_club_league_fee' or new.metadata ? 'native_club_fee_id'
    ) and not private.worker_write() then
    raise exception 'Club League payments are managed by verified checkout.' using errcode='42501';
  end if;
  if tg_op<>'INSERT' and (
      old.payment_type='club_league_entry_fee' or old.reference like 'CLUB-%'
      or old.metadata->>'source'='native_club_league_fee' or old.metadata ? 'native_club_fee_id'
    ) and not private.worker_write() then
    raise exception 'Club League payments are managed by verified checkout.' using errcode='42501';
  end if;
  if tg_op<>'DELETE' and new.payment_type='club_league_entry_fee' and new.status='success'
    and not exists(
      select 1 from private.native_club_league_fees f
      join private.payment_paystack_splits s on s.reference=f.reference and s.payment_id=f.payment_id
      where f.payment_id=new.id and f.reference=new.reference and f.checkout_started_at is not null and s.verified_at is not null
    ) then
    raise exception 'Verify the Club League fee settlement before recording payment.' using errcode='22023';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger guard_native_club_fee_payment before insert or update or delete on public.payments
for each row execute function private.guard_native_club_fee_payment();

create function private.guard_native_club_fee_calendar_delete() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from private.native_club_league_fees f where f.event_id=old.id and f.status<>'void') then
    raise exception 'Review the Club League fees before deleting this event.' using errcode='23503';
  end if;
  return old;
end $$;
create trigger guard_native_club_fee_calendar_delete before delete on public.calendar
for each row execute function private.guard_native_club_fee_calendar_delete();

create function private.native_club_fee_service_access() returns void language plpgsql stable set search_path='' as $$
begin
  if not private.worker_write() then raise exception 'Server verification only.' using errcode='42501'; end if;
end $$;

create function private.native_club_fee_payer(p_payer bigint,p_actor uuid,p_email text) returns text
language sql stable set search_path='' as $$
  select lower(btrim(p.email)) from public.players p join auth.users u on u.id=p_actor
  where p.id=p_payer and private.native_club_signup_player_eligible(p)
    and lower(btrim(p.email))=lower(btrim(p_email)) and lower(btrim(u.email))=lower(btrim(p_email))
    and u.deleted_at is null and not coalesce(u.is_anonymous,false)
    and (u.banned_until is null or u.banned_until<=statement_timestamp())
$$;

create function private.native_club_fee_checkout_receipt(p_fee private.native_club_league_fees,p_initialize boolean)
returns jsonb language sql stable set search_path='' as $$
  select private.native_club_fee_receipt(p_fee)||jsonb_build_object(
    'payerEmail',(select lower(btrim(p.email)) from public.players p where p.id=p_fee.payer_id),
    'reference',p_fee.reference,'isTest',p_fee.is_test,'authorizationUrl',p_fee.authorization_url,'initialize',p_initialize)
    ||coalesce((select jsonb_build_object('split',jsonb_build_object('code',s.code,'retainedCents',s.retained_cents,'providerId',s.provider_id))
      from private.payment_paystack_splits s where s.reference=p_fee.reference),'{}'::jsonb)
$$;

create function public.prepare_native_club_league_checkout(p_fee uuid,p_actor uuid,p_email text,p_is_test boolean)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  fee private.native_club_league_fees; event public.calendar; payment public.payments;
  routing private.event_paystack_routes; account private.organisation_paystack_accounts;
  initial_event bigint; initial_org uuid; domain text; retained bigint; chosen_reference text;
begin
  perform private.native_club_fee_service_access();
  if p_is_test is null then raise exception 'Choose the checkout environment.' using errcode='22023';end if;
  select f.event_id,c.organisation_id into initial_event,initial_org
    from private.native_club_league_fees f join public.calendar c on c.id=f.event_id where f.id=p_fee;
  if not found then raise exception 'This Club League fee is unavailable.' using errcode='42501';end if;
  -- Match the existing routing writer's organisation -> Calendar lock order.
  if initial_org is not null then perform 1 from public.organisations o where o.id=initial_org for share; end if;
  select c.* into event from public.calendar c where c.id=initial_event for no key update;
  select f.* into fee from private.native_club_league_fees f where f.id=p_fee for update;
  if fee.id is null or event.organisation_id is distinct from initial_org
    or private.native_club_fee_payer(fee.payer_id,p_actor,p_email) is null
    or (fee.payer_actor_id is not null and fee.payer_actor_id is distinct from p_actor) then
    raise exception 'This Club League fee is unavailable.' using errcode='42501';
  end if;
  if fee.status in ('paid','review') then return private.native_club_fee_checkout_receipt(fee,false); end if;
  if fee.status='void' or not private.native_club_fee_request_valid(fee) or not private.native_club_fee_route_active(event) then
    raise exception 'This Club League fee is no longer payable.' using errcode='40001';
  end if;
  if fee.status='pending' then
    if fee.is_test is distinct from p_is_test then raise exception 'This checkout belongs to another payment environment.' using errcode='42501';end if;
    if not private.native_club_fee_pinned_route_active(fee,event) then
      raise exception 'The organiser’s Paystack settlement has changed.' using errcode='40001';
    end if;
    return private.native_club_fee_checkout_receipt(fee,fee.checkout_started_at is null);
  end if;
  domain:=case when p_is_test then 'test' else 'live' end;
  select r.* into routing from private.event_paystack_routes r where r.event_id=event.id for share;
  select a.* into account from private.organisation_paystack_accounts a where a.organisation_id=routing.organisation_id;
  if routing.event_id is null or routing.paused or routing.organisation_id is distinct from event.organisation_id
    or account.code is null or account.domain is distinct from domain then
    raise exception 'Online payments are paused for this Club League. Contact the organiser.' using errcode='42501';
  end if;
  select round(fee.amount_cents*coalesce(c.event_fee_percent,0)/100) into retained
    from public.commerce_config c where c.id='default';
  retained:=coalesce(retained,0);
  if retained<0 or retained>=fee.amount_cents then
    raise exception 'Review the settlement fee for this Club League.' using errcode='22023';
  end if;
  chosen_reference:='CLUB-'||gen_random_uuid()::text;
  insert into public.payments(player_id,event_id,amount,currency,status,payment_type,payment_method,reference,is_test,metadata)
  values(fee.payer_id,fee.event_id,fee.amount_cents::numeric/100,'ZAR','pending','club_league_entry_fee','paystack',chosen_reference,p_is_test,
    jsonb_build_object('source','native_club_league_fee','native_club_fee_id',fee.id,'request_id',fee.request_id,
      'round',fee.round_number,'event_id',fee.event_id))
  returning * into payment;
  insert into private.payment_paystack_splits(
    reference,payment_id,organisation_id,event_id,code,domain,provider_id,amount_cents,retained_cents)
  values(chosen_reference,payment.id,routing.organisation_id,fee.event_id,account.code,domain,account.provider_id,fee.amount_cents,retained);
  update private.native_club_league_fees set status='pending',payment_id=payment.id,reference=chosen_reference,
    is_test=p_is_test,payer_actor_id=p_actor where id=fee.id returning * into fee;
  return private.native_club_fee_checkout_receipt(fee,true);
end $$;

create function public.get_native_club_league_checkout(p_fee uuid,p_actor uuid,p_email text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare fee private.native_club_league_fees;
begin
  perform private.native_club_fee_service_access();
  select f.* into fee from private.native_club_league_fees f where f.id=p_fee and f.payer_actor_id=p_actor;
  if fee.id is null or private.native_club_fee_payer(fee.payer_id,p_actor,p_email) is null then return null;end if;
  return private.native_club_fee_checkout_receipt(fee,false);
end $$;

create function public.get_native_club_league_checkout_by_reference(p_reference text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare fee private.native_club_league_fees;
begin
  perform private.native_club_fee_service_access();
  select f.* into fee from private.native_club_league_fees f where f.reference=p_reference;
  if fee.id is null then return null;end if;
  return private.native_club_fee_checkout_receipt(fee,false);
end $$;

create function public.begin_native_club_league_checkout(p_reference text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare fee private.native_club_league_fees; event public.calendar; initial_event bigint;
begin
  perform private.native_club_fee_service_access();
  select f.event_id into initial_event from private.native_club_league_fees f where f.reference=p_reference;
  if not found then return false; end if;
  select c.* into event from public.calendar c where c.id=initial_event for no key update;
  select f.* into fee from private.native_club_league_fees f where f.reference=p_reference for update;
  if fee.status<>'pending' or fee.checkout_started_at is not null then return false; end if;
  if not private.native_club_fee_request_valid(fee) or not private.native_club_fee_pinned_route_active(fee,event) then
    return false;
  end if;
  update private.native_club_league_fees set checkout_started_at=clock_timestamp() where id=fee.id;
  return true;
end $$;

create function public.save_native_club_league_checkout_url(p_reference text,p_url text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare fee private.native_club_league_fees;
begin
  perform private.native_club_fee_service_access();
  if p_url is null or char_length(p_url)>500
    or p_url !~ '^https://checkout\.paystack\.com/[A-Za-z0-9._~%-]+$' then
    raise exception 'Checkout link verification failed.' using errcode='22023';
  end if;
  select f.* into fee from private.native_club_league_fees f where f.reference=p_reference for update;
  if fee.id is null or fee.checkout_started_at is null then raise exception 'Checkout not found.' using errcode='22023';end if;
  if fee.authorization_url is not null and fee.authorization_url is distinct from p_url then
    raise exception 'The checkout link changed.' using errcode='40001';
  end if;
  if fee.status='pending' and fee.authorization_url is null then
    update private.native_club_league_fees set authorization_url=p_url where id=fee.id returning * into fee;
  end if;
  return private.native_club_fee_checkout_receipt(fee,false);
end $$;

create function public.confirm_native_club_league_checkout(p_reference text,p_gateway jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  fee private.native_club_league_fees; payment public.payments;
  initial_event bigint; verified_split text; settlement jsonb; fee_status text;
begin
  perform private.native_club_fee_service_access();
  select f.event_id into initial_event from private.native_club_league_fees f where f.reference=p_reference;
  if not found then raise exception 'Checkout not found.' using errcode='22023';end if;
  perform 1 from public.calendar c where c.id=initial_event for no key update;
  select f.* into strict fee from private.native_club_league_fees f where f.reference=p_reference for update;
  select p.* into payment from public.payments p where p.id=fee.payment_id for update;
  if fee.checkout_started_at is null or payment.id is null or payment.reference is distinct from fee.reference
    or payment.payment_type is distinct from 'club_league_entry_fee' or payment.currency is distinct from 'ZAR'
    or payment.event_id is distinct from fee.event_id or payment.is_test is distinct from fee.is_test
    or payment.amount is distinct from fee.amount_cents::numeric/100
    or p_gateway->>'reference' is distinct from fee.reference or p_gateway->>'status' is distinct from 'success'
    or p_gateway->>'currency' is distinct from 'ZAR'
    or p_gateway->>'domain' is distinct from (case when fee.is_test then 'test' else 'live' end)
    or jsonb_typeof(p_gateway->'amount') is distinct from 'number'
    or p_gateway->'amount' is distinct from to_jsonb(fee.amount_cents) then
    raise exception 'The verified transaction does not match this Club League fee.' using errcode='22023';
  end if;
  if fee.status='paid' or (fee.status='review' and payment.status='success') then
    return private.native_club_fee_receipt(fee)||jsonb_build_object('reference',fee.reference);
  end if;
  verified_split:=public.verify_paystack_organisation_split(p_reference,p_gateway);
  if verified_split is distinct from 'verified' then
    update private.native_club_league_fees set status='review' where id=fee.id returning * into fee;
    return private.native_club_fee_receipt(fee)||jsonb_build_object('reference',fee.reference);
  end if;
  select jsonb_build_object('organisation_id',s.organisation_id,'entry_cents',s.amount_cents-s.retained_cents,
    'processing_cents',s.fee_cents,'net_cents',s.organiser_cents)
    into strict settlement from private.payment_paystack_splits s where s.reference=p_reference and s.verified_at is not null;
  fee_status:=case when private.native_club_fee_request_valid(fee) then 'paid' else 'review' end;
  update public.payments set status='success',metadata=metadata||jsonb_strip_nulls(jsonb_build_object(
    'club_fee_review_required',case when fee_status='review' then true end,
    'club_fee_settlement',settlement)) where id=payment.id;
  update private.native_club_league_fees set status=fee_status where id=fee.id returning * into fee;
  return private.native_club_fee_receipt(fee)||jsonb_build_object('reference',fee.reference);
end $$;

revoke all on function private.native_club_fee_calendar_open(public.calendar),
  private.native_club_fee_route_active(public.calendar),
  private.native_club_fee_pinned_route_active(private.native_club_league_fees,public.calendar),
  private.native_club_fee_has_legacy_booking(bigint,bigint[]),private.native_club_fee_request_valid(private.native_club_league_fees),
  private.native_club_fee_receipt(private.native_club_league_fees),private.native_club_fee_admin_receipt(private.native_club_league_fees),
  private.native_club_fee_admin_access(bigint),private.guard_native_club_fee_payment(),private.guard_native_club_fee_calendar_delete(),
  private.native_club_fee_service_access(),
  private.native_club_fee_payer(bigint,uuid,text),private.native_club_fee_checkout_receipt(private.native_club_league_fees,boolean)
from public,anon,authenticated,service_role;

revoke all on function public.get_native_club_league_fees(bigint),
  public.issue_native_club_league_fee(bigint,uuid,integer,bigint,integer),public.void_native_club_league_fee(bigint,uuid),
  public.get_my_native_club_league_fee(bigint),public.prepare_native_club_league_checkout(uuid,uuid,text,boolean),
  public.get_native_club_league_checkout(uuid,uuid,text),public.get_native_club_league_checkout_by_reference(text),
  public.begin_native_club_league_checkout(text),public.save_native_club_league_checkout_url(text,text),public.confirm_native_club_league_checkout(text,jsonb)
from public,anon,authenticated,service_role;

grant execute on function public.get_native_club_league_fees(bigint),
  public.issue_native_club_league_fee(bigint,uuid,integer,bigint,integer),public.void_native_club_league_fee(bigint,uuid),
  public.get_my_native_club_league_fee(bigint)
to authenticated;
grant execute on function public.prepare_native_club_league_checkout(uuid,uuid,text,boolean),
  public.get_native_club_league_checkout(uuid,uuid,text),public.get_native_club_league_checkout_by_reference(text),
  public.begin_native_club_league_checkout(text),public.save_native_club_league_checkout_url(text,text),public.confirm_native_club_league_checkout(text,jsonb)
to service_role;
notify pgrst,'reload schema';
