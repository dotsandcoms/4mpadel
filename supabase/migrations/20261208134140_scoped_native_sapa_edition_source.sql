-- Build canonical seeding editions exclusively from the reviewed 4M award
-- ledger. Installation neither publishes an edition nor changes any public
-- ranking reader, existing competition, player total, or award.
do $prerequisites$
begin
    if to_regclass('private.admin_native_ranking_award_reviews') is null
        or to_regclass('public.players_public') is null
        or to_regprocedure('private.tm_tournament_finished_at(bigint)') is null
        or to_regprocedure('private.native_award_ordinal(integer)') is null
        or to_regprocedure('private.native_award_bracket_placements(uuid,integer)') is null
        or to_regprocedure('private.native_award_placement(integer,integer,boolean,text)') is null then
        raise exception 'Install the reviewed 4M tournament finish and award receipt prerequisites first'
            using errcode='55000';
    end if;
end;
$prerequisites$;

create table private.native_sapa_main_ranking_editions (
  category text not null check (category in ('men','women')),
  revision integer not null check (revision>0),
  edition date not null check (edition between date '0001-01-01' and date '9999-12-31'),
  reference text not null check (char_length(reference) between 1 and 200),
  source_count integer not null check (source_count between 1 and 10000),
  published_at timestamptz not null default clock_timestamp(),
  publisher_id uuid not null,
  payload_key text not null,
  review_key text not null,
  primary key (category,revision),
  unique (category,review_key)
);

create table private.native_sapa_main_ranking_rows (
  category text not null,
  revision integer not null,
  position integer not null check (position between 1 and 10000),
  player_id bigint not null check (player_id>0),
  reviewed_name text not null,
  ranking_rank integer not null check (ranking_rank>0),
  points numeric not null check (points between 0 and '1.7976931348623157e308'::numeric),
  ranking_change integer,
  primary key (category,revision,position),
  unique (category,revision,player_id),
  foreign key (category,revision) references private.native_sapa_main_ranking_editions(category,revision)
);

-- RPC-only storage. Even the provider sync role has no direct access.
alter table private.native_sapa_main_ranking_editions enable row level security;
alter table private.native_sapa_main_ranking_rows enable row level security;
revoke all on table private.native_sapa_main_ranking_editions,private.native_sapa_main_ranking_rows
  from public,anon,authenticated,service_role;

create view private.native_sapa_main_public_players as
select p.id,btrim(p.name) as name from public.players_public p
where p.approved is true and p.account_type='player' and p.name ~ '[^[:space:]]';
revoke all on table private.native_sapa_main_public_players from public,anon,authenticated,service_role;

create function private.require_native_sapa_main_admin()
returns uuid language plpgsql stable set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  return actor;
end $$;

