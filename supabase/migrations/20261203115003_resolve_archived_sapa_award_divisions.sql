-- Archive points are usable only when the verified capture includes exact
-- competition, class and player proof. Names remain presentation data.
create index if not exists idx_players_approved_rankedin_identity
  on public.players (upper(btrim(rankedin_id)))
  where approved is true and account_type='player' and rankedin_id is not null;

create function private.native_sapa_archived_award_division(
  p_category text,p_edition date,p_event bigint,p_class text
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  event public.calendar;
  context jsonb;
  link jsonb;
  provider text;
  division_scope jsonb;
  division_count bigint;
  publication jsonb;
  evidence jsonb;
  rows jsonb;
  awards jsonb;
  public_count integer;
  nonpublic_count integer;
  unmatched_count integer;
  mappings jsonb;
  event_date date;
  division_key text;
  category text;
  source_scope jsonb;
  source_category text;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_edition not between date '0001-01-01' and (now() at time zone 'Africa/Johannesburg')::date
    or p_event is null or p_event<=0 or private.native_breakdown_exact_id(p_class) is distinct from true then
    return jsonb_build_object('issue','Choose an exact historical SAPA tournament and class.');
  end if;

  select * into event from public.calendar c
  where c.id=p_event and c.is_league is distinct from true and c.is_quick_event is distinct from true
    and c.is_weekly is distinct from true and c.is_visible is distinct from false and c.cancelled_at is null
    and coalesce(c.registration_access,'public')='public' and coalesce(c.sanction_status,'approved')='approved'
    and coalesce(lower(btrim(c.sapa_status)),'') not in ('','none')
    and lower(coalesce(c.event_status,'')) not in ('draft','pending','private','withdrawn','cancelled','canceled');
  if not found then
    return jsonb_build_object('issue','This archived class needs a public, approved SAPA tournament.');
  end if;

  event_date:=coalesce(event.end_date,event.start_date);
  if event_date is null or event_date>p_edition or event_date+interval '12 months'<=p_edition then
    return jsonb_build_object('issue','This archived tournament is outside the edition’s rolling 12-month window.');
  end if;
  division_key:='archive:'||p_class;
  -- The public archive guard also verifies the unique current Calendar link,
  -- released class, finished results and absence of a published native draw.
  context:=private.native_breakdown_event(p_event,division_key,p_edition);
  if context->>'source' is distinct from 'archive' or context->>'eventType' is distinct from 'tournament' then
    return jsonb_build_object('issue','This class needs a verified public archive linked to the exact tournament.');
  end if;
  link:=private.admin_migration_event_link(event.rankedin_id::text,event.rankedin_url,event.is_league,event.is_quick_event);
  provider:=link->>'providerId';

  select a.data into publication from private.rankedin_history_records a
  where a.kind='event' and a.record_key='published-tournament:'||provider
    and a.event_key='tournament:'||provider and a.data->>'providerId'=provider;
  evidence:=publication->'rankingAwardEvidence';
  if publication->>'rankingAwardEvidenceStatus' is distinct from 'verified'
    or publication->>'pointsStatus'='no-sapa'
    or evidence->'version' is distinct from '1'::jsonb
    or evidence->'rankingId' is distinct from '15809'::jsonb
    or evidence->'providerId' is distinct from to_jsonb(provider)
    or jsonb_typeof(evidence->'divisions') is distinct from 'array' then
    return jsonb_build_object('issue','Capture verified, player-linked SAPA awards for this archived tournament first.');
  end if;

  select count(*),(jsonb_agg(r.value))->0 into division_count,division_scope
  from jsonb_array_elements(evidence->'divisions') r(value) where r.value->'classId'=to_jsonb(p_class);
  if division_count<>1 or division_scope->>'entryType' is distinct from 'doubles' then
    return jsonb_build_object('issue','This archived class needs a single verified doubles award allocation.');
  end if;
  category:=division_scope->>'category';
  source_scope:=division_scope->'sourceScope';
  if source_scope is not null and source_scope<>'null'::jsonb then
    if jsonb_typeof(source_scope) is distinct from 'object'
      or jsonb_typeof(source_scope->'matchType') is distinct from 'number'
      or jsonb_typeof(source_scope->'ageGroup') is distinct from 'number'
      or source_scope->>'matchType' !~ '^[0-9]{1,9}$' or source_scope->>'ageGroup' !~ '^[0-9]{1,9}$' then
      return jsonb_build_object('issue','The archived class has inconsistent SAPA category evidence.');
    end if;
    source_category:=case
      when source_scope->'matchType'='3'::jsonb and source_scope->'ageGroup'='82'::jsonb then 'men'
      when source_scope->'matchType'='4'::jsonb and source_scope->'ageGroup'='83'::jsonb then 'women'
      else 'other' end;
  end if;
  if (division_scope ? 'category' and jsonb_typeof(division_scope->'category') not in ('string','null'))
    or (category is not null and source_category is not null and category is distinct from source_category)
    or (coalesce(source_category,category) is not null and coalesce(source_category,category) is distinct from p_category) then
    return jsonb_build_object('issue','The archived class category does not match this SAPA Main edition.');
  end if;

  rows:=division_scope->'rows';
  if jsonb_typeof(rows) is distinct from 'array' then
    return jsonb_build_object('issue','The archived class does not contain verified award results.');
  end if;
  if jsonb_array_length(rows) not between 1 and 12500 or exists (
    select from jsonb_array_elements(rows) r(value) where
      jsonb_typeof(r.value->'entryId') is distinct from 'string'
      or private.native_breakdown_exact_id(r.value->>'entryId') is distinct from true
      or jsonb_typeof(r.value->'position') is distinct from 'string'
      or char_length(btrim(r.value->>'position')) not between 1 and 50
      or r.value->>'position' !~ '[^[:space:]]' or r.value->>'position' ~ '[[:cntrl:]]'
      or case when jsonb_typeof(r.value->'points')='number' then
        (r.value->>'points')::numeric not between 0 and '1.7976931348623157e308'::numeric else true end
      or case when jsonb_typeof(r.value->'providerIds')='array' then
        jsonb_array_length(r.value->'providerIds')<>2 or exists (
          select from jsonb_array_elements(r.value->'providerIds') player(value)
          where jsonb_typeof(player.value)<>'null' and (
            jsonb_typeof(player.value)<>'string' or player.value#>>'{}' !~ '^R[0-9]{9}$')
        ) else true end
  ) or exists (
    select from jsonb_array_elements(rows) r(value) group by r.value->>'entryId' having count(*)>1
  ) then
    return jsonb_build_object('issue','The archived award rows need exact placements, points and two identified or unresolved player slots.');
  end if;
  if exists (
    select provider_id from jsonb_array_elements(rows) r(value)
    cross join lateral jsonb_array_elements_text(r.value->'providerIds') slots(provider_id)
    where provider_id is not null group by provider_id having count(*)>1
  ) then
    return jsonb_build_object('issue','A provider player appears more than once in this archived class.');
  end if;

  with slots as materialized (
    select (r.value->>'entryId')::bigint entry_id,provider_id,s.slot,
      (r.value->>'points')::numeric points,
      case when lower(btrim(r.value->>'position'))='1st' then '1' else btrim(r.value->>'position') end position
    from jsonb_array_elements(rows) r(value)
    cross join lateral jsonb_array_elements_text(r.value->'providerIds') with ordinality s(provider_id,slot)
  ), matched as materialized (
    select s.provider_id,count(p.id) matches,min(p.id) player_id
    from (select distinct provider_id from slots where provider_id is not null) s
    left join public.players p on upper(btrim(p.rankedin_id))=s.provider_id
      and p.approved is true and p.account_type='player' and p.rankedin_id is not null
    group by s.provider_id
  ), resolved as (
    select s.*,m.matches,m.player_id,p.id is not null publicly_visible
    from slots s left join matched m using (provider_id)
    left join private.native_sapa_main_public_players p on p.id=m.player_id and m.matches=1
  )
  select coalesce(jsonb_agg(jsonb_build_object('playerId',player_id::text,'eventId',p_event::text,
    'divisionId',division_key,'eventDate',to_char(event_date,'YYYY-MM-DD'),'position',position,'points',points)
    order by player_id) filter (where publicly_visible),'[]'::jsonb),
    count(*) filter (where publicly_visible),count(*) filter (where matches=1 and not publicly_visible),
    count(*) filter (where matches is distinct from 1),
    jsonb_agg(jsonb_build_array(entry_id,slot,matches,case when matches=1 then player_id end,publicly_visible)
      order by entry_id,slot)
  into awards,public_count,nonpublic_count,unmatched_count,mappings from resolved;

  return jsonb_build_object('summary',jsonb_build_object(
      'eventId',p_event::text,'divisionId',division_key,'eventName',context->>'eventName',
      'divisionName',context->>'divisionName','eventDate',context->>'eventDate','source','archive',
      'awardCount',public_count,'nonpublicAwardCount',nonpublic_count,'unmatchedAwardCount',unmatched_count,
      'categoryUnverified',coalesce(source_category,category) is null),
    'awards',awards,'evidenceKey',encode(sha256(convert_to(
      jsonb_build_array(provider,context->'evidenceKey',division_scope,mappings)::text,'UTF8')),'hex'));
end $$;

create function public.list_admin_archived_sapa_award_divisions(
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

  with candidate as (
    select c.id event_id,coalesce(c.end_date,c.start_date) event_date,e.value->>'classId' class_id
    from public.calendar c
    cross join lateral (select private.admin_migration_event_link(c.rankedin_id::text,
      c.rankedin_url,c.is_league,c.is_quick_event) value offset 0) link
    join private.rankedin_history_records a on a.kind='event' and a.record_key='published-tournament:'||(link.value->>'providerId')
      and a.event_key='tournament:'||(link.value->>'providerId') and a.data->>'rankingAwardEvidenceStatus'='verified'
    cross join lateral jsonb_array_elements(case when jsonb_typeof(a.data#>'{rankingAwardEvidence,divisions}')='array'
      then a.data#>'{rankingAwardEvidence,divisions}' else '[]'::jsonb end) e(value)
    where c.is_league is distinct from true and c.is_quick_event is distinct from true and c.is_weekly is distinct from true
      and c.is_visible is distinct from false and c.cancelled_at is null
      and coalesce(c.registration_access,'public')='public' and coalesce(c.sanction_status,'approved')='approved'
      and coalesce(lower(btrim(c.sapa_status)),'') not in ('','none')
      and coalesce(c.end_date,c.start_date) between p_from and p_through
      and coalesce(c.end_date,c.start_date)+interval '12 months'>p_edition
      and link.value->'conflict'='false'::jsonb and link.value->>'eventType'='tournament'
      and e.value->>'entryType'='doubles' and (e.value->>'category' is null or e.value->>'category'=p_category)
      and (query is null or strpos(lower(c.event_name),lower(query))>0 or exists(
        select from jsonb_array_elements(case when jsonb_typeof(a.data->'classes')='array'
          then a.data->'classes' else '[]'::jsonb end) l(value)
        where l.value->>'Id'=e.value->>'classId' and strpos(lower(l.value->>'Name'),lower(query))>0))
  ), page as materialized (
    select c.event_date,c.event_id,c.class_id,source.division->'summary' summary
    from candidate c cross join lateral (
      select private.native_sapa_archived_award_division(p_category,p_edition,c.event_id,c.class_id) division offset 0
    ) source
    where source.division ? 'summary'
    order by c.event_date desc,c.event_id desc,c.class_id collate "C"
    limit p_limit+1 offset p_offset
  ), numbered as (
    select *,row_number() over(order by event_date desc,event_id desc,class_id collate "C") row_number from page
  )
  select coalesce(jsonb_agg(summary order by row_number) filter (where row_number<=p_limit),'[]'::jsonb),
    count(*)>p_limit into divisions,has_more from numbered;
  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'from',to_char(p_from,'YYYY-MM-DD'),'through',to_char(p_through,'YYYY-MM-DD'),'query',query,
    'policy','sapa_main_best_8_rolling_12_months','divisions',divisions,'hasMore',has_more,
    'nextOffset',case when has_more then p_offset+p_limit end);
end $$;

revoke all on function private.native_sapa_archived_award_division(text,date,bigint,text),
  public.list_admin_archived_sapa_award_divisions(text,date,date,date,integer,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function public.list_admin_archived_sapa_award_divisions(text,date,date,date,integer,integer,text)
  to authenticated;
notify pgrst,'reload schema';
