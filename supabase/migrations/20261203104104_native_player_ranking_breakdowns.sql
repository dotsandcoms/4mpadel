-- Breakdown evidence belongs to an exact 4M standings revision. Reviews never
-- recalculate the approved standings or mutate the source competition.
create table private.native_ranking_breakdown_publications (
  category text not null,
  edition_revision integer not null,
  revision integer not null check (revision > 0),
  reference text not null check (char_length(reference) between 1 and 200),
  player_count integer not null check (player_count between 1 and 10000),
  row_count integer not null check (row_count between player_count and 25000),
  published_at timestamptz not null default clock_timestamp(),
  publisher_id uuid not null,
  payload_key text not null,
  review_key text not null,
  primary key (category, edition_revision, revision),
  foreign key (category, edition_revision)
    references private.native_sapa_main_ranking_editions(category, revision)
);

create table private.native_ranking_breakdown_rows (
  category text not null,
  edition_revision integer not null,
  revision integer not null,
  player_id bigint not null,
  event_id bigint not null,
  division_id text not null,
  points numeric not null check (points between 0 and '1.7976931348623157e308'::numeric),
  placement text not null check (char_length(placement) between 1 and 50),
  counted boolean not null,
  reviewed_event jsonb not null,
  primary key (category, edition_revision, revision, player_id, event_id, division_id),
  foreign key (category, edition_revision, revision)
    references private.native_ranking_breakdown_publications(category, edition_revision, revision),
  foreign key (category, edition_revision, player_id)
    references private.native_sapa_main_ranking_rows(category, revision, player_id)
);

alter table private.native_ranking_breakdown_publications enable row level security;
alter table private.native_ranking_breakdown_rows enable row level security;
revoke all on table private.native_ranking_breakdown_publications,private.native_ranking_breakdown_rows
  from public,anon,authenticated,service_role;

create function private.native_breakdown_exact_id(p_id text)
returns boolean language sql immutable strict set search_path='' as $$
  select p_id ~ '^[1-9][0-9]{0,18}$'
    and (char_length(p_id)<19 or p_id collate "C"<='9223372036854775807');
$$;

create function private.native_breakdown_is_uuid(p_id text)
returns boolean language sql immutable strict set search_path='' as $$
  select p_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
$$;

create function private.native_breakdown_edition(p_category text,p_edition_revision integer)
returns private.native_sapa_main_ranking_editions language plpgsql stable set search_path='' as $$
declare
  edition private.native_sapa_main_ranking_editions;
begin
  if p_category is null or not (p_category=any(private.native_ranking_categories()))
    or p_edition_revision is null or p_edition_revision<1 then
    raise exception 'Choose an exact published 4M ranking edition.' using errcode='22023';
  end if;
  select * into edition from private.native_sapa_main_ranking_editions e
    where e.category=p_category order by e.revision desc limit 1;
  if edition.revision is distinct from p_edition_revision then
    raise exception 'The current ranking edition changed. Review the breakdown for the current edition.'
      using errcode='40001';
  end if;
  return edition;
end $$;

