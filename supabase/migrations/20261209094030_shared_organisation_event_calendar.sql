-- The calendar owns public event URLs for both organisers and platform editors.
create table if not exists private.calendar_slug_aliases (
  slug text primary key,
  event_id bigint not null references public.calendar(id) on delete cascade
);
create index if not exists calendar_slug_aliases_event_id_idx on private.calendar_slug_aliases(event_id);
alter table private.calendar_slug_aliases enable row level security;
revoke all on private.calendar_slug_aliases from public, anon, authenticated, service_role;

alter table public.calendar add column if not exists native_creation_request_id uuid;
create unique index if not exists calendar_native_creation_request_idx
  on public.calendar (organisation_id, native_creation_request_id) where native_creation_request_id is not null;

create or replace function private.maintain_calendar_slug()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_slug text;
  base_slug text;
  candidate text;
  suffix integer := 2;
  automatic boolean;
begin
  if tg_op = 'UPDATE' then old_slug := old.slug; end if;
  automatic := new.is_manual is true and (
    nullif(btrim(new.slug), '') is null or
    (tg_op = 'UPDATE' and new.slug is not distinct from old_slug and new.event_name is distinct from old.event_name
      and new.is_weekly is distinct from true)
  );

  if not automatic and (new.slug is null or (tg_op = 'UPDATE' and new.slug is not distinct from old_slug)) then
    return new;
  end if;

  if automatic then
    base_slug := btrim(regexp_replace(lower(coalesce(new.event_name, '')), '[^a-z0-9]+', '-', 'g'), '-');
    if base_slug = '' then base_slug := 'event-' || new.id::text; end if;
    if new.is_quick_event is true and new.start_date is not null then
      base_slug := base_slug || '-' || new.start_date::text;
    elsif base_slug ~ '^[0-9]+$' then
      base_slug := 'event-' || base_slug;
    end if;
  else
    base_slug := new.slug;
  end if;

  -- Reserve both current and previous URLs while allocating a new name.
  perform pg_advisory_xact_lock(hashtextextended('4m.calendar.slug', 0));
  candidate := base_slug;
  while exists (select 1 from public.calendar c where c.slug = candidate and c.id is distinct from new.id)
      or exists (select 1 from private.calendar_slug_aliases a where a.slug = candidate and a.event_id is distinct from new.id) loop
    if not automatic then
      raise exception 'That event link is already in use.' using errcode = '23505';
    end if;
    if suffix = 2 and new.is_quick_event is distinct from true and new.start_date is not null
      and candidate = base_slug then
      candidate := base_slug || '-' || extract(year from new.start_date)::integer::text;
    else
      candidate := base_slug || '-' || suffix::text;
      suffix := suffix + 1;
    end if;
  end loop;

  new.slug := candidate;
  if old_slug is not null and old_slug <> candidate then
    insert into private.calendar_slug_aliases (slug, event_id) values (old_slug, new.id)
    on conflict (slug) do nothing;
  end if;

  return new;
end
$$;

revoke all on function private.maintain_calendar_slug() from public, anon, authenticated, service_role;
drop trigger if exists maintain_calendar_slug on public.calendar;
create trigger maintain_calendar_slug before insert or update of slug, event_name on public.calendar
  for each row execute function private.maintain_calendar_slug();

