-- One transaction for the event, all divisions and optional registration code.
-- Keep the portal's existing policies and approval workflow as the authority.
create or replace function public.create_native_organisation_event(
  p_organisation uuid, p_request uuid, p_event jsonb, p_divisions jsonb, p_access_code text default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  host record;
  event_data public.calendar%rowtype;
  new_event_id bigint;
  saved jsonb;
  request_slug text;
  quick boolean;
begin
  if not coalesce(private.permission_actor_active(), false)
    or not exists (
      select 1 from public.organisation_members member
      where member.organisation_id = p_organisation and member.role in ('owner','admin')
        and lower(btrim(member.user_email)) = lower(btrim(auth.email()))
    ) then
    raise exception 'Organisation event access denied.' using errcode = '42501';
  end if;

  select id, name, contact_email, contact_phone into host
  from public.organisations where id = p_organisation and status = 'approved';
  if host.id is null then
    raise exception 'Only approved organisations can create events.' using errcode = '42501';
  end if;

  if p_request is null or jsonb_typeof(p_event) is distinct from 'object'
      or jsonb_typeof(p_divisions) is distinct from 'array' then
    raise exception 'Enter the event details and divisions.' using errcode = '22023';
  end if;

  -- Use the existing slug column to recognise retries, even after a lost response.
  request_slug := 'event-' || replace(p_request::text, '-', '');
  perform pg_advisory_xact_lock(hashtextextended(p_organisation::text || request_slug, 0));
  select jsonb_build_object('id', c.id, 'visible', c.is_visible, 'status', c.sanction_status) into saved
  from public.calendar c where c.organisation_id = p_organisation and c.slug = request_slug;
  if found then return saved; end if;

  event_data := jsonb_populate_record(null::public.calendar, p_event);
  quick := coalesce(event_data.is_quick_event, false);
  if nullif(btrim(event_data.event_name), '') is null or nullif(btrim(event_data.venue), '') is null
    or event_data.start_date is null or event_data.end_date is null or event_data.end_date < event_data.start_date
    or event_data.start_time is null or event_data.end_time is null or
      (event_data.start_date = event_data.end_date and event_data.start_time >= event_data.end_time)
    or event_data.registration_closes_at is null
    or event_data.registration_closes_at > ((event_data.start_date::date + event_data.start_time::time) at time zone 'Africa/Johannesburg') then
    raise exception 'Check the event name, venue, dates and registration deadline.' using errcode = '22023';
  end if;
  if event_data.club_id is not null and not exists (
    select 1 from public.clubs club
    where club.id = event_data.club_id and club.status in ('published','4m_approved','4m_premium')
      and lower(btrim(club.name)) = lower(btrim(event_data.venue))
  ) then
    raise exception 'Select the venue again from the club list.' using errcode = '22023';
  end if;
  if quick and coalesce(event_data.indoor_outdoor, '') not in ('Indoor','Outdoor','Mixed','Panoramic') then
    raise exception 'Choose a court type.' using errcode = '22023';
  end if;
  if event_data.payment_method is null or event_data.payment_method not in ('free','platform','external','eft')
    or (event_data.payment_method = 'external' and coalesce(event_data.external_payment_url, '') !~* '^https?://[^[:space:]]+')
    or (event_data.payment_method = 'eft' and (
      nullif(btrim(event_data.payment_bank_name), '') is null or (not quick and nullif(btrim(event_data.payment_account_name), '') is null)
      or nullif(btrim(event_data.payment_account_number), '') is null)) then
    raise exception 'Check the payment details.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_divisions) not between 1 and 24
    or (quick and (jsonb_array_length(p_divisions) <> 1 or coalesce(event_data.max_players, 0) < 1))
    or exists (
      select 1 from jsonb_populate_recordset(null::public.tournament_divisions, p_divisions) d
      where nullif(btrim(d.name), '') is null or nullif(btrim(d.format), '') is null
        or d.entry_limit <= 0 or (event_data.payment_method <> 'free' and
          (d.entry_fee is null or d.entry_fee < 0 or (not quick and d.entry_fee = 0)))
    ) then
    raise exception 'Check the division names, formats, limits and entry fees.' using errcode = '22023';
  end if;
  if p_access_code is not null then
    p_access_code := btrim(p_access_code);
    if quick and char_length(p_access_code) not between 6 and 64 then
      raise exception 'Use an access code of 6–64 characters.' using errcode = '22023';
    elsif not quick and p_access_code !~ '^[A-Za-z0-9-]{4,32}$' then
      raise exception 'Use 4 to 32 letters, numbers or hyphens for the access code.' using errcode = '22023';
    end if;
  end if;

  insert into public.calendar (
    organisation_id, organiser_name, organiser_email, organiser_phone, slug,
    event_name, start_date, end_date, start_time, end_time, event_dates, registration_opens_at, registration_closes_at,
    venue, venues, club_id, city, address, indoor_outdoor, courts, courts_count, max_players, max_teams_capacity,
    payment_method, entry_fee, allow_payments, finance_managed, external_payment_url,
    payment_bank_name, payment_account_name, payment_account_number, payment_branch_code, payment_reference_note,
    partner_requirement, default_match_format, custom_image_url, sponsor_logos, prize_money_total, description, rules_regs, contact_details,
    is_manual, is_quick_event, is_weekly, sapa_status, tournament_tag, sanction_status,
    is_visible, featured_event, show_in_recent_results, registration_access,
    federation_id, sanction_requested, federation_sanction_status, scoring_point, golden_point
  ) values (
    host.id, host.name, case when quick then event_data.organiser_email else host.contact_email end,
    case when quick then event_data.organiser_phone else host.contact_phone end, request_slug,
    btrim(event_data.event_name), event_data.start_date, event_data.end_date, event_data.start_time, event_data.end_time,
    event_data.event_dates, now(), event_data.registration_closes_at,
    btrim(event_data.venue), array[btrim(event_data.venue)], event_data.club_id, event_data.city, event_data.address,
    event_data.indoor_outdoor, event_data.indoor_outdoor, event_data.courts_count, case when quick then event_data.max_players end, case when quick then event_data.max_players end,
    event_data.payment_method, case when event_data.payment_method = 'free' then 0 else event_data.entry_fee end,
    event_data.payment_method <> 'free', event_data.payment_method = 'platform',
    case when event_data.payment_method = 'external' then event_data.external_payment_url end,
    case when event_data.payment_method = 'eft' then event_data.payment_bank_name end,
    case when event_data.payment_method = 'eft' then event_data.payment_account_name end,
    case when event_data.payment_method = 'eft' then event_data.payment_account_number end,
    case when event_data.payment_method = 'eft' then event_data.payment_branch_code end,
    case when event_data.payment_method = 'eft' then event_data.payment_reference_note end,
    event_data.partner_requirement, event_data.default_match_format, event_data.custom_image_url,
    case when quick then coalesce(event_data.sponsor_logos, array[]::text[]) else array[]::text[] end,
    event_data.prize_money_total, event_data.description, event_data.rules_regs,
    case when quick then event_data.contact_details end, true, quick, false, 'None',
    case when quick then 'Social' else 'None' end, case when quick then 'pending' else 'approved' end,
    not quick, false, false, 'public',
    case when not quick then event_data.federation_id end,
    not quick and event_data.federation_id is not null,
    case when not quick and event_data.federation_id is not null then 'pending' else 'not_requested' end,
    coalesce(event_data.scoring_point, 'golden'), coalesce(event_data.scoring_point, 'golden') = 'golden'
  ) returning id into new_event_id;

  insert into public.tournament_divisions (
    event_id, name, format, gender, age_category, entry_limit, entry_fee, license_required, scoring_point, is_active, sort_order
  )
  select new_event_id, btrim(d.name), d.format, d.gender, d.age_category, case when quick then event_data.max_players else d.entry_limit end,
    case when event_data.payment_method = 'free' then 0 else d.entry_fee end,
    coalesce(d.license_required, false), coalesce(d.scoring_point, 'golden'), true, (row_number() over () - 1)::integer
  from jsonb_populate_recordset(null::public.tournament_divisions, p_divisions) d;

  if p_access_code is not null then
    perform public.set_event_access_code(p_event_id => new_event_id, p_enabled => true, p_code => p_access_code);
  end if;

  select jsonb_build_object('id', c.id, 'visible', c.is_visible, 'status', c.sanction_status) into strict saved
  from public.calendar c where c.id = new_event_id;
  return saved;
end;
$$;

revoke all on function public.create_native_organisation_event(uuid, uuid, jsonb, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_native_organisation_event(uuid, uuid, jsonb, jsonb, text)
  to authenticated;

-- A host must be able to see its pending Quick Events and recover a saved
-- request after an interrupted response, independently of public visibility.
drop policy if exists "Organisation hosts read managed events" on public.calendar;
create policy "Organisation hosts read managed events" on public.calendar
  for select to authenticated
  using (private.permission_actor_active() and exists (
    select 1 from public.organisation_members member
    where member.organisation_id = calendar.organisation_id and member.role in ('owner','admin')
      and lower(btrim(member.user_email)) = lower(btrim(auth.email()))
  ));