create function private.native_breakdown_input(p_reference text,p_rows jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare
  result jsonb;
begin
  if p_reference is null or char_length(p_reference) not between 1 and 200
    or p_reference !~ '[^[:space:]]' or p_reference ~ '[[:cntrl:]]' then
    raise exception 'Enter an approved source reference of up to 200 characters.' using errcode='22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Supply an array of reviewed result rows.' using errcode='22023';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 25000 then
    raise exception 'Supply between 1 and 25000 reviewed result rows.' using errcode='22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) r(value)
    where case when jsonb_typeof(r.value)='object' then
      r.value-array['playerId','eventId','divisionId','points','position','counted']<>'{}'::jsonb
      or jsonb_typeof(r.value->'playerId') is distinct from 'string'
      or private.native_breakdown_exact_id(r.value->>'playerId') is distinct from true
      or jsonb_typeof(r.value->'eventId') is distinct from 'string'
      or private.native_breakdown_exact_id(r.value->>'eventId') is distinct from true
      or jsonb_typeof(r.value->'divisionId') is distinct from 'string'
      or not (private.native_breakdown_is_uuid(r.value->>'divisionId')
        or (left(r.value->>'divisionId',8)='archive:'
          and private.native_breakdown_exact_id(substr(r.value->>'divisionId',9)))
        or r.value->>'divisionId'='team:season')
      or case when jsonb_typeof(r.value->'points')='number' then
        (r.value->>'points')::numeric not between 0 and '1.7976931348623157e308'::numeric
        else true end
      or jsonb_typeof(r.value->'position') is distinct from 'string'
      or char_length(btrim(r.value->>'position')) not between 1 and 50
      or r.value->>'position' !~ '[^[:space:]]' or r.value->>'position' ~ '[[:cntrl:]]'
      or jsonb_typeof(r.value->'counted') is distinct from 'boolean'
      else true end
  ) then
    raise exception 'Each row needs exact player, event and division IDs, nonnegative points, a placement and a counted flag.'
      using errcode='22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) r(value)
    group by r.value->>'playerId',r.value->>'eventId',r.value->>'divisionId' having count(*)>1
  ) then
    raise exception 'A player can have only one result per exact event and division.' using errcode='22023';
  end if;
  select jsonb_agg(r.value||jsonb_build_object(
    'points',trim_scale((r.value->>'points')::numeric),
    'position',case when lower(btrim(r.value->>'position'))='1st' then '1'
      else btrim(r.value->>'position') end
  ) order by r.number) into result from jsonb_array_elements(p_rows) with ordinality r(value,number);
  return result;
end $$;

create function private.native_breakdown_event(p_event bigint,p_division text,p_edition date)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  event public.calendar;
  event_date date;
  division_name text;
  event_type text;
  source text;
  link jsonb;
  provider text;
  archive jsonb;
  matches bigint;
  evidence jsonb;
