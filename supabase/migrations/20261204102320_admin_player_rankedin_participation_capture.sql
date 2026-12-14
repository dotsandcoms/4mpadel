alter table private.rankedin_history_jobs add column participation_review_requested_at timestamptz;

-- Past Events and Matches have separate editions and capture jobs.
create function private.admin_rankedin_participation_capture(p_player bigint, p_provider_id text)
returns table (
  stage text, internal_id text, job_key text, job_kind text, job_args jsonb,
  capture_status text, capture_issue text, capture_at timestamptz, review_token text, has_priority boolean
) language sql stable set search_path = '' as $$
  with target as (
    select p.id, identity.data->>'internal_id' as internal_id
    from public.players p
    join public.players_public listed on listed.id = p.id
    left join private.rankedin_history_records identity on identity.kind = 'player'
      and identity.record_key = p_provider_id and identity.data->'player_ids'=jsonb_build_array(p_provider_id)
        and jsonb_typeof(identity.data->'internal_id') = 'string'
      and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
      and pg_input_is_valid(identity.data->>'internal_id', 'bigint')
    where p.id = p_player and p.id > 0 and p.approved is true and p.account_type = 'player'
      and p_provider_id ~ '^R[0-9]{9}$' and upper(btrim(p.rankedin_id)) = p_provider_id
      and not exists (
        select from public.players duplicate
        where duplicate.id <> p.id and duplicate.approved is true and duplicate.account_type = 'player'
          and upper(btrim(duplicate.rankedin_id)) = p_provider_id
      )
  ), expected as (
    select t.*,
      case when t.internal_id is null then 'profile' else 'participation' end as stage,
      case when t.internal_id is null then 'player' else 'participation' end as kind,
      case when t.internal_id is null then 'player:' || p_provider_id
        else 'participation:' || p_provider_id || ':' || t.internal_id end as job_key,
      jsonb_strip_nulls(jsonb_build_object('player_id', p_provider_id, 'internal_id', t.internal_id)) as args
    from target t
  ), reviewed as (
    select e.*, receipt.data#>>'{publication,snapshotId}' as snapshot_id, receipt.last_seen_at,
      j.completed_at, j.issue,
      j.participation_review_requested_at is not null
        and (j.completed_at is null or j.participation_review_requested_at > j.completed_at) as has_priority,
      case
        when j.job_key is null then 'idle'
        when j.kind <> e.kind or j.args <> e.args or not j.enabled then 'blocked'
        when j.lease_until > now() then 'running'
        when j.attempts > 0 or (j.issue = 'rate_limited' and j.next_attempt_at > now()) then 'retry'
        when j.next_attempt_at <= now() or j.cursor_data <> '{}'::jsonb or j.completed_at is null then 'queued'
        when j.issue is not null then 'gap'
        else 'complete'
      end as status
    from expected e
    left join private.rankedin_history_jobs j on j.job_key = e.job_key
    left join private.rankedin_history_records receipt on receipt.kind = 'player'
      and receipt.record_key = 'published-player-participation:' || p_provider_id || ':' || e.internal_id
  )
  select r.stage, r.internal_id, r.job_key, r.kind, r.args, r.status,
    case when r.status <> 'blocked' then
      case when r.issue in (
        'profile_identity_unverified', 'player_participation_cursor_incomplete',
        'player_participation_total_missing', 'player_participation_total_inconsistent',
        'player_participation_rows_unverified', 'player_participation_duplicate_event',
        'player_participation_identity_unverified', 'player_participation_profile_unavailable',
        'event_type_unavailable', 'source_network', 'source_unavailable', 'rate_limited',
        'malformed_source', 'repeated_source_page', 'incomplete_source_page'
      ) or r.issue ~ '^source_http_[1-5][0-9]{2}$' then r.issue
      when r.issue is not null then 'capture_issue' end
    end,
    case when r.status <> 'blocked' then r.completed_at end,
    -- A queue/lease transition leaves the exact review usable for duplicate requests.
    case when r.status <> 'blocked' then encode(sha256(convert_to(jsonb_build_array(
      'player-participation-capture', auth.uid(), auth.jwt()->>'session_id', r.id,
      p_provider_id, r.internal_id, r.snapshot_id, extract(epoch from r.last_seen_at), extract(epoch from r.completed_at)
    )::text, 'UTF8')), 'hex') end,
    r.has_priority
  from reviewed r;
$$;

