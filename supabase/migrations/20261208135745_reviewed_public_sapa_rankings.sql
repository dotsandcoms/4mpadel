-- Publishing a seeding edition does not by itself replace public rankings.
-- Each public category points to one separately reviewed immutable revision.
do $dependencies$
begin
    if to_regclass('private.native_sapa_main_ranking_editions') is null
        or to_regclass('private.native_ranking_breakdown_rows') is null
        or to_regprocedure('private.native_sapa_awards_event(bigint,uuid,date)') is null
        or to_regprocedure('private.lock_native_sapa_main_admin()') is null then
        raise exception 'Install the verified 4M SAPA edition publisher first' using errcode='55000';
    end if;
end;
$dependencies$;

create table private.native_sapa_public_editions (
    category text primary key,
    edition_revision integer not null,
    breakdown_revision integer not null,
    activated_at timestamptz not null default clock_timestamp(),
    actor_id uuid not null,
    session_id uuid not null,
    review_key text not null check (review_key ~ '^[0-9a-f]{64}$'),
    foreign key (category,edition_revision,breakdown_revision)
        references private.native_ranking_breakdown_publications(category,edition_revision,revision)
);
alter table private.native_sapa_public_editions enable row level security;
revoke all on table private.native_sapa_public_editions from public,anon,authenticated,service_role;

-- The first public cutover must reconcile against the exact previously saved
-- SAPA standings. No provider requests or name-based player matching occur.
create function private.native_sapa_first_public_coverage(p_category text,p_revision integer,p_edition date)
returns jsonb language plpgsql stable set search_path='' as $$
declare
    saved jsonb;
    tally jsonb;