create or replace function public.resolve_calendar_slug_alias(p_slug text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select c.id from private.calendar_slug_aliases a join public.calendar c on c.id = a.event_id
  where a.slug = p_slug and (c.sanction_status = 'approved' or c.sanction_status is null)
    and (c.is_visible is distinct from false or c.is_manual is true)
$$;
revoke all on function public.resolve_calendar_slug_alias(text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_calendar_slug_alias(text) to anon, authenticated;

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
  publish boolean;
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

  -- Older clients may have saved the request ID in their original slug.
  request_slug := 'event-' || replace(p_request::text, '-', '');
  perform pg_advisory_xact_lock(hashtextextended(p_organisation::text || request_slug, 0));
  select jsonb_build_object('id', c.id, 'slug', c.slug, 'visible', c.is_visible, 'status', c.sanction_status) into saved
  from public.calendar c where c.organisation_id = p_organisation and (c.native_creation_request_id = p_request or c.slug = request_slug);
  if found then return saved; end if;

  event_data := jsonb_populate_record(null::public.calendar, p_event);
  quick := coalesce(event_data.is_quick_event, false);
  publish := not quick and event_data.is_visible is distinct from false;
  if nullif(btrim(event_data.event_name), '') is null or nullif(btrim(event_data.venue), '') is null
    or event_data.start_date is null or event_data.end_date is null or event_data.end_date < event_data.start_date
    or event_data.start_time is null or event_data.end_time is null or
      (event_data.start_date = event_data.end_date and event_data.start_time >= event_data.end_time)
    or event_data.registration_closes_at is null
    or event_data.registration_closes_at > ((event_data.start_date::date + event_data.start_time::time) at time zone 'Africa/Johannesburg') then
    raise exception 'Check the event name, venue, dates and registration deadline.' using errcode = '22023';
  end if;
  if not quick and event_data.registration_opens_at >= event_data.registration_closes_at then
    raise exception 'Registration must open before it closes.' using errcode = '22023';
  end if;
  if nullif(btrim(event_data.slug), '') is not null and event_data.slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Use lowercase letters, numbers and hyphens for the event link.' using errcode = '22023';
  end if;
  if event_data.sapa_status not in ('None','Bronze','Silver','Gold','Super Gold','Major')
    or event_data.tournament_tag not in ('None','Broll','SAPA','Club','Social','Internal','360 Padel','SA Grand')
    or event_data.points < 0 then
    raise exception 'Check the SAPA status, event tag and ranking points.' using errcode = '22023';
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
          (d.entry_fee is null or d.entry_fee < 0 ))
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
    organisation_id, organiser_name, organiser_email, organiser_phone, slug, native_creation_request_id,
    event_name, start_date, end_date, start_time, end_time, event_dates, registration_opens_at, registration_closes_at,
    venue, venues, club_id, city, address, indoor_outdoor, courts, courts_count, max_players, max_teams_capacity,
    payment_method, entry_fee, allow_payments, finance_managed, external_payment_url,
    payment_bank_name, payment_account_name, payment_account_number, payment_branch_code, payment_reference_note,
    partner_requirement, default_match_format, custom_image_url, poster_image_url, sponsor_logos, prize_money_total, description, rules_regs, contact_details,
    allow_payments_after_close, allow_temporary_license, license_required_default, back_draw_options, early_bird_ends_at, early_bird_fee,
    is_manual, is_quick_event, is_weekly, sapa_status, tournament_tag, organiser_badge_text, points, sanction_status,
    is_visible, featured_event, show_in_recent_results, registration_access,
    federation_id, sanction_requested, federation_sanction_status, scoring_point, golden_point
  ) values (
    host.id, host.name, case when quick then event_data.organiser_email else coalesce(event_data.organiser_email, host.contact_email) end,
    case when quick then event_data.organiser_phone else coalesce(event_data.organiser_phone, host.contact_phone) end, nullif(btrim(event_data.slug), ''), p_request,
    btrim(event_data.event_name), event_data.start_date, event_data.end_date, event_data.start_time, event_data.end_time,
    event_data.event_dates, case when quick then now() else coalesce(event_data.registration_opens_at, now()) end, event_data.registration_closes_at,
    btrim(event_data.venue), array[btrim(event_data.venue)], event_data.club_id, event_data.city, event_data.address,
    event_data.indoor_outdoor, event_data.indoor_outdoor, event_data.courts_count, case when quick then event_data.max_players end, case when quick then event_data.max_players else event_data.max_teams_capacity end,
    event_data.payment_method, case when event_data.payment_method = 'free' then 0 else event_data.entry_fee end,
    event_data.payment_method <> 'free', event_data.payment_method = 'platform',
    case when event_data.payment_method = 'external' then event_data.external_payment_url end,
    case when event_data.payment_method = 'eft' then event_data.payment_bank_name end,
    case when event_data.payment_method = 'eft' then event_data.payment_account_name end,
    case when event_data.payment_method = 'eft' then event_data.payment_account_number end,
    case when event_data.payment_method = 'eft' then event_data.payment_branch_code end,
    case when event_data.payment_method = 'eft' then event_data.payment_reference_note end,
    event_data.partner_requirement, event_data.default_match_format, event_data.custom_image_url,
    case when not quick then event_data.poster_image_url end, coalesce(event_data.sponsor_logos, array[]::text[]),
    event_data.prize_money_total, event_data.description, event_data.rules_regs, event_data.contact_details,
    coalesce(event_data.allow_payments_after_close, true), coalesce(event_data.allow_temporary_license, not quick),
    coalesce(event_data.license_required_default, false), case when not quick then event_data.back_draw_options end,
    case when not quick then event_data.early_bird_ends_at end, case when not quick then event_data.early_bird_fee end,
    true, quick, false, case when quick then 'None' else coalesce(event_data.sapa_status, 'None') end,
    case when quick then 'Social' else coalesce(event_data.tournament_tag, 'None') end,
    case when not quick then event_data.organiser_badge_text end, case when not quick then event_data.points end,
    case when quick then 'pending' else 'approved' end,
    publish, false, false, 'public',
    case when not quick then event_data.federation_id end,
    not quick and event_data.federation_id is not null,
    case when publish and event_data.federation_id is not null then 'pending' else 'not_requested' end,
    coalesce(event_data.scoring_point, 'golden'), coalesce(event_data.scoring_point, 'golden') = 'golden'
  ) returning id into new_event_id;

  insert into public.tournament_divisions (
    event_id, name, format, gender, age_category, entry_limit, entry_fee, license_required, scoring_point, entries_close_at, suggested_level, details, is_active, sort_order
  )
  select new_event_id, btrim(d.name), d.format, d.gender, d.age_category, case when quick then event_data.max_players else d.entry_limit end,
    case when event_data.payment_method = 'free' then 0 else d.entry_fee end,
    coalesce(d.license_required, false), coalesce(d.scoring_point, 'golden'), d.entries_close_at, d.suggested_level, d.details, true, (row_number() over () - 1)::integer
  from jsonb_populate_recordset(null::public.tournament_divisions, p_divisions) d;

  if p_access_code is not null then
    perform public.set_event_access_code(p_event_id => new_event_id, p_enabled => true, p_code => p_access_code);
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'visible', c.is_visible, 'status', c.sanction_status) into strict saved
  from public.calendar c where c.id = new_event_id;
  return saved;
