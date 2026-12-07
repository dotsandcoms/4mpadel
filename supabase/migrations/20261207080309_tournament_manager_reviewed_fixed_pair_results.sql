-- Apply the same fixed-pair scoring rules to delegated tournament staff and
-- native draw managers. Keep the existing live, start and Americano contracts.
create function private.tm_write_reviewed_fixed_pair_score(
    p_event bigint, p_draw uuid, p_match uuid, p_expected_draw timestamptz,
    p_expected_match timestamptz, p_result jsonb, p_live boolean
) returns jsonb
language plpgsql set search_path = '' as $$
declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    saved_match public.draw_matches;
    kind text := p_result->>'kind';
    capability text;
    correction boolean;
begin
    if auth.uid() is null or not coalesce(public.account_is_active(), false) then
        raise exception 'An active account is required to score a tournament' using errcode = '42501';
    end if;
    if p_live then
        perform public.tm_require(p_event, 'results');
        if jsonb_typeof(p_result) is distinct from 'object' or kind is distinct from 'live'
            or p_result->>'winner' is not null or p_result - array['kind','winner','sets','summary'] <> '{}'::jsonb then
            raise exception 'Review a live score without a final winner' using errcode = '22023';
        end if;
    else
        if not (public.tm_capabilities(p_event) && array['results','corrections']) then
            raise exception 'Results or corrections access is required for this tournament' using errcode = '42501';
        end if;
        if jsonb_typeof(p_result) is distinct from 'object' or kind is null
            or kind not in ('played','walkover','withdrawal','retirement') or p_result->>'winner' is null
            or p_result - array['kind','winner','sets','summary','reason'] <> '{}'::jsonb then
            raise exception 'Review the match outcome and winner before saving' using errcode = '22023';
        end if;
    end if;

    perform pg_advisory_xact_lock(hashtextextended('tm:' || p_event, 0));
    perform 1 from public.calendar c where c.id = p_event and c.is_manual is true
        and lower(coalesce(c.event_status, '')) not in ('cancelled','canceled','withdrawn')
        and (not p_live or (
            c.is_visible is true and lower(coalesce(c.event_status, '')) not in ('private','draft')
            and coalesce(c.registration_access, 'public') = 'public'
            and coalesce(c.sanction_status, 'approved') = 'approved'
        )) for share;
    if not found then
        if p_live then
            raise exception 'Choose an active public 4M event before saving a live score' using errcode = '42501';
        end if;
        raise exception 'Choose an active 4M event before saving a result' using errcode = '42501';
    end if;

    select d.* into reviewed_draw from public.draws d
    join public.tournament_divisions v on v.id = d.division_id and v.event_id = d.event_id
    where d.id = p_draw and d.event_id = p_event and d.status in ('published','in_progress')
        and d.format in ('knockout','group_only','group_knockout') and v.is_active is true and v.cancelled_at is null
    for update of d for share of v;
    if not found or p_expected_draw is null or reviewed_draw.updated_at is distinct from p_expected_draw then
        if p_live then
            raise exception 'The live draw changed. Refresh and review the score again' using errcode = '40001';
        end if;
        raise exception 'The reviewed draw changed. Refresh and review the result again' using errcode = '40001';
    end if;

    select m.* into reviewed_match from public.draw_matches m
    join public.draw_entries one on one.id = m.entry_one_id and one.draw_id = m.draw_id
    join public.draw_entries two on two.id = m.entry_two_id and two.draw_id = m.draw_id
    where m.id = p_match and m.draw_id = reviewed_draw.id and one.id <> two.id
        and (
            (p_live and m.status = 'in_progress' and m.result_type is null
                and m.winner_entry_id is null and m.loser_entry_id is null)
            or (not p_live and m.status in ('pending','scheduled','in_progress','completed','walkover','retired'))
        )
        and (
            (reviewed_draw.draw_kind = 'main' and reviewed_draw.format in ('group_only','group_knockout') and m.stage = 'group'
                and one.group_id = m.group_id and two.group_id = m.group_id and exists (
                    select 1 from public.draw_groups g where g.id = m.group_id and g.draw_id = m.draw_id))
            or (reviewed_draw.format in ('knockout','group_knockout') and m.group_id is null
                and ((reviewed_draw.draw_kind = 'main' and m.stage in ('knockout','placement'))
                    or (reviewed_draw.draw_kind in ('silver','bronze') and m.stage = 'knockout'
                        and (p_live or reviewed_draw.format = 'knockout'))))
        )
    for update of m for share of one,two;
    if not found or p_expected_match is null or reviewed_match.updated_at is distinct from p_expected_match then
        if p_live then
            raise exception 'The live match changed. Refresh and review the score again' using errcode = '40001';
        end if;
        raise exception 'The reviewed match changed. Refresh and review the result again' using errcode = '40001';
    end if;

    correction := reviewed_match.status in ('completed','walkover','retired');
    capability := case when correction then 'corrections' else 'results' end;
    perform public.tm_require(p_event, capability);
    if not coalesce(public.is_super_admin(), false) then
        perform 1 from public.tournament_access
        where event_id = p_event and user_id = auth.uid() and capability = any(capabilities) for share;
        if not found then
            raise exception 'You no longer have % access for this tournament', capability using errcode = '42501';
        end if;
    end if;

    perform public.native_record_draw_result(reviewed_match.id, reviewed_match.updated_at, p_result);
    if p_live then
        select * into saved_match from public.draw_matches where id = reviewed_match.id;
        perform public.tm_log(p_event, 'match.live_score', jsonb_build_object('draw_id', reviewed_draw.id, 'match_id', reviewed_match.id));
    else
        update public.draw_matches set actual_finish = coalesce(actual_finish, clock_timestamp())
        where id = reviewed_match.id returning * into saved_match;
        if reviewed_match.stage = 'group' then
            perform public.tm_refresh_standings(reviewed_draw.id);
        end if;
        perform public.tm_log(p_event, case when correction then 'result.corrected' else 'result.recorded' end,
            jsonb_build_object('draw_id', reviewed_draw.id, 'match_id', reviewed_match.id, 'reason', p_result->>'reason'));
    end if;
    return jsonb_build_object('eventId', p_event::text, 'drawId', reviewed_draw.id, 'matchId', saved_match.id,
        'status', saved_match.status, 'updatedAt', saved_match.updated_at)
        || case when p_live then '{}'::jsonb else jsonb_build_object('winnerEntryId', saved_match.winner_entry_id) end;
