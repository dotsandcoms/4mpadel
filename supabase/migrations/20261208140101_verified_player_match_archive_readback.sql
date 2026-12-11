-- Serve complete, reviewed RankedIn match editions kept in the private archive.
-- The installed match cache and native 4M results retain their existing interfaces.
create function private.public_rankedin_match_side(p_side jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_side->'Name')='string' and btrim(p_side->>'Name')<>''
    then jsonb_strip_nulls(jsonb_build_object(
      'Name',p_side->>'Name',
      'RankedinId',case when p_side->>'RankedinId' ~ '^R[0-9]{9}$' then p_side->>'RankedinId' end,
      'CountryShort',case when p_side->>'CountryShort' ~ '^[A-Z]{2}$' then p_side->>'CountryShort' end,
      'IsWinner',case when jsonb_typeof(p_side->'IsWinner')='boolean' then p_side->'IsWinner' end
    )) end
$$;
revoke all on function private.public_rankedin_match_side(jsonb) from public,anon,authenticated,service_role;

-- Only the current exact public identity and a complete worker edition may be projected.
create function public.get_public_player_rankedin_match_history(
  p_player_id bigint, p_rankedin_id text, p_offset integer default 0, p_limit integer default 100
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  snapshot jsonb;
  stamp timestamptz;
  projected jsonb;
  career jsonb;
  total integer;
begin
  if p_player_id is null or p_player_id<1 or p_rankedin_id is null or p_rankedin_id !~ '^R[0-9]{9}$'
    or p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 100 then return null; end if;

  select history.data->'publication',history.last_seen_at into snapshot,stamp
  from public.players p
  join public.players_public public_player on public_player.id=p.id
  join private.rankedin_history_records identity on identity.kind='player' and identity.record_key=p_rankedin_id
    and identity.data->>'internal_id' ~ '^[1-9][0-9]*$'
  join private.rankedin_history_records history on history.kind='player'
    and history.record_key='published-player-matches:'||p_rankedin_id||':'||(identity.data->>'internal_id')
    and history.data#>>'{publication,internalId}'=identity.data->>'internal_id'
  where p.id=p_player_id and p.approved is true and p.account_type='player'
    and upper(btrim(p.rankedin_id))=p_rankedin_id
    and coalesce(upper(substring(p.rankedin_profile_url from
      '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?player/(R[0-9]{9})(?:[/?#]|$)')),p_rankedin_id)=p_rankedin_id
    and not exists (
      select 1 from private.rankedin_history_records other_identity
      where other_identity.kind='player' and other_identity.record_key ~ '^R[0-9]{9}$'
        and other_identity.record_key<>p_rankedin_id
        and other_identity.data->>'internal_id'=identity.data->>'internal_id'
    )
    and not exists (
      select 1 from public.players duplicate
      where duplicate.id<>p.id and duplicate.approved is true and duplicate.account_type='player'
        and (upper(btrim(duplicate.rankedin_id))=p_rankedin_id
          or upper(substring(duplicate.rankedin_profile_url from
            '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?player/(R[0-9]{9})(?:[/?#]|$)'))=p_rankedin_id)
    );

  if snapshot->'version' is distinct from '1'::jsonb
    or snapshot->>'providerId' is distinct from p_rankedin_id
    or snapshot->>'coverage' is distinct from 'complete-provider-feed'
    or coalesce(snapshot->>'snapshotId','') !~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
    or jsonb_typeof(snapshot->'matches') is distinct from 'array' then return null; end if;
  total:=jsonb_array_length(snapshot->'matches');
  if snapshot->'total' is distinct from to_jsonb(total) or total>10000 then return null; end if;
  if total<>(
    select count(distinct coalesce('c:'||(m->>'ChallengeId'),'m:'||(m->>'MatchId')))
    from jsonb_array_elements(snapshot->'matches') m
    where (coalesce(m->>'ChallengeId',m->>'MatchId','')) ~ '^[1-9][0-9]*$'
      and jsonb_typeof(m#>'{Info,Date}')='string' and btrim(m#>>'{Info,Date}')<>''
      and jsonb_typeof(m#>'{Info,EventName}')='string' and lower(btrim(m#>>'{Info,EventName}')) not in ('','eventname')
      and private.public_rankedin_match_side(m#>'{Info,Challenger}') is not null
      and private.public_rankedin_match_side(m#>'{Info,Challenged}') is not null
      and m->'ShowResult' is distinct from 'false'::jsonb and m#>'{Info,ShowResult}' is distinct from 'false'::jsonb
      and m->'IsPublished' is distinct from 'false'::jsonb and m#>'{Info,IsPublished}' is distinct from 'false'::jsonb
      and 1=(select count(*) from unnest(array[
        m#>>'{Info,Challenger,RankedinId}',m#>>'{Info,Challenger1,RankedinId}',
        m#>>'{Info,Challenged,RankedinId}',m#>>'{Info,Challenged1,RankedinId}'
      ]) as side(id) where side.id=p_rankedin_id)
  ) then return null; end if;

  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'ChallengeId',case when m->>'ChallengeId' ~ '^[1-9][0-9]*$' then m->>'ChallengeId' end,
    'MatchId',case when m->>'MatchId' ~ '^[1-9][0-9]*$' then m->>'MatchId' end,
    'Info',jsonb_build_object(
      'EventName',m#>>'{Info,EventName}','Date',m#>>'{Info,Date}',
      'Challenger',private.public_rankedin_match_side(m#>'{Info,Challenger}'),
      'Challenger1',private.public_rankedin_match_side(m#>'{Info,Challenger1}'),
      'Challenged',private.public_rankedin_match_side(m#>'{Info,Challenged}'),
      'Challenged1',private.public_rankedin_match_side(m#>'{Info,Challenged1}'),
      'Court',case when jsonb_typeof(m#>'{Info,Court}')='string' then m#>>'{Info,Court}' end,
      'Location',case when jsonb_typeof(m#>'{Info,Location}')='string' then m#>>'{Info,Location}' end,
      'Venue',case when jsonb_typeof(m#>'{Info,Venue}')='string' then m#>>'{Info,Venue}' end,
      'IsWinner',case when jsonb_typeof(m#>'{Info,IsWinner}')='boolean' then m#>'{Info,IsWinner}' end
    ),
    'Score',case when jsonb_typeof(m#>'{Score,Score}')='array' then (
      select jsonb_build_object('Score',jsonb_agg(jsonb_build_object('Score1',s.value->'Score1','Score2',s.value->'Score2') order by s.ordinality),
        'IsSummary',m#>'{Score,IsSummary}'='true'::jsonb)
      from jsonb_array_elements(m#>'{Score,Score}') with ordinality s
      where s.value->>'Score1' ~ '^[0-9]+$' and s.value->>'Score2' ~ '^[0-9]+$'
        and jsonb_typeof(s.value->'Score1')='number' and jsonb_typeof(s.value->'Score2')='number'
      having count(*)=jsonb_array_length(m#>'{Score,Score}') and count(*)>0
    ) end
  )) order by ordinality),'[]'::jsonb) into projected
  from (
    select value m,ordinality from jsonb_array_elements(snapshot->'matches') with ordinality
    order by ordinality offset p_offset limit p_limit
  ) page;

  if snapshot#>'{career,played}'=to_jsonb(total)
    and snapshot#>>'{career,wins}' ~ '^[0-9]{1,5}$' and snapshot#>>'{career,losses}' ~ '^[0-9]{1,5}$'
    and (snapshot#>>'{career,wins}')::integer + (snapshot#>>'{career,losses}')::integer=total then
    career:=jsonb_build_object('played',total,'wins',(snapshot#>>'{career,wins}')::integer,'losses',(snapshot#>>'{career,losses}')::integer);
  end if;
  if total=0 and career is null then return null; end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'source','archive','coverage','complete-provider-feed','playerId',p_player_id::text,'rankedinId',p_rankedin_id,
    'updatedAt',stamp,'snapshotId',snapshot->>'snapshotId','total',total,'matches',projected,'career',career
  ));
end $$;

revoke all on function public.get_public_player_rankedin_match_history(bigint,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_rankedin_match_history(bigint,text,integer,integer) to anon,authenticated;
notify pgrst,'reload schema';
