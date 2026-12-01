-- Reposition teams in an exact, prepared private main knockout without
-- recreating entries, fixtures, feeders, or reviewed court allocations.
create function public.tm_opening_pairing(
    p_event bigint,p_draw uuid,p_action text,p_payload jsonb default '{}',p_organisation uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    draft public.draws;
    preparation public.tournament_confirmations;
    timetable public.tournament_schedules;
    first_match public.draw_matches;
    second_match public.draw_matches;
    first_slot jsonb := p_payload->'first';
    second_slot jsonb := p_payload->'second';
    first_side integer;
    second_side integer;
    first_entry uuid;
    second_entry uuid;
    draw_token text;
    reviewed_slots jsonb;
    changed_at timestamptz;
begin
    if private.permission_actor_active() is distinct from true then
        raise exception 'Sign in again to review saved opening positions' using errcode='42501';
    end if;
    if p_event is null or p_draw is null or p_action is null or p_action not in ('review','swap') then
        raise exception 'Choose a saved draw and an opening-pairing action';
    end if;

    if p_organisation is null then
        -- Match the explicit Tournament Manager grant without relying on
        -- legacy email-pattern matching or implicit organisation authority.
        if public.is_super_admin(lower(btrim(auth.email()))) is distinct from true then
            perform 1 from public.tournament_access a where a.event_id=p_event and a.user_id=auth.uid()
                and 'draws'=any(a.capabilities) for share nowait;
            if not found then raise exception 'Draw access is required for this tournament' using errcode='42501'; end if;
        end if;
        perform 1 from public.calendar c where c.id=p_event and c.is_manual is true
            and c.event_status is distinct from 'cancelled' for share nowait;
    else
        perform 1 from public.organisation_members m where m.organisation_id=p_organisation
            and lower(btrim(m.user_email))=lower(btrim(auth.email())) and m.role in ('owner','admin') for share nowait;
        if not found then raise exception 'Current owner or admin access to the host organisation is required' using errcode='42501'; end if;
        perform 1 from public.calendar c join public.organisations o on o.id=c.organisation_id
            where c.id=p_event and c.organisation_id=p_organisation and o.status='approved'
                and c.is_manual is true and c.event_status is distinct from 'cancelled' for share of c,o nowait;
    end if;
    if not found then raise exception 'Choose an active 4M tournament in your scope' using errcode='42501'; end if;

    -- Older court writes can hold row locks before the court advisory lock.
    -- Fail cleanly under contention and require a fresh review.
    if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
        or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
        raise lock_not_available;
    end if;
    select * into timetable from public.tournament_schedules where event_id=p_event for update nowait;
    select d.* into draft from public.draws d join public.tournament_divisions v
        on v.id=d.division_id and v.event_id=d.event_id
        where d.id=p_draw and d.event_id=p_event and d.draw_kind='main' and v.is_active is distinct from false
        for update of d,v nowait;
    if draft.id is null or draft.format is distinct from 'knockout' or draft.status is distinct from 'draft'
        or draft.published_at is not null or draft.completed_at is not null then
        raise exception 'Choose a private main knockout draw that has never been published';
    end if;
    perform 1 from public.draw_groups where draw_id=p_draw order by id for share nowait;
    perform 1 from public.draw_entries where draw_id=p_draw order by id for share nowait;
    perform 1 from public.draw_matches where draw_id=p_draw order by id for update nowait;
    perform 1 from public.event_registrations where division_id=draft.division_id order by id for share nowait;
    select * into preparation from public.tournament_confirmations
        where division_id=draft.division_id and event_id=p_event for share nowait;
    if preparation.players_confirmed_at is null or preparation.seeds_confirmed_at is null
        or preparation.format_confirmed_at is null or preparation.configuration->>'format' is distinct from 'knockout'
        or draft.scoring_rules->>'preparation_revision' is distinct from preparation.revision::text
        or preparation.players_fingerprint is distinct from public.tm_player_fingerprint(draft.division_id) then
        raise exception 'Preparation changed. Confirm the players, format and seeds and save a fresh draw';
    end if;
    if timetable.status='published' or exists (
        select 1 from public.draw_matches m where m.draw_id=p_draw and (
            m.scheduled_start is not null or m.scheduled_end is not null
            or coalesce(timetable.published_assignments ? m.id::text,false)
        )
    ) then raise exception 'This draw has published or applied court bookings'; end if;
    if exists (
        select 1 from public.draw_matches m where m.draw_id=p_draw and (
            m.status not in ('pending','walkover') or m.loser_entry_id is not null or m.result_summary is not null
            or m.americano_fixture_key is not null
            or exists (select 1 from public.draw_match_sets s where s.match_id=m.id)
        )
    ) or exists (select 1 from public.tournament_finalisations f where f.division_id=draft.division_id)
    then raise exception 'Match results already exist for this draw'; end if;
    if exists (
        select 1 from public.draw_matches m where m.draw_id<>p_draw and (
            m.winner_to_match_id in (select id from public.draw_matches where draw_id=p_draw)
            or m.loser_to_match_id in (select id from public.draw_matches where draw_id=p_draw)
        )
    ) or exists (select 1 from public.draw_entries e where e.draw_id=p_draw and e.status<>'active')
    or exists (
        select 1 from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout' and m.round_number=1
        group by m.bracket_position
        having count(*)<>1 or m.bracket_position is null or m.bracket_position<1
           or bool_or(num_nonnulls(m.entry_one_id,m.entry_two_id) <> case when m.status='walkover' then 1 else 2 end)
    ) then raise exception 'The saved bracket contains unsafe opening positions or linked fixtures'; end if;
    perform private.tm_validate_host_fixed_draw(p_draw,'knockout',draft.group_count);

    draw_token:=private.tm_host_draw_token(p_draw);
    if p_action='swap' then
        if p_payload->>'p_draw_token' is distinct from draw_token then
            raise exception 'The saved draw changed. Reload and review the opening positions again';
        end if;
        if jsonb_typeof(first_slot) is distinct from 'object' or jsonb_typeof(second_slot) is distinct from 'object'
            or jsonb_typeof(first_slot->'side') is distinct from 'number' or jsonb_typeof(second_slot->'side') is distinct from 'number'
            or coalesce(first_slot->>'side','') not in ('1','2') or coalesce(second_slot->>'side','') not in ('1','2')
            or not first_slot ? 'entryId' or not second_slot ? 'entryId' then
            raise exception 'Choose two reviewed opening positions';
        end if;

        first_side:=(first_slot->>'side')::integer;
        second_side:=(second_slot->>'side')::integer;
        select * into first_match from public.draw_matches where draw_id=p_draw and id::text=first_slot->>'matchId'
            and stage='knockout' and round_number=1;
        select * into second_match from public.draw_matches where draw_id=p_draw and id::text=second_slot->>'matchId'
            and stage='knockout' and round_number=1;
        if first_match.id is null or second_match.id is null or (first_match.id,first_side)=(second_match.id,second_side) then
            raise exception 'Choose two different reviewed opening positions';
        end if;
        first_entry:=case first_side when 1 then first_match.entry_one_id else first_match.entry_two_id end;
        second_entry:=case second_side when 1 then second_match.entry_one_id else second_match.entry_two_id end;
        if first_slot->'entryId' is distinct from coalesce(to_jsonb(first_entry),'null'::jsonb)
            or second_slot->'entryId' is distinct from coalesce(to_jsonb(second_entry),'null'::jsonb) then
            raise exception 'The reviewed team positions changed. Reload and review the opening positions again';
        end if;
        if first_entry is null and second_entry is null then raise exception 'Choose at least one team to swap'; end if;
        if first_match.id<>second_match.id and (
            (second_entry is null and first_match.status='walkover')
            or (first_entry is null and second_match.status='walkover')
        ) then raise exception 'Each opening match needs at least one team'; end if;

        changed_at:=clock_timestamp();
        with exchanged as (
            select m.id,
                case when m.id=first_match.id and first_side=1 then second_entry
                    when m.id=second_match.id and second_side=1 then first_entry else m.entry_one_id end as entry_one,
                case when m.id=first_match.id and first_side=2 then second_entry
                    when m.id=second_match.id and second_side=2 then first_entry else m.entry_two_id end as entry_two
            from public.draw_matches m where m.id in (first_match.id,second_match.id)
        ), updated as (
            update public.draw_matches m set entry_one_id=e.entry_one,entry_two_id=e.entry_two,
                status=case when e.entry_one is null or e.entry_two is null then 'walkover' else 'pending' end,
                result_type=case when e.entry_one is null or e.entry_two is null then 'walkover' end,
                winner_entry_id=case when e.entry_one is null or e.entry_two is null then coalesce(e.entry_one,e.entry_two) end,
                updated_at=changed_at
            from exchanged e where m.id=e.id
            returning m.winner_to_match_id,m.winner_to_slot,m.winner_entry_id
        ), feeds as (
            select winner_to_match_id,
                bool_or(winner_to_slot=1) as first_affected,bool_or(winner_to_slot=2) as second_affected,
                (array_agg(winner_entry_id) filter(where winner_to_slot=1))[1] as first_winner,
                (array_agg(winner_entry_id) filter(where winner_to_slot=2))[1] as second_winner
            from updated where winner_to_match_id is not null group by winner_to_match_id
        ), projected as (
            select m.id,
                case when f.first_affected then f.first_winner else m.entry_one_id end as entry_one,
                case when f.second_affected then f.second_winner else m.entry_two_id end as entry_two
            from public.draw_matches m join feeds f on f.winner_to_match_id=m.id
        )
        update public.draw_matches m set entry_one_id=p.entry_one,entry_two_id=p.entry_two,updated_at=changed_at
        from projected p where m.id=p.id and (m.entry_one_id,m.entry_two_id) is distinct from (p.entry_one,p.entry_two);

        perform private.tm_validate_host_fixed_draw(p_draw,'knockout',draft.group_count);
        update public.draws set updated_at=changed_at where id=p_draw returning * into draft;
        draw_token:=private.tm_host_draw_token(p_draw);
        perform public.tm_log(p_event,'draw.opening_pair_swapped',jsonb_build_object(
            'division_id',draft.division_id,'draw_id',p_draw,
            'first_match_id',first_match.id,'first_side',first_side,
            'second_match_id',second_match.id,'second_side',second_side));
    end if;

    select jsonb_agg(jsonb_build_object('matchId',m.id,'side',s.side,'entryId',s.entry_id)
        order by m.bracket_position,m.id,s.side) into reviewed_slots
    from public.draw_matches m
    cross join lateral (values (1,m.entry_one_id),(2,m.entry_two_id)) s(side,entry_id)
    where m.draw_id=p_draw and m.stage='knockout' and m.round_number=1;

    -- Retain the existing draft allocations and pins. The normal save path
    -- must validate them against the changed source before they can publish.
    return jsonb_build_object('action',p_action,'organisationId',p_organisation,'eventId',p_event,
        'divisionId',draft.division_id,'drawId',p_draw,'drawToken',draw_token,'updatedAt',draft.updated_at,
        'slots',reviewed_slots,'scheduleNeedsReview',coalesce(timetable.status='draft'
            and timetable.source_fingerprint is distinct from public.tm_source_fingerprint(p_event),false));
exception when lock_not_available then
    raise exception 'The draw or court plan is being edited. Reload and try again' using errcode='55P03';
end;
$$;

revoke all on function public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid) to authenticated;