end;
$$;

revoke all on function public.create_native_organisation_event(uuid, uuid, jsonb, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_native_organisation_event(uuid, uuid, jsonb, jsonb, text)
  to authenticated;

-- Edit an organisation's manual event in place, without replacing its slug,
-- existing division IDs, approval metadata, or settings outside the native form.
create or replace function public.update_native_organisation_event(
  p_organisation uuid, p_event_id bigint, p_changes jsonb, p_expected jsonb, p_divisions jsonb,
  p_access_enabled boolean, p_access_code text, p_visibility boolean
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  original public.calendar%rowtype;
  edited public.calendar%rowtype;
  expected_event public.calendar%rowtype;
  division public.tournament_divisions%rowtype;
  edited_division public.tournament_divisions%rowtype;
  expected_division public.tournament_divisions%rowtype;
  item jsonb;
  division_patch jsonb;
  candidate_id uuid;
  new_division boolean;
  venue_club uuid;
  allowed_event_fields constant text[] := array[
    'event_name','slug','registration_opens_at','start_date','end_date','event_dates','start_time','end_time','registration_closes_at',
    'venue','club_id','city','address','indoor_outdoor','courts_count','max_players','payment_method','entry_fee',
    'partner_requirement','default_match_format','custom_image_url','sponsor_logos','prize_money_total',
    'poster_image_url','allow_payments_after_close','allow_temporary_license','license_required_default','max_teams_capacity',
    'back_draw_options','early_bird_ends_at','early_bird_fee','sapa_status','tournament_tag','organiser_badge_text','points','description','contact_details','organiser_phone','organiser_email','rules_regs','federation_id','scoring_point',
    'external_payment_url','payment_bank_name','payment_account_name','payment_account_number','payment_branch_code','payment_reference_note'
  ];
  allowed_division_fields constant text[] := array[
    'name','format','gender','age_category','scoring_point','entry_limit','entry_fee','license_required','entries_close_at','suggested_level','details'
  ];
begin
  if not coalesce(private.permission_actor_active(), false)
    or not exists (
      select 1 from public.organisation_members m join public.organisations o on o.id = m.organisation_id
      where o.id = p_organisation and o.status = 'approved' and m.role in ('owner','admin')
        and lower(btrim(m.user_email)) = lower(btrim(auth.email()))
    ) then
    raise exception 'You do not have permission to edit this organisation’s events.' using errcode = '42501';
  end if;

  select * into original from public.calendar c
  where c.id = p_event_id and c.organisation_id = p_organisation and c.is_manual is true for update;
  if not found then
    raise exception 'This event is unavailable for editing.' using errcode = '42501';
  end if;

  if jsonb_typeof(p_changes) is distinct from 'object' or jsonb_typeof(p_expected) is distinct from 'object'
    or jsonb_typeof(p_divisions) is distinct from 'array' or jsonb_array_length(p_divisions) > 24
    or exists (select from jsonb_object_keys(p_changes) as k(field)
      where not (k.field = any(allowed_event_fields)) or not (p_expected ? k.field)) then
    raise exception 'The event changes are invalid.' using errcode = '22023';
  end if;

  expected_event := jsonb_populate_record(original, p_expected);
  edited := jsonb_populate_record(original, p_changes);
  if exists (select from jsonb_object_keys(p_changes) as k(field)
    where to_jsonb(original)->k.field is distinct from to_jsonb(expected_event)->k.field
      and to_jsonb(original)->k.field is distinct from to_jsonb(edited)->k.field) then
    raise exception 'This event changed while you were editing it. Reopen the event to get the latest details.' using errcode = '40001';
  end if;

  if p_visibility is true then
    if original.event_status = 'cancelled' or original.sanction_status = 'rejected'
      or original.federation_sanction_status = 'rejected' then
      raise exception 'This event cannot be published in its current approval status.' using errcode = '22023';
    end if;
    if original.sanction_status = 'pending' and not coalesce(public.is_super_admin(auth.email()), false) then
      raise exception 'A platform administrator must approve this event before it can be published.' using errcode = '42501';
    end if;
  end if;

  if p_changes ? 'federation_id' and original.federation_sanction_status in ('pending','approved') then
    raise exception 'The current federation sanction request cannot be changed here.' using errcode = '22023';
  end if;

  if p_changes ? 'slug' and edited.slug is not null and edited.slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Use lowercase letters, numbers and hyphens for the event link.' using errcode = '22023';
  end if;
  if not original.is_quick_event and (p_visibility is true or p_changes ?| array['registration_opens_at','registration_closes_at'])
    and edited.registration_opens_at >= edited.registration_closes_at then
    raise exception 'Registration must open before it closes.' using errcode = '22023';
  end if;
  if p_changes ?| array['sapa_status','tournament_tag','points'] and (edited.sapa_status not in ('None','Bronze','Silver','Gold','Super Gold','Major')
    or edited.tournament_tag not in ('None','Broll','SAPA','Club','Social','Internal','360 Padel','SA Grand')
    or edited.points < 0) then
    raise exception 'Check the SAPA status, event tag and ranking points.' using errcode = '22023';
  end if;
  if nullif(btrim(edited.event_name),'') is null then
    raise exception 'Enter an event name.' using errcode = '22023';
  end if;
  if p_visibility is true or p_changes ?| array['start_date','end_date','start_time','end_time','registration_closes_at','venue'] then
    if nullif(btrim(edited.venue),'') is null or edited.start_date is null
      or coalesce(edited.end_date, edited.start_date) < edited.start_date
      or edited.start_time is null or edited.end_time is null
      or (coalesce(edited.end_date, edited.start_date) = edited.start_date and edited.end_time <= edited.start_time)
      or edited.registration_closes_at is null
      or edited.registration_closes_at > ((edited.start_date::date + edited.start_time::time) at time zone 'Africa/Johannesburg') then
      raise exception 'Check the venue, event dates, times and registration deadline.' using errcode = '22023';
    end if;
  end if;

  if p_changes ? 'club_id' and edited.club_id is not null and not exists (
    select from public.clubs club where club.id = edited.club_id
      and club.status in ('published','4m_approved','4m_premium')
      and lower(btrim(club.name)) = lower(btrim(edited.venue))
  ) then
    raise exception 'Select the venue again from the club list.' using errcode = '22023';
  end if;
  if p_changes ? 'club_id' and edited.club_id is distinct from original.club_id and not coalesce(private.admin_module('calendar'), false) then
    raise exception 'Only a Calendar administrator can change the linked club on this event.' using errcode = '42501';
  end if;

  if p_visibility is true or p_changes ?| array['payment_method','payment_bank_name','payment_account_name','payment_account_number','external_payment_url','entry_fee'] then
    if edited.payment_method is null or edited.payment_method not in ('platform','free','eft','external')
      or edited.entry_fee < 0
      or (edited.payment_method = 'external' and coalesce(edited.external_payment_url,'') !~* '^https?://[^[:space:]]+')
      or (edited.payment_method = 'eft' and (nullif(btrim(edited.payment_bank_name),'') is null
        or nullif(btrim(edited.payment_account_number),'') is null)) then
      raise exception 'Check the event payment details.' using errcode = '22023';
    end if;
  end if;

  for item in select value from jsonb_array_elements(p_divisions) loop
    division_patch := item->'patch';
    candidate_id := nullif(item->>'id', '')::uuid;
    new_division := coalesce(item->'new' = 'true'::jsonb, false);
    if candidate_id is null or jsonb_typeof(division_patch) is distinct from 'object' or jsonb_typeof(item->'expected') is distinct from 'object'
      or exists (select from jsonb_object_keys(division_patch) as k(field)
        where not (k.field = any(allowed_division_fields)) or (not new_division and not ((item->'expected') ? k.field))) then
      raise exception 'The division changes are invalid.' using errcode = '22023';
    end if;
    division := null;
    select * into division from public.tournament_divisions d
    where d.event_id = p_event_id and d.id = candidate_id and d.cancelled_at is null
      and d.is_active is distinct from false for update;
    if found and new_division then
      edited_division := jsonb_populate_record(division, division_patch);
      if edited_division is distinct from division then
        raise exception 'A division changed while you were editing. Reopen the event and try again.' using errcode = '40001';
      end if;
      continue;
    elsif not found and not new_division then
      raise exception 'A division changed while you were editing. Reopen the event and try again.' using errcode = '40001';
    end if;

    edited_division := jsonb_populate_record(division, division_patch);
    expected_division := jsonb_populate_record(division, item->'expected');
    if not new_division and exists (select from jsonb_object_keys(division_patch) as k(field)
      where to_jsonb(division)->k.field is distinct from to_jsonb(expected_division)->k.field
        and to_jsonb(division)->k.field is distinct from to_jsonb(edited_division)->k.field) then
      raise exception 'A division changed while you were editing. Reopen the event and try again.' using errcode = '40001';
    end if;
    if nullif(btrim(edited_division.name),'') is null or ((new_division or division_patch ? 'format') and nullif(btrim(edited_division.format),'') is null)
      or edited_division.entry_limit <= 0 or edited_division.entry_fee < 0 then
      raise exception 'Check the division name, format, capacity and price.' using errcode = '22023';
    end if;

    if new_division then
      if original.is_quick_event and exists (select from public.tournament_divisions d
        where d.event_id = p_event_id and d.is_active is distinct from false and d.cancelled_at is null) then
        raise exception 'A Quick Event already has a division. Reopen the event to edit it.' using errcode = '40001';
      end if;
      insert into public.tournament_divisions (
        id, event_id, name, format, gender, age_category, scoring_point, entry_limit, entry_fee, license_required, entries_close_at, suggested_level, details, is_active, sort_order
      ) values (
        candidate_id, p_event_id, edited_division.name, edited_division.format, edited_division.gender, edited_division.age_category,
        edited_division.scoring_point, edited_division.entry_limit, edited_division.entry_fee, edited_division.license_required, edited_division.entries_close_at, edited_division.suggested_level, edited_division.details, true,
        coalesce((select max(d.sort_order) + 1 from public.tournament_divisions d where d.event_id = p_event_id),0)
      );
    elsif edited_division is distinct from division then
      update public.tournament_divisions set name = edited_division.name, format = edited_division.format,
        gender = edited_division.gender, age_category = edited_division.age_category, scoring_point = edited_division.scoring_point,
        entry_limit = edited_division.entry_limit, entry_fee = edited_division.entry_fee, license_required = edited_division.license_required,
        entries_close_at = edited_division.entries_close_at, suggested_level = edited_division.suggested_level, details = edited_division.details
      where event_id = p_event_id and id = candidate_id;
      if not found then raise exception 'This division cannot be edited.' using errcode = '42501'; end if;
    end if;
  end loop;

  if p_visibility is true and not exists (select from public.tournament_divisions d
    where d.event_id = p_event_id and d.is_active is distinct from false and d.cancelled_at is null) then
    raise exception 'Add at least one division before publishing.' using errcode = '22023';
  end if;

  if p_changes ?| array['venue','club_id'] then
    update public.calendar c set venue = edited.venue, club_id = edited.club_id,
      venues = case when p_changes ? 'venue' then array[edited.venue] else original.venues end
    where c.id = p_event_id and c.organisation_id = p_organisation
    returning c.club_id into venue_club;
    if not found then raise exception 'This event cannot be edited.' using errcode = '42501'; end if;
    if venue_club is distinct from original.club_id and not coalesce(private.admin_module('calendar'), false) then
      raise exception 'Only a Calendar administrator can change the linked club on this event.' using errcode = '42501';
    end if;
  end if;

  if p_changes <> '{}'::jsonb or p_visibility is not null then
    update public.calendar c set
      slug = edited.slug, event_name = edited.event_name, start_date = edited.start_date, end_date = edited.end_date,
      event_dates = edited.event_dates, start_time = edited.start_time, end_time = edited.end_time,
      registration_opens_at = edited.registration_opens_at, registration_closes_at = edited.registration_closes_at,
      allow_payments_after_close = edited.allow_payments_after_close, allow_temporary_license = edited.allow_temporary_license,
      license_required_default = edited.license_required_default, early_bird_ends_at = edited.early_bird_ends_at,
      early_bird_fee = edited.early_bird_fee, back_draw_options = edited.back_draw_options,
      city = edited.city, address = edited.address, indoor_outdoor = edited.indoor_outdoor,
      courts = case when p_changes ? 'indoor_outdoor' then edited.indoor_outdoor else original.courts end,
      courts_count = edited.courts_count, max_players = edited.max_players,
      max_teams_capacity = case when p_changes ? 'max_players' and original.is_quick_event then edited.max_players else edited.max_teams_capacity end,
      payment_method = edited.payment_method, entry_fee = edited.entry_fee,
      allow_payments = case when p_changes ? 'payment_method' then edited.payment_method <> 'free' else original.allow_payments end,
      finance_managed = case when p_changes ? 'payment_method' then edited.payment_method = 'platform' else original.finance_managed end,
      external_payment_url = edited.external_payment_url, payment_bank_name = edited.payment_bank_name,
      payment_account_name = edited.payment_account_name, payment_account_number = edited.payment_account_number,
      payment_branch_code = edited.payment_branch_code, payment_reference_note = edited.payment_reference_note,
      partner_requirement = edited.partner_requirement, default_match_format = edited.default_match_format,
      sapa_status = edited.sapa_status, tournament_tag = edited.tournament_tag,
      organiser_badge_text = edited.organiser_badge_text, points = edited.points,
      custom_image_url = edited.custom_image_url, poster_image_url = edited.poster_image_url, sponsor_logos = edited.sponsor_logos, prize_money_total = edited.prize_money_total,
      description = edited.description, rules_regs = edited.rules_regs, contact_details = edited.contact_details,
      organiser_phone = edited.organiser_phone, organiser_email = edited.organiser_email, federation_id = edited.federation_id,
      sanction_requested = case when p_changes ? 'federation_id' then edited.federation_id is not null else original.sanction_requested end,
      federation_sanction_status = case when p_changes ? 'federation_id' then
        case when edited.federation_id is not null and coalesce(p_visibility, original.is_visible) then 'pending' else 'not_requested' end
        when p_visibility is true and edited.federation_id is not null and original.federation_sanction_status = 'not_requested' then 'pending'
        else original.federation_sanction_status end,
      scoring_point = edited.scoring_point,
      golden_point = case when p_changes ? 'scoring_point' then edited.scoring_point = 'golden' else original.golden_point end,
      is_visible = coalesce(p_visibility, original.is_visible),
      sanction_status = case when p_visibility is true then 'approved' else original.sanction_status end
    where c.id = p_event_id and c.organisation_id = p_organisation;
    if not found then raise exception 'This event cannot be edited.' using errcode = '42501'; end if;
  end if;

  if p_access_enabled is not null then
    perform public.set_event_access_code(p_event_id => p_event_id, p_enabled => p_access_enabled, p_code => p_access_code);
  end if;

  return (select jsonb_build_object('id',c.id,'slug',c.slug,'visible',c.is_visible,'status',c.sanction_status)
    from public.calendar c where c.id = p_event_id);
end;
$$;

revoke all on function public.update_native_organisation_event(uuid,bigint,jsonb,jsonb,jsonb,boolean,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.update_native_organisation_event(uuid,bigint,jsonb,jsonb,jsonb,boolean,text,boolean)
  to authenticated;

-- These entry points let the app detect an older server before saving newer
-- options, such as a Full Event draft, that older versions would ignore.
create or replace function public.create_organisation_calendar_event(
  p_organisation uuid, p_request uuid, p_event jsonb, p_divisions jsonb, p_access_code text
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select public.create_native_organisation_event(p_organisation, p_request, p_event, p_divisions, p_access_code)
$$;
revoke all on function public.create_organisation_calendar_event(uuid,uuid,jsonb,jsonb,text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_organisation_calendar_event(uuid,uuid,jsonb,jsonb,text) to authenticated;

create or replace function public.update_organisation_calendar_event(
  p_organisation uuid, p_event_id bigint, p_changes jsonb, p_expected jsonb, p_divisions jsonb,
  p_access_enabled boolean, p_access_code text, p_visibility boolean
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select public.update_native_organisation_event(
    p_organisation, p_event_id, p_changes, p_expected, p_divisions, p_access_enabled, p_access_code, p_visibility
  )
$$;
revoke all on function public.update_organisation_calendar_event(uuid,bigint,jsonb,jsonb,jsonb,boolean,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.update_organisation_calendar_event(uuid,bigint,jsonb,jsonb,jsonb,boolean,text,boolean) to authenticated;

notify pgrst, 'reload schema';
