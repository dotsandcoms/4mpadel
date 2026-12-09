-- Circuit standings use reviewed, dated lists of exact 4M players. Keep their
-- publication lifecycle independent of the SAPA Main seeding and public editions.
create function private.native_circuit_ranking_categories()
returns text[] language sql immutable set search_path='' as $$
    select array['broll-men','broll-women','grand-tour-men-35','grand-tour-men-40',
        'grand-tour-men-45','grand-tour-men-50','grand-tour-men-55'];
$$;

create table private.native_circuit_ranking_editions (
    category text not null check (category=any(private.native_circuit_ranking_categories())),
    revision integer not null check (revision>0),
    edition date not null check (edition between date '0001-01-01' and date '9999-12-31'),
    source_reference text not null check (char_length(source_reference) between 1 and 200),
    source_count integer not null check (source_count between 1 and 10000),
    published_at timestamptz not null default clock_timestamp(),
    publisher_id uuid not null,
    session_id uuid not null,
    review_key text not null check (review_key ~ '^[a-f0-9]{64}$'),
    primary key (category,revision),
    unique (category,review_key)
);

create table private.native_circuit_ranking_rows (
    category text not null,
    revision integer not null,
    position integer not null check (position between 1 and 10000),
    player_id bigint not null check (player_id>0),
    ranking_rank integer not null check (ranking_rank>0),
    points numeric not null check (points between 0 and '1.7976931348623157e308'::numeric),
    ranking_change integer,
    primary key (category,revision,position),
    unique (category,revision,player_id),
    foreign key (category,revision) references private.native_circuit_ranking_editions(category,revision)
);

alter table private.native_circuit_ranking_editions enable row level security;
alter table private.native_circuit_ranking_rows enable row level security;
revoke all on table private.native_circuit_ranking_editions,private.native_circuit_ranking_rows
    from public,anon,authenticated,service_role;

create function private.review_native_circuit_ranking(
    p_category text,p_edition date,p_source_reference text,p_source_count integer,p_rows jsonb,p_actor uuid,p_session uuid
) returns jsonb language plpgsql stable set search_path='' as $$
declare
    latest private.native_circuit_ranking_editions;
    reviewed_rows jsonb;
    valid boolean;
begin
    if p_category is null or not (p_category=any(private.native_circuit_ranking_categories()))
        or p_edition is null or p_edition not between date '0001-01-01' and (now() at time zone 'Africa/Johannesburg')::date
        or p_source_reference is null or char_length(p_source_reference) not between 1 and 200
        or p_source_reference !~ '[^[:space:]]' or p_source_reference ~ '[[:cntrl:]]'
        or p_source_count is null or p_source_count not between 1 and 10000
        or jsonb_typeof(p_rows) is distinct from 'array' then
        raise exception 'Choose an exact circuit, edition date, source reference and complete standings' using errcode='22023';
    end if;
    if jsonb_array_length(p_rows)<>p_source_count then
        raise exception 'The standings do not match the source row count' using errcode='22023';
    end if;
    select e.* into latest from private.native_circuit_ranking_editions e
    where e.category=p_category order by e.revision desc limit 1;
    if latest.edition>p_edition then
        raise exception 'A newer circuit edition is already published' using errcode='40001';
    end if;

    with supplied as (
        select r.value,r.position,
            case when jsonb_typeof(r.value->'playerId')='string' and private.native_breakdown_exact_id(r.value->>'playerId')
                then (r.value->>'playerId')::bigint end player_id,
            case when jsonb_typeof(r.value->'rank')='number' then (r.value->>'rank')::numeric end raw_rank,
            case when jsonb_typeof(r.value->'points')='number' then (r.value->>'points')::numeric end points
        from jsonb_array_elements(p_rows) with ordinality r(value,position)
    ), ranked as (
        select s.*,
            case when s.raw_rank between 1 and 2147483647 and s.raw_rank=trunc(s.raw_rank)
                then s.raw_rank::integer end ranking_rank
        from supplied s
    ), ordered as (
        select r.*,lag(r.ranking_rank) over (order by r.position) previous_rank from ranked r
    )
    select bool_and(coalesce((
        case when jsonb_typeof(o.value)='object' then o.value-array['playerId','rank','points']='{}'::jsonb else false end
        and player.id is not null and o.ranking_rank is not null
        and (case when o.position=1 then o.ranking_rank=1 else o.ranking_rank>=o.previous_rank end)
        and o.points between 0 and '1.7976931348623157e308'::numeric
    ),false)) and count(distinct o.player_id)=p_source_count,
    jsonb_agg(jsonb_build_object('playerId',o.player_id::text,'name',player.name,'rank',o.ranking_rank,
        'points',o.points,'change',previous.ranking_rank-o.ranking_rank) order by o.position)
    into valid,reviewed_rows from ordered o
    left join private.native_sapa_main_public_players player on player.id=o.player_id and char_length(player.name)<=300
    left join private.native_circuit_ranking_rows previous on previous.category=p_category
        and previous.revision=latest.revision and previous.player_id=o.player_id;

    if valid is distinct from true then
        raise exception 'Use unique public 4M player IDs and valid ranks and points in standings order' using errcode='22023';
    end if;
    return jsonb_build_object('category',p_category,'edition',to_char(p_edition,'YYYY-MM-DD'),
        'previousRevision',coalesce(latest.revision,0),'reference',p_source_reference,'sourceCount',p_source_count,
        'reviewKey',encode(sha256(convert_to(jsonb_build_array(p_category,to_char(p_edition,'YYYY-MM-DD'),
            p_source_reference,p_source_count,p_actor,p_session,coalesce(latest.revision,0),reviewed_rows)::text,'UTF8')),'hex'),
        'rows',reviewed_rows);
