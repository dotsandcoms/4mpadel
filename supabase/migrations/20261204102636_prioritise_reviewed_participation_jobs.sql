create or replace function public.rankedin_history_claim()
returns jsonb language sql security invoker set search_path = '' as $$
  with due as (
    select j.job_key
    from private.rankedin_history_jobs j
    left join private.rankedin_history_jobs profile on j.kind = 'participation'
      and profile.job_key = 'player:' || (j.args->>'player_id')
      and profile.kind = 'player' and profile.enabled
      and profile.args = jsonb_build_object('player_id', j.args->>'player_id')
      and profile.completed_at >= profile.participation_review_requested_at
      and profile.issue is null
    left join private.rankedin_history_records identity on profile.job_key is not null
      and identity.kind = 'player' and identity.record_key = j.args->>'player_id'
      and identity.last_seen_at >= profile.participation_review_requested_at
      and jsonb_typeof(identity.data->'internal_id') = 'string'
      and identity.data->>'internal_id' = j.args->>'internal_id'
      and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
      and pg_input_is_valid(identity.data->>'internal_id', 'bigint')
      and j.job_key = 'participation:' || (j.args->>'player_id') || ':' || (j.args->>'internal_id')
      and j.args = jsonb_build_object('player_id', j.args->>'player_id', 'internal_id', j.args->>'internal_id')
    cross join lateral (
      select
        coalesce(j.kind = 'clubleague' and j.job_key = 'clubleague:publication:' || (j.args->>'event_id')
          and j.args = private.rankedin_club_league_publication_args(j.args->>'event_id'), false) as club_publication,
        case when j.completed_at is null or j.completed_at < j.participation_review_requested_at
          then j.participation_review_requested_at end as directly_reviewed_at,
        -- A reviewed profile refresh also covers its exact current Past Events feed.
        case when identity.record_key is not null
          and (j.completed_at is null or j.completed_at < profile.participation_review_requested_at)
          then profile.participation_review_requested_at end as profile_reviewed_at
    ) priority
    where j.enabled and (j.lease_until is null or j.lease_until <= now())
      and (j.next_attempt_at <= now() or (priority.profile_reviewed_at is not null
        and j.attempts = 0 and j.cursor_data = '{}'::jsonb and j.issue is distinct from 'rate_limited'))
      and (j.kind <> 'clubleague' or priority.club_publication
        or (j.job_key not like 'clubleague:publication:%' and j.args->'publication' is distinct from 'true'::jsonb))
      and not exists (
        select 1 from private.rankedin_history_jobs x
        where x.enabled and x.issue = 'rate_limited' and x.next_attempt_at > now()
      )
    order by case when priority.club_publication or (
        j.kind = 'tournament' and j.args->>'event_id' ~ '^[1-9][0-9]*$'
        and j.job_key = 'tournament:publication:' || (j.args->>'event_id')
        and j.args = jsonb_build_object('event_id', j.args->>'event_id',
          'event_key', 'tournament:' || (j.args->>'event_id'), 'publication', true)
      ) or (
        j.kind = 'teamleague' and j.job_key = 'teamleague:publication:940:12616'
        and j.args = '{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}'::jsonb
      ) then 0 else 1 end,
      least(priority.directly_reviewed_at, priority.profile_reviewed_at) nulls last,
      (j.completed_at is not null), j.next_attempt_at, j.job_key
    limit 1 for update of j skip locked
  ), claimed as (
    update private.rankedin_history_jobs j
    set lease_id = gen_random_uuid(), lease_until = now() + interval '12 minutes'
    from due where j.job_key = due.job_key
    returning j.job_key as key, j.kind, j.args, j.cursor_data as cursor, j.lease_id, j.attempts
  )
  select to_jsonb(claimed) from claimed;
$$;
