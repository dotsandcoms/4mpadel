-- Give exact-event Tournament Manager scorers the same live score validation
-- and set storage as native draw managers, after a reviewed match has started.
create function public.tm_record_live_score(
    p_event bigint,p_draw uuid,p_match uuid,p_expected_draw timestamptz,p_expected_match timestamptz,p_result jsonb
) returns jsonb language plpgsql security definer set search_path=''
as $$
declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    saved_at timestamptz;
begin
    if auth.uid() is null or not coalesce(public.account_is_active(),false) then
        raise exception 'An active account is required to score a tournament' using errcode='42501';
    end if;
    perform public.tm_require(p_event,'results');
    if not coalesce(public.is_super_admin(),false) then
        perform 1 from public.tournament_access
         where event_id=p_event and user_id=auth.uid() and 'results'=any(capabilities) for share;
        if not found then raise exception 'You no longer have results access for this tournament' using errcode='42501'; end if;
    end if;
    if p_result->>'kind' is distinct from 'live' or p_result->>'winner' is not null
        or p_result-array['kind','winner','sets','summary']<>'{}'::jsonb then
        raise exception 'Review a live score without a final winner' using errcode='22023';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    perform 1 from public.calendar c where c.id=p_event and c.is_manual is true and c.is_visible is true
      and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled','withdrawn','private','draft')
      and coalesce(c.registration_access,'public')='public' and coalesce(c.sanction_status,'approved')='approved' for share;
    if not found then raise exception 'Choose an active public 4M event before saving a live score' using errcode='42501'; end if;

    select d.* into reviewed_draw from public.draws d
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.id=p_draw and d.event_id=p_event and d.status in ('published','in_progress')
      and d.format in ('knockout','group_only','group_knockout') and v.is_active is true and v.cancelled_at is null
    for update of d for share of v;
    if not found or p_expected_draw is null or reviewed_draw.updated_at is distinct from p_expected_draw then
        raise exception 'The live draw changed. Refresh and review the score again' using errcode='40001';
    end if;

    select m.* into reviewed_match from public.draw_matches m
    join public.draw_entries one on one.id=m.entry_one_id and one.draw_id=m.draw_id
    join public.draw_entries two on two.id=m.entry_two_id and two.draw_id=m.draw_id
    where m.id=p_match and m.draw_id=reviewed_draw.id and m.status='in_progress'
      and m.result_type is null and m.winner_entry_id is null and m.loser_entry_id is null and one.id<>two.id
      and (
        (reviewed_draw.draw_kind='main' and reviewed_draw.format in ('group_only','group_knockout') and m.stage='group'
          and one.group_id=m.group_id and two.group_id=m.group_id and exists (
            select 1 from public.draw_groups g where g.id=m.group_id and g.draw_id=m.draw_id))
        or (reviewed_draw.format in ('knockout','group_knockout') and m.group_id is null
          and ((reviewed_draw.draw_kind='main' and m.stage in ('knockout','placement'))
            or (reviewed_draw.draw_kind in ('silver','bronze') and m.stage='knockout')))
      ) for update of m for share of one,two;
    if not found or p_expected_match is null or reviewed_match.updated_at is distinct from p_expected_match then
        raise exception 'The live match changed. Refresh and review the score again' using errcode='40001';
    end if;

    perform public.native_record_draw_result(reviewed_match.id,reviewed_match.updated_at,p_result);
    select updated_at into saved_at from public.draw_matches where id=reviewed_match.id;
    perform public.tm_log(p_event,'match.live_score',jsonb_build_object('draw_id',reviewed_draw.id,'match_id',reviewed_match.id));
    return jsonb_build_object('eventId',p_event::text,'drawId',reviewed_draw.id,'matchId',reviewed_match.id,
        'status','in_progress','updatedAt',saved_at);
end;
$$;

revoke all on function public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb) to authenticated;
notify pgrst,'reload schema';
