-- Review-only planner. The public review/confirmation functions own caller
-- authorization and transaction locking. This function has no write path.
create function private.native_award_ordinal(p_place integer) returns text
language sql immutable set search_path='' as $$
  select p_place::text || case when p_place % 100 between 11 and 13 then 'th'
    when p_place % 10 = 1 then 'st' when p_place % 10 = 2 then 'nd'
    when p_place % 10 = 3 then 'rd' else 'th' end
$$;

create function private.native_award_bracket_placements(p_draw uuid,p_last integer)
returns table(entry_id uuid,low integer,high integer,main boolean,placement_span integer)
language sql stable set search_path='' as $$
  with matches as materialized (
    select * from public.draw_matches where draw_id=p_draw and status in ('completed','walkover','retired')
  ), placement_rounds as (
    select m.*, case when m.round_code='3_4' then array['3','4','1'] else
      regexp_match(m.round_code,'^places_([0-9]{1,5})_([0-9]{1,5})_r([0-9]{1,2})$') end as band
    from matches m where m.stage='placement'
  ), bands as (
    select m.*,band[1]::integer as lo,band[2]::integer as hi,band[3]::integer as rn
    from placement_rounds m where band is not null
  ), proposals as (
    select m.winner_entry_id as entry_id,1 as low,1 as high,true as main,0 as placement_span
    from matches m where m.stage='knockout' and m.round_number=p_last
    union all
    select m.loser_entry_id,(1<<(p_last-m.round_number))+1,1<<(p_last-m.round_number+1),true,(1<<(p_last-m.round_number))-1
    from matches m where m.stage='knockout'
    union all
    select m.winner_entry_id,m.lo,m.lo,false,0 from bands m where (1<<m.rn)=m.hi-m.lo+1
    union all
    select m.loser_entry_id,m.lo+(m.hi-m.lo+1)/(1<<m.rn),m.lo+(m.hi-m.lo+1)/(1<<(m.rn-1))-1,false,(m.hi-m.lo+1)/(1<<m.rn)-1
    from bands m
  )
  select distinct p.entry_id,p.low,p.high,p.main,p.placement_span from proposals p where p.entry_id is not null
$$;

create function private.native_award_placement(p_low integer,p_high integer,p_main boolean,p_tier text)
returns table(placement text,round_code text,note text)
language sql immutable set search_path='' as $$
  select case when p_main and p_low=9 and p_tier<>'major' then 'R16'
    when p_main and p_low=17 then 'R32' when p_main and p_low>32 then 'Placement not configured'
    when p_low=p_high then private.native_award_ordinal(p_low)
    else private.native_award_ordinal(p_low)||'–'||private.native_award_ordinal(p_high) end,
  case when p_low=1 and p_high=1 then 'winner' when p_low=2 and p_high=2 then 'finalist'
    when p_low>=3 and p_high<=4 then 'semifinal'
    when p_low>=5 and p_high<=8 then case when p_tier='major' then 'quarterfinal_5_8' else 'quarterfinal' end
    when p_low>=9 and p_high<=16 then case when p_tier<>'major' then 'r16'
      when p_low=9 and p_high=9 then 'r16_9' when p_low=10 and p_high=10 then 'r16_10'
      when p_low>=11 and p_high<=12 then 'r16_11_12' when p_low>=13 then 'r16_13_16' end
    when p_low>=17 and p_high<=32 then case when p_tier='major' then 'r32_17' else 'r32' end end,
  case when p_main and p_low=9 and p_tier='major' then 'Major R16 points depend on the exact placement playoff result.'
    when p_main and p_low>32 then 'This bracket round does not have a configured ranking-points outcome.'
    else 'The recorded placement does not identify a configured points band. Review the official placement.' end
$$;