begin
  select * into event from public.calendar c
    where c.id=p_event and c.is_visible is distinct from false and c.cancelled_at is null
      and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled')
      and coalesce(c.sanction_status,'approved')='approved'
      and coalesce(c.registration_access,'public')='public'
      and c.is_quick_event is distinct from true and c.is_weekly is distinct from true
      and coalesce(c.end_date,c.start_date)<=p_edition
      and (c.event_status in ('finished','completed')
        or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date);
  if not found or nullif(btrim(event.event_name),'') is null then return null; end if;
  event_date:=coalesce(event.end_date,event.start_date);
  source:='native';
  event_type:=case when event.is_league is true then 'team_league' else 'tournament' end;

  if private.native_breakdown_is_uuid(p_division) and event_type='tournament' then
    select v.name,jsonb_build_array(f.fingerprint,f.finalised_at) into division_name,evidence
    from public.tournament_divisions v
    join public.tournament_finalisations f on f.division_id=v.id and f.event_id=v.event_id
    where v.id=p_division::uuid and v.event_id=p_event and event.is_manual is true
      and v.cancelled_at is null and v.is_active is distinct from false
      and f.fingerprint=public.tm_result_fingerprint(v.id)
      and exists(select from public.draws d where d.division_id=v.id and d.event_id=p_event
        and d.status='completed' and d.draw_kind='main');
  elsif event_type='team_league' and (private.native_breakdown_is_uuid(p_division) or p_division='team:season') then
    select case when p_division='team:season' and l.pools='[]'::jsonb then 'Season'
      else (select p.value->>'name' from jsonb_array_elements(l.pools) p(value)
        where p.value->>'id'=p_division) end,
      jsonb_build_array(l.revision)
    into division_name,evidence from private.native_team_leagues l
    where l.event_id=p_event and l.state='completed' and event.is_manual is true;
  elsif left(p_division,8)='archive:' then
    -- Trust the exact, already verified public archive projection. Staff may
    -- attest a historic 4M identity even when no provider account is linked.
    link:=private.admin_migration_event_link(event.rankedin_id::text,event.rankedin_url,event.is_league,event.is_quick_event);
    provider:=link->>'providerId';
    if provider is null or link->'conflict' is distinct from 'false'::jsonb
      or link->>'eventType' is distinct from event_type then return null; end if;
    if exists (
      select from public.calendar c
      cross join lateral (select private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,
        c.is_league,c.is_quick_event) link) other
      where c.id<>p_event and (btrim(c.rankedin_id::text)=provider or c.rankedin_url like '%'||provider||'%')
        and other.link->>'providerId'=provider and other.link->>'eventType'=event_type
    ) then return null; end if;
    source:='archive';
    if event_type='tournament' then
      archive:=public.get_rankedin_event_publication(p_event,provider,'summary');
      if not private.admin_migration_archive_receipt(archive,p_event,provider,'summary')
        or archive#>'{payload,hasResults}' is distinct from 'true'::jsonb
        or jsonb_typeof(archive#>'{payload,classes}') is distinct from 'array' then return null; end if;
      select min(c.value->>'Name'),count(*) into division_name,matches
      from jsonb_array_elements(archive#>'{payload,classes}') c(value)
      where c.value->>'Id'=substr(p_division,9) and c.value->'IsPublished'='true'::jsonb;
      if matches<>1 then return null; end if;
      evidence:=jsonb_build_array(provider,archive->'payload');
    elsif provider='940' and p_division='archive:12616'
      and private.admin_migration_archive_complete(private.admin_migration_kitkat_archive()) then
      division_name:='Season';
      archive:=public.get_public_team_league_season(940,12616);
      evidence:=jsonb_build_array(provider,archive-array['updatedAt','stale']);
    end if;
  end if;

  if nullif(btrim(division_name),'') is null then return null; end if;
  return jsonb_build_object('eventName',btrim(event.event_name),'divisionName',btrim(division_name),
    'eventDate',to_char(event_date,'YYYY-MM-DD'),'source',source,'eventType',event_type,
    'evidenceKey',encode(sha256(convert_to(evidence::text,'UTF8')),'hex'),
    'tier',case when lower(btrim(event.sapa_status))<>'none' then nullif(btrim(event.sapa_status),'') end);
end $$;

create function private.native_breakdown_event_member(p_event bigint,p_division text,p_player bigint,p_source jsonb)
returns boolean language plpgsql stable set search_path='' as $$
begin
  if p_source->>'source'='archive' then return true; end if;
  if p_source->>'eventType'='tournament' then
    return exists(select from public.draws d join public.draw_entries e on e.draw_id=d.id
      where d.event_id=p_event and d.division_id=p_division::uuid and d.status='completed'
        and d.draw_kind='main' and (e.player_one_id=p_player or e.player_two_id=p_player));
  end if;
  return exists (
    select from private.native_team_leagues l cross join lateral jsonb_array_elements(l.teams) t(value)
    where l.event_id=p_event and (p_division='team:season' or t.value->>'poolId'=p_division)
      and t.value->'players' @> jsonb_build_array(jsonb_build_object('id',p_player::text))
  );
end $$;

create function private.native_breakdown_receipt(
  p_publication private.native_ranking_breakdown_publications,p_edition date
) returns jsonb language sql stable strict set search_path='' as $$
  select jsonb_build_object('version',1,'category',p_publication.category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'editionRevision',p_publication.edition_revision,'revision',p_publication.revision,
    'reference',p_publication.reference,'playerCount',p_publication.player_count,'rowCount',p_publication.row_count,
    'publishedAt',to_char(p_publication.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
$$;

create function private.build_native_breakdown_review(
  p_edition private.native_sapa_main_ranking_editions,p_reference text,p_rows jsonb,p_actor uuid
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  reviewed jsonb;
  next_revision integer;
  player_count integer;
  totals_mismatch bigint;
  ineligible_row integer;
begin
  select coalesce(max(r.revision),0)+1 into next_revision
    from private.native_ranking_breakdown_publications r
    where r.category=p_edition.category and r.edition_revision=p_edition.revision;
  with submitted as materialized (
    select r.value,r.number,(r.value->>'playerId')::bigint player_id,(r.value->>'eventId')::bigint event_id,
      r.value->>'divisionId' division_id,(r.value->>'points')::numeric points,(r.value->>'counted')::boolean counted
    from jsonb_array_elements(p_rows) with ordinality r(value,number)
  ), contexts as materialized (
    select s.event_id,s.division_id,private.native_breakdown_event(s.event_id,s.division_id,p_edition.edition) context
    from (select distinct event_id,division_id from submitted) s
  ), players as materialized (
    select s.player_id,p.name,r.points ranking_points
    from (select distinct player_id from submitted) s
    join private.native_sapa_main_ranking_rows r on r.category=p_edition.category
      and r.revision=p_edition.revision and r.player_id=s.player_id
    join private.native_sapa_main_public_players p on p.id=s.player_id
  ), player_totals as (
    select s.player_id,count(*) filter (where s.counted) counted,
      coalesce(sum(s.points) filter (where s.counted),0) total
    from submitted s group by s.player_id
  )
  select jsonb_agg(s.value||c.context||jsonb_build_object('playerName',p.name,'rankingPoints',p.ranking_points)
      order by s.number) filter (where p.player_id is not null and c.context is not null),
    (select count(*) from player_totals),
    (select min(t.player_id) from player_totals t join players p2 using(player_id)
      where t.total<>p2.ranking_points or (p_edition.category in ('men','women') and t.counted>8)),
    min(s.number) filter (where case when p.player_id is not null and c.context is not null then
      not private.native_breakdown_event_member(s.event_id,s.division_id,s.player_id,c.context) else true end)
  into reviewed,player_count,totals_mismatch,ineligible_row
  from submitted s left join players p using(player_id) left join contexts c using(event_id,division_id);
  if ineligible_row is not null then
    raise exception 'Result row % must belong to a public player in this edition and an exact eligible competition and division.',
      ineligible_row
      using errcode='22023';
  end if;
  if totals_mismatch is not null then
    raise exception 'Counted results for player % must match the published total.%',totals_mismatch,
      case when p_edition.category in ('men','women') then ' SAPA Main accepts at most eight counted results.' else '' end
      using errcode='22023';
  end if;
  return jsonb_build_object('version',1,'category',p_edition.category,'edition',to_char(p_edition.edition,'YYYY-MM-DD'),
    'editionRevision',p_edition.revision,'revision',next_revision,'reference',p_reference,
    'rowCount',jsonb_array_length(p_rows),'playerCount',player_count,'rows',reviewed,
    'reviewKey',encode(sha256(convert_to(jsonb_build_array(p_actor,p_edition.category,p_edition.revision,
      next_revision,p_reference,reviewed)::text,'UTF8')),'hex'));
end $$;

create function public.get_admin_native_ranking_breakdown_status(p_category text,p_edition_revision integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  edition private.native_sapa_main_ranking_editions;
  saved private.native_ranking_breakdown_publications;
begin
  perform private.require_native_sapa_main_admin();
  edition:=private.native_breakdown_edition(p_category,p_edition_revision);
  select * into saved from private.native_ranking_breakdown_publications r
    where r.category=p_category and r.edition_revision=p_edition_revision order by r.revision desc limit 1;
  if not found then return null; end if;
  return private.native_breakdown_receipt(saved,edition.edition);
end $$;

create function public.review_native_ranking_breakdown(
  p_category text,p_edition_revision integer,p_reference text,p_rows jsonb
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  edition private.native_sapa_main_ranking_editions;
  review jsonb;
  display_rows jsonb;
begin
  edition:=private.native_breakdown_edition(p_category,p_edition_revision);
  review:=private.build_native_breakdown_review(edition,btrim(p_reference),
    private.native_breakdown_input(btrim(p_reference),p_rows),actor);
  select jsonb_agg(value-'evidenceKey' order by number) into display_rows
    from jsonb_array_elements(review->'rows') with ordinality r(value,number);
  return jsonb_set(review,'{rows}',display_rows);
end $$;

create function public.publish_native_ranking_breakdown(
  p_category text,p_edition_revision integer,p_reference text,p_rows jsonb,p_review_key text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  edition private.native_sapa_main_ranking_editions;
  saved private.native_ranking_breakdown_publications;
  reference text:=btrim(p_reference);
  normalized jsonb;
  payload_key text;
  review jsonb;
begin
  if p_review_key is null or p_review_key !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the breakdown before publishing it.' using errcode='22023';
  end if;
  normalized:=private.native_breakdown_input(reference,p_rows);
  payload_key:=encode(sha256(convert_to(jsonb_build_array(reference,normalized)::text,'UTF8')),'hex');

  -- Share the edition publisher's category lock so a reviewed breakdown
  -- cannot race publication of a newer standings revision.
  perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0));
  edition:=private.native_breakdown_edition(p_category,p_edition_revision);
  select * into saved from private.native_ranking_breakdown_publications r
    where r.category=p_category and r.edition_revision=p_edition_revision order by r.revision desc limit 1;
  if saved.review_key=p_review_key and saved.payload_key=payload_key and saved.publisher_id=actor then
    return private.native_breakdown_receipt(saved,edition.edition);
  end if;

  perform c.id from public.calendar c where c.id in (
    select (r.value->>'eventId')::bigint from jsonb_array_elements(normalized) r(value)
  ) order by c.id for share;
  perform d.id from public.tournament_divisions d join (
    select distinct (r.value->>'eventId')::bigint event_id,
      case when private.native_breakdown_is_uuid(r.value->>'divisionId') then (r.value->>'divisionId')::uuid end division_id
    from jsonb_array_elements(normalized) r(value)
  ) submitted on submitted.event_id=d.event_id and submitted.division_id=d.id
  order by d.id for share of d;
  perform p.id from public.players p where p.id in (
    select (r.value->>'playerId')::bigint from jsonb_array_elements(normalized) r(value)
  ) order by p.id for share;
  begin
    review:=private.build_native_breakdown_review(edition,reference,normalized,actor);
  exception when sqlstate '22023' then
    raise exception 'The result rows or their eligibility changed. Review the breakdown again.' using errcode='40001';
  end;
  if review->>'reviewKey' is distinct from p_review_key then
    raise exception 'The reviewed breakdown changed. Review it again before publishing.' using errcode='40001';
  end if;

  insert into private.native_ranking_breakdown_publications(category,edition_revision,revision,reference,
    player_count,row_count,publisher_id,payload_key,review_key)
  values(p_category,p_edition_revision,(review->>'revision')::integer,reference,
    (review->>'playerCount')::integer,(review->>'rowCount')::integer,actor,payload_key,p_review_key)
  returning * into saved;
  insert into private.native_ranking_breakdown_rows(category,edition_revision,revision,player_id,event_id,
    division_id,points,placement,counted,reviewed_event)
  select p_category,p_edition_revision,saved.revision,(r.value->>'playerId')::bigint,
    (r.value->>'eventId')::bigint,r.value->>'divisionId',(r.value->>'points')::numeric,r.value->>'position',
    (r.value->>'counted')::boolean,r.value-array['playerId','playerName','rankingPoints','eventId','divisionId','points','position','counted']
  from jsonb_array_elements(review->'rows') r(value);
  return private.native_breakdown_receipt(saved,edition.edition);
end $$;

create function public.get_public_native_ranking_breakdown(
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
      then private.native_breakdown_event_member(r.event_id,r.division_id,r.player_id,r.context) else false end)
  )
  select jsonb_build_object('version',1,'category',p_category,'edition',to_char(p.edition,'YYYY-MM-DD'),
    'editionRevision',p.revision,'revision',b.revision,'playerId',p.player_id::text,
    'rank',p.ranking_rank,'points',p.points,'rows',v.rows)
  into result from player p cross join publication b cross join visible v;
  return result;
end $$;

-- Add the exact revision to native standings and both profile projections.
create or replace function public.get_public_native_sapa_main_ranking_edition(p_category text,p_take integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if p_category is null or not (p_category=any(private.native_ranking_categories())) or p_take is null or p_take not between 1 and 10000 then
    raise exception 'Choose a 4M ranking category and a limit between 1 and 10000.' using errcode='22023';
  end if;
  with latest as (
    select e.category,e.revision,e.edition,e.published_at from private.native_sapa_main_ranking_editions e
    where e.category=p_category order by e.revision desc limit 1
  ), visible as materialized (
    select r.position,r.player_id,r.ranking_rank,r.points,r.ranking_change,p.name as player_name
    from latest e join private.native_sapa_main_ranking_rows r on r.category=e.category and r.revision=e.revision
    join private.native_sapa_main_public_players p on p.id=r.player_id
  ), page as (
    select * from visible order by position limit p_take
  )
  select jsonb_build_object('category',e.category,'edition',to_char(e.edition,'YYYY-MM-DD'),
    'revision',e.revision,'verifiedAt',to_char(e.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'sourceCount',(select count(*) from visible),'rows',coalesce((
      select jsonb_agg(jsonb_build_object('playerId',p.player_id::text,'name',p.player_name,'rank',p.ranking_rank,
        'points',p.points,'change',p.ranking_change) order by p.position) from page p
    ),'[]'::jsonb)) into result from latest e;
  return result;
end $$;

create or replace function private.native_ranking_player_editions(p_player_id text,p_categories text[])
returns jsonb language plpgsql stable set search_path='' as $$
declare result jsonb;
begin
  if p_player_id is null or p_player_id !~ '^[1-9][0-9]{0,18}$'
    or (char_length(p_player_id)=19 and p_player_id collate "C">'9223372036854775807') then
    raise exception 'Choose an exact 4M player ID.' using errcode='22023';
  end if;
  select jsonb_object_agg(requested.category,case when latest.edition is not null then jsonb_build_object(
    'edition',to_char(latest.edition,'YYYY-MM-DD'),'revision',latest.revision,
    'row',case when p.id is not null then jsonb_build_object('playerId',r.player_id::text,'name',p.name,
      'rank',r.ranking_rank,'points',r.points,'change',r.ranking_change) end) end)
  into result from unnest(p_categories) requested(category)
  left join lateral (
    select e.revision,e.edition from private.native_sapa_main_ranking_editions e where e.category=requested.category
    order by e.revision desc limit 1
  ) latest on true
  left join private.native_sapa_main_ranking_rows r on r.category=requested.category
    and r.revision=latest.revision and r.player_id=p_player_id::bigint
  left join private.native_sapa_main_public_players p on p.id=r.player_id;
  return result;
end $$;

revoke all on function private.native_breakdown_exact_id(text),private.native_breakdown_is_uuid(text),
  private.native_breakdown_edition(text,integer),private.native_breakdown_input(text,jsonb),
  private.native_breakdown_event(bigint,text,date),private.native_breakdown_event_member(bigint,text,bigint,jsonb),
  private.native_breakdown_receipt(private.native_ranking_breakdown_publications,date),
  private.build_native_breakdown_review(private.native_sapa_main_ranking_editions,text,jsonb,uuid),
  public.get_admin_native_ranking_breakdown_status(text,integer),
  public.review_native_ranking_breakdown(text,integer,text,jsonb),
  public.publish_native_ranking_breakdown(text,integer,text,jsonb,text),
  public.get_public_native_ranking_breakdown(text,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_admin_native_ranking_breakdown_status(text,integer),
  public.review_native_ranking_breakdown(text,integer,text,jsonb),
  public.publish_native_ranking_breakdown(text,integer,text,jsonb,text) to authenticated;
grant execute on function public.get_public_native_ranking_breakdown(text,text,integer) to anon,authenticated;
notify pgrst,'reload schema';
