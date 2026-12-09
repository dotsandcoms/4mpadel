-- Use the same approved listing and verified email match as coach messaging.
-- A stale session or an ambiguous account, player or approved listing cannot edit.
create function private.linked_coach_profile()
returns table (coach_id uuid, player_id bigint, email text)
language sql stable security definer set search_path = '' as $$
  select listing.id, player.id, lower(btrim(account.email))
  from auth.users account
  cross join lateral (
    select min(p.id) as id from public.players p
    where lower(btrim(p.email)) = lower(btrim(account.email))
    having count(*) = 1
  ) player
  join public.players_public published on published.id = player.id
  cross join lateral (
    select (array_agg(c.id))[1] as id from public.coach_applications c
    where lower(btrim(c.email)) = lower(btrim(account.email)) and c.status = 'approved'
    having count(*) = 1
  ) listing
  where account.id = auth.uid()
    and account.email_confirmed_at is not null and account.deleted_at is null
    and not coalesce(account.is_anonymous, false)
    and (account.banned_until is null or account.banned_until <= now())
    and nullif(btrim(account.email), '') is not null
    and lower(btrim(account.email)) = lower(btrim(auth.jwt()->>'email'))
    and not exists (
      select 1 from auth.users other
      where other.id <> account.id and lower(btrim(other.email)) = lower(btrim(account.email))
        and other.email_confirmed_at is not null and other.deleted_at is null
        and not coalesce(other.is_anonymous, false)
        and (other.banned_until is null or other.banned_until <= now())
    )
    and exists (
      select 1 from auth.sessions session
      where session.user_id = account.id and session.id::text = auth.jwt()->>'session_id'
        and (session.not_after is null or session.not_after > now())
    );
$$;

create function private.get_my_coach_profile()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', coach.id, 'player_id', link.player_id::text,
    'full_name', coalesce(nullif(btrim(coach.full_name), ''), 'Coach'),
    'profile_pic_url', coach.profile_pic_url,
    'bio', coach.bio, 'city', coach.city, 'coaching_location', coach.coaching_location,
    'contact_number', coach.contact_number, 'website_link', coach.website_link,
    'instagram_link', coach.instagram_link, 'youtube_link', coach.youtube_link
  )
  from private.linked_coach_profile() link
  join public.coach_applications coach on coach.id = link.coach_id;
$$;

create function private.update_my_coach_profile(p_coach_id uuid, p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  link record;
  profile_field text;
  new_value jsonb;
  field_value text;
  limit_chars integer;
  photo_path text;
  saved jsonb;
begin
  select * into link from private.linked_coach_profile();
  if not found or p_coach_id is distinct from link.coach_id then
    raise exception 'Coach profile unavailable' using errcode = '42501';
  end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes = '{}'::jsonb then
    raise exception 'No coaching details supplied' using errcode = '22023';
  end if;

  for profile_field, new_value in select key, value from jsonb_each(p_changes) loop
    limit_chars := case profile_field
      when 'bio' then 4000
      when 'city' then 120
      when 'coaching_location' then 1000
      when 'contact_number' then 40
      when 'website_link' then 2048
      when 'instagram_link' then 2048
      when 'youtube_link' then 2048
      when 'profile_pic_url' then 2048
    end;
    if limit_chars is null or jsonb_typeof(new_value) not in ('string', 'null') then
      raise exception 'Invalid coaching field' using errcode = '22023';
    end if;

    field_value := p_changes->>profile_field;
    if char_length(field_value) > limit_chars then
      raise exception 'Coaching field is too long' using errcode = '22023';
    end if;
    if profile_field in ('website_link', 'instagram_link', 'youtube_link')
      and field_value !~* '^https?://[a-z0-9.-]+(:[0-9]{1,5})?([/?#][^[:space:]]*)?$' then
      raise exception 'Enter a valid web link' using errcode = '22023';
    end if;
    if profile_field = 'contact_number' and (
      field_value !~ '^[+0-9 .()-]+$'
      or regexp_replace(field_value, '[ .()-]', '', 'g') !~ '^\+?[0-9]{7,15}$'
    ) then
      raise exception 'Enter a valid contact number' using errcode = '22023';
    end if;
    if profile_field = 'profile_pic_url' and field_value is not null then
      photo_path := (regexp_match(field_value,
        '^https?://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?/storage/v1/object/public/profile-pics/([0-9]+/coach_[a-f0-9-]{36}[.]jpg)$'))[1];
      if photo_path is null or split_part(photo_path, '/', 1) <> link.player_id::text
        or not exists (
          select 1 from storage.objects photo where photo.bucket_id = 'profile-pics'
            and photo.name = photo_path and photo.owner_id = auth.uid()::text
        ) then
        raise exception 'Coach photo unavailable' using errcode = '22023';
      end if;
    end if;
  end loop;

  -- Apply only supplied fields so overlapping saves preserve unrelated edits.
  update public.coach_applications coach set
    bio = case when p_changes ? 'bio' then p_changes->>'bio' else coach.bio end,
    city = case when p_changes ? 'city' then p_changes->>'city' else coach.city end,
    coaching_location = case when p_changes ? 'coaching_location' then p_changes->>'coaching_location' else coach.coaching_location end,
    contact_number = case when p_changes ? 'contact_number' then p_changes->>'contact_number' else coach.contact_number end,
    website_link = case when p_changes ? 'website_link' then p_changes->>'website_link' else coach.website_link end,
    instagram_link = case when p_changes ? 'instagram_link' then p_changes->>'instagram_link' else coach.instagram_link end,
    youtube_link = case when p_changes ? 'youtube_link' then p_changes->>'youtube_link' else coach.youtube_link end,
    profile_pic_url = case when p_changes ? 'profile_pic_url' then p_changes->>'profile_pic_url' else coach.profile_pic_url end
  where coach.id = link.coach_id and coach.status = 'approved'
    and lower(btrim(coach.email)) = link.email;
  if not found then
    raise exception 'Coach profile unavailable' using errcode = '42501';
  end if;

  saved := private.get_my_coach_profile();
  if saved is null or saved->>'id' <> p_coach_id::text then
    raise exception 'Coach profile unavailable' using errcode = '42501';
  end if;
  return saved;
end;
$$;

create function public.get_my_coach_profile()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.get_my_coach_profile();
$$;

create function public.update_my_coach_profile(p_coach_id uuid, p_changes jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.update_my_coach_profile(p_coach_id, p_changes);
$$;

revoke all on function private.linked_coach_profile(), private.get_my_coach_profile(),
  private.update_my_coach_profile(uuid, jsonb), public.get_my_coach_profile(),
  public.update_my_coach_profile(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function private.get_my_coach_profile(), private.update_my_coach_profile(uuid, jsonb),
  public.get_my_coach_profile(), public.update_my_coach_profile(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