create function private.plan_admin_native_ranking_awards(p_draw uuid,p_overrides jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  draw public.draws;
  division public.tournament_divisions;
  event public.calendar;
  tier public.ranking_tiers;
  final_round integer;
  match_count integer;
  rules jsonb;
  proposals jsonb;
  awards jsonb;
  missing text;
  duplicate_players boolean;
  invalid_override boolean;
  unresolved boolean;
  unconfigured boolean;
  result jsonb;
begin
  if p_overrides is null or jsonb_typeof(p_overrides)<>'object' or octet_length(p_overrides::text)>262144 then
    raise exception 'Review the points rule choices for these placements.' using errcode='22023';
  end if;
  select * into draw from public.draws where id=p_draw;
  select * into division from public.tournament_divisions where id=draw.division_id and event_id=draw.event_id;
  select * into event from public.calendar where id=draw.event_id;
  if draw.id is null or division.id is null or event.id is null then
    raise exception 'This draw is unavailable.' using errcode='22023';
  end if;
  result:=jsonb_build_object('eventId',draw.event_id::text,'divisionId',draw.division_id::text,'drawId',draw.id::text,
    'state','blocked','issue',null,'rows','[]'::jsonb,'awards','[]'::jsonb,'rules','[]'::jsonb,
    'existing',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'playerId',p.player_id::text,
      'name',coalesce(nullif(p.config_snapshot->>'player_name',''),n.name,'Player #'||p.player_id),
      'points',p.points,'placement',p.config_snapshot->>'final_placement',
      'rule',p.config_snapshot#>>'{points_rule,round_label}','roundCode',p.round_code) order by p.id)
      from public.player_ranking_points p
      left join lateral (select x.name from public.draw_entries e cross join lateral
        (values(e.player_one_id,e.player_one_name),(e.player_two_id,e.player_two_name)) x(id,name)
        where e.draw_id=p_draw and x.id=p.player_id and nullif(btrim(x.name),'') is not null order by e.id limit 1) n on true
      where p.event_id=draw.event_id and p.division_id=draw.division_id),'[]'::jsonb));

  if draw.draw_kind<>'main' or draw.status<>'completed' or draw.format not in ('knockout','group_knockout') then
    return result||jsonb_build_object('issue','Complete the main knockout draw before reviewing ranking points.');
  end if;
  if not coalesce(event.is_manual,false) or event.cancelled_at is not null or event.event_status in ('cancelled','canceled','withdrawn','archived')
    or division.cancelled_at is not null or division.is_active is false then
    return result||jsonb_build_object('issue','This event or division is closed to ranking awards.');
  end if;
  select * into tier from public.ranking_tiers where id=division.ranking_tier_id;
  if tier.id is null or division.ranking_category is null then
    return result||jsonb_build_object('issue','Set this division’s ranking tier and category in Event Builder first.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'round_code',r.round_code,'round_label',r.round_label,
    'points',r.points,'display_order',r.display_order) order by r.display_order,r.id),'[]'::jsonb) into rules
    from public.ranking_points_table r where r.tier_id=tier.id and r.category=division.ranking_category;
  if jsonb_array_length(rules)=0 then
    return result||jsonb_build_object('issue','The selected ranking tier has no points rules for this category.');
  end if;

  if exists(select 1 from public.draw_matches m where m.draw_id=p_draw and m.status not in ('completed','walkover','retired','cancelled')) then
    return result||jsonb_build_object('issue','Resolve the remaining match results before awarding ranking points.');
  end if;
  select max(m.round_number),count(*) into final_round,match_count from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout';
  if final_round is null or final_round not between 1 and 15 or match_count<>((1<<final_round)-1) then
    return result||jsonb_build_object('issue','The main knockout bracket is incomplete or unsupported.');
  end if;
  if exists(
    select 1 from public.draw_matches m
    where m.draw_id=p_draw and m.stage='knockout' and (m.round_number not between 1 and final_round
      or m.bracket_position is null or m.bracket_position not between 1 and (1<<(final_round-m.round_number)))
  ) or exists(
    select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout'
    group by m.round_number,m.bracket_position having count(*)>1
  ) or exists(
    select 1 from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id]) ids(id)
    where m.draw_id=p_draw and m.stage='knockout' and ids.id is not null
    group by m.round_number,ids.id having count(*)>1
  ) or (draw.format='knockout' and exists(
    select 1 from public.draw_entries e where e.draw_id=p_draw and e.status='active' and not exists(
      select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=1
        and e.id in (m.entry_one_id,m.entry_two_id))
  )) or not exists(
    select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=final_round
      and m.winner_entry_id is not null
  ) then return result||jsonb_build_object('issue','The main knockout bracket is incomplete or unsupported.'); end if;

  if exists(
    select 1 from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id]) ids(id)
    left join public.draw_entries e on e.id=ids.id and e.draw_id=p_draw
    where m.draw_id=p_draw and ids.id is not null and e.id is null
  ) or exists(
    select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage in ('knockout','placement') and (
      (m.status='cancelled' and num_nonnulls(m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id)<>0)
      or (m.status<>'cancelled' and (m.winner_entry_id is null or m.winner_entry_id is distinct from m.entry_one_id and m.winner_entry_id is distinct from m.entry_two_id
        or m.loser_entry_id is distinct from case when m.winner_entry_id=m.entry_one_id then m.entry_two_id else m.entry_one_id end
        or (num_nonnulls(m.entry_one_id,m.entry_two_id)=1 and m.result_type is distinct from 'walkover' and m.status<>'walkover')))
    )
  ) or exists(
    select 1 from public.draw_matches m
    join public.draw_matches next on next.draw_id=p_draw and next.stage='knockout'
      and next.round_number=m.round_number+1 and next.bracket_position=(m.bracket_position+1)/2
    where m.draw_id=p_draw and m.stage='knockout' and (
      m.winner_entry_id is distinct from case when m.bracket_position%2=1 then next.entry_one_id else next.entry_two_id end
      or (m.winner_to_match_id is not null and (m.winner_to_match_id,m.winner_to_slot)
        is distinct from (next.id,case when m.bracket_position%2=1 then 1 else 2 end))
    )
  ) then return result||jsonb_build_object('issue','The draw has inconsistent results or advancement. Review the bracket first.'); end if;

  -- Check the placement bracket before using its encoded round and range.
  if exists(
    with bands as (
      select m.*,case when m.round_code='3_4' then array['3','4','1'] else
        regexp_match(m.round_code,'^places_([0-9]{1,5})_([0-9]{1,5})_r([0-9]{1,2})$') end as band
      from public.draw_matches m where m.draw_id=p_draw and m.stage='placement'
    ), scopes as (
      select b.*,band[1]::integer as lo,band[2]::integer as hi,band[3]::integer as rn
      from bands b
    )
    select 1 from scopes s where s.lo is null or s.lo<3 or s.hi>(1<<final_round) or s.lo>=s.hi
      or ((s.hi-s.lo+1)&(s.hi-s.lo))<>0 or s.rn not between 1 and final_round
      or case when s.rn between 1 and final_round then (1<<s.rn)>s.hi-s.lo+1 else true end
    union all
    select 1 from scopes s group by s.lo,s.hi,s.rn,s.bracket_position having count(*)>1
  ) or exists(
    with routes as (
      select m.id,m.draw_id,m.round_number, r.destination,r.slot,r.entry
      from public.draw_matches m cross join lateral (values
        (m.winner_to_match_id,m.winner_to_slot,m.winner_entry_id),
        (m.loser_to_match_id,m.loser_to_slot,m.loser_entry_id)) r(destination,slot,entry)
      where m.draw_id=p_draw and r.destination is not null
    )
    select 1 from routes r left join public.draw_matches m on m.id=r.destination and m.draw_id=r.draw_id
    where m.id is null or r.round_number>=m.round_number or r.slot is null
      or (m.stage='placement' and r.entry is distinct from case when r.slot=1 then m.entry_one_id else m.entry_two_id end)
    union all
    select 1 from routes r group by r.destination,r.slot having count(*)>1
  ) then return result||jsonb_build_object('issue','The draw has an invalid placement playoff. Review the bracket first.'); end if;

  if exists(
    with candidates as materialized (select * from private.native_award_bracket_placements(p_draw,final_round)),
    main_players as (select distinct ids.id from public.draw_matches m cross join lateral unnest(array[m.entry_one_id,m.entry_two_id]) ids(id)
      where m.draw_id=p_draw and m.stage='knockout' and ids.id is not null)
    select 1 from main_players p where (select count(*) from candidates c where c.main and c.entry_id=p.id)<>1
    union all
    select 1 from candidates c where not c.main and not exists(
      select 1 from candidates k where k.main and k.entry_id=c.entry_id and k.low<=c.low and k.high>=c.high)
    union all
    select 1 from candidates c
      where c.placement_span=(select min(other.placement_span) from candidates other where other.entry_id=c.entry_id)
      group by c.entry_id having count(distinct (c.low,c.high))>1
    union all
    select 1 from candidates c
      where c.placement_span=0 and c.low=c.high and c.placement_span=(select min(other.placement_span) from candidates other where other.entry_id=c.entry_id)
      group by c.low having count(distinct c.entry_id)>1
  ) then return result||jsonb_build_object('issue','The draw has inconsistent finishing placements. Review the bracket first.'); end if;

  with candidates as (
    select distinct on (p.entry_id) p.* from private.native_award_bracket_placements(p_draw,final_round) p
    order by p.entry_id,p.placement_span,p.main desc,p.low,p.high
  ), priced as (
    select p.*,f.placement,f.round_code,f.note,e.team_name,
      case when jsonb_typeof(setting.value)='number' then
        case when (setting.value #>> '{}')::numeric between 0 and 2147483647
          and trunc((setting.value #>> '{}')::numeric)=(setting.value #>> '{}')::numeric then (setting.value #>> '{}')::numeric::integer end
      end as event_points
    from candidates p join public.draw_entries e on e.id=p.entry_id and e.draw_id=p_draw
    cross join lateral private.native_award_placement(p.low,p.high,p.main,tier.code) f
    cross join lateral (values(draw.scoring_rules->'ranking_points'->'placements'->f.placement)) setting(value)
  ), slots as materialized (
    select p.entry_id,s.slot,s.id,coalesce(nullif(btrim(s.name),''),case when s.id is not null then 'Player #'||s.id else p.team_name end) name,
      exists(select 1 from public.player_ranking_points r where r.event_id=draw.event_id and r.division_id=draw.division_id and r.player_id=s.id) recorded
    from priced p join public.draw_entries e on e.id=p.entry_id
    cross join lateral (values (1,e.player_one_id,e.player_one_name),(2,e.player_two_id,e.player_two_name)) s(slot,id,name)
    where s.slot=1 or s.id is not null or nullif(btrim(s.name),'') is not null
  ), pending as (
    select p.*,reviewed.choices,jsonb_agg(jsonb_build_object('id',s.id::text,'name',s.name) order by s.slot) players
    from priced p join slots s on s.entry_id=p.entry_id and not s.recorded
    cross join lateral (
      select coalesce(jsonb_agg(r.value order by r.ordinality),'[]'::jsonb) choices from jsonb_array_elements(rules) with ordinality r(value,ordinality)
      where p.event_points is null and p.round_code is null and (
        (tier.code='major' and p.low>=9 and p.high<=16 and (
          (r.value->>'round_code'='r16_9' and p.low<=9 and p.high>=9)
          or (r.value->>'round_code'='r16_10' and p.low<=10 and p.high>=10)
          or (r.value->>'round_code'='r16_11_12' and p.low<=12 and p.high>=11)
          or (r.value->>'round_code'='r16_13_16' and p.low<=16 and p.high>=13)))
        or (p.low>32 and tier.code='major' and r.value->>'round_code'='r32_17' and r.value->>'round_label' ~ '17th[[:space:]]*\+')
      )
    ) reviewed
    group by p.entry_id,p.low,p.high,p.main,p.placement_span,p.placement,p.round_code,p.note,p.team_name,p.event_points,reviewed.choices
  ), selected as (
    select p.*,choice.rule is not null as manual,
      case when p.event_points is not null then jsonb_build_object('id',null,'points',p.event_points,
        'round_code','placement_'||regexp_replace(regexp_replace(p.placement,'[^0-9]+','_','g'),'_$',''),
        'round_label',p.placement,'source',draw.scoring_rules#>>'{ranking_points,source_url}',
        'basis',draw.scoring_rules#>>'{ranking_points,basis}')
      else coalesce(choice.rule,configured.rule) end as rule
    from pending p
    left join lateral (select c as rule from jsonb_array_elements(p.choices) c
      where c->>'round_code'=p_overrides->>p.entry_id::text limit 1) choice on true
    left join lateral (select r as rule from jsonb_array_elements(rules) r where r->>'round_code'=p.round_code limit 1) configured on true
  )
  select coalesce((select jsonb_agg(jsonb_build_object('entry_id',p.entry_id,'entry',jsonb_build_object('id',p.entry_id,'team_name',p.team_name),
    'placement',p.placement,'placementBand',jsonb_build_object('low',p.low,'high',p.high),
    'roundCode',p.round_code,'requiresManualPlacement',p.round_code is null and p.event_points is null,
    'note',case when p.round_code is null and p.event_points is null then p.note end,'overrideRules',p.choices,
    'selectedRoundCode',coalesce(p.rule->>'round_code',p.round_code,''),'pointsRule',p.rule,'players',p.players)
    order by coalesce(substring(p.placement from '[0-9]+')::integer,99),p.team_name,p.entry_id) from selected p),'[]'::jsonb),
  coalesce((select jsonb_agg(jsonb_build_object('player_id',s.id::text,'event_id',draw.event_id::text,'division_id',draw.division_id,
    'points_table_id',p.rule->'id','round_code',p.rule->>'round_code','points',p.rule->'points','event_date',event.start_date,
    'config_snapshot',jsonb_build_object('source','native_draw','draw_id',draw.id,'draw_kind','main','entry_id',p.entry_id,
      'team_name',p.team_name,'player_name',s.name,'final_placement',p.placement,'ranking_category',division.ranking_category,
      'ranking_tier',jsonb_build_object('id',tier.id,'code',tier.code,'name',tier.name),
      'points_rule',jsonb_build_object('id',p.rule->'id','round_code',p.rule->>'round_code','round_label',p.rule->>'round_label',
        'points',p.rule->'points','source',coalesce(nullif(p.rule->>'source',''),'ranking_points_table'),'basis',nullif(p.rule->>'basis',''))
        || case when p.manual then '{"selection":"manual"}'::jsonb else '{}'::jsonb end))
    order by coalesce(substring(p.placement from '[0-9]+')::integer,99),p.team_name,p.entry_id,s.slot)
    from selected p join slots s on s.entry_id=p.entry_id and not s.recorded where p.rule is not null and s.id is not null),'[]'::jsonb),
  (select string_agg(s.name,', ' order by s.entry_id,s.slot) from slots s where s.id is null or s.id<=0),
  exists(select 1 from slots s where s.id is not null group by s.id having count(*)>1),
  exists(select 1 from jsonb_each(p_overrides) o where jsonb_typeof(o.value)<>'string'
    or not exists(select 1 from selected p where p.entry_id::text=o.key and p.manual)),
  exists(select 1 from selected p where p.rule is null),
  exists(select 1 from selected p where p.rule is null and jsonb_array_length(p.choices)=0)
  into proposals,awards,missing,duplicate_players,invalid_override,unresolved,unconfigured;

  result:=result||jsonb_build_object('rules',rules,'rows',proposals,'evidence',jsonb_build_object(
    'results',public.tm_result_fingerprint(draw.division_id),'eventDate',event.start_date,
    'placementRules',draw.scoring_rules->'ranking_points','rankingTier',tier.id,'rankingCategory',division.ranking_category));
  if invalid_override then return result||jsonb_build_object('issue','A points rule choice does not apply to this unresolved placement.'); end if;
  if missing is not null then return result||jsonb_build_object('issue','Link the 4M profiles before awarding points for '||missing||'.'); end if;
  if duplicate_players then return result||jsonb_build_object('issue','A player appears in multiple placements. Review the draw first.'); end if;
  if unconfigured then return result||jsonb_build_object('issue','Configure a verified points rule for the uncovered placements before awarding points.'); end if;
  if unresolved then return result||jsonb_build_object('issue','Review a points rule for every placement.'); end if;
  return result||jsonb_build_object('state',case when jsonb_array_length(awards)>0 then 'ready' else 'recorded' end,'awards',awards);
end $$;

revoke all on function private.native_award_ordinal(integer),private.native_award_bracket_placements(uuid,integer),
  private.native_award_placement(integer,integer,boolean,text),private.plan_admin_native_ranking_awards(uuid,jsonb)
  from public,anon,authenticated,service_role;
