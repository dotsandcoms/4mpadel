-- Exact link parser and payment-contact projection used by Calendar handover.
-- Keep this migration ahead of the first handover routine. The source migrations
-- also contain archive inventory and division move changes with a separate scope.

-- Resolve provider identity once for review and for exact archive requests.
create function private.admin_migration_event_link(
  p_raw_id text,p_raw_url text,p_is_league boolean,p_is_quick boolean
) returns jsonb language sql immutable set search_path='' as $$
  with input as (
    select nullif(btrim(p_raw_id),'') raw_id,nullif(btrim(p_raw_url),'') raw_url
  ), parsed as (
    select i.*,
      case when raw_id ~ '^[1-9][0-9]{0,18}$' and (length(raw_id)<19 or raw_id<='9223372036854775807')
        then raw_id end id,
      regexp_match(raw_url,'^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?(tournament|teamleague|clubleague)/([1-9][0-9]{0,18})(?:[/?#]|$)','i') url
    from input i
  ), classified as (
    select p.*,case lower((url)[1]) when 'teamleague' then 'team_league' when 'clubleague' then 'club_league'
      when 'tournament' then 'tournament' end url_type,
      case when length((url)[2])<19 or (url)[2]<='9223372036854775807' then (url)[2] end url_id
    from parsed p
  )
  select jsonb_build_object('providerId',coalesce(id,url_id),'eventType',case
      when p_is_quick is true then 'quick_event'
      when url_type is not null then url_type
      when p_is_league is true then 'team_league'
      else 'tournament' end,
    'conflict', (raw_id is not null and id is null) or (raw_url is not null and url_id is null)
      or (id is not null and url_id is not null and id<>url_id)
      or (url_type is not null and p_is_league is not null and p_is_league<>(url_type in ('team_league','club_league')))
      or (p_is_quick is true and coalesce(id,url_id) is not null))
  from classified;
$$;
revoke all on function private.admin_migration_event_link(text,text,boolean,boolean) from public,anon,authenticated,service_role;

create function private.host_division_move_checkout_contacts(p_event bigint,p_metadata jsonb)
returns table(event_key text,division_key text,division_name text,email text)
language sql stable set search_path='' as $$
  select coalesce(nullif(item->>'event_id',''),p_event::text),nullif(item->>'division_id',''),
    nullif(lower(btrim(item->>'division')),''),nullif(lower(btrim(item->>'email')),'')
  from (
    select value item from jsonb_array_elements(case when jsonb_typeof(p_metadata->'registration_rows')='array'
      then p_metadata->'registration_rows' else '[]'::jsonb end)
    union
    select value from jsonb_array_elements(case when jsonb_typeof(p_metadata->'covers')='array'
      then p_metadata->'covers' else '[]'::jsonb end) where value->>'type'='entry'
  ) reviewed
$$;
revoke all on function private.host_division_move_checkout_contacts(bigint,jsonb)
  from public,anon,authenticated,service_role;
