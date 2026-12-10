-- Check the saved player profiles for new entries in gender-restricted 4M divisions.
create function private.registration_gender(value text) returns text
language sql immutable set search_path='' as $$
  select case
    when lower(btrim(value)) in ('m','male','man','men','men''s','men’s') then 'male'
    when lower(btrim(value)) in ('f','female','woman','women','women''s','women’s','lady','ladies','ladies''','ladies’') then 'female'
    else null
  end
$$;

create function private.assert_event_division_gender(
  p_event bigint, p_division uuid, p_name text, p_email text, p_partner_email text
) returns void
language plpgsql set search_path='' as $$
declare
  required_gender text;
  profile_gender text;
  contact text;
  entrant text;
  label text;
begin
  select private.registration_gender(d.gender) into required_gender
  from public.tournament_divisions d
  where d.event_id=p_event and (
    d.id=p_division or (p_division is null and lower(btrim(d.name))=lower(btrim(p_name)))
  )
  order by d.id limit 1 for share;

  if not found and exists (
    select 1 from public.tournament_divisions d
    where d.event_id=p_event and d.is_active is distinct from false
      and private.registration_gender(d.gender) is not null
  ) then
    raise exception 'Choose a valid division for this event.';
  end if;
  if required_gender is null then return; end if;

  label := case required_gender when 'male' then 'Men’s' else 'Women’s' end;
  for entrant, contact in
    select 'The player', p_email
    union all
    select 'The partner', p_partner_email where nullif(btrim(p_partner_email),'') is not null
  loop
    contact := lower(btrim(private.canonical_entry_contact(contact,p_event)));
    select case when count(distinct g.value)=1 then min(g.value) end into profile_gender
    from public.players p
    cross join lateral (values(private.registration_gender(p.gender))) as g(value)
    where lower(btrim(p.email))=contact;

    if profile_gender is null then
      raise exception '% needs a gender on their player profile before entering this division.', entrant;
    elsif profile_gender<>required_gender then
      raise exception '% is not eligible for this % division.', entrant, label;
    end if;
  end loop;
end $$;

create function private.guard_registration_division_gender() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='withdrawn' or private.verified_email_change_context() then return new; end if;
  if tg_op='UPDATE' and old.status is distinct from 'withdrawn'
    and row(new.event_id,new.division_id,new.division,lower(btrim(new.email)))
      is not distinct from row(old.event_id,old.division_id,old.division,lower(btrim(old.email)))
    and (nullif(btrim(new.partner_email),'') is null
      or lower(btrim(new.partner_email)) is not distinct from lower(btrim(old.partner_email))) then
    return new;
  end if;

  -- Continue a verified checkout for the same held team, including holds made
  -- before this migration. The hold guard checks all new teams before payment.
  if private.worker_write() and exists (
    select 1 from private.event_checkout_holds h
    join public.payments p on p.id=h.payment_id
    where h.event_id=new.event_id and h.division=new.division
      and (new.division_id is null or h.division_id=new.division_id)
      and h.state in ('active','converted') and h.expires_at>clock_timestamp()
      and p.status='success' and p.metadata->>'source'='manual_event'
      and coalesce(p.metadata->>'registrations_persisted','false')<>'true'
      and (
        (lower(btrim(private.canonical_entry_contact(h.email,h.event_id)))=lower(btrim(new.email))
          and nullif(lower(btrim(private.canonical_entry_contact(h.payload->>'partner_email',h.event_id))),'')
            is not distinct from nullif(lower(btrim(new.partner_email)),''))
        or (lower(btrim(private.canonical_entry_contact(h.email,h.event_id)))=lower(btrim(new.partner_email))
          and lower(btrim(private.canonical_entry_contact(h.payload->>'partner_email',h.event_id)))=lower(btrim(new.email)))
      )
  ) then return new; end if;

  perform private.assert_event_division_gender(new.event_id,new.division_id,new.division,new.email,new.partner_email);
  return new;
end $$;

create function private.guard_checkout_hold_division_gender() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.state='active' and not private.verified_email_change_context() then
    perform private.assert_event_division_gender(new.event_id,new.division_id,new.division,new.email,new.payload->>'partner_email');
  end if;
  return new;
end $$;

create function private.guard_paid_switch_division_gender() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  entry public.event_registrations;
begin
  if new.metadata->>'source'='division_switch' and new.status in ('pending','processing') then
    select * into entry from public.event_registrations
    where id=(new.metadata->>'registration_id')::uuid and event_id=new.event_id
      and lower(btrim(email))=lower(btrim(new.metadata->>'registrant_email'))
      and status is distinct from 'withdrawn';
    if not found then raise exception 'Choose an active entry before changing divisions.'; end if;
    -- Paid switches move one player. Any new partner is checked when linked.
    perform private.assert_event_division_gender(entry.event_id,
      (new.metadata->>'target_division_id')::uuid,new.metadata->>'target_division',entry.email,null);
  end if;
  return new;
end $$;

revoke all on function private.registration_gender(text),private.assert_event_division_gender(bigint,uuid,text,text,text),
  private.guard_registration_division_gender(),private.guard_checkout_hold_division_gender(),
  private.guard_paid_switch_division_gender() from public,anon,authenticated,service_role;

create trigger validate_registration_division_gender
before insert or update of event_id,division_id,division,email,partner_email,status on public.event_registrations
for each row execute function private.guard_registration_division_gender();

create trigger guard_checkout_hold_division_gender
before insert or update of event_id,division_id,division,email,payload,state on private.event_checkout_holds
for each row execute function private.guard_checkout_hold_division_gender();

create trigger validate_paid_switch_division_gender
before insert on public.payments
for each row execute function private.guard_paid_switch_division_gender();
