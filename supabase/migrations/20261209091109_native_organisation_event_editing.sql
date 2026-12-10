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
    'event_name','start_date','end_date','event_dates','start_time','end_time','registration_closes_at',
    'venue','club_id','city','address','indoor_outdoor','courts_count','max_players','payment_method','entry_fee',
    'partner_requirement','default_match_format','custom_image_url','sponsor_logos','prize_money_total',
    'description','contact_details','organiser_phone','organiser_email','rules_regs','federation_id','scoring_point',
    'external_payment_url','payment_bank_name','payment_account_name','payment_account_number','payment_branch_code','payment_reference_note'
  ];
  allowed_division_fields constant text[] := array[
    'name','format','gender','age_category','scoring_point','entry_limit','entry_fee','license_required'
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
    if p_changes ? 'federation_id' and edited.federation_id is not null then
      raise exception 'Save the new federation sanction request before publishing.' using errcode = '22023';
    end if;
    if original.event_status = 'cancelled' or original.sanction_status = 'rejected'
      or original.federation_sanction_status in ('pending','rejected') then
      raise exception 'This event cannot be published in its current approval status.' using errcode = '22023';
    end if;
    if original.sanction_status = 'pending' and not coalesce(public.is_super_admin(auth.email()), false) then
      raise exception 'A platform administrator must approve this event before it can be published.' using errcode = '42501';
    end if;
  end if;

  if p_changes ? 'federation_id' and original.federation_sanction_status in ('pending','approved') then
    raise exception 'The current federation sanction request cannot be changed here.' using errcode = '22023';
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
        id, event_id, name, format, gender, age_category, scoring_point, entry_limit, entry_fee, license_required, is_active, sort_order
      ) values (
        candidate_id, p_event_id, edited_division.name, edited_division.format, edited_division.gender, edited_division.age_category,
        edited_division.scoring_point, edited_division.entry_limit, edited_division.entry_fee, edited_division.license_required, true,
        coalesce((select max(d.sort_order) + 1 from public.tournament_divisions d where d.event_id = p_event_id),0)
      );
    elsif edited_division is distinct from division then
      update public.tournament_divisions set name = edited_division.name, format = edited_division.format,
        gender = edited_division.gender, age_category = edited_division.age_category, scoring_point = edited_division.scoring_point,
        entry_limit = edited_division.entry_limit, entry_fee = edited_division.entry_fee, license_required = edited_division.license_required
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
      event_name = edited.event_name, start_date = edited.start_date, end_date = edited.end_date,
      event_dates = edited.event_dates, start_time = edited.start_time, end_time = edited.end_time,
      registration_closes_at = edited.registration_closes_at,
      city = edited.city, address = edited.address, indoor_outdoor = edited.indoor_outdoor,
      courts = case when p_changes ? 'indoor_outdoor' then edited.indoor_outdoor else original.courts end,
      courts_count = edited.courts_count, max_players = edited.max_players,
      max_teams_capacity = case when p_changes ? 'max_players' and original.is_quick_event then edited.max_players else original.max_teams_capacity end,
      payment_method = edited.payment_method, entry_fee = edited.entry_fee,
      allow_payments = case when p_changes ? 'payment_method' then edited.payment_method <> 'free' else original.allow_payments end,
      finance_managed = case when p_changes ? 'payment_method' then edited.payment_method = 'platform' else original.finance_managed end,
      external_payment_url = edited.external_payment_url, payment_bank_name = edited.payment_bank_name,
      payment_account_name = edited.payment_account_name, payment_account_number = edited.payment_account_number,
      payment_branch_code = edited.payment_branch_code, payment_reference_note = edited.payment_reference_note,
      partner_requirement = edited.partner_requirement, default_match_format = edited.default_match_format,
      custom_image_url = edited.custom_image_url, sponsor_logos = edited.sponsor_logos, prize_money_total = edited.prize_money_total,
      description = edited.description, rules_regs = edited.rules_regs, contact_details = edited.contact_details,
      organiser_phone = edited.organiser_phone, organiser_email = edited.organiser_email, federation_id = edited.federation_id,
      sanction_requested = case when p_changes ? 'federation_id' then edited.federation_id is not null else original.sanction_requested end,
      federation_sanction_status = case when p_changes ? 'federation_id' then
        case when edited.federation_id is not null then 'pending' else 'not_requested' end else original.federation_sanction_status end,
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

  return (select jsonb_build_object('id',c.id,'visible',c.is_visible,'status',c.sanction_status)
    from public.calendar c where c.id = p_event_id);
end;
$$;

revoke all on function public.update_native_organisation_event(uuid,bigint,jsonb,jsonb,jsonb,boolean,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.update_native_organisation_event(uuid,bigint,jsonb,jsonb,jsonb,boolean,text,boolean)
  to authenticated;

notify pgrst, 'reload schema';