begin
    if to_regprocedure('public.get_public_sapa_main_ranking_edition(text,integer)') is not null then
        saved:=public.get_public_sapa_main_ranking_edition(p_category,10000);
    end if;

    if jsonb_typeof(saved->'rows') is distinct from 'array'
        or saved->>'category' is distinct from p_category
        or jsonb_typeof(saved->'sourceCount') is distinct from 'number'
        or (saved->>'edition' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') is distinct from true
        or not pg_input_is_valid(saved->>'edition','date') then
        return jsonb_build_object('status','missing');
    end if;
    if jsonb_array_length(saved->'rows')<1
        or saved->'sourceCount'<>to_jsonb(jsonb_array_length(saved->'rows'))
        or p_edition::text<saved->>'edition'
        or exists (
            select from jsonb_array_elements(saved->'rows') r(value)
            where jsonb_typeof(r.value->'rank') is distinct from 'number'
                or jsonb_typeof(r.value->'points') is distinct from 'number'
                or r.value->>'providerId' is null
                or upper(btrim(r.value->>'providerId')) !~ '^R[0-9]+$'
        ) or exists (
            select from jsonb_array_elements(saved->'rows') r(value)
            group by upper(btrim(r.value->>'providerId')) having count(*)<>1
        ) then
        return jsonb_build_object('status','unverified');
    end if;
    with baseline as materialized (
        select upper(btrim(r.value->>'providerId')) provider_id,r.value->'points' points
        from jsonb_array_elements(saved->'rows') r(value)
    ), verified_links as materialized (
        select upper(btrim(p.rankedin_id::text)) provider_id,min(p.id) player_id
        from public.players p join baseline b on b.provider_id=upper(btrim(p.rankedin_id::text))
        where p.approved is true group by 1 having count(*)=1
    ), evidence as (
        select b.provider_id,l.player_id,v.id visible_id,r.points as candidate_points,b.points as preserved_points
        from baseline b left join verified_links l on l.provider_id=b.provider_id
        left join private.native_sapa_main_public_players v on v.id=l.player_id
        left join private.native_sapa_main_ranking_rows r
            on r.category=p_category and r.revision=p_revision and r.player_id=l.player_id
    )
    select jsonb_build_object('playerCount',count(*),
        'hiddenCount',count(*) filter(where e.player_id is not null and e.visible_id is null),
        'unmatchedCount',count(*) filter(where e.player_id is null),
        'changedCount',count(*) filter(where e.visible_id is not null
            and to_jsonb(e.candidate_points) is distinct from e.preserved_points),
        'baselineKey',encode(sha256(convert_to(jsonb_build_array(saved->>'edition',
            jsonb_agg(jsonb_build_array(e.provider_id,e.player_id,e.visible_id,
                e.preserved_points,e.candidate_points) order by e.provider_id))::text,'UTF8')),'hex'))
    into tally from evidence e;
    return tally||jsonb_build_object(
        'edition',saved->>'edition',
        'status',case when (tally->>'unmatchedCount')::integer=0 and (tally->>'changedCount')::integer=0
            then 'verified' else 'unverified' end);
end $$;

create function private.review_native_sapa_public_edition(
    p_category text,p_revision integer,p_actor uuid,p_session uuid
) returns jsonb language plpgsql stable set search_path='' as $$
declare
    candidate private.native_sapa_main_ranking_editions;
    breakdown private.native_ranking_breakdown_publications;
    current_public private.native_sapa_public_editions;
    coverage jsonb;
    differences jsonb;
    proof jsonb;
begin
    if p_category is null or p_category not in ('men','women') or p_revision is null or p_revision<1 then
        raise exception 'Choose the reviewed SAPA Main edition' using errcode='22023';
    end if;
    if p_actor is null or p_session is null then
        raise exception 'Sign in as a platform ranking administrator' using errcode='42501';
    end if;
    select e.* into candidate from private.native_sapa_main_ranking_editions e
    where e.category=p_category order by e.revision desc limit 1;
    if not found or candidate.revision<>p_revision then
        raise exception 'The reviewed SAPA edition changed. Review the latest edition' using errcode='40001';
    end if;
    select b.* into breakdown from private.native_ranking_breakdown_publications b
    where b.category=p_category and b.edition_revision=p_revision order by b.revision desc limit 1;
    if not found or breakdown.player_count<>candidate.source_count
        or breakdown.player_count<>(select count(*) from private.native_sapa_main_ranking_rows r
            where r.category=p_category and r.revision=p_revision)
        or breakdown.row_count<>(select count(*) from private.native_ranking_breakdown_rows r
            where r.category=p_category and r.edition_revision=p_revision and r.revision=breakdown.revision) then
        raise exception 'Publish the complete standings and result breakdown before reviewing public rankings' using errcode='40001';
    end if;
    select a.* into current_public from private.native_sapa_public_editions a where a.category=p_category;
    if current_public.category is null then
        coverage:=private.native_sapa_first_public_coverage(p_category,p_revision,candidate.edition);
    else
        coverage:=jsonb_build_object('status','verified','source','4m');
    end if;

    with prior as materialized (
        select r.player_id,r.points from private.native_sapa_main_ranking_rows r
        join private.native_sapa_main_public_players p on p.id=r.player_id
        where r.category=p_category and r.revision=current_public.edition_revision
    ), next as materialized (
        select r.player_id,r.points from private.native_sapa_main_ranking_rows r
        join private.native_sapa_main_public_players p on p.id=r.player_id
        where r.category=p_category and r.revision=p_revision
    )
    select jsonb_build_object(
        'publicCount',count(n.player_id),
        'added',count(*) filter(where p.player_id is null and n.player_id is not null),
        'removed',count(*) filter(where p.player_id is not null and n.player_id is null),
        'pointsChanged',count(*) filter(where p.player_id is not null and n.player_id is not null and n.points<>p.points),
        'directoryKey',encode(sha256(convert_to(coalesce(jsonb_agg(n.player_id order by n.player_id)
            filter(where n.player_id is not null),'[]'::jsonb)::text,'UTF8')),'hex'))
    into differences from prior p full join next n using(player_id);

    if differences->'publicCount'='0'::jsonb then
        raise exception 'The reviewed edition has no public players' using errcode='40001';
    end if;

    proof:=jsonb_build_array(p_actor,p_session,p_category,p_revision,candidate.payload_key,
        breakdown.revision,breakdown.payload_key,current_public.edition_revision,current_public.breakdown_revision,
        current_public.activated_at,coverage,differences);
    return jsonb_build_object(
        'category',p_category,'edition',candidate.edition,'revision',p_revision,
        'breakdownRevision',breakdown.revision,'publicRevision',current_public.edition_revision,
        'coverage',coverage-'baselineKey','changes',differences-'directoryKey',
        'reviewKey',encode(sha256(convert_to(proof::text,'UTF8')),'hex'));
end $$;

create function public.review_native_sapa_public_edition(p_category text,p_revision integer)
returns jsonb language sql stable security definer set search_path='' as $$
    select private.review_native_sapa_public_edition(p_category,p_revision,
        private.require_native_sapa_main_admin(),nullif(auth.jwt()->>'session_id','')::uuid);
$$;

create function public.activate_native_sapa_public_edition(
    p_category text,p_revision integer,p_review_key text,p_confirm_coverage boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
    actor uuid:=private.require_native_sapa_main_admin();
    session_id uuid:=nullif(auth.jwt()->>'session_id','')::uuid;
    active private.native_sapa_public_editions;
    review jsonb;
begin
    if p_category is null or p_category not in ('men','women') or p_revision is null or p_revision<1
        or p_review_key is null or p_review_key !~ '^[0-9a-f]{64}$' or p_confirm_coverage is distinct from true then
        raise exception 'Review and confirm the historical coverage before switching public rankings' using errcode='22023';
    end if;
    if not pg_try_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||p_category,0)) then
        raise exception 'This ranking category changed. Review the edition again' using errcode='40001';
    end if;
    perform private.lock_native_sapa_main_admin();

    select p.* into active from private.native_sapa_public_editions p where p.category=p_category for update;
    if active.edition_revision=p_revision and active.actor_id=actor and active.session_id=session_id and active.review_key=p_review_key then
        return jsonb_build_object('category',p_category,'revision',p_revision,'breakdownRevision',active.breakdown_revision);
    end if;
    review:=private.review_native_sapa_public_edition(p_category,p_revision,actor,session_id);
    if review->>'reviewKey' is distinct from p_review_key then
        raise exception 'The saved edition or its public coverage changed. Review it again' using errcode='40001';
    end if;
    if review#>>'{coverage,status}' is distinct from 'verified' then
        raise exception 'Reconcile the saved SAPA standings before switching this public ranking category' using errcode='40001';
    end if;

    insert into private.native_sapa_public_editions(category,edition_revision,breakdown_revision,actor_id,session_id,review_key)
    values (p_category,p_revision,(review->>'breakdownRevision')::integer,actor,session_id,p_review_key)
    on conflict (category) do update set edition_revision=excluded.edition_revision,
        breakdown_revision=excluded.breakdown_revision,actor_id=excluded.actor_id,session_id=excluded.session_id,
        review_key=excluded.review_key,activated_at=clock_timestamp();
    return jsonb_build_object('category',p_category,'revision',p_revision,'breakdownRevision',review->'breakdownRevision');
