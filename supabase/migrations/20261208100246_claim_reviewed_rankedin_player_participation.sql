-- Keep an explicit Past Events run inside the Admin-reviewed selection.
create function private.rankedin_reviewed_participation_targets(p_player_ids text[])
returns table (provider_id text, job_key text, reviewed_at timestamptz, inherited_at timestamptz)
language plpgsql stable security invoker set search_path='' as $$
declare
  matched integer;
begin
  if p_player_ids is null or cardinality(p_player_ids) not between 1 and 25 or array_ndims(p_player_ids)<>1
    or exists(select from unnest(p_player_ids) id where id is null or id !~ '^R[0-9]{9}$')
    or cardinality(p_player_ids)<>(select count(distinct id) from unnest(p_player_ids) id) then
    raise exception 'Choose one to 25 distinct exact RankedIn player IDs.' using errcode='22023';
  end if;

  return query
    with unique_links as (
      select upper(btrim(p.rankedin_id)) source_id,min(p.id) player_id
      from public.players p where p.approved is true and p.account_type='player'
        and upper(btrim(p.rankedin_id))=any(p_player_ids)
      group by upper(btrim(p.rankedin_id)) having count(*)=1
    ), targets as (
      select l.source_id,identity.data->>'internal_id' internal_id,
        profile.job_key profile_key,profile.participation_review_requested_at profile_review,
        profile.completed_at,profile.issue,profile.enabled,identity.last_seen_at
      from unique_links l
      left join private.rankedin_history_records identity on identity.kind='player' and identity.record_key=l.source_id
        and identity.data->'player_ids'=jsonb_build_array(l.source_id)
        and jsonb_typeof(identity.data->'internal_id')='string'
        and identity.data->>'internal_id' ~ '^[1-9][0-9]{0,18}$'
        and pg_input_is_valid(identity.data->>'internal_id','bigint')
      left join private.rankedin_history_jobs profile on profile.job_key='player:'||l.source_id and profile.kind='player'
        and profile.args=jsonb_build_object('player_id',l.source_id)
        and profile.participation_review_requested_at is not null
      where l.player_id>0 and exists(select from public.players_public p where p.id=l.player_id)
    )
    select t.source_id,
      case when priority.outstanding_profile or child.job_key is null then t.profile_key else child.job_key end,
      case when priority.outstanding_profile or child.job_key is null then t.profile_review
        else greatest(child.participation_review_requested_at,priority.inherited_review) end,
      case when not priority.outstanding_profile then priority.inherited_review end
    from targets t
    cross join lateral (
      select t.profile_key is not null and (t.completed_at is null or t.completed_at<t.profile_review) outstanding_profile,
        case when t.enabled and t.issue is null and t.completed_at>=t.profile_review and t.last_seen_at>=t.profile_review
          then t.profile_review end inherited_review
    ) priority
    left join private.rankedin_history_jobs child on child.job_key='participation:'||t.source_id||':'||t.internal_id
      and child.kind='participation' and child.args=jsonb_build_object('player_id',t.source_id,'internal_id',t.internal_id)
      and (child.participation_review_requested_at is not null or priority.inherited_review is not null)
    where t.profile_key is not null or child.job_key is not null;
  get diagnostics matched=row_count;
  if matched<>cardinality(p_player_ids) then
    raise exception 'Every selected player needs a unique public link and an exact Admin Past Events review.' using errcode='22023';
  end if;
end $$;

create function public.rankedin_history_claim_player_participation(p_player_ids text[])
returns jsonb language sql volatile security invoker set search_path='' as $$
  with targets as materialized (
    select * from private.rankedin_reviewed_participation_targets(p_player_ids)
  ), due as (
    select j.job_key from targets t join private.rankedin_history_jobs j on j.job_key=t.job_key
    where j.enabled and (j.lease_until is null or j.lease_until<=now())
      and (j.completed_at is null or j.completed_at<t.reviewed_at)
      and (j.next_attempt_at<=now() or (t.inherited_at is not null and j.kind='participation'
        and (j.completed_at is null or j.completed_at<t.inherited_at)
        and j.attempts=0 and j.cursor_data='{}'::jsonb and j.issue is distinct from 'rate_limited'))
      and not exists(select from private.rankedin_history_jobs x
        where x.enabled and x.issue='rate_limited' and x.next_attempt_at>now())
    order by t.reviewed_at,j.next_attempt_at,j.job_key limit 1 for update of j skip locked
  ), claimed as (
    update private.rankedin_history_jobs j set lease_id=gen_random_uuid(),lease_until=now()+interval '12 minutes'
    from due where j.job_key=due.job_key
    returning j.job_key as key,j.kind,j.args,j.cursor_data as cursor,j.lease_id,j.attempts
  )
  -- Validate the whole selection even if no job can be leased during backoff.
  select case when (select count(*) from targets)>0 then (select to_jsonb(c) from claimed c) end;
$$;

create function public.rankedin_history_player_participation_status(p_player_ids text[])
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  reader regprocedure:=to_regprocedure('public.get_public_player_rankedin_participation(bigint,text,integer,integer)');
  claimant regprocedure:=to_regprocedure('public.rankedin_history_claim_player_participation(text[])');
  finisher regprocedure:=to_regprocedure('public.rankedin_history_finish(text,uuid,text,integer,jsonb,text,jsonb,jsonb)');
  result jsonb;
begin
  if reader is null or claimant is null or finisher is null
    or to_regprocedure('public.request_admin_player_participation_capture(bigint,text,text)') is null
    or not has_column_privilege(current_user,'public.players','id','SELECT')
    or not has_column_privilege(current_user,'public.players','account_type','SELECT')
    or not has_column_privilege(current_user,'public.players','approved','SELECT')
    or not has_column_privilege(current_user,'public.players','rankedin_id','SELECT')
    or not has_column_privilege(current_user,'public.players_public','id','SELECT')
    or not has_function_privilege('anon',reader,'EXECUTE') or not has_function_privilege('authenticated',reader,'EXECUTE')
    or not has_function_privilege(current_user,claimant,'EXECUTE') or not has_function_privilege(current_user,finisher,'EXECUTE') then
    raise exception 'The selected archive needs the reviewed participation reader, claim and finish routines.' using errcode='55000';
  end if;

  select jsonb_build_object('reviewed',count(*),
    'pending',count(*) filter(where j.enabled and (j.completed_at is null or j.completed_at<t.reviewed_at)),
    'running',count(*) filter(where j.enabled and (j.completed_at is null or j.completed_at<t.reviewed_at)
      and j.lease_until>now())) into result
  from private.rankedin_reviewed_participation_targets(p_player_ids) t
  left join private.rankedin_history_jobs j on j.job_key=t.job_key;
  return result;
end $$;

revoke all on function private.rankedin_reviewed_participation_targets(text[]),
  public.rankedin_history_claim_player_participation(text[]), public.rankedin_history_player_participation_status(text[])
  from public,anon,authenticated,service_role;
grant execute on function private.rankedin_reviewed_participation_targets(text[]),
  public.rankedin_history_claim_player_participation(text[]), public.rankedin_history_player_participation_status(text[])
  to service_role;
notify pgrst,'reload schema';
