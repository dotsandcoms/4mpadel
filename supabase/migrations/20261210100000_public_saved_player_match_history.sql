-- The legacy page is evidence of individual results, never of career coverage.
create function private.saved_rankedin_match_time(p_value text)
returns timestamptz language plpgsql stable set search_path = '' as $$
declare
  parts text[];
begin
  if p_value ~ '^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$' then
    if p_value ~ '(Z|[+-]\d{2}:?\d{2})$' and length(p_value)>10 then return p_value::timestamptz; end if;
    return p_value::timestamp at time zone 'Africa/Johannesburg';
  end if;
  parts := regexp_match(p_value, '^(\d{1,2})/(\d{1,2})/(\d{4})( (\d{1,2}):(\d{2})(:(\d{2}))?)?$');
  return make_timestamp(parts[3]::int,parts[2]::int,parts[1]::int,
    coalesce(parts[5]::int,0),coalesce(parts[6]::int,0),coalesce(parts[8]::int,0))
    at time zone 'Africa/Johannesburg';
exception when datetime_field_overflow or invalid_datetime_format then
  return null;
end $$;
revoke all on function private.saved_rankedin_match_time(text) from public,anon,authenticated,service_role;

create function public.get_public_player_saved_match_history(p_player_id bigint,p_rankedin_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  saved jsonb;
  rows jsonb;
  internal_id text;
begin
  if p_rankedin_id !~ '^R[0-9]{9}$' or not exists (
    select 1 from public.players p
    join public.players_public shown on shown.id=p.id
    join private.rankedin_player_claims claim on claim.rankedin_id=p_rankedin_id
      and claim.player_ids=array[p.id::bigint]
    where p.id=p_player_id and p.approved and p.account_type='player'
      and upper(btrim(p.rankedin_id))=p_rankedin_id
      and coalesce(upper(substring(p.rankedin_profile_url from
        '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?player/(R[0-9]{9})(?:[/?#]|$)')),
        p_rankedin_id)=p_rankedin_id
      and not exists(select 1 from public.players duplicate where duplicate.id<>p.id
        and duplicate.approved and duplicate.account_type='player'
        and (upper(btrim(duplicate.rankedin_id))=p_rankedin_id
          or upper(substring(duplicate.rankedin_profile_url from
            '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?player/(R[0-9]{9})(?:[/?#]|$)'))=p_rankedin_id))
  ) then return null; end if;

  -- Reject case/whitespace variants if more than one cache row claims this ID.
  select c.past_matches into strict saved from public.player_matches c
  where upper(btrim(c.rankedin_id))=p_rankedin_id;
  if jsonb_typeof(saved) is distinct from 'array' then return null; end if;

  -- Older repaired pages carry numeric side IDs and no match ID. Resolve that
  -- ID only from saved profile evidence that names the same exact provider ID.
  with evidence as materialized (
    select record_key as provider_id,data->>'internal_id' as numeric_id
    from private.rankedin_history_records
    where kind='player' and record_key ~ '^R[0-9]{9}$'
    union
    select payload#>>'{Header,RankedinId}',coalesce(payload#>>'{Header,PlayerId}',payload->>'Id')
    from public.rankedin_cache
    where url='https://api.rankedin.com/v1/player/playerprofileinfoasync?rankedinId=' ||
        (payload#>>'{Header,RankedinId}') || '&language=en'
      and payload#>>'{Header,RankedinId}' ~ '^R[0-9]{9}$'
      and payload->'IsFake' is distinct from 'true'::jsonb
      and (payload->>'Id' is null or payload#>>'{Header,PlayerId}' is null
        or payload->>'Id'=payload#>>'{Header,PlayerId}')
  )
  select min(e.numeric_id) into internal_id from evidence e
  where e.provider_id=p_rankedin_id and e.numeric_id ~ '^[1-9][0-9]{0,18}$'
  group by e.provider_id
  having count(*)=1;
  if exists(select 1 from private.rankedin_history_records b where b.kind='player'
    and b.record_key ~ '^R[0-9]{9}$' and b.record_key<>p_rankedin_id and b.data->>'internal_id'=internal_id)
    or exists(select 1 from public.rankedin_cache b
      where b.url like 'https://api.rankedin.com/v1/player/playerprofileinfoasync?rankedinId=%'
        and b.payload#>>'{Header,RankedinId}' ~ '^R[0-9]{9}$' and b.payload#>>'{Header,RankedinId}'<>p_rankedin_id
        and coalesce(b.payload#>>'{Header,PlayerId}',b.payload->>'Id')=internal_id) then internal_id:=null; end if;


  with candidates as (
    select m, private.saved_rankedin_match_time(m#>>'{Info,Date}') as played_at,
      coalesce(
        case when m->>'ChallengeId' ~ '^[1-9][0-9]{0,18}$' then 'c:'||(m->>'ChallengeId') end,
        case when m->>'MatchId' ~ '^[1-9][0-9]{0,18}$' then 'm:'||(m->>'MatchId') end,
        case when internal_id is not null and m#>>'{Info,Challenger,Id}' ~ '^[1-9][0-9]{0,18}$'
          and m#>>'{Info,Challenged,Id}' ~ '^[1-9][0-9]{0,18}$'
          and m#>>'{Info,Challenger,Id}'<>m#>>'{Info,Challenged,Id}' then
          jsonb_build_array(m#>>'{Info,EventName}',m#>>'{Info,Date}',m#>>'{Info,Challenger,Id}',
            m#>>'{Info,Challenger1,Id}',m#>>'{Info,Challenged,Id}',m#>>'{Info,Challenged1,Id}')::text end
      ) as key
    from jsonb_array_elements(saved) m
  ), unambiguous as (
    select *,count(*) over (partition by key) as copies from candidates
  ), results as (
    select m,played_at,key,score.sets,owner.won
    from unambiguous
    cross join lateral (
      select count(*) matched, bool_or(case when jsonb_typeof(side.value->'IsWinner')='boolean'
        then (side.value->>'IsWinner')::boolean end) won
      from unnest(array[m#>'{Info,Challenger}',m#>'{Info,Challenger1}',
        m#>'{Info,Challenged}',m#>'{Info,Challenged1}']) as side(value)
      where side.value->>'RankedinId'=p_rankedin_id
        or (nullif(side.value->>'RankedinId','') is null and side.value->>'Id'=internal_id)
    ) owner
    cross join lateral (
      select jsonb_agg(jsonb_build_object('Score1',s->'Score1','Score2',s->'Score2') order by n) as sets
      from jsonb_array_elements(case when jsonb_typeof(m#>'{Score,Score}')='array'
        then m#>'{Score,Score}' else '[]'::jsonb end) with ordinality as scores(s,n)
      having count(*) between 1 and 20 and bool_and(
        jsonb_typeof(s->'Score1')='number' and s->>'Score1' ~ '^[0-9]{1,5}$'
        and jsonb_typeof(s->'Score2')='number' and s->>'Score2' ~ '^[0-9]{1,5}$') is true
    ) score
    where key is not null and copies=1 and played_at >= '1900-01-01'::timestamptz and played_at <= now()
      and jsonb_typeof(m#>'{Info,EventName}')='string' and lower(btrim(m#>>'{Info,EventName}')) not in ('','eventname')
      and private.public_rankedin_match_side(m#>'{Info,Challenger}') is not null
      and private.public_rankedin_match_side(m#>'{Info,Challenged}') is not null
      and m->'isEventPlaceholder' is distinct from 'true'::jsonb
      and m->'ShowResult' is distinct from 'false'::jsonb and m#>'{Info,ShowResult}' is distinct from 'false'::jsonb
      and m->'IsPublished' is distinct from 'false'::jsonb and m#>'{Info,IsPublished}' is distinct from 'false'::jsonb
      and owner.matched=1
      and not exists(select 1
        from unnest(array[m#>'{Info,Challenger}',m#>'{Info,Challenger1}',
          m#>'{Info,Challenged}',m#>'{Info,Challenged1}']) as side(value)
        where side.value->>'Id'=internal_id and nullif(side.value->>'RankedinId','')<>p_rankedin_id)
    order by played_at desc,key limit 10000
  )
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'ChallengeId',case when m->>'ChallengeId' ~ '^[1-9][0-9]{0,18}$' then m->>'ChallengeId' end,
    'MatchId',case when m->>'MatchId' ~ '^[1-9][0-9]{0,18}$' then m->>'MatchId' end,
    'Info',jsonb_build_object(
      'EventName',m#>>'{Info,EventName}','Date',played_at,
      'Challenger',private.public_rankedin_match_side(m#>'{Info,Challenger}'),
      'Challenger1',private.public_rankedin_match_side(m#>'{Info,Challenger1}'),
      'Challenged',private.public_rankedin_match_side(m#>'{Info,Challenged}'),
      'Challenged1',private.public_rankedin_match_side(m#>'{Info,Challenged1}'),
      'IsWinner',case when jsonb_typeof(m#>'{Info,IsWinner}')='boolean' then m#>'{Info,IsWinner}' else to_jsonb(won) end
    ),
    'Score',jsonb_build_object('Score',sets,'IsSummary',coalesce(m#>'{Score,IsSummary}'='true'::jsonb,false))
  )) order by played_at desc,key) into rows from results;
  if rows is null then return null; end if;
  return jsonb_build_object('playerId',p_player_id::text,'rankedinId',p_rankedin_id,'coverage','partial','matches',rows);
exception when no_data_found or too_many_rows then
  return null;
end $$;

revoke all on function public.get_public_player_saved_match_history(bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.get_public_player_saved_match_history(bigint,text) to anon,authenticated;
notify pgrst,'reload schema';