end $$;

create function public.get_public_native_sapa_main_ranking_edition(p_category text,p_take integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
    if p_category is null or p_category not in ('men','women') or p_take is null or p_take not between 1 and 10000 then
        raise exception 'Choose a SAPA Main category and a limit between 1 and 10000' using errcode='22023';
    end if;
    with selected as materialized (
        select e.* from private.native_sapa_public_editions a
        join private.native_sapa_main_ranking_editions e on e.category=a.category and e.revision=a.edition_revision
        where a.category=p_category
    ), visible as materialized (
        select r.position,r.player_id,p.name,r.ranking_rank,r.points,r.ranking_change
        from selected s join private.native_sapa_main_ranking_rows r on r.category=s.category and r.revision=s.revision
        join private.native_sapa_main_public_players p on p.id=r.player_id
    ), page as (select * from visible order by position limit p_take)
    select jsonb_build_object('category',s.category,'edition',to_char(s.edition,'YYYY-MM-DD'),'revision',s.revision,
        'publication','reviewed',
        'verifiedAt',to_char(s.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'sourceCount',(select count(*) from visible),
        'rows',coalesce((select jsonb_agg(jsonb_build_object('playerId',p.player_id::text,'name',p.name,'rank',p.ranking_rank,
            'points',p.points,'change',p.ranking_change) order by p.position) from page p),'[]'::jsonb))
    into result from selected s;
    return result;
end $$;

create function public.get_public_native_sapa_main_ranking_player(p_player_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
    if private.native_breakdown_exact_id(p_player_id) is distinct from true then
        raise exception 'Choose an exact 4M player ID' using errcode='22023';
    end if;
    select jsonb_object_agg(c.category,case when s.revision is not null and p.id is not null then jsonb_build_object(
        'edition',to_char(s.edition,'YYYY-MM-DD'),'revision',s.revision,
        'row',case when r.player_id is not null then jsonb_build_object('playerId',r.player_id::text,'name',p.name,
            'rank',r.ranking_rank,'points',r.points,'change',r.ranking_change) end) end)
    into result from (values('men'),('women')) c(category)
    left join private.native_sapa_public_editions a on a.category=c.category
    left join private.native_sapa_main_ranking_editions s on s.category=a.category and s.revision=a.edition_revision
    left join private.native_sapa_main_public_players p on p.id=p_player_id::bigint
    left join private.native_sapa_main_ranking_rows r on r.category=s.category and r.revision=s.revision and r.player_id=p.id;
    return result;
end $$;

create function public.get_public_native_ranking_breakdown(
    p_category text,p_player_id text,p_edition_revision integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
    if p_category is null or p_category not in ('men','women') or p_edition_revision is null or p_edition_revision<1
        or private.native_breakdown_exact_id(p_player_id) is distinct from true then return null; end if;
    with selected as materialized (
        select a.category,a.breakdown_revision,s.revision,s.edition,r.player_id,r.ranking_rank,r.points
        from private.native_sapa_public_editions a
        join private.native_sapa_main_ranking_editions s on s.category=a.category and s.revision=a.edition_revision
        join private.native_sapa_main_ranking_rows r on r.category=s.category and r.revision=s.revision
        join private.native_sapa_main_public_players p on p.id=r.player_id
        where a.category=p_category and s.revision=p_edition_revision and r.player_id=p_player_id::bigint
    ), evidence as materialized (
        select r.*,case when private.native_breakdown_is_uuid(r.division_id) then
          private.native_sapa_awards_event(r.event_id,r.division_id::uuid,s.edition) end context
        from selected s join private.native_ranking_breakdown_rows r on r.category=s.category
          and r.edition_revision=s.revision and r.revision=s.breakdown_revision and r.player_id=s.player_id
    ), visible as (
        select jsonb_agg(jsonb_build_object('eventId',r.event_id::text,'divisionId',r.division_id,
            'eventName',r.context->'eventName','divisionName',r.context->'divisionName','eventDate',r.context->'eventDate',
            'position',r.placement,'points',r.points,'counted',r.counted,'source','native',
            'tier',r.context->'tier','eventType','tournament')
            order by r.context->>'eventDate' desc,r.event_id,r.division_id) rows,
            sum(r.points) filter(where r.counted) counted_points
        from evidence r
        having count(*)>0 and count(*) filter(where r.counted) between 1 and 8 and bool_and((
            r.context->>'evidenceKey' is not null and r.reviewed_event->>'source'='native'
            and r.context->>'evidenceKey' is not distinct from r.reviewed_event->>'evidenceKey'
            and (select count(*)=1 and min(a.points)=r.points
                from public.player_ranking_points a where a.event_id=r.event_id and a.division_id::text=r.division_id
                    and a.player_id=r.player_id and a.reversal_of is null
                    and a.config_snapshot->>'source'='native_draw'
                    and not exists(select from public.player_ranking_points reversal where reversal.reversal_of=a.id))
        ) is true)
    )
    select jsonb_build_object('version',1,'category',s.category,'edition',to_char(s.edition,'YYYY-MM-DD'),
        'editionRevision',s.revision,'revision',s.breakdown_revision,'playerId',s.player_id::text,
        'rank',s.ranking_rank,'points',s.points,'rows',v.rows)
    into result from selected s join visible v on v.counted_points=s.points;
    return result;
end $$;

revoke all on function private.native_sapa_first_public_coverage(text,integer,date),
    private.review_native_sapa_public_edition(text,integer,uuid,uuid),public.review_native_sapa_public_edition(text,integer),
    public.activate_native_sapa_public_edition(text,integer,text,boolean),public.get_public_native_sapa_main_ranking_edition(text,integer),
    public.get_public_native_sapa_main_ranking_player(text),public.get_public_native_ranking_breakdown(text,text,integer)
from public,anon,authenticated,service_role;
grant execute on function public.review_native_sapa_public_edition(text,integer),
    public.activate_native_sapa_public_edition(text,integer,text,boolean) to authenticated;
grant execute on function public.get_public_native_sapa_main_ranking_edition(text,integer),
    public.get_public_native_sapa_main_ranking_player(text),public.get_public_native_ranking_breakdown(text,text,integer)
to anon,authenticated;
notify pgrst,'reload schema';
