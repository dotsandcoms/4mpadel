-- Use the same verified archive scope for reviewing identities and publishing points.
create function private.verified_archived_sapa_award_identity_scope(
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

  return jsonb_build_object('context',context,'providerId',provider,'divisionScope',division_scope,'category',p_category,
    'categoryUnverified',coalesce(source_category,category) is null);
end $$;

-- Preserve the published archive reader during a staged migration. The
-- decision migration replaces this private, empty implementation.
create function private.latest_archived_sapa_award_identity(
  p_event bigint,p_class text,p_entry text,p_side integer
) returns jsonb language sql stable set search_path='' as $$
  select null::jsonb
$$;

create function private.active_archived_sapa_award_identity(
  p_event bigint,p_class text,p_entry text,p_side integer,p_source_key text
) returns jsonb language sql stable set search_path='' as $$
  select null::jsonb
$$;

create function private.native_sapa_archived_award_slots(p_event bigint,p_class text,p_scope jsonb)
returns table(entry_id bigint,slot integer,placement text,points numeric,provider_id text,
  provider_participant_id text,archived_name text,source_key text,matches bigint,automatic_player_id bigint,
  automatic_public boolean,reason text,decision jsonb,effective_player_id bigint,fingerprint text)
language sql stable set search_path='' as $$
  with slots as materialized (
    select (r.value->>'entryId')::bigint entry_id,s.slot::integer slot,
      case when lower(btrim(r.value->>'position'))='1st' then '1' else btrim(r.value->>'position') end placement,
      (r.value->>'points')::numeric points,s.provider_id,
      case when jsonb_typeof(r.value->'providerParticipantIds'->(s.slot::integer-1))='string'
        and private.native_breakdown_exact_id(r.value->'providerParticipantIds'->>(s.slot::integer-1))
        then r.value->'providerParticipantIds'->>(s.slot::integer-1) end provider_participant_id,
      case when jsonb_typeof(r.value->'archivedNames'->(s.slot::integer-1))='string'
        and char_length(btrim(r.value->'archivedNames'->>(s.slot::integer-1))) between 1 and 140
        and r.value->'archivedNames'->>(s.slot::integer-1) !~ '[[:cntrl:]]'
        then btrim(r.value->'archivedNames'->>(s.slot::integer-1)) end archived_name,
      encode(sha256(convert_to(jsonb_build_array(1,p_event,p_class,p_scope->'providerId',p_scope->'category',
        p_scope#>'{context,eventDate}',(p_scope->'divisionScope')-'rows',r.value,s.slot)::text,'UTF8')),'hex') source_key
    from jsonb_array_elements(p_scope#>'{divisionScope,rows}') r(value)
    cross join lateral jsonb_array_elements_text(r.value->'providerIds') with ordinality s(provider_id,slot)
  ), matched as materialized (
    select s.provider_id,count(p.id) matches,min(p.id) player_id,
      coalesce(jsonb_agg(jsonb_build_array(p.id,v.id is not null) order by p.id) filter (where p.id is not null),'[]'::jsonb) candidates
    from (select distinct provider_id from slots where provider_id is not null) s
    left join public.players p on upper(btrim(p.rankedin_id))=s.provider_id
      and p.approved is true and p.account_type='player' and p.rankedin_id is not null
    left join private.native_sapa_main_public_players v on v.id=p.id
    group by s.provider_id
  ), resolved as materialized (
    select s.*,m.matches,case when m.matches=1 then m.player_id end automatic_player_id,
      p.id is not null automatic_public,m.candidates,
      case when s.provider_id is null then 'missing_provider_id'
        when m.matches=0 then 'no_match' when m.matches>1 then 'ambiguous_match'
        when p.id is not null then 'public_match' else 'hidden_match' end reason,
      private.latest_archived_sapa_award_identity(p_event,p_class,s.entry_id::text,s.slot) decision
    from slots s left join matched m using (provider_id)
    left join private.native_sapa_main_public_players p on p.id=m.player_id and m.matches=1
  )
  select s.entry_id,s.slot,s.placement,s.points,s.provider_id,s.provider_participant_id,s.archived_name,s.source_key,
    s.matches,s.automatic_player_id,s.automatic_public,s.reason,s.decision,
    case when s.automatic_public then s.automatic_player_id when s.matches is distinct from 1 then manual.id end,
    encode(sha256(convert_to(jsonb_build_array(1,s.source_key,s.reason,s.candidates)::text,'UTF8')),'hex')
  from resolved s
  left join private.native_sapa_main_public_players manual on manual.id=(
    case when s.decision->>'action'='assign' and s.decision->>'sourceKey'=s.source_key
      and s.matches is distinct from 1 then
      (private.active_archived_sapa_award_identity(p_event,p_class,s.entry_id::text,s.slot,s.source_key)->>'playerId')::bigint
    end)
$$;

create function private.native_sapa_archive_award_identity_slot(
  p_category text,p_edition date,p_event bigint,p_class text,p_entry text,p_side integer
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  scope jsonb;
begin
  if private.native_breakdown_exact_id(p_entry) is distinct from true or p_side is null or p_side not between 1 and 2 then
    return null;
  end if;
  scope:=private.verified_archived_sapa_award_identity_scope(p_category,p_edition,p_event,p_class);
  if scope ? 'issue' then return null; end if;
  return (select jsonb_build_object('eventId',p_event::text,'divisionId','archive:'||p_class,'entryId',s.entry_id::text,
    'slot',s.slot,'position',s.placement,'points',s.points,'providerId',s.provider_id,
    'providerParticipantId',s.provider_participant_id,'archivedName',s.archived_name,'reason',s.reason,
    'sourceKey',s.source_key,'fingerprint',s.fingerprint,
    'automaticPlayerId',s.automatic_player_id::text,'effectivePlayerId',s.effective_player_id::text,
    'latestRevision',coalesce((s.decision->>'revision')::integer,0),
    'canRevoke',coalesce(s.decision->>'action'='assign' and s.decision->>'category'=p_category,false))
    from private.native_sapa_archived_award_slots(p_event,p_class,scope) s
    where s.entry_id=p_entry::bigint and s.slot=p_side);
end $$;

create or replace function private.native_sapa_archived_award_division(
  p_category text,p_edition date,p_event bigint,p_class text
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  scope jsonb:=private.verified_archived_sapa_award_identity_scope(p_category,p_edition,p_event,p_class);
  context jsonb:=scope->'context';
  division_key text:='archive:'||p_class;
  awards jsonb;
  public_count integer;
  nonpublic_count integer;
  unmatched_count integer;
  mappings jsonb;
  duplicate_award boolean;
  result jsonb;
  award_scope jsonb;
begin
  if scope ? 'issue' then return scope; end if;
  with resolved as materialized (
    select * from private.native_sapa_archived_award_slots(p_event,p_class,scope)
  )
  select coalesce(jsonb_agg(jsonb_build_object('playerId',effective_player_id::text,'eventId',p_event::text,
    'divisionId',division_key,'eventDate',context->>'eventDate','position',placement,'points',points)
    order by effective_player_id) filter (where effective_player_id is not null),'[]'::jsonb),
    count(*) filter (where effective_player_id is not null),
    count(*) filter (where matches=1 and not automatic_public),
    count(*) filter (where matches is distinct from 1 and effective_player_id is null),
    -- Preserve the existing digest for sources without any identity
    -- decisions, keeping published editions compatible with this migration.
    jsonb_agg(jsonb_build_array(entry_id,slot,matches,automatic_player_id,automatic_public) ||
      case when decision->>'category'=p_category then jsonb_build_array(decision,effective_player_id) else '[]'::jsonb end
      order by entry_id,slot),
    exists(select from resolved where effective_player_id is not null group by effective_player_id having count(*)>1)
  into awards,public_count,nonpublic_count,unmatched_count,mappings,duplicate_award from resolved;

  result:=jsonb_build_object('summary',jsonb_build_object(
    'eventId',p_event::text,'divisionId',division_key,'eventName',context->>'eventName',
    'divisionName',context->>'divisionName','eventDate',context->>'eventDate','source','archive',
    'awardCount',public_count,'nonpublicAwardCount',nonpublic_count,'unmatchedAwardCount',unmatched_count,
    'categoryUnverified',scope->'categoryUnverified'));
  if duplicate_award then
    return result||jsonb_build_object('issue','A 4M player has multiple awards in this archived class. Review its saved identity assignments.');
  end if;
  -- Optional review context enriches the archive without changing standings
  -- or withdrawing an already verified public breakdown by itself.
  select (scope->'divisionScope')||jsonb_build_object('rows',jsonb_agg(
    r.value-array['providerParticipantIds','archivedNames'] order by r.slot)) into award_scope
  from jsonb_array_elements(scope#>'{divisionScope,rows}') with ordinality r(value,slot);
  return result||jsonb_build_object('awards',awards,'evidenceKey',encode(sha256(convert_to(jsonb_build_array(
    scope->'providerId',context->'evidenceKey',award_scope,mappings)::text,'UTF8')),'hex'));
end $$;

create function public.list_admin_archived_sapa_award_identity_slots(
  p_category text,p_edition date,p_event_id text,p_division_id text,p_limit integer default 25,p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  class_id text:=substr(p_division_id,9);
  scope jsonb;
  rows jsonb;
  has_more boolean;
begin
  perform private.require_native_sapa_main_admin();
  if private.native_breakdown_exact_id(p_event_id) is distinct from true or left(p_division_id,8) is distinct from 'archive:'
    or p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset not between 0 and 25000 then
    raise exception 'Choose the exact historical event, class and page.' using errcode='22023';
  end if;
  scope:=private.verified_archived_sapa_award_identity_scope(p_category,p_edition,p_event_id::bigint,class_id);
  if scope ? 'issue' then raise exception '%',scope->>'issue' using errcode='22023'; end if;

  with page as materialized (
    select s.*,assigned.name
    from private.native_sapa_archived_award_slots(p_event_id::bigint,class_id,scope) s
    left join private.native_sapa_main_public_players assigned on assigned.id=(
      case when s.decision->>'action'='assign' and s.decision->>'category'=p_category
        then (s.decision->>'playerId')::bigint end)
    where s.matches is distinct from 1 or s.decision->>'action'='assign'
    order by s.entry_id,s.slot limit p_limit+1 offset p_offset
  ), numbered as (
    select *,row_number() over(order by entry_id,slot) row_number from page
  )
  select coalesce(jsonb_agg(jsonb_build_object('eventId',p_event_id,'divisionId',p_division_id,
    'entryId',entry_id::text,'slot',slot,'position',placement,'points',points,
    'providerId',provider_id,'providerParticipantId',provider_participant_id,'archivedName',archived_name,
    'reason',case when matches=1 then 'superseded'
      when decision->>'action'='assign' and decision->>'category'<>p_category then 'other_category'
      else reason end,'sourceKey',source_key,
    'latestRevision',coalesce((decision->>'revision')::integer,0),
    'canRevoke',coalesce(decision->>'action'='assign' and decision->>'category'=p_category,false),
    'assignmentEffective',coalesce(matches is distinct from 1 and effective_player_id is not null
      and effective_player_id::text=decision->>'playerId',false),
    'assignment',case when name is not null then jsonb_build_object('decisionId',decision->>'decisionId',
      'revision',(decision->>'revision')::integer,'playerId',decision->>'playerId','name',name) end)
    order by row_number) filter (where row_number<=p_limit),'[]'::jsonb),count(*)>p_limit
  into rows,has_more from numbered;

  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'eventId',p_event_id,'divisionId',p_division_id,'rows',rows,'hasMore',has_more,
    'nextOffset',case when has_more then p_offset+p_limit end);
end $$;

create function public.search_admin_archived_sapa_identity_players(p_query text,p_limit integer default 20)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  query text:=btrim(p_query);
  exact_id bigint;
  exact_provider text;
  players jsonb;
begin
  perform private.require_native_sapa_main_admin();
  if query is null or char_length(query) not between 1 and 100 or query ~ '[[:cntrl:]]'
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception 'Search approved public profiles by exact player ID or by name.' using errcode='22023';
  end if;
  if private.native_breakdown_exact_id(query) then
    exact_id:=query::bigint;
  elsif upper(query) ~ '^R[0-9]{9}$' then
    exact_provider:=upper(query);
  elsif char_length(query)<2 or query ~ '^[0-9]+$' then
    raise exception 'Enter at least two characters of a name or a valid exact player ID.' using errcode='22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('playerId',p.id::text,'name',p.name,'providerId',p.provider_id)
    order by lower(p.name),p.id),'[]'::jsonb)
  into players from (
    select v.id,v.name,case when upper(btrim(u.rankedin_id)) ~ '^R[0-9]{9}$' then upper(btrim(u.rankedin_id)) end provider_id
    from private.native_sapa_main_public_players v join public.players u on u.id=v.id
    where (exact_id is not null and v.id=exact_id)
      or (exact_provider is not null and upper(btrim(u.rankedin_id))=exact_provider)
      or (exact_id is null and exact_provider is null and strpos(lower(v.name),lower(query))>0)
    order by lower(v.name),v.id limit p_limit
  ) p;
  return jsonb_build_object('query',query,'players',players);
end $$;

-- Scope locks use the same event advisory lock as assignment confirmation.
-- Protect exact reviewed targets whose profiles had no provider ID to pin.
create function private.archived_sapa_award_identity_player_ids(p_archive_sources jsonb)
returns setof bigint language plpgsql stable set search_path='' as $$
begin
  if to_regclass('private.archived_sapa_award_identity_decisions') is null then return; end if;
  return query
    select distinct q.player_id from (
      select distinct on (d.event_id,d.class_id,d.entry_id,d.side) d.action,d.player_id
      from private.archived_sapa_award_identity_decisions d
      join jsonb_to_recordset(p_archive_sources) s("eventId" bigint,"divisionId" text)
        on d.event_id=s."eventId" and d.class_id=substr(s."divisionId",9)
      order by d.event_id,d.class_id,d.entry_id,d.side,d.revision desc
    ) q where q.action='assign';
end $$;

create or replace function private.lock_sapa_archived_award_edition_sources(p_division_ids uuid[],p_archive_sources jsonb)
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
    perform p.id from public.players p where p.id in (select private.archived_sapa_award_identity_player_ids(p_archive_sources))
      or upper(btrim(p.rankedin_id)) in (
      select upper(item.value #>> '{}') from private.rankedin_history_records r
      cross join lateral jsonb_path_query(r.data,'$.rankingAwardEvidence.divisions[*].rows[*].providerIds[*]') item(value)
      where r.kind='event' and r.record_key=any(archive_keys) and jsonb_typeof(item.value)='string'
    ) order by p.id for share nowait;
  exception when lock_not_available then
    raise exception 'An archived award source is being refreshed. Review the SAPA edition again.' using errcode='40001';
  end;
end $$;

revoke all on function private.verified_archived_sapa_award_identity_scope(text,date,bigint,text),
  private.latest_archived_sapa_award_identity(bigint,text,text,integer),
  private.active_archived_sapa_award_identity(bigint,text,text,integer,text),
  private.native_sapa_archived_award_slots(bigint,text,jsonb),
  private.archived_sapa_award_identity_player_ids(jsonb),
  private.native_sapa_archive_award_identity_slot(text,date,bigint,text,text,integer),
  private.lock_sapa_archived_award_edition_sources(uuid[],jsonb),
  public.list_admin_archived_sapa_award_identity_slots(text,date,text,text,integer,integer),
  public.search_admin_archived_sapa_identity_players(text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.list_admin_archived_sapa_award_identity_slots(text,date,text,text,integer,integer),
  public.search_admin_archived_sapa_identity_players(text,integer) to authenticated;
notify pgrst,'reload schema';
