-- Archive proof stays with the public reader. Staff see its result and the
-- independent state of the exact capture job, never the private payload.
create function private.admin_rankedin_player_history_capture(p_player_id bigint, p_rankedin_id text)
returns jsonb language sql stable set search_path = '' as $$
  with target as (
    select p.id, identity.data->>'internal_id' as internal_id
    from public.players p
    join public.players_public listed on listed.id = p.id
    left join private.rankedin_history_records identity
      on identity.kind = 'player' and identity.record_key = p_rankedin_id
      and identity.data->'player_ids' = jsonb_build_array(p_rankedin_id)
      and jsonb_typeof(identity.data->'internal_id') = 'string'
      and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
      and pg_input_is_valid(identity.data->>'internal_id','bigint')
    where p.id = p_player_id and p.id > 0 and p.approved is true and p.account_type = 'player'
      and p.rankedin_id is not null and upper(btrim(p.rankedin_id)) = p_rankedin_id
      and p_rankedin_id ~ '^R[0-9]{9}$'
      and not exists (
        select 1 from public.players duplicate
        where duplicate.id <> p.id and duplicate.approved is true and duplicate.account_type = 'player'
          and duplicate.rankedin_id is not null and upper(btrim(duplicate.rankedin_id)) = p_rankedin_id
      )
  ), expected_job as (
    select t.*, case when t.internal_id is null then 'profile' else 'matches' end as stage,
      case when t.internal_id is null then 'player' else 'player_matches' end as kind,
      case when t.internal_id is null then 'player:' || p_rankedin_id
        else 'player_matches:' || p_rankedin_id || ':' || t.internal_id end as job_key,
      jsonb_strip_nulls(jsonb_build_object('player_id', p_rankedin_id, 'internal_id', t.internal_id)) as args
    from target t
  )
  select jsonb_build_object(
    'internalId', e.internal_id,
    'reviewToken', encode(sha256(convert_to(jsonb_build_array(
      auth.uid(), auth.jwt()->>'session_id', e.id, p_rankedin_id, e.internal_id,
      receipt.data#>>'{publication,snapshotId}', receipt.last_seen_at
    )::text, 'UTF8')), 'hex'),
    'captureStage', e.stage,
    'captureStatus', case
      when j.job_key is null then 'idle'
      when j.kind <> e.kind or j.args <> e.args or not j.enabled then 'blocked'
      when j.lease_id is not null and j.lease_until > now() then 'running'
      when j.attempts > 0 or (j.issue = 'rate_limited' and j.next_attempt_at > now()) then 'retry'
      when j.next_attempt_at <= now() then 'queued'
      when j.issue is not null then 'gap'
      when j.completed_at is not null then 'complete'
      else 'queued'
    end,
    'captureIssue', case when j.kind = e.kind and j.args = e.args and j.enabled then
      case when j.issue in (
        'profile_identity_unverified', 'player_match_feed_placeholder', 'player_match_id_unavailable',
        'player_match_total_missing', 'player_match_total_inconsistent', 'player_match_rows_unverified',
        'player_match_identity_unverified', 'player_match_career_incomplete', 'player_match_profile_unavailable',
        'player_match_cursor_incomplete', 'source_network', 'source_unavailable', 'rate_limited',
        'malformed_source', 'repeated_source_page', 'incomplete_source_page'
      ) or j.issue ~ '^source_http_[1-5][0-9]{2}$' then j.issue
      when j.issue is not null then 'capture_issue' end
    end,
    'captureAt', case when j.kind = e.kind and j.args = e.args and j.enabled then j.completed_at end
  )
  from expected_job e
  left join private.rankedin_history_jobs j on j.job_key = e.job_key
  left join private.rankedin_history_records receipt on receipt.kind = 'player'
    and receipt.record_key = 'published-player-matches:' || p_rankedin_id || ':' || e.internal_id
$$;

