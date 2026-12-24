set local lock_timeout='3s';

-- Compute the full competition once, including competitors without 4M accounts.
-- A single profile needs only its own link and the recipients of awards. The
-- full list resolves every public link, never joining people by display name.
create function private.sapa_main_standings(p_category text, p_player_id bigint default null)
returns table (edition text, player_id bigint, provider_id text, participant_id text,
  player_name text, standing bigint, points numeric, movement numeric)
language sql stable set search_path='' as $$
  with cache as materialized (
    select c.payload::jsonb as payload
    from public.rankedin_cache c
    where p_category in ('men', 'women') and c.url=format(
      'https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=%s&ageGroup=%s&weekFromNow=0&language=en&skip=0&take=10000',
      case when p_category='men' then 3 else 4 end,
      case when p_category='men' then 82 else 83 end)
  ), board as materialized (
    select nullif(btrim(r->>'Name'),'') player_name, r->'Standing' old_rank,
      case when jsonb_typeof(r->'StandingDiff')='number' then (r->>'StandingDiff')::numeric end movement,
      r#>>'{Participant,Id}' participant_id, nullif(upper(btrim(r->>'RankedinId')),'') provider_id,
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
    select l.provider_id, p.id player_id, p.name player_name, b.points base_points, m.main, s.awards,
      coalesce(identity.category, case when b.provider_id is not null then p_category end) as category
    from public.players_public p
    left join linked l on l.player_id=p.id
    left join private.sapa_profile_sources s on s.player_id=p.id
    left join board b on b.provider_id=l.provider_id
    -- Only read the full result history for awardees or unresolved categories.
    cross join lateral (
      select case when s.player_id is not null or
        concat_ws(' ',p.gender,p.category) !~* '\m(men|man|male|women|woman|female|ladies|lady)\M'
        then private.profile_sapa_main(p.rankings,p.gender,p.category) end main
    ) m
    left join lateral (
      select case when v ~* '\m(women|woman|female|ladies|lady)\M' then 'women' else 'men' end category
      from unnest(array[p.gender,p.category,m.main->>'age_group',
        case m.main->>'age_group_id' when '82' then 'men' when '83' then 'women' end]) with ordinality t(v,n)
      where v ~* '\m(men|man|male|women|woman|female|ladies|lady)\M' order by n limit 1
    ) identity on true
    where (p.id=p_player_id or s.player_id is not null or (p_player_id is null and b.provider_id is not null))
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
  ), scores as (
    select p.player_id,b.provider_id,b.participant_id,b.player_name,
      b.points+coalesce(a.additional_points,0) as points,b.old_rank,b.movement
    from board b
    left join profiles p on p.provider_id=b.provider_id and p.category=p_category
    left join awards a on a.player_id=p.player_id
    union all
    select a.player_id,a.provider_id,null,p.player_name,a.additional_points,null,null
    from awards a join profiles p using (player_id)
    where a.base_points is null and a.additional_points>0
  ), ranked as (
    select s.*,rank() over(order by s.points desc) as standing from scores s
  )
  select c.edition,r.player_id,r.provider_id,r.participant_id,r.player_name,r.standing,r.points,
    case when r.old_rank=to_jsonb(r.standing) then r.movement end
  from ranked r cross join complete c
  where not exists (select from awards where not verified)
$$;
revoke all on function private.sapa_main_standings(text,bigint) from public,anon,authenticated,service_role;

-- Preserve the response used by installed apps, including null on incomplete data.
create or replace function public.get_public_sapa_profile_position(p_player_id bigint, p_category text)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('playerId',p_player_id::text,'category',p_category,'edition',s.edition,
    'rank',s.standing,'points',s.points)
  from private.sapa_main_standings(p_category,p_player_id) s
  where s.player_id=p_player_id
$$;

-- Event rosters can request only their public players. Filter AFTER ranking,
-- including for a reviewed edition, which supersedes the calculated standings.
create function public.get_public_sapa_main_standings(p_category text, p_player_ids text[] default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  reviewed jsonb;
  result jsonb;
begin
  if p_category is null or p_category not in ('men','women') then return null; end if;
  reviewed := public.get_public_native_sapa_main_ranking_edition(p_category,10000);
  if reviewed is not null then
    if (reviewed->>'sourceCount')::integer <> jsonb_array_length(reviewed->'rows') then return null; end if;
    select coalesce(jsonb_agg(r order by n),'[]'::jsonb) into result
    from jsonb_array_elements(reviewed->'rows') with ordinality t(r,n)
    where p_player_ids is null or r->>'playerId'=any(p_player_ids);
    return jsonb_build_object('category',p_category,'edition',reviewed->>'edition',
      'publication','reviewed','revision',reviewed->'revision','rows',result);
  end if;

  with standings as materialized (
    select * from private.sapa_main_standings(p_category)
  )
  select jsonb_build_object('category',p_category,'edition',min(s.edition),'publication','calculated',
    'rows',coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'playerId',s.player_id::text,'rankedinId',s.provider_id,'participantId',s.participant_id,
      'name',s.player_name,'rank',s.standing,'points',s.points,'change',s.movement
    )) order by s.standing,s.participant_id,s.player_id)
      filter(where p_player_ids is null or s.player_id::text=any(p_player_ids)), '[]'::jsonb))
  into result from standings s
  having count(*)>0 and count(s.player_name)=count(*);
  return result;
end $$;

revoke all on function public.get_public_sapa_main_standings(text,text[]) from public,anon,authenticated,service_role;
grant execute on function public.get_public_sapa_main_standings(text,text[]) to anon,authenticated;
notify pgrst,'reload schema';
