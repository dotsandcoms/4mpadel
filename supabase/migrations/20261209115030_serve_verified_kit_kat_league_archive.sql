-- The original 4M KitKat page links this exact historical league and pool.
create or replace function public.get_public_team_league_season(p_league bigint,p_pool bigint)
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

notify pgrst,'reload schema';
