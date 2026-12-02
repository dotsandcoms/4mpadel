-- Queue only the archive source the platform administrator has reviewed.
create function public.request_admin_event_archive(p_event bigint,p_expected_provider_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  target jsonb;
  existing private.rankedin_history_jobs;
  requested_at timestamptz;
  status text;
begin
  if private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A platform administrator session is required.' using errcode='42501';
  end if;

  perform 1 from public.calendar c where c.id=p_event for update;
  target:=private.admin_migration_archive_target(p_event);
  if target is null or target->>'providerId' is distinct from p_expected_provider_id then
    raise exception 'The archive source has changed. Review the event again.' using errcode='40001';
  end if;

  requested_at:=clock_timestamp();
  insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at)
  values (target->>'key',target->>'kind',target->'args',requested_at)
  on conflict (job_key) do nothing;
  if found then
    status:='queued';
  else
    select * into existing from private.rankedin_history_jobs j where j.job_key=target->>'key' for update;
    -- A worker may finish a publication while the request waits for its job row.
    if not found or existing.kind is distinct from target->>'kind'
      or existing.args is distinct from target->'args' or not existing.enabled
      or private.admin_migration_archive_target(p_event) is distinct from target then
      raise exception 'The archive source has changed. Review the event again.' using errcode='40001';
    end if;

    requested_at:=clock_timestamp();
    if existing.lease_until>requested_at then
      status:='running';
    elsif existing.completed_at is null or existing.next_attempt_at<=requested_at
      or existing.attempts>0 or existing.cursor_data<>'{}'::jsonb or existing.issue='rate_limited' then
      status:='already_queued';
    else
      -- Advance a settled refresh without clearing completion evidence or retry state.
      update private.rankedin_history_jobs j set next_attempt_at=requested_at where j.job_key=existing.job_key;
      status:='queued';
    end if;
  end if;

  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,
    'status',status,'requestedAt',requested_at);
end $$;

revoke all on function public.request_admin_event_archive(bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.request_admin_event_archive(bigint,text) to authenticated;
-- Give due publications the first worker slot while retaining retry and
-- provider-wide rate-limit checks for every archive job.
create or replace function public.rankedin_history_claim()
returns jsonb language sql security invoker set search_path='' as $$
  with due as (
    select j.job_key from private.rankedin_history_jobs j
    where j.enabled and j.next_attempt_at<=now() and (j.lease_until is null or j.lease_until<=now())
      and not exists (
        select 1 from private.rankedin_history_jobs x
        where x.enabled and x.issue='rate_limited' and x.next_attempt_at>now()
      )
    order by case when (
        j.kind='tournament' and j.args->>'event_id' ~ '^[1-9][0-9]*$'
        and j.job_key='tournament:publication:'||(j.args->>'event_id')
        and j.args=jsonb_build_object('event_id',j.args->>'event_id',
          'event_key','tournament:'||(j.args->>'event_id'),'publication',true)
      ) or (
        j.kind='teamleague' and j.job_key='teamleague:publication:940:12616'
        and j.args='{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}'::jsonb
      ) then 0 else 1 end, (j.completed_at is not null), j.next_attempt_at, j.job_key
    limit 1 for update of j skip locked
  ), claimed as (
    update private.rankedin_history_jobs j
    set lease_id=gen_random_uuid(), lease_until=now()+interval '12 minutes'
    from due where j.job_key=due.job_key
    returning j.job_key as key,j.kind,j.args,j.cursor_data as cursor,j.lease_id,j.attempts
  )
  select to_jsonb(claimed) from claimed;
$$;

notify pgrst,'reload schema';
