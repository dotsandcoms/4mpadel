-- New league pages can keep weekly player totals behind a growing initial backlog.
-- Order due career refreshes together with initial jobs by due date. Preserve
-- retry delays, the provider-wide rate limit, exclusive leases and other job order.
create or replace function public.rankedin_history_claim()
returns jsonb language sql security invoker set search_path = '' as $$
  with due as (
    select j.job_key from private.rankedin_history_jobs j
    where j.enabled and j.next_attempt_at<=now() and (j.lease_until is null or j.lease_until<=now())
      and not exists (
        select 1 from private.rankedin_history_jobs x
        where x.enabled and x.issue='rate_limited' and x.next_attempt_at>now()
      )
    order by (j.completed_at is not null and j.kind <> 'player'), j.next_attempt_at, j.job_key
    limit 1 for update of j skip locked
  ), claimed as (
    update private.rankedin_history_jobs j
    set lease_id=gen_random_uuid(), lease_until=now()+interval '12 minutes'
    from due where j.job_key=due.job_key
    returning j.job_key as key,j.kind,j.args,j.cursor_data as cursor,j.lease_id,j.attempts
  )
  select to_jsonb(claimed) from claimed;
$$;

revoke all on function public.rankedin_history_claim() from public, anon, authenticated;
grant execute on function public.rankedin_history_claim() to service_role;