end;
$$;

revoke all on function private.tm_write_reviewed_fixed_pair_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb,boolean)
    from public,anon,authenticated,service_role;

create or replace function public.tm_record_live_score(
    p_event bigint, p_draw uuid, p_match uuid, p_expected_draw timestamptz, p_expected_match timestamptz, p_result jsonb
) returns jsonb
language sql security definer set search_path = '' as $$
    select private.tm_write_reviewed_fixed_pair_score(p_event,p_draw,p_match,p_expected_draw,p_expected_match,p_result,true);
$$;

create function public.tm_record_reviewed_result(
    p_event bigint, p_draw uuid, p_match uuid, p_expected_draw timestamptz, p_expected_match timestamptz, p_result jsonb
) returns jsonb
language sql security definer set search_path = '' as $$
    select private.tm_write_reviewed_fixed_pair_score(p_event,p_draw,p_match,p_expected_draw,p_expected_match,p_result,false);
$$;

revoke all on function public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb) to authenticated;

create or replace function public.tm_snapshot(p_event bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
    with reviewed as materialized (select private.tm_review_snapshot(p_event,null::uuid) snapshot),
    score_visibility as (
        select case when snapshot->'capabilities' ?| array['results','corrections'] then
            jsonb_set(snapshot, '{event,is_visible}', to_jsonb(coalesce((
                select c.is_visible from public.calendar c where c.id = p_event
            ), false)))
        else snapshot end snapshot from reviewed
    )
    select (case
        when not (snapshot->'capabilities' ? 'schedule') then snapshot
        when snapshot->'capabilities' ? 'draws' then snapshot || jsonb_build_object(
            'automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event),
            'privateSchedulePlanning',true,'privateScheduleBlockers',private.tm_private_schedule_blockers(p_event))
        when private.tm_schedule_has_draft_draws(p_event) then jsonb_set(snapshot,'{schedule}','null'::jsonb)
        else snapshot || jsonb_build_object('automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event))
    end) || case when snapshot->'capabilities' ? 'draws' and coalesce(public.account_is_active(),false) then
        jsonb_build_object('groupPlacementReservations', coalesce((
            select jsonb_object_agg(d.id,private.tm_group_booking_review(p_event,d.id))
            from public.draws d
            join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
            join public.calendar c on c.id=d.event_id
            where d.event_id=p_event and c.is_manual is true and c.event_status is distinct from 'cancelled'
                and v.is_active is distinct from false and d.draw_kind='main'
                and d.status in ('published','in_progress') and d.format='group_knockout'
                and not exists(select 1 from public.draw_matches m where m.draw_id=d.id and m.stage='knockout')
                and (coalesce(d.scoring_rules->'plate_mode','"none"'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
                    or coalesce(d.scoring_rules->>'playoff_mode','none')<>'none')
        ),'{}'::jsonb))
    else '{}'::jsonb end
    from score_visibility;
$$;

notify pgrst, 'reload schema';
