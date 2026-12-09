-- Select the same public, uniquely linked 4M players as the match archive reader.
-- The stored provider identity is trusted only when it attests this exact link.
create function private.rankedin_match_backfill_players(p_player_ids text[])
returns table (provider_id text, internal_id text)
language plpgsql stable security invoker set search_path = '' as $$
declare
  matched integer;
begin
  if p_player_ids is not null and (
    cardinality(p_player_ids) not between 1 and 25 or array_ndims(p_player_ids) <> 1
    or exists (select from unnest(p_player_ids) id where id is null or id !~ '^R[0-9]{9}$')
    or cardinality(p_player_ids) <> (select count(distinct id) from unnest(p_player_ids) id)
  ) then
    raise exception 'Choose one to 25 distinct exact RankedIn player IDs.' using errcode = '22023';
  end if;

  return query
    with approved as (
      select p.id, upper(btrim(p.rankedin_id)) as source_id
      from public.players p
      where p.approved is true and p.account_type = 'player'
    ), unique_links as (
      select min(a.id) as player_id, a.source_id
      from approved a
      where a.source_id ~ '^R[0-9]{9}$'
        and (p_player_ids is null or a.source_id = any(p_player_ids))
      group by a.source_id having count(*) = 1
    )
    select link.source_id, identity.data->>'internal_id'
    from unique_links link
    join public.players_public listed on listed.id = link.player_id
    left join private.rankedin_history_records identity on identity.kind = 'player'
      and identity.record_key = link.source_id
      and identity.data->'player_ids' = jsonb_build_array(link.source_id)
      and jsonb_typeof(identity.data->'internal_id') = 'string'
      and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
      and pg_input_is_valid(identity.data->>'internal_id', 'bigint')
    where link.player_id > 0;

  get diagnostics matched = row_count;
  if p_player_ids is not null and matched <> cardinality(p_player_ids) then
    raise exception 'Every selected RankedIn ID must have one approved public 4M player.' using errcode = '22023';
  end if;
end $$;

create function public.rankedin_history_seed_player_matches(p_player_ids text[] default null)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  with targets as materialized (
    select * from private.rankedin_match_backfill_players(p_player_ids)
  ), seeded as (
    insert into private.rankedin_history_jobs(job_key, kind, args)
    select case when t.internal_id is null then 'player:' || t.provider_id
        else 'player_matches:' || t.provider_id || ':' || t.internal_id end,
      case when t.internal_id is null then 'player' else 'player_matches' end,
      jsonb_strip_nulls(jsonb_build_object('player_id', t.provider_id, 'internal_id', t.internal_id))
    from targets t
    order by t.provider_id
    on conflict (job_key) do nothing
    returning kind
  )
  select jsonb_build_object(
    'eligible', (select count(*) from targets),
    'profilesQueued', count(*) filter (where kind = 'player'),
    'matchesQueued', count(*) filter (where kind = 'player_matches')
  ) from seeded;
$$;

create function public.rankedin_history_claim_player_matches(p_player_ids text[] default null)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  targets jsonb;
  task jsonb;
begin
  -- Resolve and validate the whole selection before consulting or changing leases.
  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into targets
  from private.rankedin_match_backfill_players(p_player_ids) t;

  with due as (
    select j.job_key
    from jsonb_to_recordset(targets) t(provider_id text, internal_id text)
    join private.rankedin_history_jobs j on j.job_key in (
      'player:' || t.provider_id, 'player_matches:' || t.provider_id || ':' || t.internal_id
    )
    where j.enabled and j.next_attempt_at <= now() and (j.lease_until is null or j.lease_until <= now())
      and ((j.kind = 'player' and j.job_key = 'player:' || t.provider_id
          and j.args = jsonb_build_object('player_id', t.provider_id))
        or (j.kind = 'player_matches' and j.job_key = 'player_matches:' || t.provider_id || ':' || t.internal_id
          and j.args = jsonb_build_object('player_id', t.provider_id, 'internal_id', t.internal_id)))
      and not exists (
        select from private.rankedin_history_jobs cooldown
        where cooldown.enabled and cooldown.issue = 'rate_limited' and cooldown.next_attempt_at > now()
      )
    order by (j.completed_at is not null), j.next_attempt_at, j.job_key
    limit 1 for update of j skip locked
  ), claimed as (
    update private.rankedin_history_jobs j
    set lease_id = gen_random_uuid(), lease_until = now() + interval '12 minutes'
    from due where j.job_key = due.job_key
    returning j.job_key as key, j.kind, j.args, j.cursor_data as cursor, j.lease_id, j.attempts
  )
  select to_jsonb(claimed) into task from claimed;
  return task;
end $$;

revoke all on function private.rankedin_match_backfill_players(text[]),
  public.rankedin_history_seed_player_matches(text[]), public.rankedin_history_claim_player_matches(text[])
  from public, anon, authenticated, service_role;
grant execute on function private.rankedin_match_backfill_players(text[]),
  public.rankedin_history_seed_player_matches(text[]), public.rankedin_history_claim_player_matches(text[])
  to service_role;
notify pgrst, 'reload schema';
