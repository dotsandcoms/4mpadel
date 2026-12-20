set local lock_timeout='3s';

-- Compare the same effective SAPA points across the entire category, including
-- competitors who have no 4M profile. The provider edition remains intact.
create function public.get_public_sapa_profile_position(p_player_id bigint, p_category text)
returns jsonb language sql stable security definer set search_path='' as $$
  with cache as materialized (
    select c.payload::jsonb as payload
    from public.rankedin_cache c
    where p_category in ('men', 'women') and c.url=format(
      'https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=%s&ageGroup=%s&weekFromNow=0&language=en&skip=0&take=10000',
      case when p_category='men' then 3 else 4 end,
      case when p_category='men' then 82 else 83 end)
  ), board as materialized (
    select r#>>'{Participant,Id}' participant_id, nullif(upper(btrim(r->>'RankedinId')),'') provider_id,
      case when jsonb_typeof(r#>'{ParticipantPoints,Points}')='number' then (r#>>'{ParticipantPoints,Points}')::numeric end points
    from cache c
    cross join lateral jsonb_array_elements(case when jsonb_typeof(c.payload->'Payload')='array' then c.payload->'Payload' else '[]'::jsonb end) r
  ), complete as (
    select c.payload->>'Edition' edition
    from cache c
    cross join (
      select count(*) entries, count(distinct participant_id) participants, count(provider_id) linked,
        count(distinct provider_id) distinct_links, count(*) filter (where points>=0) valid_scores
      from board
    ) proof
    where c.payload->'Complete'='true'::jsonb and proof.entries between 1 and 10000
      and c.payload->'TotalCount'=to_jsonb(proof.entries)
      and proof.entries=proof.participants and proof.entries=proof.valid_scores and proof.linked=proof.distinct_links
      and c.payload->>'Edition' ~ '^\d{4}-\d{2}-\d{2}$' and pg_input_is_valid(c.payload->>'Edition','date')
  ), linked as materialized (
    select upper(btrim(p.rankedin_id)) provider_id, min(p.id) player_id
    from public.players p
    where p.approved and p.account_type='player' and upper(btrim(p.rankedin_id)) ~ '^R[0-9]+$'
    group by 1 having count(*)=1
  ), profiles as materialized (
    select l.provider_id, p.id player_id, b.points base_points, m.main, s.awards,
      coalesce(identity.category, case when b.provider_id is not null then p_category end) as category
    from public.players_public p
    left join linked l on l.player_id=p.id
    left join private.sapa_profile_sources s on s.player_id=p.id
    left join board b on b.provider_id=l.provider_id
    cross join lateral (select private.profile_sapa_main(p.rankings,p.gender,p.category) main) m
    left join lateral (
      select case when v ~* '\m(women|woman|female|ladies|lady)\M' then 'women' else 'men' end category
      from unnest(array[p.gender,p.category,m.main->>'age_group',
        case m.main->>'age_group_id' when '82' then 'men' when '83' then 'women' end]) with ordinality t(v,n)
      where v ~* '\m(men|man|male|women|woman|female|ladies|lady)\M' order by n limit 1
    ) identity on true
    where (p.id=p_player_id or s.player_id is not null)
      and (l.provider_id is not null or nullif(btrim(p.rankedin_id),'') is null)
  ), award_inputs as (
    select p.*, (now() at time zone 'Africa/Johannesburg')::date today,
      case when coalesce(p.base_points,0)=0 then '{}'::jsonb
        when left(p.main->>'ranking_date',10)=c.edition and jsonb_typeof(p.main->'details')='array'
          and case when p.main->>'points' ~ '^[0-9]{1,9}(\.[0-9]+)?$'
                then (p.main->>'points')::numeric in (p.base_points,round(p.base_points)) else false end
        then p.main end aligned_main
    from profiles p cross join complete c
    where p.category=p_category and p.awards is not null
      and exists (
        select 1 from jsonb_array_elements(p.awards) a
        where (a->>'date')::date>(now() at time zone 'Africa/Johannesburg')::date-interval '1 year'
          and (a->>'date')::date<=(now() at time zone 'Africa/Johannesburg')::date
      )
  ), awards as materialized (
    select player_id, provider_id, base_points,
      private.profile_sapa_total(aligned_main,awards,today) -
        private.profile_sapa_total(aligned_main,'[]'::jsonb,today) as additional_points,
      aligned_main is not null as verified
    from award_inputs
  ), scores as materialized (
    select null::bigint player_id,b.provider_id,b.points+coalesce(a.additional_points,0) as points
    from board b left join awards a on a.provider_id=b.provider_id
    union all
    select a.player_id,a.provider_id,a.additional_points from awards a where a.base_points is null and a.additional_points>0
  )
  select jsonb_build_object('playerId',p_player_id::text,'category',p_category,'edition',c.edition,
    'rank',1+(select count(*) from scores other where other.points>own.points),'points',own.points)
  from profiles p join scores own on own.provider_id=p.provider_id or own.player_id=p.player_id
  cross join complete c
  where p.player_id=p_player_id and p.category=p_category and not exists (select from awards where not verified)
$$;

revoke all on function public.get_public_sapa_profile_position(bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.get_public_sapa_profile_position(bigint,text) to anon,authenticated;
notify pgrst,'reload schema';
