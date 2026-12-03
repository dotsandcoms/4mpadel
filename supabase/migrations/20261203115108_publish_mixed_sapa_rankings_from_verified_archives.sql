-- Historical awards become an explicit source of the same SAPA Main edition.
alter table private.native_sapa_award_edition_reviews
  add column archive_sources jsonb not null default '[]'::jsonb check (jsonb_typeof(archive_sources)='array');

create function private.calculate_sapa_award_standings(sources jsonb,p_counted_limit integer)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  result_count bigint;
  player_count bigint;
  overlap record;
  standings jsonb;
  results jsonb;
  tie_breaks jsonb;
begin
  select sum(jsonb_array_length(s.value->'awards')) into result_count
    from jsonb_array_elements(sources) s(value);
  if result_count is null or result_count not between 1 and 25000 then
    raise exception 'This edition needs between 1 and 25,000 confirmed public 4M award results.' using errcode='22023';
  end if;

  select r."playerId" player_id,r."eventId" event_id,s.value#>>'{summary,eventName}' event_name,
    (select p.name from private.native_sapa_main_public_players p where p.id=r."playerId") player_name,
    array_agg(s.value#>>'{summary,divisionName}' order by r."divisionId") division_names
  into overlap
  from jsonb_array_elements(sources) s(value)
  cross join lateral jsonb_to_recordset(s.value->'awards') r("playerId" bigint,"eventId" bigint,"divisionId" text)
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
    cross join lateral jsonb_to_recordset(s.value->'awards') r("playerId" bigint,"eventId" bigint,"divisionId" text,
      "eventDate" date,position text,points numeric)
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

  return jsonb_build_object('standings',standings,'results',results,'tieBreaks',tie_breaks);
end $$;

create function private.plan_admin_native_sapa_mixed_ranking_edition(
  p_category text,p_edition date,p_division_ids uuid[],p_archive_sources jsonb,p_counted_limit integer
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  selected uuid[];
  archives jsonb;
  sources jsonb;
  source_issue text;
begin
  if p_category is null or p_category not in ('men','women')
    or p_edition is null or p_edition not between date '0001-01-01' and (now() at time zone 'Africa/Johannesburg')::date
    or p_counted_limit is distinct from 8 or p_division_ids is null
    or jsonb_typeof(p_archive_sources) is distinct from 'array' then
    raise exception 'Choose a SAPA Main category, edition and exact award divisions.' using errcode='22023';
  end if;
  if jsonb_array_length(p_archive_sources) not between 1 and 25000
    or cardinality(p_division_ids)+jsonb_array_length(p_archive_sources)>25000 then
    raise exception 'Choose between 1 and 25,000 exact divisions, including at least one archived division.' using errcode='22023';
  end if;
  if exists (select from jsonb_array_elements(p_archive_sources) a(value) where
    case when jsonb_typeof(a.value)='object' then
      a.value-array['eventId','divisionId']<>'{}'::jsonb
      or jsonb_typeof(a.value->'eventId') is distinct from 'string'
      or private.native_breakdown_exact_id(a.value->>'eventId') is distinct from true
      or jsonb_typeof(a.value->'divisionId') is distinct from 'string'
      or left(a.value->>'divisionId',8) is distinct from 'archive:'
      or private.native_breakdown_exact_id(substr(a.value->>'divisionId',9)) is distinct from true
    else true end) then
    raise exception 'Choose archived divisions using exact 4M event and historical class IDs.' using errcode='22023';
  end if;

  select coalesce(array_agg(distinct id order by id) filter (where id is not null),'{}'::uuid[])
    into selected from unnest(p_division_ids) a(id);
  select jsonb_agg(a.value order by (a.value->>'eventId')::bigint,a.value->>'divisionId')
    into archives from (select distinct value from jsonb_array_elements(p_archive_sources)) a;
  if cardinality(selected)<>cardinality(p_division_ids) or jsonb_array_length(archives)<>jsonb_array_length(p_archive_sources) then
    raise exception 'Choose each exact source division once.' using errcode='22023';
  end if;

  with resolved as materialized (
    select private.native_sapa_award_division(p_category,p_edition,id) source from unnest(selected) a(id)
    union all
    select private.native_sapa_archived_award_division(p_category,p_edition,(a.value->>'eventId')::bigint,
      substr(a.value->>'divisionId',9)) from jsonb_array_elements(archives) a(value)
  )
  select jsonb_agg(source order by (source#>>'{summary,eventDate}')::date desc,
    (source#>>'{summary,eventId}')::bigint desc,source#>>'{summary,divisionId}'),min(source->>'issue')
  into sources,source_issue from resolved;
  if source_issue is not null then raise exception '%',source_issue using errcode='22023'; end if;

  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'divisionIds',to_jsonb(p_division_ids),'archiveSources',archives,'archivedDivisionCount',jsonb_array_length(archives),
    'countedLimit',p_counted_limit,'policy','sapa_main_best_8_rolling_12_months',
    'unmatchedAwardCount',(select coalesce(sum((s.value#>>'{summary,unmatchedAwardCount}')::integer),0)
      from jsonb_array_elements(sources) s(value)),
    'divisions',(select jsonb_agg(s.value->'summary' order by s.position)
      from jsonb_array_elements(sources) with ordinality s(value,position)),
    'evidence',(select jsonb_agg(jsonb_build_object('eventId',s.value#>>'{summary,eventId}',
      'divisionId',s.value#>>'{summary,divisionId}','key',s.value->>'evidenceKey') order by s.position)
      from jsonb_array_elements(sources) with ordinality s(value,position)))
    ||private.calculate_sapa_award_standings(sources,p_counted_limit);
end $$;

create or replace function private.plan_admin_native_sapa_ranking_edition(
  p_category text,p_edition date,p_division_ids uuid[],p_counted_limit integer
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  local_today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date;
  selected uuid[];
  sources jsonb;
  source_issue text;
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
  select jsonb_agg(source order by id),min(source->>'issue') into sources,source_issue from resolved;
  if source_issue is not null then
    raise exception '%',source_issue using errcode='22023';
  end if;
  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),'divisionIds',to_jsonb(selected),
    'countedLimit',p_counted_limit,'policy','sapa_main_best_8_rolling_12_months',
    'divisions',(select jsonb_agg(s.value->'summary' order by (s.value#>>'{summary,eventDate}')::date desc,
      (s.value#>>'{summary,eventId}')::bigint desc,s.value#>>'{summary,divisionId}') from jsonb_array_elements(sources) s(value)),
    'evidence',(select jsonb_agg(jsonb_build_object('divisionId',s.value#>>'{summary,divisionId}',
      'key',s.value->>'evidenceKey') order by s.value#>>'{summary,divisionId}') from jsonb_array_elements(sources) s(value)))
    ||private.calculate_sapa_award_standings(sources,p_counted_limit);
end $$;


create function private.prepare_sapa_award_publication(
  p_category text,p_edition date,p_reference text,p_counted_limit integer,p_actor uuid,plan jsonb
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  standings jsonb;
  results jsonb;
  source_key text;
  standings_review jsonb;
  baseline jsonb;
begin
  standings:=plan->'standings';
  results:=private.native_breakdown_input(p_reference,plan->'results');

  source_key:=private.native_sapa_main_ranking_payload_key(p_category,p_edition,p_reference,standings);
  standings_review:=private.native_sapa_main_ranking_review(p_category,p_edition,p_reference,standings,source_key,p_actor);
  if exists (
    with standing_ids as (select r.value->>'playerId' id from jsonb_array_elements(standings) r(value)),
      result_ids as (select distinct r.value->>'playerId' id from jsonb_array_elements(results) r(value))
    select from standing_ids s full outer join result_ids r using(id) where s.id is null or r.id is null
  ) then
    raise exception 'Every player in the proposed standings needs a complete result history.' using errcode='22023';
  end if;
  baseline:=private.native_sapa_award_edition_baseline(p_category,standings);

  return jsonb_build_object('version',case when plan ? 'archiveSources' then 2 else 1 end,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'divisionIds',plan->'divisionIds','reference',p_reference,'countedLimit',p_counted_limit,
    'baseRevision',standings_review->'revision','nextRevision',(standings_review->>'revision')::integer+1,
    'standingCount',standings_review->'sourceCount','resultCount',jsonb_array_length(results),
    'divisions',plan->'divisions','standings',standings_review->'rows',
    'tieBreaks',coalesce(plan->'tieBreaks','[]'::jsonb),
    'results',results,'standingsPayloadKey',source_key,'standingsReviewKey',standings_review->>'reviewKey',
    'sourceEvidence',coalesce(plan->'evidence','[]'::jsonb))||baseline
    ||case when plan ? 'archiveSources' then jsonb_build_object('archiveSources',plan->'archiveSources',
      'archivedDivisionCount',plan->'archivedDivisionCount','unmatchedAwardCount',plan->'unmatchedAwardCount') else '{}'::jsonb end;
end $$;

create or replace function private.native_sapa_award_edition_plan(
  p_category text,p_edition date,p_division_ids uuid[],p_reference text,p_counted_limit integer,p_actor uuid
) returns jsonb language sql stable set search_path='' as $$
  select private.prepare_sapa_award_publication(p_category,p_edition,p_reference,p_counted_limit,p_actor,
    private.plan_admin_native_sapa_ranking_edition(p_category,p_edition,p_division_ids,p_counted_limit)
      ||jsonb_build_object('divisionIds',to_jsonb(p_division_ids)))
$$;

create function private.native_sapa_mixed_award_edition_plan(
  p_category text,p_edition date,p_division_ids uuid[],p_archive_sources jsonb,p_reference text,p_counted_limit integer,p_actor uuid
) returns jsonb language sql stable set search_path='' as $$
  select private.prepare_sapa_award_publication(p_category,p_edition,p_reference,p_counted_limit,p_actor,
    private.plan_admin_native_sapa_mixed_ranking_edition(p_category,p_edition,p_division_ids,p_archive_sources,p_counted_limit))
$$;

create function private.lock_sapa_archived_award_edition_sources(p_division_ids uuid[],p_archive_sources jsonb)
returns void language plpgsql volatile set search_path='' as $$
declare
  archive_event_ids bigint[];
  event_id bigint;
  archive_keys text[];
begin
  select array_agg(distinct a."eventId" order by a."eventId") into archive_event_ids
    from jsonb_to_recordset(p_archive_sources) a("eventId" bigint);
  for event_id in select e.id from (
    select unnest(archive_event_ids) id union
    select v.event_id from public.tournament_divisions v where v.id=any(p_division_ids)
  ) e order by e.id loop
    perform pg_advisory_xact_lock(hashtextextended('tm:'||event_id,0));
  end loop;
  begin
    perform c.id from public.calendar c where c.id=any(archive_event_ids) order by c.id for share nowait;
    select array_agg(distinct 'published-tournament:'||(link.value->>'providerId')) into archive_keys
      from public.calendar c cross join lateral
        (select private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event) value) link
      where c.id=any(archive_event_ids) and link.value->>'providerId' is not null;
    perform r.record_key from private.rankedin_history_records r where r.kind='event' and r.record_key=any(archive_keys)
      order by r.record_key for share nowait;
    perform p.id from public.players p where upper(btrim(p.rankedin_id)) in (
      select upper(item.value #>> '{}') from private.rankedin_history_records r
      cross join lateral jsonb_path_query(r.data,'$.rankingAwardEvidence.divisions[*].rows[*].providerIds[*]') item(value)
      where r.kind='event' and r.record_key=any(archive_keys) and jsonb_typeof(item.value)='string'
    ) order by p.id for share nowait;
  exception when lock_not_available then
    raise exception 'An archived award source is being refreshed. Review the SAPA edition again.' using errcode='40001';
  end;
end $$;

create function public.review_admin_native_sapa_mixed_ranking_edition(
  p_category text,p_edition date,p_division_ids uuid[],p_archive_sources jsonb,p_reference text,
  p_counted_limit integer,p_confirm_archive_category boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  reference text:=btrim(p_reference);
  plan jsonb;
  review private.native_sapa_award_edition_reviews;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_edition not between date '0001-01-01' and (now() at time zone 'Africa/Johannesburg')::date
    or p_counted_limit is distinct from 8 then
    raise exception 'Choose a current SAPA Main edition using the approved Best 8 tournament policy.' using errcode='22023';
  end if;
  if reference is null or char_length(reference) not between 1 and 200 or reference !~ '[^[:space:]]'
    or reference ~ '[[:cntrl:]]' then
    raise exception 'Enter an approved policy reference of up to 200 characters.' using errcode='22023';
  end if;

  if p_confirm_archive_category is distinct from true then
    raise exception 'Confirm the selected archived divisions belong to this SAPA Main category and review their award coverage.'
      using errcode='22023';
  end if;
  plan:=private.native_sapa_mixed_award_edition_plan(p_category,p_edition,p_division_ids,p_archive_sources,reference,p_counted_limit,actor);
  delete from private.native_sapa_award_edition_reviews r
    where r.actor_id=actor and r.category=p_category and r.published_at is null and r.expires_at<=clock_timestamp();
  insert into private.native_sapa_award_edition_reviews(actor_id,category,edition,selected_divisions,reference,
    counted_limit,archive_sources,plan_hash,expires_at)
  values(actor,p_category,p_edition,p_division_ids,reference,p_counted_limit,plan->'archiveSources',
    encode(sha256(convert_to(plan::text,'UTF8')),'hex'),clock_timestamp()+interval '20 minutes')
  returning * into review;
  return (plan-array['results','standingsPayloadKey','standingsReviewKey','sourceEvidence','baselineEvidence'])
    ||jsonb_build_object('reviewToken',review.token,'expiresAt',
      to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create or replace function public.confirm_admin_native_sapa_ranking_edition(
  p_category text,p_edition date,p_review_token uuid,p_confirm_complete boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  review private.native_sapa_award_edition_reviews;
  saved private.native_sapa_main_ranking_editions;
  plan jsonb;
  breakdown_review jsonb;
  breakdown_receipt jsonb;
  saved_receipt jsonb;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null or p_review_token is null
    or p_confirm_complete is distinct from true then
    raise exception 'Review the edition and confirm this is the complete event selection for its standings and results.'
      using errcode='22023';
  end if;
  select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.category=p_category and r.edition=p_edition;
  if not found then
    raise exception 'This ranking review is unavailable. Review the current SAPA edition again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  -- Both existing CSV tools use this same category lock.
  perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
  perform private.require_native_sapa_main_admin();
  select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.category=p_category and r.edition=p_edition for update;
  if not found or (review.receipt is null and review.expires_at<=clock_timestamp()) then
    raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  if not exists(select from private.native_sapa_main_ranking_editions e where e.category=p_category) then
    -- The parallel imported-edition worker does not take the native lock.
    lock table private.sapa_main_ranking_editions in share mode;
  end if;
  if review.archive_sources<>'[]'::jsonb then
    perform private.lock_sapa_archived_award_edition_sources(review.selected_divisions,review.archive_sources);
  end if;
  perform private.lock_native_sapa_award_edition_sources(review.selected_divisions);
  perform private.require_native_sapa_main_admin();
  if review.expires_at<=clock_timestamp() then
    raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
  end if;
  begin
    if review.archive_sources='[]'::jsonb then
      plan:=private.native_sapa_award_edition_plan(p_category,p_edition,review.selected_divisions,
        review.reference,review.counted_limit,actor);
    else
      plan:=private.native_sapa_mixed_award_edition_plan(p_category,p_edition,review.selected_divisions,
        review.archive_sources,review.reference,review.counted_limit,actor);
    end if;
  exception when sqlstate '22023' then
    raise exception 'The selected divisions, awards, or current standing changed. Review the SAPA edition again.' using errcode='40001';
  end;
  if encode(sha256(convert_to(plan::text,'UTF8')),'hex') is distinct from review.plan_hash then
    raise exception 'The selected divisions, awards, or current standing changed. Review the SAPA edition again.' using errcode='40001';
  end if;

  -- A new award-source review always owns its results in a distinct edition
  -- revision, including when a correction leaves the standings totals unchanged.
  insert into private.native_sapa_main_ranking_editions(category,revision,edition,reference,source_count,
    publisher_id,payload_key,review_key)
  values(p_category,(plan->>'nextRevision')::integer,p_edition,review.reference,(plan->>'standingCount')::integer,
    actor,plan->>'standingsPayloadKey',plan->>'standingsReviewKey')
  returning * into saved;
  insert into private.native_sapa_main_ranking_rows(category,revision,position,player_id,reviewed_name,ranking_rank,points,ranking_change)
  select p_category,saved.revision,r.position,(r.value->>'playerId')::bigint,r.value->>'name',
    (r.value->>'rank')::integer,(r.value->>'points')::numeric,(r.value->>'change')::integer
  from jsonb_array_elements(plan->'standings') with ordinality r(value,position);

  -- Reuse the existing exact-edition history validation and writer. A failure
  -- here rolls back the standings, receipt, and all associated result rows.
  breakdown_review:=private.build_native_breakdown_review(saved,review.reference,plan->'results',actor);
  breakdown_receipt:=public.publish_native_ranking_breakdown(
    p_category,saved.revision,review.reference,plan->'results',breakdown_review->>'reviewKey');
  if breakdown_receipt->'playerCount' is distinct from plan->'standingCount'
    or breakdown_receipt->'rowCount' is distinct from plan->'resultCount'
    or (breakdown_receipt->>'editionRevision')::integer is distinct from saved.revision then
    raise exception 'The standings and result breakdown could not be published together.' using errcode='40001';
  end if;

  if review.archive_sources<>'[]'::jsonb then
    update private.native_ranking_breakdown_rows r
      set reviewed_event=r.reviewed_event||jsonb_build_object('archivedAwardEvidenceKey',source.key)
    from jsonb_to_recordset(plan->'sourceEvidence') source("eventId" bigint,"divisionId" text,key text)
    where r.category=p_category and r.edition_revision=saved.revision and r.revision=(breakdown_receipt->>'revision')::integer
      and r.event_id=source."eventId" and r.division_id=source."divisionId" and left(source."divisionId",8)='archive:';
  end if;

  saved_receipt:=jsonb_build_object('version',plan->'version','category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'editionRevision',saved.revision,'breakdownRevision',breakdown_receipt->'revision','reference',review.reference,
    'divisionCount',jsonb_array_length(plan->'divisions'),'standingCount',plan->'standingCount',
    'resultCount',plan->'resultCount','publishedAt',breakdown_receipt->>'publishedAt','reviewToken',review.token)
    ||case when plan ? 'archiveSources' then jsonb_build_object('archivedDivisionCount',plan->'archivedDivisionCount',
      'unmatchedAwardCount',plan->'unmatchedAwardCount') else '{}'::jsonb end;
  update private.native_sapa_award_edition_reviews r set published_at=saved.published_at,receipt=saved_receipt,
    source_evidence=jsonb_build_object('awards',plan->'sourceEvidence','priorEdition',plan->'baseline',
      'newlyIdentifiedPlayers',plan->'addedPlayerCount','omittedIdentifiedPlayers',plan->'removedPlayerCount')
    where r.token=review.token;
  return saved_receipt;
end $$;

create or replace function public.get_public_native_ranking_breakdown(
  p_category text,p_player_id text,p_edition_revision integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
begin
  if p_category is null or not (p_category=any(private.native_ranking_categories()))
    or private.native_breakdown_exact_id(p_player_id) is distinct from true
    or p_edition_revision is null or p_edition_revision<1 then return null; end if;

  with current_edition as materialized (
    select e.category,e.revision,e.edition from private.native_sapa_main_ranking_editions e
      where e.category=p_category order by e.revision desc limit 1
  ), player as materialized (
    select e.edition,e.revision,r.player_id,r.ranking_rank,r.points
    from current_edition e join private.native_sapa_main_ranking_rows r
      on r.category=e.category and r.revision=e.revision
    join private.native_sapa_main_public_players p on p.id=r.player_id
    where e.revision=p_edition_revision and r.player_id=p_player_id::bigint
  ), publication as materialized (
    select b.revision from private.native_ranking_breakdown_publications b join player p on p.revision=b.edition_revision
    where b.category=p_category order by b.revision desc limit 1
  ), evidence as materialized (
    select r.*,private.native_breakdown_event(r.event_id,r.division_id,p.edition) context
    from player p cross join publication b join private.native_ranking_breakdown_rows r
      on r.category=p_category and r.edition_revision=p.revision and r.revision=b.revision and r.player_id=p.player_id
  ), visible as (
    select jsonb_agg((r.context-'evidenceKey')||jsonb_build_object('eventId',r.event_id::text,'divisionId',r.division_id,
      'points',r.points,'position',r.placement,'counted',r.counted)
      order by r.context->>'eventDate' desc,r.event_id,r.division_id) rows
    from evidence r
    -- A partial result list would no longer substantiate the published total.
    having count(*)>0 and bool_and(case when r.context is not null
      and r.context->'source'=r.reviewed_event->'source' and r.context->'eventType'=r.reviewed_event->'eventType'
      and r.context->'evidenceKey'=r.reviewed_event->'evidenceKey'
      then case when r.reviewed_event ? 'archivedAwardEvidenceKey' then
        coalesce((private.native_sapa_archived_award_division(p_category,(select edition from player),r.event_id,
          substr(r.division_id,9))->>'evidenceKey')=r.reviewed_event->>'archivedAwardEvidenceKey',false)
      else private.native_breakdown_event_member(r.event_id,r.division_id,r.player_id,r.context) end
      else false end)
  )
  select jsonb_build_object('version',1,'category',p_category,'edition',to_char(p.edition,'YYYY-MM-DD'),
    'editionRevision',p.revision,'revision',b.revision,'playerId',p.player_id::text,
    'rank',p.ranking_rank,'points',p.points,'rows',v.rows)
  into result from player p cross join publication b cross join visible v;
  return result;
end $$;

revoke all on function private.calculate_sapa_award_standings(jsonb,integer),
  private.plan_admin_native_sapa_mixed_ranking_edition(text,date,uuid[],jsonb,integer),
  private.prepare_sapa_award_publication(text,date,text,integer,uuid,jsonb),
  private.native_sapa_mixed_award_edition_plan(text,date,uuid[],jsonb,text,integer,uuid),
  private.lock_sapa_archived_award_edition_sources(uuid[],jsonb),
  public.review_admin_native_sapa_mixed_ranking_edition(text,date,uuid[],jsonb,text,integer,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_native_sapa_mixed_ranking_edition(text,date,uuid[],jsonb,text,integer,boolean)
  to authenticated;
notify pgrst,'reload schema';
