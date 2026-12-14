-- Parse the exact Calendar provider link for the standalone Past Events reader.
create function private.past_events_calendar_rankedin_link(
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
revoke all on function private.past_events_calendar_rankedin_link(text,text,boolean,boolean) from public,anon,authenticated,service_role;

-- Read a complete provider edition through the current public player and event
-- visibility rules. The archive and its writer remain private.
create function public.get_public_player_rankedin_participation(
  p_player_id bigint, p_rankedin_id text, p_offset integer default 0, p_limit integer default 100
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  snapshot jsonb;
  stamp timestamptz;
  provider_player text;
  archived_total integer;
  today date := (now() at time zone 'Africa/Johannesburg')::date;
  today_iso text := to_char(today,'YYYY-MM-DD');
  result jsonb;
  handed_over text[] := '{}'::text[];
begin
  if p_player_id is null or p_player_id<1 or p_rankedin_id is null or p_rankedin_id !~ '^R[0-9]{9}$'
    or p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 100 then return null; end if;

  select history.data->'publication',history.last_seen_at,identity.data->>'internal_id'
    into snapshot,stamp,provider_player
  from public.players p
  join public.players_public listed on listed.id=p.id
  join private.rankedin_history_records identity on identity.kind='player' and identity.record_key=p_rankedin_id
    and identity.data->'player_ids'=jsonb_build_array(p_rankedin_id)
    and jsonb_typeof(identity.data->'internal_id')='string'
    and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$' and pg_input_is_valid(identity.data->>'internal_id','bigint')
  join private.rankedin_history_records history on history.kind='player'
    and history.record_key='published-player-participation:'||p_rankedin_id||':'||(identity.data->>'internal_id')
    and history.data#>'{publication,internalId}'=identity.data->'internal_id'
  where p.id=p_player_id and p.approved is true and p.account_type='player'
    and upper(btrim(p.rankedin_id))=p_rankedin_id
    and not exists (
      select from public.players duplicate
      where duplicate.id<>p.id and duplicate.approved is true and duplicate.account_type='player'
        and upper(btrim(duplicate.rankedin_id))=p_rankedin_id
    );

  if snapshot->'version' is distinct from '1'::jsonb
    or snapshot->'providerId' is distinct from to_jsonb(p_rankedin_id)
    or snapshot->>'coverage' is distinct from 'complete-provider-feed'
    or coalesce(snapshot->>'snapshotId','') !~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
    or coalesce(snapshot->>'capturedAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
    or not pg_input_is_valid(snapshot->>'capturedAt','timestamptz') or not isfinite(stamp)
    or jsonb_typeof(snapshot->'events') is distinct from 'array' then return null; end if;
  archived_total:=jsonb_array_length(snapshot->'events');
  if snapshot->'total' is distinct from to_jsonb(archived_total) or archived_total>10000 then return null; end if;
  if archived_total<>(
    select count(distinct (item->>'kind',item->>'providerId'))
    from jsonb_array_elements(snapshot->'events') item
    where item->>'kind' in ('tournament','teamleague','clubleague')
      and jsonb_typeof(item->'providerId')='string' and item->>'providerId' ~ '^[1-9][0-9]{0,18}$'
      and pg_input_is_valid(item->>'providerId','bigint')
      and jsonb_typeof(item->'name')='string' and char_length(btrim(item->>'name')) between 1 and 250
      and btrim(item->>'name') !~* '^(event[[:space:]]*name|name)$'
      and item->>'startDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and (item->>'startDate') collate "C">='0002-01-01' and pg_input_is_valid(item->>'startDate','date')
      and (item->>'endDate' is null or (item->>'endDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        and pg_input_is_valid(item->>'endDate','date') and (item->>'endDate') collate "C">=item->>'startDate'))
      and (item->>'poolId' is null or (jsonb_typeof(item->'poolId')='string'
        and item->>'poolId' ~ '^[1-9][0-9]{0,18}$' and pg_input_is_valid(item->>'poolId','bigint')))
      and (item->>'state' is null or (jsonb_typeof(item->'state')='number' and item->>'state' ~ '^[0-9]+$'
        and pg_input_is_valid(item->>'state','integer')))
  ) then return null; end if;

  -- The standalone archive does not install Calendar handover. Where the
  -- handover ledger is installed, its exact tournament source stays retired.
  if to_regclass('private.event_competition_handovers') is not null then
    select coalesce(array_agg(h.provider_id),'{}'::text[]) into handed_over
    from private.event_competition_handovers h
    where h.provider_id=any(array(
      select item->>'providerId' from jsonb_array_elements(snapshot->'events') item
      where item->>'kind'='tournament'
    ));
  end if;

  with archived as materialized (
    select item,ordinality,item->>'kind' kind,item->>'providerId' provider_id
    from jsonb_array_elements(snapshot->'events') with ordinality event(item,ordinality)
    where (item->>'startDate') collate "C"<today_iso
      and ((item->>'endDate') collate "C"<today_iso or item->>'endDate' is null)
      -- RankedIn EventStates uses 4 for Finished; an explicit nonterminal
      -- state takes precedence over a date that has passed.
      and (item->>'state' is null or item->'state'='4'::jsonb)
  ), calendar_links as materialized (
    select c.id, btrim(c.rankedin_id::text) id_only,
      url_link.value->>'providerId' url_id, replace(url_link.value->>'eventType','_','') url_kind,
      c.is_league, c.is_quick_event,
      combined.value->'conflict'='false'::jsonb
        and (c.is_league is distinct from true or url_link.value->>'providerId' is not null)
        and c.id>0 and c.is_visible is distinct from false and c.cancelled_at is null
        and coalesce(c.registration_access,'public')='public' and coalesce(c.sanction_status,'approved')='approved'
        and lower(coalesce(c.event_status,'')) not in ('draft','pending','private','unlisted','withdrawn','cancelled',
          'canceled','archived','live','in_progress','postponed')
        and c.start_date<today and (c.end_date is null or c.end_date<today and c.end_date>=c.start_date) eligible,
      c.end_date<today or lower(coalesce(c.event_status,'')) in ('finished','completed') finished
    from public.calendar c
    cross join lateral (select case when left(btrim(c.rankedin_url),1)='/'
      then 'https://www.rankedin.com'||btrim(c.rankedin_url) else c.rankedin_url end raw_url) url
    cross join lateral (select private.past_events_calendar_rankedin_link(null,url.raw_url,null,false) value) url_link
    cross join lateral (select private.past_events_calendar_rankedin_link(c.rankedin_id::text,url.raw_url,c.is_league,c.is_quick_event) value) combined
    where (c.rankedin_id is not null or c.rankedin_url is not null) and exists(select from archived)
  ), resolved as (
    -- Inspect both references. A conflicting link may leave either identity ambiguous.
    select candidate.kind,candidate.provider_id,count(*) link_count,min(c.id)::text calendar_id,
      bool_and(c.eligible is true) eligible,bool_and(c.finished is true) finished
    from calendar_links c
    cross join lateral (
      select distinct k.kind,k.provider_id from (values
        (c.url_kind,c.url_id),
        (case when c.url_id is not null then c.url_kind end,c.id_only),
        (case when c.is_quick_event is distinct from true and c.is_league is distinct from true
          and (c.url_id is null or c.is_league is false and c.url_kind<>'tournament') then 'tournament' end,c.id_only),
        (case when c.is_quick_event is distinct from true and c.is_league is true
          and (c.url_id is null or c.url_kind='tournament') then 'teamleague' end,c.id_only),
        (case when c.is_quick_event is distinct from true and c.is_league is true
          and (c.url_id is null or c.url_kind='tournament') then 'clubleague' end,c.id_only)
      ) k(kind,provider_id) where k.kind is not null and k.provider_id is not null
    ) candidate
    join archived a on a.kind=candidate.kind and a.provider_id=candidate.provider_id
    group by candidate.kind,candidate.provider_id
  ), visible as (
    select a.*, r.calendar_id,
      row_number() over(order by (a.item->>'startDate') collate "C" desc,a.kind collate "C",a.provider_id collate "C") position
    from archived a left join resolved r using (kind,provider_id)
    where (r.link_count is null or (r.link_count=1 and r.eligible))
      and (r.finished or a.item->>'endDate' is not null or a.item->'state'='4'::jsonb)
      and (a.kind<>'tournament' or not (a.provider_id=any(handed_over)))
  )
  select jsonb_build_object('source','archive','coverage','complete-provider-feed','playerId',p_player_id::text,
    'rankedinId',p_rankedin_id,'providerPlayerId',provider_player,'snapshotId',snapshot->>'snapshotId',
    'updatedAt',stamp,'total',count(*),
    -- Keep pagination pinned to the same public membership and Calendar identities.
    'projectionId',md5(coalesce(string_agg(ordinality::text||':'||coalesce(calendar_id,''),',' order by position),'')),
    'events',coalesce(jsonb_agg(
      jsonb_build_object('providerId',provider_id,'kind',kind,'name',btrim(item->>'name'),
        'startDate',item->>'startDate','endDate',item->>'endDate')
      || jsonb_strip_nulls(jsonb_build_object('poolId',item->>'poolId','calendarId',calendar_id))
      order by position) filter (where position-p_offset between 1 and p_limit),'[]'::jsonb))
    into result from visible;
  return result;
end $$;

revoke all on function public.get_public_player_rankedin_participation(bigint,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_rankedin_participation(bigint,text,integer,integer) to anon,authenticated;
notify pgrst,'reload schema';
