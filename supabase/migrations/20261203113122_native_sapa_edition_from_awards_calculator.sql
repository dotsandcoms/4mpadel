-- SAPA Main uses the best eight tournament results in a rolling 12 months.
-- This calculator reads confirmed 4M awards and their frozen provenance.
-- The separate publication RPC owns review, acknowledgement, and writes.
create index admin_native_ranking_award_review_confirmed_scope
  on private.admin_native_ranking_award_reviews(event_id,division_id,draw_id)
  where confirmed_at is not null;

create index if not exists idx_player_ranking_points_reversal
  on public.player_ranking_points(reversal_of) where reversal_of is not null;

create function private.native_sapa_award_division(
  p_category text,p_edition date,p_division uuid
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  division public.tournament_divisions;
  event public.calendar;
  draw public.draws;
  event_date date;
  context jsonb;
  label text;
  final_round integer;
  verified_count bigint;
  nonpublic_count bigint;
  invalid_count bigint;
  awards jsonb;
  evidence_key text;
begin
  select * into division from public.tournament_divisions where id=p_division;
  select * into event from public.calendar where id=division.event_id;
  if event.id is null or event.id<1 then
    return jsonb_build_object('issue','Choose an existing 4M tournament division.');
  end if;
  label:=coalesce(nullif(btrim(event.event_name),''),'Event #'||event.id::text)
    ||' · '||coalesce(nullif(btrim(division.name),''),'Division #'||p_division::text);
  event_date:=coalesce(event.end_date,event.start_date);
  if event_date is null or event_date>p_edition or event_date+interval '12 months'<=p_edition then
    return jsonb_build_object('issue',label||' is outside this edition’s rolling 12-month window.');
  end if;
  if lower(btrim(division.gender)) is distinct from (case p_category when 'men' then 'men' when 'women' then 'ladies' end)
    or coalesce(lower(btrim(division.format)),'') ~ '(^|[^a-z])singles?([^a-z]|$)' then
    return jsonb_build_object('issue',label||' needs a matching saved Men or Ladies doubles division.');
  end if;
  if lower(btrim(coalesce(event.event_status,''))) in ('draft','pending','cancelled','canceled','withdrawn','archived','private') then
    return jsonb_build_object('issue',label||' must be an eligible public, completed tournament division.');
  end if;
  context:=private.native_breakdown_event(event.id,p_division::text,p_edition);
  if context->>'source' is distinct from 'native' or context->>'eventType' is distinct from 'tournament' then
    return jsonb_build_object('issue',label||' must be public, approved and finalised with unchanged 4M results.');
  end if;
  if context->>'tier' is null then
    return jsonb_build_object('issue',label||' needs a saved SAPA sanction tier.');
  end if;
  select * into draw from public.draws d where d.event_id=event.id and d.division_id=p_division
    and d.draw_kind='main' and d.status='completed' and d.completed_at is not null
    and d.format in ('knockout','group_knockout');
  if draw.id is null then
    return jsonb_build_object('issue',label||' needs a completed 4M main knockout draw.');
  end if;
  select max(m.round_number) into final_round from public.draw_matches m
    where m.draw_id=draw.id and m.stage='knockout';
  if final_round is null or final_round not between 1 and 15 then
    return jsonb_build_object('issue',label||' needs a verified knockout result.');
  end if;

  -- Fail the whole division when a live award is missing a confirmed receipt
  -- or no longer matches its booked team, final placement, or recorded award.
  with placements as materialized (
    select distinct on (p.entry_id) p.*
    from private.native_award_bracket_placements(draw.id,final_round) p
    order by p.entry_id,p.placement_span,p.main desc,p.low,p.high
  ), proofs as materialized (
    select a.value award,r.plan_hash,r.token,r.confirmed_at,r.receipt->>'confirmedAt' stamp
    from private.admin_native_ranking_award_reviews r
    cross join lateral jsonb_array_elements(case when jsonb_typeof(r.receipt->'awards')='array'
      then r.receipt->'awards' else '[]'::jsonb end) a(value)
    where r.event_id=event.id and r.division_id=p_division and r.draw_id=draw.id and r.confirmed_at is not null
      and r.receipt->'version'='1'::jsonb and r.receipt->>'eventId'=event.id::text
      and r.receipt->>'divisionId'=p_division::text and r.receipt->>'drawId'=draw.id::text
      and r.receipt->>'reviewToken'=r.token::text
      and r.receipt->>'confirmedAt'=to_char(r.confirmed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      and r.receipt->'awardCount'=to_jsonb(case when jsonb_typeof(r.receipt->'awards')='array'
        then jsonb_array_length(r.receipt->'awards') end)
  ), ledger as materialized (
    select a.* from public.player_ranking_points a where a.event_id=event.id and a.division_id=p_division
  ), missing_slots as (
    select count(*) missing
    from placements p join public.draw_entries e on e.id=p.entry_id and e.draw_id=draw.id
    cross join lateral (values(e.player_one_id),(e.player_two_id)) slots(player_id)
    where slots.player_id is null or slots.player_id<1 or e.player_one_id=e.player_two_id
      or not exists(select from ledger a where a.player_id=slots.player_id and a.reversal_of is null
        and a.config_snapshot->>'entry_id'=e.id::text)
  ), checked as (
    select a.id,a.player_id,a.points,a.round_code,a.config_snapshot,
      r.token,r.plan_hash,
      -- A deeper reviewed knockout band can be displayed as its exact bracket
      -- placement range even if its original award needed a rule selection.
      case when p.main and p.low>32 then
        private.native_award_ordinal(p.low)||'–'||private.native_award_ordinal(p.high)
        else position.placement end as placement,
      visible.id is not null as public_player,
      r.award->>'playerId'=a.player_id::text and r.award->'points'=to_jsonb(a.points)
        and r.award->>'roundCode'=a.round_code and a.player_id>0
        and a.event_date is not distinct from event.start_date
        and a.date_awarded=(r.confirmed_at at time zone 'UTC')::date
        and a.config_snapshot->>'awarded_at'=r.stamp
        and a.config_snapshot->>'source'='native_draw' and a.config_snapshot->>'draw_kind'='main'
        and a.config_snapshot->>'draw_id'=draw.id::text
        and e.player_one_id>0 and e.player_two_id>0 and e.player_one_id<>e.player_two_id
        and a.player_id in (e.player_one_id,e.player_two_id)
        and a.config_snapshot#>>'{ranking_tier,code}' ~ '[^[:space:]]'
        and a.config_snapshot#>>'{points_rule,round_code}'=a.round_code
        and a.config_snapshot#>'{points_rule,points}'=to_jsonb(a.points)
        and a.config_snapshot->>'final_placement'=position.placement
        and p.entry_id is not null as valid
    from ledger a
    left join proofs r on r.award->>'id'=a.id::text
    left join public.draw_entries e on e.draw_id=draw.id and e.id::text=a.config_snapshot->>'entry_id'
    left join placements p on p.entry_id=e.id
    left join lateral private.native_award_placement(p.low,p.high,p.main,a.config_snapshot#>>'{ranking_tier,code}') position on true
    left join private.native_sapa_main_public_players visible on visible.id=a.player_id
    where a.reversal_of is null and not exists(select from public.player_ranking_points b where b.reversal_of=a.id)
  )
  select count(*) filter (where c.public_player),count(*) filter (where not c.public_player),
    count(*) filter (where c.valid is distinct from true)
      + count(*)-count(distinct c.id)
      + (select missing from missing_slots)
      + (select count(*) from proofs r where not exists(select from ledger a where a.id::text=r.award->>'id')),
    coalesce(jsonb_agg(jsonb_build_object('playerId',c.player_id::text,'eventId',event.id::text,
      'divisionId',p_division::text,'eventDate',to_char(event_date,'YYYY-MM-DD'),
      'position',c.placement,'points',c.points) order by c.player_id) filter (where c.public_player),'[]'::jsonb),
    encode(sha256(convert_to(jsonb_build_array(context,draw.id,
      jsonb_agg(jsonb_build_array(c.id,c.player_id,c.points,c.round_code,c.config_snapshot,
        c.token,c.plan_hash,c.public_player) order by c.player_id,c.id))::text,'UTF8')),'hex')
  into verified_count,nonpublic_count,invalid_count,awards,evidence_key
  from checked c;

  if invalid_count<>0 then
    return jsonb_build_object('issue',label||' has awards that do not match the confirmed 4M receipt and finalised results. '
      ||'Check the original award records or use the approved edition import.');
  end if;
  if verified_count=0 then
    return jsonb_build_object('issue',label||' has no confirmed, unreversed awards for public 4M players.');
  end if;
  return jsonb_build_object('summary',jsonb_build_object('eventId',event.id::text,'eventName',context->>'eventName',
    'divisionId',p_division::text,'divisionName',context->>'divisionName','eventDate',to_char(event_date,'YYYY-MM-DD'),
    'awardCount',verified_count,'nonpublicAwardCount',nonpublic_count),
    'evidenceKey',evidence_key,'awards',awards);
end $$;

create function public.list_admin_native_sapa_award_divisions(
  p_category text,p_edition date,p_from date,p_through date,p_limit integer default 50,
  p_offset integer default 0,p_query text default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  local_today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date;
  query text:=nullif(btrim(p_query),'');
  divisions jsonb;
  has_more boolean;
begin
  perform private.require_native_sapa_main_admin();
  if p_category is null or p_category not in ('men','women')
    or p_edition is null or p_edition not between date '0001-01-01' and local_today
    or p_from is null or p_through is null or p_from not between date '0001-01-01' and p_through
    or p_through>p_edition or p_limit is null or p_limit not between 1 and 100
    or p_offset is null or p_offset not between 0 and 2147483547
    or char_length(query)>100 or query ~ '[[:cntrl:]]' then
    raise exception 'Choose a SAPA Main category, eligible edition and valid source search dates.' using errcode='22023';
  end if;

  with page as materialized (
    select candidate.id,candidate.event_id,candidate.event_date,source.division->'summary' summary
    from (
      select d.id,c.id event_id,coalesce(c.end_date,c.start_date) event_date
      from public.calendar c join public.tournament_divisions d on d.event_id=c.id
      where c.is_manual is true and c.is_league is distinct from true and c.is_visible is distinct from false
        and c.cancelled_at is null and d.cancelled_at is null and d.is_active is distinct from false
        and lower(btrim(d.gender))=(case p_category when 'men' then 'men' else 'ladies' end)
        and coalesce(c.end_date,c.start_date) between p_from and p_through
        and coalesce(c.end_date,c.start_date)+interval '12 months'>p_edition
        and (query is null or strpos(lower(c.event_name),lower(query))>0 or strpos(lower(d.name),lower(query))>0)
        and exists(select from private.admin_native_ranking_award_reviews r
          where r.event_id=c.id and r.division_id=d.id and r.confirmed_at is not null)
      order by coalesce(c.end_date,c.start_date) desc,c.id desc,d.id
    ) candidate
    cross join lateral (select private.native_sapa_award_division(p_category,p_edition,candidate.id) division offset 0) source
    where source.division ? 'summary'
    order by candidate.event_date desc,candidate.event_id desc,candidate.id
    limit p_limit+1 offset p_offset
  ), numbered as (
    select *,row_number() over(order by event_date desc,event_id desc,id) row_number from page
  )
  select coalesce(jsonb_agg(summary order by row_number) filter (where row_number<=p_limit),'[]'::jsonb),
    count(*)>p_limit into divisions,has_more from numbered;

  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'from',to_char(p_from,'YYYY-MM-DD'),'through',to_char(p_through,'YYYY-MM-DD'),'query',query,
    'policy','sapa_main_best_8_rolling_12_months','divisions',divisions,'hasMore',has_more,
    'nextOffset',case when has_more then p_offset+p_limit end);
end $$;

create function private.plan_admin_native_sapa_ranking_edition(
  p_category text,p_edition date,p_division_ids uuid[],p_counted_limit integer
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  local_today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date;
  selected uuid[];
  sources jsonb;
  source_issue text;
  result_count bigint;
  player_count bigint;
  overlap record;
  standings jsonb;
  results jsonb;
  tie_breaks jsonb;
begin
  if p_category is null or p_category not in ('men','women')
    or p_edition is null or p_edition not between date '0001-01-01' and local_today
    or p_counted_limit is distinct from 8 or p_division_ids is null
    or cardinality(p_division_ids) not between 1 and 25000 then
    raise exception 'Choose an eligible SAPA Main date and award divisions using the Best 8 tournaments policy.'
      using errcode='22023';
  end if;
  select array_agg(distinct id order by id) filter (where id is not null)
    into selected from unnest(p_division_ids) entries(id);
  if coalesce(cardinality(selected),0)<>cardinality(p_division_ids) then
    raise exception 'Choose each exact source division once.' using errcode='22023';
  end if;

  with resolved as materialized (
    select id,private.native_sapa_award_division(p_category,p_edition,id) source from unnest(selected) a(id)
  )
  select jsonb_agg(source order by id),min(source->>'issue'),sum(jsonb_array_length(source->'awards'))
    into sources,source_issue,result_count from resolved;
  if source_issue is not null then
    raise exception '%',source_issue using errcode='22023';
  end if;
  if result_count is null or result_count not between 1 and 25000 then
    raise exception 'This edition needs between 1 and 25,000 confirmed public 4M award results.' using errcode='22023';
  end if;

  select r."playerId" player_id,r."eventId" event_id,s.value#>>'{summary,eventName}' event_name,
    (select p.name from private.native_sapa_main_public_players p where p.id=r."playerId") player_name,
    array_agg(s.value#>>'{summary,divisionName}' order by r."divisionId") division_names
  into overlap
  from jsonb_array_elements(sources) s(value)
  cross join lateral jsonb_to_recordset(s.value->'awards') r("playerId" bigint,"eventId" bigint,"divisionId" uuid)
  group by r."playerId",r."eventId",s.value#>>'{summary,eventName}' having count(*)>1
  order by r."eventId",r."playerId" limit 1;
  if found then
    raise exception '% (#%) has awards in multiple selected divisions of % (event #%). Review the selection or remove one of these divisions: %.',
      overlap.player_name,overlap.player_id,overlap.event_name,overlap.event_id,array_to_string(overlap.division_names,', ')
      using errcode='22023';
  end if;

  with ranked_results as materialized (
    select r.*,row_number() over(partition by r."playerId"
      order by r.points desc,r."eventDate" desc,r."eventId",r."divisionId") count_order
    from jsonb_array_elements(sources) s(value)
    cross join lateral jsonb_to_recordset(s.value->'awards') r("playerId" bigint,"eventId" bigint,"divisionId" uuid,
      "eventDate" date,position text,points integer)
  ), totals as (
    select "playerId",sum(points) filter (where count_order<=p_counted_limit) points
    from ranked_results group by "playerId"
  ), standings_rows as (
    select *,rank() over(order by points desc) rank from totals
  )
  select (select count(*) from totals),
    (select jsonb_agg(jsonb_build_object('playerId',"playerId"::text,'rank',rank,'points',points) order by rank,"playerId")
      from standings_rows),
    (select jsonb_agg(jsonb_build_object('playerId',"playerId"::text,'eventId',"eventId"::text,'divisionId',"divisionId"::text,
      'position',position,'points',points,'counted',count_order<=p_counted_limit) order by "playerId",count_order)
      from ranked_results),
    (select coalesce(jsonb_agg(jsonb_build_object('playerId',a."playerId"::text,'points',a.points,
      'counted',jsonb_build_object('eventId',a."eventId"::text,'divisionId',a."divisionId"::text,
        'eventDate',to_char(a."eventDate",'YYYY-MM-DD')),
      'additional',jsonb_build_object('eventId',b."eventId"::text,'divisionId',b."divisionId"::text,
        'eventDate',to_char(b."eventDate",'YYYY-MM-DD'))) order by a."playerId"),'[]'::jsonb)
      from ranked_results a join ranked_results b on b."playerId"=a."playerId" and b.points=a.points
      where a.count_order=p_counted_limit and b.count_order=p_counted_limit+1)
  into player_count,standings,results,tie_breaks;
  if player_count not between 1 and 10000 then
    raise exception 'This edition needs between 1 and 10,000 public 4M players.' using errcode='22023';
  end if;

  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),'divisionIds',to_jsonb(selected),
    'countedLimit',p_counted_limit,'policy','sapa_main_best_8_rolling_12_months',
    'standings',standings,'results',results,'tieBreaks',tie_breaks,
    'divisions',(select jsonb_agg(s.value->'summary' order by (s.value#>>'{summary,eventDate}')::date desc,
      (s.value#>>'{summary,eventId}')::bigint desc,s.value#>>'{summary,divisionId}') from jsonb_array_elements(sources) s(value)),
    'evidence',(select jsonb_agg(jsonb_build_object('divisionId',s.value#>>'{summary,divisionId}',
      'key',s.value->>'evidenceKey') order by s.value#>>'{summary,divisionId}') from jsonb_array_elements(sources) s(value)));
end $$;

revoke all on function private.native_sapa_award_division(text,date,uuid),
  private.plan_admin_native_sapa_ranking_edition(text,date,uuid[],integer),
  public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text)
  to authenticated;
notify pgrst,'reload schema';