-- The older cache is optional. Even a usable first page does not prove archive completeness.
create function private.admin_rankedin_player_history_legacy(p_rankedin_id text)
returns table(legacy_matches integer, legacy_past_updated_at timestamptz)
language plpgsql stable set search_path = '' as $$
begin
  if p_rankedin_id is null or p_rankedin_id !~ '^R[0-9]{9}$' or to_regclass('public.player_matches') is null then
    return;
  end if;

  return query select jsonb_array_length(past.matches),
    case when c.past_matches_updated_at <= now() then c.past_matches_updated_at end
  from public.player_matches c
  cross join lateral (
    select case when jsonb_typeof(c.past_matches) = 'array' then c.past_matches else '[]'::jsonb end as matches
  ) past
  where c.rankedin_id = p_rankedin_id and past.matches <> '[]'::jsonb and not exists (
    select from jsonb_array_elements(past.matches) m(value)
    where jsonb_typeof(m.value#>'{Info,EventName}') is distinct from 'string'
      or lower(regexp_replace(m.value#>>'{Info,EventName}', '^[[:space:]]+|[[:space:]]+$', '', 'g')) in ('', 'eventname')
  );
end
$$;

create function public.admin_preview_rankedin_player_history(
  p_search text default null, p_status text default null, p_page integer default 1, p_page_size integer default 25
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  search text := lower(btrim(coalesce(p_search, '')));
  report jsonb;
begin
  if private.permission_actor_active() is distinct from true or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'Current platform super-admin access is required.' using errcode = '42501';
  end if;
  if char_length(search) > 160 or coalesce(p_status, 'all') not in (
    'all', 'verified', 'missing_link', 'invalid_link', 'shared_link', 'unavailable'
  ) or p_page is null or p_page < 1 or p_page_size is null or p_page_size not between 1 and 100 then
    raise exception 'Choose a valid player history search and page.' using errcode = '22023';
  end if;

  with approved as materialized (
    select p.id, coalesce(nullif(btrim(p.name), ''), 'Player #' || p.id) as display_name,
      nullif(upper(btrim(p.rankedin_id)), '') as rankedin_id
    from public.players p
    where p.approved is true and p.account_type = 'player'
  ), links as (
    select rankedin_id, count(*) as owners from approved
    where rankedin_id ~ '^R[0-9]{9}$'
    group by rankedin_id
  ), listed as (
    select a.id, a.display_name,
      case when links.owners is not null then a.rankedin_id end as rankedin_id,
      case when a.rankedin_id is null then 'missing_link'
        when links.owners is null then 'invalid_link'
        when links.owners > 1 then 'shared_link' end as link_blocker
    from approved a
    join public.players_public visible on visible.id = a.id
    left join links on links.rankedin_id = a.rankedin_id
    where a.id > 0 and (search = '' or strpos(lower(a.display_name), search) > 0
      or a.id::text = search or strpos(lower(links.rankedin_id), search) > 0)
  ), verified as materialized (
    select l.*,
      -- An exhausted page returns only receipt metadata. The reader still verifies the entire edition.
      case when l.link_blocker is null then public.get_public_player_rankedin_match_history(l.id, l.rankedin_id, 10000, 1)
      end as receipt
    from listed l
  ), reviewed as materialized (
    select v.*, legacy.legacy_matches, legacy.legacy_past_updated_at,
      coalesce(v.link_blocker, case when v.receipt is not null then 'verified' else 'unavailable' end) as status
    from verified v
    left join lateral private.admin_rankedin_player_history_legacy(
      case when v.link_blocker is null then v.rankedin_id end
    ) legacy on true
  ), selected as materialized (
    select * from reviewed r where coalesce(p_status, 'all') = 'all' or r.status = p_status
  ), paged as materialized (
    select * from selected
    order by lower(display_name), id
    offset (p_page::bigint - 1) * p_page_size limit p_page_size
  ), page_details as (
    select p.*,
      case when p.status = 'unavailable' then case when identity.record_key is null then 'profile_unverified'
        when saved.record_key is null then 'archive_missing' else 'archive_unverified' end end as unavailable_reason,
      case when p.link_blocker is null then private.admin_rankedin_player_history_capture(p.id, p.rankedin_id) end as capture
    from paged p
    left join private.rankedin_history_records identity on p.status = 'unavailable'
      and identity.kind = 'player' and identity.record_key = p.rankedin_id
      and identity.data->'player_ids' = jsonb_build_array(p.rankedin_id)
      and jsonb_typeof(identity.data->'internal_id') = 'string'
      and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
      and pg_input_is_valid(identity.data->>'internal_id','bigint')
    left join private.rankedin_history_records saved on saved.kind = 'player'
      and saved.record_key = 'published-player-matches:' || p.rankedin_id || ':' || (identity.data->>'internal_id')
  ), counts as (
    select jsonb_build_object(
      'total', count(*),
      'verified', count(*) filter (where status = 'verified'),
      'missingLink', count(*) filter (where status = 'missing_link'),
      'invalidLink', count(*) filter (where status = 'invalid_link'),
      'sharedLink', count(*) filter (where status = 'shared_link'),
      'unavailable', count(*) filter (where status = 'unavailable')
    ) as summary,
    jsonb_build_object(
      'verifiedWithMatches', count(*) filter (where (receipt->>'total')::integer > 0),
      'verifiedZero', count(*) filter (where receipt->'total' = '0'::jsonb),
      'legacyOnly', count(*) filter (where status = 'unavailable' and legacy_matches is not null),
      'legacyFreshWithin7Days', count(*) filter (where status = 'unavailable' and legacy_matches is not null
        and legacy_past_updated_at between now() - interval '7 days' and now()),
      'lastLegacyPastRefresh', max(legacy_past_updated_at) filter (where status = 'unavailable'
        and legacy_matches is not null and legacy_past_updated_at <= now())
    ) as evidence from reviewed
  )
  select jsonb_build_object('page', p_page, 'pageSize', p_page_size, 'summary', counts.summary,
    'evidence', counts.evidence, 'total', (select count(*) from selected), 'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'playerId', p.id::text, 'displayName', p.display_name, 'rankedinId', p.rankedin_id, 'status', p.status,
        'verifiedMatches', p.receipt->'total', 'verifiedAt', p.receipt->>'updatedAt',
        'legacyMatches', p.legacy_matches, 'legacyPastUpdatedAt', p.legacy_past_updated_at,
        'unavailableReason', p.unavailable_reason,
        'captureStage', p.capture->>'captureStage', 'captureStatus', p.capture->>'captureStatus',
        'captureIssue', p.capture->>'captureIssue', 'captureAt', p.capture->>'captureAt',
        'reviewToken', p.capture->>'reviewToken'
      ) order by lower(p.display_name), p.id)
      from page_details p
    ), '[]'::jsonb)) into report from counts;
  return report;
end
$$;

revoke all on function private.admin_rankedin_player_history_capture(bigint,text), private.admin_rankedin_player_history_legacy(text),
  public.admin_preview_rankedin_player_history(text,text,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_preview_rankedin_player_history(text,text,integer,integer) to authenticated;
notify pgrst, 'reload schema';
