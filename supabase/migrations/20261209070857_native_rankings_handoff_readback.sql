-- A reviewed tournament finish already provides a durable handoff. Derive its
-- current award state without issuing an approval token or creating a task.
create function private.tm_rankings_handoff_candidates(
    p_event bigint,p_before_at timestamptz,p_before_division uuid,p_limit integer
) returns table(event_id bigint,division_id uuid,draw_id uuid,finished_at timestamptz,details jsonb)
language sql stable set search_path='' as $$
    select c.id,v.id,d.id,f.finished_at,jsonb_build_object(
        'eventId',c.id::text,'divisionId',v.id::text,'drawId',d.id::text,
        'eventName',c.event_name,'divisionName',v.name,'format',d.format,
        'finishedAt',to_char(f.finished_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
    from private.tournament_finishes f
    join public.calendar c on c.id=f.event_id
    join public.tournament_divisions v on v.event_id=c.id
    join public.draws d on d.event_id=c.id and d.division_id=v.id
    where (p_event is null or c.id=p_event)
        and (p_before_at is null or (f.finished_at,v.id)<(p_before_at,p_before_division))
        and c.is_manual is true and c.is_visible is true and c.cancelled_at is null
        and lower(btrim(coalesce(c.event_status,''))) not in (
            'draft','pending','private','cancelled','canceled','withdrawn','archived'
        )
        and coalesce(nullif(btrim(c.registration_access),''),'public')='public'
        and coalesce(nullif(btrim(c.sanction_status),''),'approved')='approved'
        and c.is_league is not true and c.is_weekly is not true and c.is_quick_event is not true
        and v.is_active is distinct from false and v.cancelled_at is null
        and v.ranking_tier_id is not null and v.ranking_category is not null
        and d.draw_kind='main' and d.format in ('knockout','group_knockout') and d.status<>'archived'
    order by f.finished_at desc,v.id desc
    limit p_limit;
$$;

create function private.tm_rankings_handoff_state(p_event bigint,p_division uuid,p_draw uuid)
returns text language plpgsql stable set search_path='' as $$
declare
    plan jsonb:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,'{}'::jsonb);
begin
    -- The scoped planner omits completionEvidence when a draw is unfinished,
    -- has unresolved scores, or no longer matches its division finalisation.
    -- Legacy completed draws may have valid placements without a finalisation.
    if not (plan ? 'completionEvidence') or plan->'requiresFinalisation' is distinct from 'false'::jsonb then
        return 'needs_finalisation';
    end if;

    return case plan->>'state'
        when 'ready' then 'awaiting_review'
        when 'recorded' then 'recorded'
        else 'needs_review'
    end;
end $$;

-- The pinned Staging scope takes authorization locks. PostgREST needs a
-- read-write transaction for that check even though this RPC changes no rows.
create function public.tm_rankings_handoff_status(p_event bigint,p_organisation uuid default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
    result jsonb;
begin
    -- The reviewed Staging finish predecessor used an earlier private name.
    if to_regprocedure('private.tm_finish_event_scope(bigint,uuid)') is not null then
        perform private.tm_finish_event_scope(p_event,p_organisation);
    elsif to_regprocedure('private.tm_tournament_finish_scope(bigint,uuid)') is not null then
        perform private.tm_tournament_finish_scope(p_event,p_organisation);
    else
        raise exception 'Install the reviewed tournament finish before opening ranking handoffs.' using errcode='55000';
    end if;
    select coalesce(jsonb_agg(
        c.details||jsonb_build_object('state',private.tm_rankings_handoff_state(c.event_id,c.division_id,c.draw_id))
        order by c.finished_at desc,c.division_id desc
    ),'[]'::jsonb) into result
    from private.tm_rankings_handoff_candidates(p_event,null,null,null) c;
    return jsonb_build_object('eventId',p_event::text,'rows',result);
end $$;

create function public.list_admin_rankings_handoffs(
    p_limit integer default 20,p_before_at timestamptz default null,p_before_division uuid default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
    result jsonb;
begin
    if to_regprocedure('private.require_native_ranking_award_admin()') is not null then
        perform private.require_native_ranking_award_admin();
    elsif to_regprocedure('private.require_native_sapa_main_admin()') is not null then
        perform private.require_native_sapa_main_admin();
    else
        raise exception 'Install the reviewed ranking awards before opening ranking handoffs.' using errcode='55000';
    end if;
    if p_limit is null or p_limit not between 1 and 25
        or (p_before_at is null)<>(p_before_division is null)
        or (p_before_at is not null and not isfinite(p_before_at)) then
        raise exception 'Choose a valid rankings handoff page and cursor.' using errcode='22023';
    end if;

    -- Select the cursor and bound the page before any award plan runs. The
    -- extra candidate only answers whether another page is available.
    with candidates as materialized (
        select * from private.tm_rankings_handoff_candidates(null,p_before_at,p_before_division,p_limit+1)
    ), page as materialized (
        select * from candidates order by finished_at desc,division_id desc limit p_limit
    )
    select jsonb_build_object(
        'rows',coalesce(jsonb_agg(
            p.details||jsonb_build_object('state',private.tm_rankings_handoff_state(p.event_id,p.division_id,p.draw_id))
            order by p.finished_at desc,p.division_id desc
        ),'[]'::jsonb),
        'nextCursor',case when (select count(*) from candidates)>p_limit then (
            select jsonb_build_object('finishedAt',tail.details->'finishedAt','divisionId',tail.division_id::text)
            from page tail order by tail.finished_at,tail.division_id limit 1
        ) end
    ) into result
    from page p;
    return result;
end $$;

revoke all on function private.tm_rankings_handoff_candidates(bigint,timestamptz,uuid,integer),
    private.tm_rankings_handoff_state(bigint,uuid,uuid),
    public.tm_rankings_handoff_status(bigint,uuid),
    public.list_admin_rankings_handoffs(integer,timestamptz,uuid)
from public,anon,authenticated,service_role;

grant execute on function public.tm_rankings_handoff_status(bigint,uuid),
    public.list_admin_rankings_handoffs(integer,timestamptz,uuid) to authenticated;
notify pgrst,'reload schema';