create function private.native_sapa_main_ranking_receipt(p_edition private.native_sapa_main_ranking_editions)
returns jsonb language sql stable strict set search_path='' as $$
  select jsonb_build_object('category',p_edition.category,'edition',to_char(p_edition.edition,'YYYY-MM-DD'),
    'revision',p_edition.revision,'reference',p_edition.reference,'sourceCount',p_edition.source_count,
    'publishedAt',to_char(p_edition.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
$$;

create function private.native_sapa_main_ranking_payload_key(
  p_category text,p_edition date,p_reference text,p_rows jsonb
) returns text language plpgsql stable set search_path='' as $$
declare local_today date:=(current_timestamp at time zone 'Africa/Johannesburg')::date;
begin
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_edition not between date '0001-01-01' and local_today or char_length(p_reference) is null
    or char_length(p_reference) not between 1 and 200 or p_reference !~ '[^[:space:]]'
    or p_reference ~ '[[:cntrl:]]' or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Choose a category, edition date and official SAPA reference, and provide the full ranking.'
      using errcode='22023';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 10000 then
    raise exception 'Provide between 1 and 10,000 ranking rows.' using errcode='22023';
  end if;
  return encode(sha256(convert_to(jsonb_build_array(p_category,p_edition,p_reference,p_rows)::text,'UTF8')),'hex');
end $$;

create function private.native_sapa_main_ranking_review(
  p_category text,p_edition date,p_reference text,p_rows jsonb,p_payload_key text,p_actor uuid
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  latest_edition date;
  base_revision integer;
  reviewed_rows jsonb;
  valid boolean;
  review_key text;
begin
  select e.edition,e.revision into latest_edition,base_revision
    from private.native_sapa_main_ranking_editions e where e.category=p_category order by e.revision desc limit 1;
  if latest_edition>p_edition then
    raise exception 'A newer SAPA Main edition is already published for this category.' using errcode='40001';
  end if;

  with supplied as (
    select r.position,r.value,
      case when jsonb_typeof(r.value->'playerId')='string' and r.value->>'playerId' ~ '^[1-9][0-9]{0,18}$'
        and (char_length(r.value->>'playerId')<19 or r.value->>'playerId'<='9223372036854775807')
        then (r.value->>'playerId')::bigint end player_id,
      case when jsonb_typeof(r.value->'rank')='number' then (r.value->>'rank')::numeric end raw_rank,
      case when jsonb_typeof(r.value->'points')='number' then (r.value->>'points')::numeric end points
    from jsonb_array_elements(p_rows) with ordinality r(value,position)
  ), ranked as (
    select s.*,case when s.raw_rank between 1 and 2147483647 and trunc(s.raw_rank)=s.raw_rank
      then s.raw_rank::integer end ranking_rank from supplied s
  ), ordered as (
    select r.*,lag(r.ranking_rank) over (order by r.position) previous_rank from ranked r
  )
  select bool_and(coalesce(
      case when jsonb_typeof(o.value)='object' then o.value-array['playerId','rank','points']='{}'::jsonb else false end
      and p.id is not null and o.ranking_rank is not null and
      (case when o.position=1 then o.ranking_rank=1 else o.ranking_rank>=o.previous_rank end)
      and o.points between 0 and '1.7976931348623157e308'::numeric,false))
      and count(distinct o.player_id)=jsonb_array_length(p_rows),
    jsonb_agg(jsonb_build_object('playerId',o.player_id::text,'name',p.name,'rank',o.ranking_rank,
      'points',o.points,'change',prior.ranking_rank-o.ranking_rank) order by o.position)
  into valid,reviewed_rows from ordered o
  left join private.native_sapa_main_public_players p on p.id=o.player_id
  left join private.native_sapa_main_ranking_rows prior on prior.category=p_category
    and prior.revision=base_revision and prior.player_id=o.player_id;

  if valid is distinct from true then
    raise exception 'Use unique public 4M player IDs and valid rank and points in standings order.' using errcode='22023';
  end if;

  review_key:=encode(sha256(convert_to(jsonb_build_array(p_actor,coalesce(base_revision,0),p_payload_key,reviewed_rows)::text,'UTF8')),'hex');
  return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'revision',coalesce(base_revision,0),'reference',p_reference,'sourceCount',jsonb_array_length(p_rows),
    'reviewKey',review_key,'rows',reviewed_rows);
end $$;

create function public.get_admin_native_sapa_main_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.require_native_sapa_main_admin();
  with latest as (
    select distinct on (e.category) e.category,private.native_sapa_main_ranking_receipt(e) receipt
    from private.native_sapa_main_ranking_editions e order by e.category,e.revision desc
  )
  select jsonb_build_object('men',(select receipt from latest where category='men'),
    'women',(select receipt from latest where category='women')) into result;
  return result;
end $$;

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

-- First native publication has no trusted comparison until 4M has stored an
-- edition of its own. The preview keeps the comparison explicitly unavailable.
create function private.native_sapa_award_edition_baseline(p_category text,p_standings jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
    previous private.native_sapa_main_ranking_editions;
    before_ids jsonb;
    removed_count integer;
    added_count integer;
begin
    select e.* into previous from private.native_sapa_main_ranking_editions e
    where e.category=p_category order by e.revision desc limit 1;
    if not found then
        return jsonb_build_object('baseline',jsonb_build_object('source','unavailable','edition',null,
            'playerCount',null,'unmappedPlayerCount',null),'removedPlayerCount',null,
            'addedPlayerCount',null,'baselineEvidence',null);
    end if;
    select coalesce(jsonb_agg(r.player_id::text order by r.player_id),'[]') into before_ids
    from private.native_sapa_main_ranking_rows r
    where r.category=p_category and r.revision=previous.revision;
    with prior as materialized (select id from jsonb_array_elements_text(before_ids) p(id)),
    proposed as materialized (select r.value->>'playerId' id from jsonb_array_elements(p_standings) r(value))
    select (select count(*) from prior p where not exists(select from proposed a where a.id=p.id)),
        (select count(*) from proposed a where not exists(select from prior p where p.id=a.id))
    into removed_count,added_count;
    return jsonb_build_object('baseline',jsonb_build_object('source','fourm',
        'edition',to_char(previous.edition,'YYYY-MM-DD'),'playerCount',previous.source_count,'unmappedPlayerCount',0),
        'removedPlayerCount',removed_count,'addedPlayerCount',added_count,
        'baselineEvidence',jsonb_build_array(previous.revision,previous.payload_key,before_ids));
end;
$$;

-- An officially completed native tournament can qualify on its final day.
-- Older completed tournaments use the existing date and finalisation records.
create function private.native_sapa_awards_event(p_event bigint,p_division uuid,p_edition date)
returns jsonb language sql stable set search_path='' as $$
    select jsonb_build_object(
        'eventName',btrim(c.event_name),'divisionName',btrim(v.name),
        'eventDate',to_char(coalesce(c.end_date,c.start_date),'YYYY-MM-DD'),
        'source','native','eventType','tournament',
        'evidenceKey',encode(sha256(convert_to(jsonb_build_array(f.fingerprint,f.finalised_at)::text,'UTF8')),'hex'),
        'tier',case when lower(btrim(c.sapa_status))<>'none' then nullif(btrim(c.sapa_status),'') end)
    from public.calendar c
    join public.tournament_divisions v on v.event_id=c.id and v.id=p_division
    join public.tournament_finalisations f on f.event_id=c.id and f.division_id=v.id
    where c.id=p_event and c.is_manual is true and c.is_visible is true and c.cancelled_at is null
      and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled','withdrawn','archived','draft','private','pending')
      and coalesce(nullif(c.sanction_status,''),'approved')='approved'
      and coalesce(nullif(c.registration_access,''),'public')='public'
      and c.is_quick_event is distinct from true and c.is_weekly is distinct from true and c.is_league is distinct from true
      and coalesce(c.end_date,c.start_date)<=p_edition
      and (private.tm_tournament_finished_at(c.id) is not null
        or lower(coalesce(c.event_status,'')) in ('finished','completed')
        or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)
      and nullif(btrim(c.event_name),'') is not null and nullif(btrim(v.name),'') is not null
      and v.cancelled_at is null and v.is_active is distinct from false
      and f.fingerprint=public.tm_result_fingerprint(v.id)
      and exists (select from public.draws d where d.division_id=v.id and d.event_id=c.id
          and d.status='completed' and d.draw_kind='main' and d.completed_at is not null
          and d.format in ('knockout','group_knockout'));
$$;

create function private.lock_native_sapa_main_admin()
returns uuid language plpgsql set search_path='' as $$
declare
    actor uuid:=private.require_native_sapa_main_admin();
begin
    perform 1 from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=actor and s.id::text=auth.jwt()->>'session_id' for share of u,s nowait;
    if not found or private.permission_actor_active() is distinct from true then
        raise exception 'A current platform administrator session is required' using errcode='42501';
    end if;
    -- Pin the stored grant where one exists. The installed authority also
    -- recognises platform administrators who do not need a grant row.
    perform 1 from public.admin_sidebar_permissions p
    where p.email=auth.email() and p.role='super_admin' for share nowait;
    if public.is_super_admin(auth.email()) is distinct from true then
        raise exception 'Current platform super-admin access is required' using errcode='42501';
    end if;
    return actor;
end;
$$;

create function private.write_native_sapa_awards_breakdown(
    p_edition private.native_sapa_main_ranking_editions,p_reference text,p_results jsonb,p_actor uuid
)
returns jsonb language plpgsql set search_path='' as $$
declare
    inserted integer;
    payload_key text:=encode(sha256(convert_to(jsonb_build_array(p_reference,p_results)::text,'UTF8')),'hex');
    review_key text:=encode(sha256(convert_to(jsonb_build_array(p_actor,auth.jwt()->>'session_id',p_edition.category,
        p_edition.revision,p_reference,p_results)::text,'UTF8')),'hex');
begin
    if exists (
        with totals as (
            select x."playerId"::bigint player_id,coalesce(sum(x.points) filter(where x.counted),0) points,
                count(*) filter(where x.counted) counted
            from jsonb_to_recordset(p_results) x("playerId" text,points numeric,counted boolean)
            group by x."playerId"
        ), standings as (
            select r.player_id,r.points from private.native_sapa_main_ranking_rows r
            where r.category=p_edition.category and r.revision=p_edition.revision
        )
        select from totals t full join standings s using(player_id)
        where s.player_id is null or t.player_id is null or s.points is distinct from t.points or t.counted>8
    ) then
        raise exception 'The selected source results do not match the reviewed standings totals' using errcode='40001';
    end if;
    insert into private.native_ranking_breakdown_publications(
        category,edition_revision,revision,reference,player_count,row_count,published_at,publisher_id,payload_key,review_key
    ) values (p_edition.category,p_edition.revision,1,p_reference,p_edition.source_count,
        jsonb_array_length(p_results),p_edition.published_at,p_actor,payload_key,review_key);
    with results as materialized (
        select x.*,x."eventId"::bigint event_id,x."divisionId"::uuid division_id
        from jsonb_to_recordset(p_results) x("playerId" text,"eventId" text,"divisionId" text,
            position text,points numeric,counted boolean)
    ), contexts as materialized (
        select r.event_id,r.division_id,private.native_sapa_awards_event(r.event_id,r.division_id,p_edition.edition) context
        from (select distinct event_id,division_id from results) r
    )
    insert into private.native_ranking_breakdown_rows(
        category,edition_revision,revision,player_id,event_id,division_id,points,placement,counted,reviewed_event
    )
    select p_edition.category,p_edition.revision,1,r."playerId"::bigint,r.event_id,r.division_id::text,
        r.points,r.position,r.counted,c.context
    from results r join contexts c using(event_id,division_id) where c.context is not null;
    get diagnostics inserted = row_count;
    if inserted<>jsonb_array_length(p_results) then
        raise exception 'The source events changed during publication. Review the edition again' using errcode='40001';
    end if;
    return jsonb_build_object('editionRevision',p_edition.revision,'revision',1,
        'playerCount',p_edition.source_count,'rowCount',inserted,
        'publishedAt',to_char(p_edition.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end;
$$;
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
  context:=private.native_sapa_awards_event(event.id,p_division,p_edition);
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

create table private.native_sapa_award_edition_reviews (
  token uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  session_id uuid not null,
  category text not null check (category in ('men','women')),
  edition date not null,
  selected_divisions uuid[] not null,
  reference text not null,
  counted_limit integer not null check (counted_limit=8),
  plan_hash text not null,
  expires_at timestamptz not null,
  published_at timestamptz,
  source_evidence jsonb,
  receipt jsonb,
  check ((receipt is null)=(published_at is null) and (receipt is null)=(source_evidence is null))
);
create index native_sapa_award_edition_reviews_expiry
  on private.native_sapa_award_edition_reviews(actor_id,category,expires_at) where published_at is null;
alter table private.native_sapa_award_edition_reviews enable row level security;
revoke all on table private.native_sapa_award_edition_reviews from public,anon,authenticated,service_role;

create function private.native_sapa_award_edition_plan(
  p_category text,p_edition date,p_division_ids uuid[],p_reference text,p_counted_limit integer,p_actor uuid
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  plan jsonb;
  standings jsonb;
  results jsonb;
  source_key text;
  standings_review jsonb;
  baseline jsonb;
begin
  plan:=private.plan_admin_native_sapa_ranking_edition(p_category,p_edition,p_division_ids,p_counted_limit);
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

  return jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'divisionIds',to_jsonb(p_division_ids),'reference',p_reference,'countedLimit',p_counted_limit,
    'baseRevision',standings_review->'revision','nextRevision',(standings_review->>'revision')::integer+1,
    'standingCount',standings_review->'sourceCount','resultCount',jsonb_array_length(results),
    'divisions',plan->'divisions','standings',standings_review->'rows',
    'tieBreaks',coalesce(plan->'tieBreaks','[]'::jsonb),
    'results',results,'standingsPayloadKey',source_key,'standingsReviewKey',standings_review->>'reviewKey',
    'sourceEvidence',coalesce(plan->'evidence','[]'::jsonb))||baseline;
end $$;

create function private.lock_native_sapa_award_edition_sources(p_division_ids uuid[])
returns void language plpgsql volatile set search_path='' as $$
declare
  event_ids bigint[];
  event_id bigint;
  division_id uuid;
begin
  select array_agg(s.event_id order by s.event_id) into event_ids
  from (select distinct v.event_id from public.tournament_divisions v where v.id=any(p_division_ids)) s;
  -- Acquire whole-event advisory locks in a common order, before narrower
  -- draw and row locks used by scoring and the native award transaction.
  foreach event_id in array coalesce(event_ids,'{}'::bigint[]) loop
    if not pg_try_advisory_xact_lock(hashtextextended('tm:'||event_id,0))
        or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||event_id,0)) then
      raise exception 'A selected tournament is changing. Review the edition again' using errcode='40001';
    end if;
  end loop;
  for division_id in select v.id from public.tournament_divisions v where v.id=any(p_division_ids) order by v.id loop
    if not pg_try_advisory_xact_lock(hashtextextended(division_id::text,0)) then
      raise exception 'A selected division is changing. Review the edition again' using errcode='40001';
    end if;
  end loop;
  perform c.id from public.calendar c where c.id=any(event_ids) order by c.id for share nowait;
  perform v.id from public.tournament_divisions v where v.id=any(p_division_ids) order by v.id for update nowait;

  -- The installed plate scorer may hold a draw while waiting on its division.
  begin
    perform d.id from public.draws d where d.division_id=any(p_division_ids) order by d.id for update nowait;
  exception when lock_not_available then
    raise exception 'A selected draw is being edited. Wait for it to finish and review the SAPA edition again.'
      using errcode='40001';
  end;
  perform m.id from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.division_id=any(p_division_ids) order by m.id for update of m nowait;
  perform s.id from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
    join public.draws d on d.id=m.draw_id where d.division_id=any(p_division_ids) order by s.id for share of s nowait;
  perform e.id from public.draw_entries e join public.draws d on d.id=e.draw_id
    where d.division_id=any(p_division_ids) order by e.id for share of e nowait;
  perform s.id from public.draw_standings s join public.draws d on d.id=s.draw_id
    where d.division_id=any(p_division_ids) order by s.id for share of s nowait;
  perform f.division_id from public.tournament_finalisations f where f.division_id=any(p_division_ids)
    order by f.division_id for share nowait;
  -- Also freeze the foreign-key targets of possible reversal rows in other
  -- divisions while comparing and publishing this exact award source.
  begin
    perform a.id from public.player_ranking_points a where a.division_id=any(p_division_ids) and a.event_id=any(event_ids)
      order by a.id for update nowait;
  exception when lock_not_available then
    raise exception 'Saved awards are being edited. Wait for the edit to finish and review the SAPA edition again.'
      using errcode='40001';
  end;
  perform p.id from public.players p where p.id in (
    select a.player_id from public.player_ranking_points a
    where a.division_id=any(p_division_ids) and a.event_id=any(event_ids)
  ) order by p.id for share nowait;
end $$;

create function public.review_admin_native_sapa_ranking_edition(
  p_category text,p_edition date,p_division_ids uuid[],p_reference text,p_counted_limit integer
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  actor_session uuid:=(auth.jwt()->>'session_id')::uuid;
  reference text:=btrim(p_reference);
  plan jsonb;
  review private.native_sapa_award_edition_reviews;
begin
  if actor_session is null then raise exception 'A current platform administrator session is required' using errcode='42501'; end if;
  if p_category is null or p_category not in ('men','women') or p_edition is null
    or p_edition not between date '0001-01-01' and (now() at time zone 'Africa/Johannesburg')::date
    or p_counted_limit is distinct from 8 then
    raise exception 'Choose a current SAPA Main edition using the approved Best 8 tournament policy.' using errcode='22023';
  end if;
  if reference is null or char_length(reference) not between 1 and 200 or reference !~ '[^[:space:]]'
    or reference ~ '[[:cntrl:]]' then
    raise exception 'Enter an approved policy reference of up to 200 characters.' using errcode='22023';
  end if;

  plan:=private.native_sapa_award_edition_plan(p_category,p_edition,p_division_ids,reference,p_counted_limit,actor);
  delete from private.native_sapa_award_edition_reviews r
    where r.actor_id=actor and r.category=p_category and r.published_at is null and r.expires_at<=clock_timestamp();
  insert into private.native_sapa_award_edition_reviews(actor_id,session_id,category,edition,selected_divisions,reference,
    counted_limit,plan_hash,expires_at)
  values(actor,actor_session,p_category,p_edition,p_division_ids,reference,p_counted_limit,
    encode(sha256(convert_to(plan::text,'UTF8')),'hex'),clock_timestamp()+interval '20 minutes')
  returning * into review;
  return (plan-array['results','standingsPayloadKey','standingsReviewKey','sourceEvidence','baselineEvidence'])
    ||jsonb_build_object('reviewToken',review.token,'expiresAt',
      to_char(review.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create function public.confirm_admin_native_sapa_ranking_edition(
  p_category text,p_edition date,p_review_token uuid,p_confirm_complete boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_native_sapa_main_admin();
  actor_session uuid:=(auth.jwt()->>'session_id')::uuid;
  review private.native_sapa_award_edition_reviews;
  saved private.native_sapa_main_ranking_editions;
  plan jsonb;
  breakdown_receipt jsonb;
  saved_receipt jsonb;
begin
  if actor_session is null then raise exception 'A current platform administrator session is required' using errcode='42501'; end if;
  if p_category is null or p_category not in ('men','women') or p_edition is null or p_review_token is null
    or p_confirm_complete is distinct from true then
    raise exception 'Review the edition and confirm this is the complete event selection for its standings and results.'
      using errcode='22023';
  end if;
  select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.session_id=actor_session and r.category=p_category and r.edition=p_edition;
  if not found then
    raise exception 'This ranking review is unavailable. Review the current SAPA edition again.' using errcode='40001';
  end if;
  -- Share the category lock with the frozen seed reviewer.
  if not pg_try_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0)) then
    raise exception 'This edition is changing. Review the current edition again' using errcode='40001';
  end if;
  perform private.lock_native_sapa_main_admin();
  select * into review from private.native_sapa_award_edition_reviews r where r.token=p_review_token
    and r.actor_id=actor and r.session_id=actor_session and r.category=p_category and r.edition=p_edition for update;
  if not found or (review.receipt is null and review.expires_at<=clock_timestamp()) then
    raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
  end if;
  if review.receipt is not null then return review.receipt; end if;

  perform private.lock_native_sapa_award_edition_sources(review.selected_divisions);
  perform private.require_native_sapa_main_admin();
  if review.expires_at<=clock_timestamp() then
    raise exception 'This ranking review expired. Review the current SAPA edition again.' using errcode='40001';
  end if;
  begin
    plan:=private.native_sapa_award_edition_plan(p_category,p_edition,review.selected_divisions,
      review.reference,review.counted_limit,actor);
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

  -- Publish the exact result history and standings atomically, without
  -- routing either through the legacy or CSV publication tools.
  breakdown_receipt:=private.write_native_sapa_awards_breakdown(saved,review.reference,plan->'results',actor);
  if breakdown_receipt->'playerCount' is distinct from plan->'standingCount'
    or breakdown_receipt->'rowCount' is distinct from plan->'resultCount'
    or (breakdown_receipt->>'editionRevision')::integer is distinct from saved.revision then
    raise exception 'The standings and result breakdown could not be published together.' using errcode='40001';
  end if;

  saved_receipt:=jsonb_build_object('version',1,'category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
    'editionRevision',saved.revision,'breakdownRevision',breakdown_receipt->'revision','reference',review.reference,
    'divisionCount',cardinality(review.selected_divisions),'standingCount',plan->'standingCount',
    'resultCount',plan->'resultCount','publishedAt',breakdown_receipt->>'publishedAt','reviewToken',review.token);
  update private.native_sapa_award_edition_reviews r set published_at=saved.published_at,receipt=saved_receipt,
    source_evidence=jsonb_build_object('awards',plan->'sourceEvidence','priorEdition',plan->'baseline',
      'newlyIdentifiedPlayers',plan->'addedPlayerCount','omittedIdentifiedPlayers',plan->'removedPlayerCount')
    where r.token=review.token;
  return saved_receipt;
exception when lock_not_available then
  raise exception 'The source or administrator session changed. Review the current edition again' using errcode='40001';
end $$;

revoke all on function private.require_native_sapa_main_admin(),private.lock_native_sapa_main_admin(),
    private.native_sapa_main_ranking_receipt(private.native_sapa_main_ranking_editions),
    private.native_sapa_main_ranking_payload_key(text,date,text,jsonb),
    private.native_sapa_main_ranking_review(text,date,text,jsonb,text,uuid),
    private.native_breakdown_exact_id(text),private.native_breakdown_is_uuid(text),private.native_breakdown_input(text,jsonb),
    private.native_sapa_award_edition_baseline(text,jsonb),private.native_sapa_awards_event(bigint,uuid,date),
    private.native_sapa_award_division(text,date,uuid),private.plan_admin_native_sapa_ranking_edition(text,date,uuid[],integer),
    private.native_sapa_award_edition_plan(text,date,uuid[],text,integer,uuid),private.lock_native_sapa_award_edition_sources(uuid[]),
    private.write_native_sapa_awards_breakdown(private.native_sapa_main_ranking_editions,text,jsonb,uuid),
    public.get_admin_native_sapa_main_status(),
    public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text),
    public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer),
    public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)
from public,anon,authenticated,service_role;
grant execute on function public.get_admin_native_sapa_main_status(),
    public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text),
    public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer),
    public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