create function public.review_admin_player_participation_capture(p_player bigint, p_expected_provider_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  target record;
  verified jsonb;
begin
  if private.permission_actor_active() is distinct from true or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A platform administrator session is required.' using errcode = '42501';
  end if;
  if p_player is null or p_player < 1 or coalesce(p_expected_provider_id, '') !~ '^R[0-9]{9}$' then
    raise exception 'Choose an exact player and RankedIn ID for the Past Events review.' using errcode = '22023';
  end if;

  select * into target from private.admin_rankedin_participation_capture(p_player, p_expected_provider_id);
  if not found then
    raise exception 'The player no longer has this unique approved RankedIn link.' using errcode = '40001';
  end if;
  -- The public reader verifies the full edition even when the requested page is empty.
  verified := public.get_public_player_rankedin_participation(p_player, p_expected_provider_id, 10000, 1);
  return jsonb_build_object(
    'playerId', p_player::text, 'providerId', p_expected_provider_id, 'stage', target.stage,
    'captureStatus', target.capture_status, 'captureIssue', target.capture_issue, 'captureAt', target.capture_at,
    'reviewToken', case when not target.has_priority then target.review_token end,
    'verifiedEvents', verified->'total', 'verifiedAt', verified->>'updatedAt'
  );
end;
$$;

create function public.request_admin_player_participation_capture(
  p_player bigint, p_expected_provider_id text, p_review_token text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  target record;
  existing private.rankedin_history_jobs;
  inserted boolean := false;
  current_review_token text;
  has_priority boolean;
  requested_at timestamptz;
  request_status text;
begin
  if private.permission_actor_active() is distinct from true or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A platform administrator session is required.' using errcode = '42501';
  end if;
  if p_player is null or p_player < 1 or coalesce(p_expected_provider_id, '') !~ '^R[0-9]{9}$'
    or coalesce(p_review_token, '') !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the exact player and RankedIn ID before requesting Past Events capture.' using errcode = '22023';
  end if;

  -- Keep the exact approved link and its uniqueness fixed during the request.
  lock table public.players in share mode nowait;
  -- The profile worker takes this lock before publishing the identity or seeding child jobs.
  perform 1 from private.rankedin_history_jobs where job_key = 'player:' || p_expected_provider_id for update nowait;

  select * into target from private.admin_rankedin_participation_capture(p_player, p_expected_provider_id);
  if target.review_token is distinct from p_review_token then
    raise exception 'The Past Events source or capture job has changed. Review the player again.' using errcode = '40001';
  end if;

  select j.* into existing from private.rankedin_history_jobs j where j.job_key = target.job_key for update nowait;
  requested_at := clock_timestamp();
  if not found then
    -- Resolve any competing queue insert before acquiring archive record locks.
    insert into private.rankedin_history_jobs (job_key, kind, args, participation_review_requested_at)
    values (target.job_key, target.job_kind, target.job_args, requested_at)
    on conflict (job_key) do nothing;
    inserted := found;
    if not inserted then
      select j.* into existing from private.rankedin_history_jobs j where j.job_key = target.job_key for update nowait;
      if not found then
        raise exception 'The Past Events capture job has changed. Review the player again.' using errcode = '40001';
      end if;
    end if;
  end if;

  -- Re-read the review after taking locks in the same order as the worker.
  perform 1 from private.rankedin_history_records r where r.kind = 'player'
    and (r.record_key = p_expected_provider_id
      or r.record_key = 'published-player-participation:' || p_expected_provider_id || ':' || target.internal_id)
    order by r.record_key for share nowait;
  select r.review_token, r.has_priority into current_review_token, has_priority
  from private.admin_rankedin_participation_capture(p_player, p_expected_provider_id) r;
  if current_review_token is distinct from p_review_token then
    raise exception 'The Past Events source or capture job has changed. Review the player again.' using errcode = '40001';
  end if;

  if inserted then
    request_status := 'queued';
  elsif existing.lease_until > requested_at then
    request_status := 'running';
  elsif has_priority or existing.attempts > 0 or existing.cursor_data <> '{}'::jsonb or existing.issue = 'rate_limited' then
    request_status := 'already_queued';
  else
    -- Promote the confirmed job. Preserve its receipt and any earlier due time.
    update private.rankedin_history_jobs
    set participation_review_requested_at = requested_at, next_attempt_at = least(next_attempt_at, now())
    where job_key = target.job_key;
    request_status := 'queued';
  end if;

  return jsonb_build_object('playerId', p_player::text, 'providerId', p_expected_provider_id, 'stage', target.stage,
    'status', request_status, 'requestedAt', requested_at);
exception when lock_not_available then
  raise exception 'The Past Events source is being updated. Review the player again.' using errcode = '40001';
end;
$$;

revoke all on function private.admin_rankedin_participation_capture(bigint, text),
  public.review_admin_player_participation_capture(bigint, text),
  public.request_admin_player_participation_capture(bigint, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.review_admin_player_participation_capture(bigint, text),
  public.request_admin_player_participation_capture(bigint, text, text) to authenticated;
notify pgrst, 'reload schema';
