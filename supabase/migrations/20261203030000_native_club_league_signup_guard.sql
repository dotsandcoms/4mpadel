-- Older clients check this RPC before opening the generic registration flow.
-- Report an already claimed public Club League even before its first round is released.
create or replace function public.get_public_native_team_league_registration(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('eventId',s.event_id,
    'open',private.native_team_league_registration_open(c,s,statement_timestamp()),
    'teams',coalesce((select jsonb_agg(jsonb_build_object('id',t.value->'id','name',t.value->'name') order by t.ordinality)
      from jsonb_array_elements(s.teams) with ordinality t(value,ordinality)),'[]'::jsonb))
  from private.native_team_leagues s join public.calendar c on c.id=s.event_id
  where s.event_id=p_event and s.signup_configured and private.native_team_league_registration_visible(c)
  union all
  select jsonb_build_object('eventId',s.event_id,'format','club','open',false,'teams','[]'::jsonb)
  from private.native_club_leagues s join public.calendar c on c.id=s.event_id
  where s.event_id=p_event and private.native_club_league_calendar_public(c)
$$;

-- Preserve the existing checkout policy and capacity checks. A claim closes new
-- reservations while retaining existing unpaid balances and unfinished earlier holds.
create or replace function private.reserve_checkout_holds(p_rows jsonb,p_owner text,p_payment uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare item jsonb; incoming public.event_registrations; c public.calendar; d public.tournament_divisions;
 existing private.event_checkout_holds; actor text:=lower(trim(auth.email())); worker boolean:=private.worker_write();
 club_claimed boolean; keep_club_hold boolean;
begin
 if not worker and (not private.permission_actor_active() or actor is distinct from lower(trim(p_owner))) then
  raise exception 'Sign in before starting registration.' using errcode='42501';end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>120 then raise exception 'Choose valid registration entries.';end if;
 perform 1 from public.calendar where id in(select distinct (value->>'event_id')::bigint from jsonb_array_elements(p_rows)) order by id for update;
 perform public.assert_event_registration_payments_open(p_rows);
 for item in select value from jsonb_array_elements(p_rows) loop
  incoming:=jsonb_populate_record(null::public.event_registrations,item);
  incoming.email:=private.canonical_entry_contact(incoming.email,incoming.event_id);
  incoming.registered_by:=private.canonical_entry_contact(incoming.registered_by,incoming.event_id);
  select * into c from public.calendar where id=incoming.event_id;
  select * into d from public.tournament_divisions where event_id=c.id and
   (id=incoming.division_id or (incoming.division_id is null and name=incoming.division)) order by id limit 1;
  if c.id is null or coalesce(c.event_status,'')='cancelled' or (not coalesce(c.is_weekly,false) and not coalesce(c.is_quick_event,false) and d.id is null)
   then raise exception 'Choose an available event and division.';end if;
  if not worker and not coalesce(private.finance_event(c.id),false) then
   if (c.is_visible is false and not coalesce(c.is_manual,false)) or c.sanction_status in('pending','rejected') then raise exception 'This event is unavailable.';end if;
   if c.registration_access in('code','protected') and not coalesce(public.event_access_grant_valid(c.id,incoming.access_grant_id),false) then raise exception 'Unlock this event before registering.';end if;
   if lower(trim(incoming.email)) is distinct from actor and
    (lower(trim(incoming.registered_by)) is distinct from actor or lower(trim(incoming.partner_email)) is distinct from actor)
    then raise exception 'Choose your own registration or your selected partner.' using errcode='42501';end if;
  end if;
  if exists(select 1 from public.event_registrations r where r.event_id=c.id and lower(trim(r.email))=lower(trim(incoming.email))
    and r.status is distinct from 'withdrawn' and lower(coalesce(r.payment_status,'')) in('paid','comped','complimentary','waived')
    and (r.division_id=d.id or (r.division_id is null and r.division=incoming.division))) then continue;end if;
  select * into existing from private.event_checkout_holds where event_id=c.id and email=lower(trim(incoming.email)) and division=coalesce(d.name,incoming.division);
  -- The Calendar lock above serializes this decision with the Club League claim.
  club_claimed:=exists(select 1 from private.native_club_leagues s where s.event_id=c.id);
  keep_club_hold:=false;
  if club_claimed then
   keep_club_hold:=existing.state='active' and existing.expires_at>clock_timestamp()
    and existing.owner_email=lower(trim(p_owner));
   if keep_club_hold then
    -- A released app can recheck an active reservation without clearing its payment.
    if p_payment is null then continue;end if;
    if existing.payment_id is not null and existing.payment_id<>p_payment then
     raise exception 'Club League entries are managed by the organiser.' using errcode='42501';
    end if;
   elsif not exists (
    select 1 from public.event_registrations r where r.event_id=c.id
      and lower(trim(r.email))=lower(trim(incoming.email)) and r.status is distinct from 'withdrawn'
      and (r.division_id=d.id or (r.division_id is null and r.division=coalesce(d.name,incoming.division)))
   ) then
    raise exception 'Club League entries are managed by the organiser.' using errcode='42501';
   end if;
  end if;
  if existing.state='active' and existing.expires_at>clock_timestamp() and existing.owner_email<>lower(trim(p_owner)) then
   raise exception 'This player already has an active checkout. Please wait for it to finish or expire.';end if;
  insert into private.event_checkout_holds(event_id,division_id,division,email,owner_email,payload,payment_id,expires_at)
   values(c.id,d.id,coalesce(d.name,incoming.division),lower(trim(incoming.email)),lower(trim(p_owner)),
    item||jsonb_build_object('email',incoming.email,'division',coalesce(d.name,incoming.division),'division_id',d.id),p_payment,clock_timestamp()+interval '30 minutes')
   on conflict(event_id,email,division) do update set owner_email=excluded.owner_email,payload=excluded.payload,payment_id=excluded.payment_id,
    expires_at=case when keep_club_hold or event_checkout_holds.state='active' and event_checkout_holds.expires_at>clock_timestamp() then event_checkout_holds.expires_at else excluded.expires_at end,state='active';
 end loop;
 for incoming in select * from jsonb_populate_recordset(null::public.event_registrations,p_rows) loop
  select * into d from public.tournament_divisions where event_id=incoming.event_id and (id=incoming.division_id or name=incoming.division) order by id limit 1;
  perform private.assert_checkout_hold_capacity(incoming.event_id,d.id);
 end loop;
end $$;

-- Generic free/EFT and older clients can write entries without a checkout hold.
-- Active entries can still be retried on their exact API upsert key.
create function private.guard_native_club_league_registration() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  -- The verified worker uses the original payment and reservation for settlement.
  if private.worker_write() then return new; end if;

  if tg_op='UPDATE' then
    if old.status is distinct from 'withdrawn' or new.status='withdrawn' then return new; end if;

    -- A revival already holds the entry lock. Avoid waiting on an event held by
    -- a checkout/settlement that may next lock the same registration.
    perform 1 from public.calendar c where c.id=new.event_id
      and (c.is_league is true or exists(select 1 from private.native_club_leagues s where s.event_id=c.id))
      for update nowait;
    if not found then return new; end if;
  else
    perform 1 from public.calendar c where c.id=new.event_id
      and (c.is_league is true or exists(select 1 from private.native_club_leagues s where s.event_id=c.id))
      for share;
    if not found then return new; end if;
  end if;

  if not exists(select 1 from private.native_club_leagues s where s.event_id=new.event_id) then return new; end if;

  if tg_op='INSERT' and exists (
    select 1 from public.event_registrations r where r.event_id=new.event_id
      and r.email=new.email and r.division=new.division and r.status is distinct from 'withdrawn'
  ) then return new; end if;

  if new.status='registered' and exists (
    select 1 from private.event_checkout_holds h where h.event_id=new.event_id
      and h.email=lower(trim(new.email)) and h.division=new.division
      and (new.division_id is null or h.division_id=new.division_id)
      and h.owner_email=lower(trim(auth.email()))
      and h.state='active' and h.expires_at>clock_timestamp()
  ) then return new; end if;

  raise exception 'Club League entries are managed by the organiser.' using errcode='42501';
end $$;

revoke all on function private.guard_native_club_league_registration() from public,anon,authenticated,service_role;
create trigger guard_registration_native_club_league
before insert on public.event_registrations
for each row execute function private.guard_native_club_league_registration();

-- Before the capacity trigger can wait for an event while holding the entry.
create trigger check_native_club_league_revival
before update of status on public.event_registrations
for each row execute function private.guard_native_club_league_registration();

notify pgrst,'reload schema';
