-- Process the exact reviewed player through the existing archive worker.
create function public.request_admin_player_history_capture(
  p_player bigint,p_expected_provider_id text,p_review_token text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  review jsonb;
  stage text;
  internal_id text;
  profile_key text;
  target_key text;
  target_kind text;
  target_args jsonb;
  existing private.rankedin_history_jobs;
  requested_at timestamptz;
  status text;
begin
  if private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A platform administrator session is required.' using errcode='42501';
  end if;
  if p_player is null or p_player<1 or coalesce(p_expected_provider_id,'') !~ '^R[0-9]{9}$'
    or coalesce(p_review_token,'') !~ '^[a-f0-9]{64}$' then
    raise exception 'Review an exact player history source before requesting capture.' using errcode='22023';
  end if;

  -- Hold approvals and link uniqueness stable, including a concurrent new
  -- profile claiming this provider ID. Fail promptly while profiles are saved.
  lock table public.players in share mode nowait;
  profile_key:='player:'||p_expected_provider_id;
  perform 1 from private.rankedin_history_jobs j where j.job_key=profile_key for update nowait;
  review:=private.admin_rankedin_player_history_capture(p_player,p_expected_provider_id);
  if review->>'reviewToken' is distinct from p_review_token then
    raise exception 'The player history source has changed. Review the player again.' using errcode='40001';
  end if;

  stage:=review->>'captureStage';
  internal_id:=review->>'internalId';
  target_key:=profile_key;
  target_kind:='player';
  target_args:=jsonb_build_object('player_id',p_expected_provider_id);
  if stage='matches' then
    target_key:='player_matches:'||p_expected_provider_id||':'||internal_id;
    target_kind:='player_matches';
    target_args:=target_args||jsonb_build_object('internal_id',internal_id);
  end if;

  -- Match the worker's lock order: profile and match jobs before archive rows.
  select j.* into existing from private.rankedin_history_jobs j where j.job_key=target_key for update nowait;
  perform 1 from private.rankedin_history_records r where r.kind='player'
    and (r.record_key=p_expected_provider_id or
      r.record_key='published-player-matches:'||p_expected_provider_id||':'||internal_id)
    order by r.record_key for share nowait;
  if private.admin_rankedin_player_history_capture(p_player,p_expected_provider_id)->>'reviewToken'
    is distinct from p_review_token then
    raise exception 'The player history source has changed. Review the player again.' using errcode='40001';
  end if;

  requested_at:=clock_timestamp();
  if existing.job_key is null then
    insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at)
    values (target_key,target_kind,target_args,requested_at)
    on conflict (job_key) do nothing;
    if found then
      status:='queued';
    else
      select j.* into existing from private.rankedin_history_jobs j where j.job_key=target_key for update nowait;
      if not found or private.admin_rankedin_player_history_capture(p_player,p_expected_provider_id)->>'reviewToken'
        is distinct from p_review_token then
        raise exception 'The player history source has changed. Review the player again.' using errcode='40001';
      end if;
    end if;
  end if;

  if status is null then
    if existing.kind is distinct from target_kind or existing.args is distinct from target_args or not existing.enabled then
      raise exception 'The player history job is unavailable. Review the player again.' using errcode='40001';
    end if;
    if existing.lease_until>requested_at then
      status:='running';
    elsif existing.completed_at is null or existing.next_attempt_at<=requested_at
      or existing.attempts>0 or existing.cursor_data<>'{}'::jsonb or existing.issue='rate_limited' then
      status:='already_queued';
    else
      -- A settled job can run again without clearing past completion or evidence.
      update private.rankedin_history_jobs j set next_attempt_at=requested_at where j.job_key=target_key;
      status:='queued';
    end if;
  end if;

  return jsonb_build_object('playerId',p_player::text,'providerId',p_expected_provider_id,'stage',stage,
    'status',status,'requestedAt',requested_at);
exception when lock_not_available then
  raise exception 'Records for the player history review are being updated. Review the player again.' using errcode='40001';
end $$;

revoke all on function public.request_admin_player_history_capture(bigint,text,text) from public,anon,authenticated,service_role;
grant execute on function public.request_admin_player_history_capture(bigint,text,text) to authenticated;
notify pgrst,'reload schema';
