-- Keep the existing coach profile calls compatible with installed app versions.
alter table public.coach_applications
  add column if not exists gallery_photo_paths text[] not null default '{}';

create or replace function private.get_my_coach_profile()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', coach.id, 'player_id', link.player_id::text,
    'full_name', coalesce(nullif(btrim(coach.full_name), ''), 'Coach'),
    'profile_pic_url', coach.profile_pic_url, 'gallery_photo_paths', coach.gallery_photo_paths,
    'bio', coach.bio, 'city', coach.city, 'coaching_location', coach.coaching_location,
    'contact_number', coach.contact_number, 'website_link', coach.website_link,
    'instagram_link', coach.instagram_link, 'youtube_link', coach.youtube_link
  )
  from private.linked_coach_profile() link
  join public.coach_applications coach on coach.id = link.coach_id;
$$;

create or replace function private.update_my_coach_profile_with_photos(
  p_coach_id uuid, p_changes jsonb, p_add text[], p_remove text[]
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_photos text[];
  next_photos text[];
  photo_path text;
  player_id bigint;
begin
  p_add := coalesce(p_add, '{}'::text[]);
  p_remove := coalesce(p_remove, '{}'::text[]);
  if cardinality(p_add) > 15 or cardinality(p_remove) > 15 then
    raise exception 'A coach gallery supports up to 15 photos' using errcode = '22023';
  end if;

  select coach.gallery_photo_paths, link.player_id into current_photos, player_id
  from private.linked_coach_profile() link
  join public.coach_applications coach on coach.id = link.coach_id
  where coach.id = p_coach_id and coach.status = 'approved'
    and lower(btrim(coach.email)) = link.email
  for update of coach;
  if not found then
    raise exception 'Coach profile unavailable' using errcode = '42501';
  end if;

  foreach photo_path in array p_add loop
    if photo_path is null or photo_path !~ '^[0-9]+/coach_gallery_[a-f0-9-]{36}[.]jpg$'
      or split_part(photo_path, '/', 1) <> player_id::text or not exists (
      select 1 from storage.objects photo
      where photo.bucket_id = 'profile-pics' and photo.name = photo_path
        and photo.owner_id = auth.uid()::text
    ) then
      raise exception 'Coach gallery photo unavailable' using errcode = '22023';
    end if;
  end loop;

  -- Keep concurrent additions and apply retries without duplicating an upload.
  select coalesce(array_agg(photos.url order by photos.first_position), '{}'::text[]) into next_photos
  from (
    select entries.url, min(entries.position) as first_position
    from unnest(array_remove(current_photos, null) || p_add) with ordinality as entries(url, position)
    where not (entries.url = any(array_remove(p_remove, null)))
    group by entries.url
  ) photos;
  if cardinality(next_photos) > 15 then
    raise exception 'A coach gallery supports up to 15 photos' using errcode = '22023';
  end if;

  if p_changes is distinct from '{}'::jsonb then
    perform private.update_my_coach_profile(p_coach_id, p_changes);
  end if;

  update public.coach_applications set gallery_photo_paths = next_photos
  where id = p_coach_id;
  return private.get_my_coach_profile();
end;
$$;

create or replace function public.update_my_coach_profile_with_photos(
  p_coach_id uuid, p_changes jsonb, p_add text[], p_remove text[]
)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.update_my_coach_profile_with_photos(p_coach_id, p_changes, p_add, p_remove);
$$;

revoke all on function private.update_my_coach_profile_with_photos(uuid, jsonb, text[], text[]),
  public.update_my_coach_profile_with_photos(uuid, jsonb, text[], text[])
  from public, anon, authenticated, service_role;
grant execute on function private.update_my_coach_profile_with_photos(uuid, jsonb, text[], text[]),
  public.update_my_coach_profile_with_photos(uuid, jsonb, text[], text[]) to authenticated;

notify pgrst, 'reload schema';