end $$;

create function public.review_native_circuit_ranking_edition(
    p_category text,p_edition date,p_source_reference text,p_source_count integer,p_rows jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
    actor uuid:=private.lock_native_sapa_main_admin();
begin
    return private.review_native_circuit_ranking(p_category,p_edition,btrim(p_source_reference),p_source_count,
        p_rows,actor,(auth.jwt()->>'session_id')::uuid);
end $$;

create function public.publish_native_circuit_ranking_edition(
    p_category text,p_edition date,p_source_reference text,p_source_count integer,p_rows jsonb,
    p_review_key text,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
    actor uuid:=private.lock_native_sapa_main_admin();
    session_id uuid:=(auth.jwt()->>'session_id')::uuid;
    latest private.native_circuit_ranking_editions;
    reviewed jsonb;
begin
    if p_confirmed is distinct from true or p_review_key is null or p_review_key !~ '^[a-f0-9]{64}$'
        or p_category is null or not (p_category=any(private.native_circuit_ranking_categories())) then
        raise exception 'Review and confirm the exact circuit edition before publication' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('native-circuit-ranking:'||p_category,0));
    select e.* into latest from private.native_circuit_ranking_editions e
    where e.category=p_category order by e.revision desc limit 1;

    if latest.review_key=p_review_key and latest.publisher_id=actor and latest.session_id=session_id then
        -- Rebuild the exact submitted source fields for retries, independently
        -- of subsequent player visibility or display-name changes.
        if latest.edition is distinct from p_edition or latest.source_reference is distinct from btrim(p_source_reference)
            or latest.source_count is distinct from p_source_count or p_rows is distinct from (
                select jsonb_agg(jsonb_build_object('playerId',r.player_id::text,'rank',r.ranking_rank,'points',r.points)
                    order by r.position)
                from private.native_circuit_ranking_rows r
                where r.category=p_category and r.revision=latest.revision
            ) then
            raise exception 'The submitted circuit standings differ from the published review' using errcode='40001';
        end if;
    else
        reviewed:=private.review_native_circuit_ranking(p_category,p_edition,btrim(p_source_reference),p_source_count,
            p_rows,actor,session_id);
        if reviewed->>'reviewKey' is distinct from p_review_key then
            raise exception 'The circuit standings changed after review' using errcode='40001';
        end if;
        insert into private.native_circuit_ranking_editions(
            category,revision,edition,source_reference,source_count,publisher_id,session_id,review_key
        ) values (p_category,coalesce(latest.revision,0)+1,p_edition,btrim(p_source_reference),p_source_count,
            actor,session_id,p_review_key)
        returning * into latest;
        insert into private.native_circuit_ranking_rows(category,revision,position,player_id,ranking_rank,points,ranking_change)
        select p_category,latest.revision,r.position,(r.value->>'playerId')::bigint,
            (r.value->>'rank')::integer,(r.value->>'points')::numeric,(r.value->>'change')::integer
        from jsonb_array_elements(reviewed->'rows') with ordinality r(value,position);
    end if;
    return jsonb_build_object('category',latest.category,'edition',to_char(latest.edition,'YYYY-MM-DD'),
        'revision',latest.revision,'sourceCount',latest.source_count,
        'publishedAt',to_char(latest.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create function public.get_public_native_circuit_ranking_edition(p_category text,p_take integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
    result jsonb;
begin
    if p_category is null or not (p_category=any(private.native_circuit_ranking_categories()))
        or p_take is null or p_take not between 1 and 10000 then
        raise exception 'Choose a circuit category and a limit between 1 and 10000' using errcode='22023';
    end if;
    with latest as materialized (
        select e.* from private.native_circuit_ranking_editions e
        where e.category=p_category order by e.revision desc limit 1
    ), visible as materialized (
        select r.*,p.name from latest e
        join private.native_circuit_ranking_rows r using (category,revision)
        join private.native_sapa_main_public_players p on p.id=r.player_id and char_length(p.name)<=300
    )
    select jsonb_build_object('category',e.category,'edition',to_char(e.edition,'YYYY-MM-DD'),
        'revision',e.revision,'publication','reviewed',
        'verifiedAt',to_char(e.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'sourceCount',(select count(*) from visible),
        'rows',coalesce((select jsonb_agg(jsonb_build_object('playerId',v.player_id::text,'name',v.name,
            'rank',v.ranking_rank,'points',v.points,'change',v.ranking_change) order by v.position)
            from (select * from visible order by position limit p_take) v),'[]'::jsonb))
    into result from latest e;
    return result;
end $$;

create function public.get_public_native_circuit_ranking_player(p_player_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
    result jsonb;
begin
    if private.native_breakdown_exact_id(p_player_id) is distinct from true then
        raise exception 'Choose an exact 4M player ID' using errcode='22023';
    end if;
    select jsonb_object_agg(c.category,case when e.revision is not null and p.id is not null then
        jsonb_build_object('edition',to_char(e.edition,'YYYY-MM-DD'),'revision',e.revision,
            'row',case when r.player_id is not null then jsonb_build_object('playerId',r.player_id::text,'name',p.name,
                'rank',r.ranking_rank,'points',r.points,'change',r.ranking_change) end) end)
    into result from unnest(private.native_circuit_ranking_categories()) c(category)
    left join lateral (
        select e.edition,e.revision from private.native_circuit_ranking_editions e
        where e.category=c.category order by e.revision desc limit 1
    ) e on true
    left join private.native_sapa_main_public_players p on p.id=p_player_id::bigint and char_length(p.name)<=300
    left join private.native_circuit_ranking_rows r on r.category=c.category
        and r.revision=e.revision and r.player_id=p.id;
    return result;
end $$;

revoke all on function private.native_circuit_ranking_categories(),
    private.review_native_circuit_ranking(text,date,text,integer,jsonb,uuid,uuid),
    public.review_native_circuit_ranking_edition(text,date,text,integer,jsonb),
    public.publish_native_circuit_ranking_edition(text,date,text,integer,jsonb,text,boolean),
    public.get_public_native_circuit_ranking_edition(text,integer),
    public.get_public_native_circuit_ranking_player(text)
from public,anon,authenticated,service_role;
grant execute on function public.review_native_circuit_ranking_edition(text,date,text,integer,jsonb),
    public.publish_native_circuit_ranking_edition(text,date,text,integer,jsonb,text,boolean) to authenticated;
grant execute on function public.get_public_native_circuit_ranking_edition(text,integer),
    public.get_public_native_circuit_ranking_player(text) to anon,authenticated;
notify pgrst,'reload schema';
