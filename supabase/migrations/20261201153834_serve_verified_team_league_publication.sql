-- The original 4M KitKat page links this exact historical league and pool.
create function public.get_public_team_league_season(p_league bigint,p_pool bigint)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'source','archive','leagueId',snapshot->>'leagueId','poolId',snapshot->>'poolId',
    'coverage',snapshot->>'coverage','updatedAt',last_seen_at,
    'teams',snapshot->'teams','board',snapshot->'board','games',snapshot->'games'
  )
  from private.rankedin_history_records archive
  cross join lateral (select archive.data->'publication' snapshot) edition
  where p_league=940 and p_pool=12616 and archive.kind='event'
    and archive.event_key='teamleague:940' and archive.record_key='published-team-league:940:12616'
    and snapshot->'version'='1'::jsonb and snapshot->>'leagueId'=p_league::text
    and snapshot->>'poolId'=p_pool::text and snapshot->>'coverage'='complete-published-season'
    and case when jsonb_typeof(snapshot->'teams')='array' then jsonb_array_length(snapshot->'teams')=8 else false end
    and case when jsonb_typeof(snapshot#>'{board,Standings,ScoresViewModels}')='array'
      then jsonb_array_length(snapshot#>'{board,Standings,ScoresViewModels}')=8 else false end
    and case when jsonb_typeof(snapshot#>'{board,MatchesSectionModel,Rounds}')='array'
      then jsonb_array_length(snapshot#>'{board,MatchesSectionModel,Rounds}')=7 else false end
    and case when jsonb_typeof(snapshot->'games')='object'
      then (select count(*) from jsonb_object_keys(snapshot->'games'))=28 else false end
$$;

revoke all on function public.get_public_team_league_season(bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function public.get_public_team_league_season(bigint,bigint) to anon,authenticated;

create or replace function public.rankedin_history_claim_publications(p_keys text[])
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare claimed jsonb;
begin
  if cardinality(p_keys) is null or cardinality(p_keys) not between 1 and 25 or exists (
    select 1 from unnest(p_keys) as key where key is null or
      (key !~ '^tournament:publication:[1-9][0-9]*$' and key<>'teamleague:publication:940:12616')
  ) then raise exception 'Choose exact publication jobs'; end if;

  with due as (
    select j.job_key from private.rankedin_history_jobs j
    where j.enabled and j.job_key=any(p_keys) and j.args->'publication'='true'::jsonb
      and ((j.kind='tournament' and j.job_key='tournament:publication:'||(j.args->>'event_id'))
        or (j.kind='teamleague' and j.job_key='teamleague:publication:940:12616' and j.args->>'event_id'='940'
          and j.args->>'event_key'='teamleague:940' and j.args->>'pool_id'='12616'))
      and j.next_attempt_at<=now() and (j.lease_until is null or j.lease_until<=now())
    order by j.next_attempt_at,j.job_key limit 1 for update of j skip locked
  ), leased as (
    update private.rankedin_history_jobs j set lease_id=gen_random_uuid(),lease_until=now()+interval '12 minutes'
    from due where j.job_key=due.job_key
    returning j.job_key as key,j.kind,j.args,j.cursor_data as cursor,j.lease_id,j.attempts
  ) select to_jsonb(leased) into claimed from leased;
  return claimed;
end $$;

revoke all on function public.rankedin_history_claim_publications(text[]) from public,anon,authenticated,service_role;
grant execute on function public.rankedin_history_claim_publications(text[]) to service_role;
notify pgrst,'reload schema';
