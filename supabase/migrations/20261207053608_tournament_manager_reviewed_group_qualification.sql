-- Recheck occupied courts and current play days before virtual bookings become matches.
create function private.tm_validate_materialising_group_bookings(
    p_event bigint,p_draw uuid,p_division uuid,p_qualifiers uuid[],p_matches jsonb
)
returns void language plpgsql set search_path='' as $$
declare
    plan public.tournament_schedules;
    booking record;
    day public.event_play_days;
    rest interval;
    court_number integer;
    player_keys text[];
begin
    perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    select s.* into plan from public.tournament_schedules s where s.event_id=p_event for update;
    if plan.event_id is null or plan.published_assignments='{}'::jsonb then return; end if;
    perform 1 from public.event_play_days p where p.event_id=p_event order by p.play_date for share;
    rest:=make_interval(mins=>greatest(coalesce((plan.settings->>'rest')::integer,10),coalesce((
        select max(p.minimum_break_minutes) from public.event_play_days p
        where p.event_id=p_event and p.is_active and not coalesce(p.is_removed,false)
    ),0)));

    select coalesce(array_agg(distinct key) filter(where key is not null),'{}') into player_keys
    from public.draw_entries e
    cross join lateral unnest(array[
        'player:'||e.player_one_id, 'player:'||e.player_two_id,
        'email:'||lower(nullif(e.snapshot->>'registration_email','')), 'email:'||lower(nullif(e.snapshot->>'partner_email','')),
        case when e.player_one_id is null and nullif(e.snapshot->>'registration_email','') is null
            then 'name:'||lower(btrim(e.player_one_name)) end,
        case when e.player_two_id is null and nullif(e.snapshot->>'partner_email','') is null
            then 'name:'||lower(btrim(e.player_two_name)) end
    ]) player(key)
    where e.draw_id=p_draw and e.id=any(p_qualifiers);

    for booking in select a.value->>'court_name' court_name,
        (a.value->>'scheduled_start')::timestamptz starts_at,(a.value->>'scheduled_end')::timestamptz ends_at
        from jsonb_each(plan.published_assignments) a
        join jsonb_array_elements(p_matches) f on a.key=p_draw::text||':future:'||(f->>'key')
        where f->>'result_type' is distinct from 'walkover'
    loop
        select p.* into day from public.event_play_days p where p.event_id=p_event and p.is_active
            and not coalesce(p.is_removed,false) and p.play_date=(booking.starts_at at time zone 'Africa/Johannesburg')::date;
        court_number:=substring(booking.court_name from '^Court ([1-9][0-9]{0,3})$')::integer;
        if day.id is null or court_number is null or court_number>day.courts_count
            or booking.starts_at is null or booking.ends_at is null or booking.ends_at<=booking.starts_at
            or booking.starts_at < ((day.play_date+day.start_time) at time zone 'Africa/Johannesburg')
            or booking.ends_at > ((day.play_date+day.end_time) at time zone 'Africa/Johannesburg')
            or (jsonb_array_length(coalesce(plan.settings->'divisionDays'->p_division::text,'[]'::jsonb))>0
                and not ((plan.settings->'divisionDays'->p_division::text) ? day.play_date::text)) then
            raise exception 'A reserved knockout or placement booking is outside current court availability';
        end if;
        if exists(
            select 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
            where d.event_id=p_event and d.status<>'archived' and m.status not in ('cancelled','walkover','bye')
                and lower(btrim(m.court_name))=lower(btrim(booking.court_name))
                and m.scheduled_start<booking.ends_at
                and coalesce(m.scheduled_end,m.scheduled_start+interval '30 minutes')>booking.starts_at
        ) then
            raise exception 'A reserved knockout or placement court overlaps an existing match';
        end if;
        if exists(
            select 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
            where d.event_id=p_event and d.status<>'archived' and m.status not in ('cancelled','walkover','bye')
                and m.scheduled_start<booking.ends_at+rest
                and coalesce(m.scheduled_end,m.scheduled_start+interval '30 minutes')+rest>booking.starts_at
                and player_keys && public.tm_match_players(m.id)
        ) then
            raise exception 'A reserved knockout or placement booking causes a player clash or insufficient rest';
        end if;
    end loop;
end $$;
revoke all on function private.tm_validate_materialising_group_bookings(bigint,uuid,uuid,uuid[],jsonb)
    from public,anon,authenticated,service_role;

-- Use the same reviewed standings, bracket validation and reservation updates for both organiser routes.
create function private.tm_reviewed_group_qualification(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    d public.draws;
    reviewed_versions jsonb:=p_payload->'p_group_versions';
    reviewed_matches jsonb:=p_payload->'p_matches';
    qualifiers uuid[];
    reviewed_override jsonb:=p_payload->'p_ranked_override';
    override_reason text;
    override_candidates uuid[];
    override_selection uuid[];
    default_selection uuid[];
    ranked_candidates uuid[];
    automatic_count integer;
    mode text;
    places integer;
    extras integer;
    expected_count integer;
    eligible_groups integer;
    expected timestamptz;
    has_placement boolean;
    bracket_plan jsonb;
begin
    if auth.uid() is null or not coalesce(public.account_is_active(),false) or p_action is distinct from 'qualify' then
        raise exception 'An active account and a reviewed group qualification are required' using errcode='42501';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    if p_organisation is null then
        if not coalesce(public.is_super_admin(),false) then
            perform 1 from public.tournament_access a
                where a.event_id=p_event and a.user_id=auth.uid() and 'draws'=any(a.capabilities) for share;
            if not found then raise exception 'Draws access is required for this tournament' using errcode='42501'; end if;
        end if;
        perform 1 from public.calendar c where c.id=p_event and c.is_manual is true
            and c.event_status is distinct from 'cancelled' for share;
        if not found then raise exception 'Choose an active 4M tournament' using errcode='42501'; end if;
    else
        perform 1 from public.organisation_members m
            where m.organisation_id=p_organisation and lower(btrim(m.user_email))=lower(btrim(auth.email()))
            and m.role in ('owner','admin') for share;
        if not found then raise exception 'Current owner or admin access to the host organisation is required' using errcode='42501'; end if;
        perform 1 from public.calendar c join public.organisations o on o.id=c.organisation_id
            where c.id=p_event and c.organisation_id=p_organisation and o.status='approved'
            and c.is_manual is true and c.is_visible is true and c.event_status is distinct from 'cancelled' for share of c,o;
        if not found then raise exception 'Choose a public 4M event in the selected approved organisation' using errcode='42501'; end if;
    end if;

    expected:=(p_payload->>'p_expected')::timestamptz;
    select x.* into d from public.draws x join public.tournament_divisions v on v.id=x.division_id and v.event_id=x.event_id
        where x.id=(p_payload->>'p_draw')::uuid and x.event_id=p_event and x.draw_kind='main'
        and v.is_active is distinct from false for update of x for share of v;
    if d.id is null or expected is null or d.updated_at is distinct from expected
        or d.format is distinct from 'group_knockout' or d.status not in ('published','in_progress') then
        raise exception 'The draw changed. Reload and review the exact published groups';
    end if;
    mode:=coalesce(d.scoring_rules->'qualification'->>'mode','fixed');
    has_placement:=coalesce(d.scoring_rules->'plate_mode','"none"'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
        or coalesce(d.scoring_rules->>'playoff_mode','none') <> 'none';
    if mode not in ('fixed','all','best_placed') then
        raise exception 'This draw has unsupported qualification settings';
    end if;

    if reviewed_override is not null and mode<>'best_placed' then
        raise exception 'Only best-placed teams can be overridden';
    end if;

    perform 1 from public.draw_groups where draw_id=d.id order by id for share;
    perform 1 from public.draw_entries where draw_id=d.id order by id for share;
    perform 1 from public.draw_matches where draw_id=d.id order by id for update;
    perform 1 from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=d.id order by s.id for share of s;
    if p_payload->'p_group_sets' is distinct from (
        select coalesce(jsonb_object_agg(m.id::text||':'||s.set_number,
            jsonb_build_array(s.entry_one_games,s.entry_two_games,s.is_match_tiebreak)),'{}'::jsonb)
        from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=d.id and m.stage='group'
    ) then
        raise exception 'The reviewed group scores changed. Refresh the standings';
    end if;
    if jsonb_typeof(reviewed_versions) is distinct from 'object'
        or (select count(*) from jsonb_object_keys(reviewed_versions)) <>
            (select count(*) from public.draw_matches where draw_id=d.id and stage='group')
        or (mode<>'all' and not exists(select 1 from public.draw_matches where draw_id=d.id and stage='group'))
        or exists (
            select 1 from public.draw_matches m
            left join public.draw_groups g on g.id=m.group_id and g.draw_id=d.id
            left join public.draw_entries one on one.id=m.entry_one_id and one.draw_id=d.id and one.group_id=m.group_id
            left join public.draw_entries two on two.id=m.entry_two_id and two.draw_id=d.id and two.group_id=m.group_id
            where m.draw_id=d.id and (m.stage<>'group' or m.status not in ('completed','walkover','retired')
                or g.id is null or one.id is null or two.id is null or one.id=two.id or m.winner_entry_id is null
                or m.winner_entry_id not in (one.id,two.id)
                or m.updated_at is distinct from (reviewed_versions->>m.id::text)::timestamptz)
        ) then
        raise exception 'Finish and review every group result before creating elimination';
    end if;
    if (select count(*) from public.draw_groups where draw_id=d.id) is distinct from d.group_count::bigint
    or exists (
        select 1 from public.draw_entries e left join public.draw_groups g on g.id=e.group_id and g.draw_id=d.id
        where e.draw_id=d.id and g.id is null
    ) or exists (
        select 1 from public.draw_groups g
        cross join lateral (select count(*) n from public.draw_entries e where e.draw_id=d.id and e.group_id=g.id) teams
        cross join lateral (select count(*) n from public.draw_matches m where m.draw_id=d.id and m.group_id=g.id) fixtures
        where g.draw_id=d.id and (teams.n<(case when mode='all' then 1 else 2 end) or fixtures.n<>teams.n*(teams.n-1)/2)
    ) or exists (
        select 1 from public.draw_matches where draw_id=d.id
        group by group_id,least(entry_one_id,entry_two_id),greatest(entry_one_id,entry_two_id) having count(*)>1
    ) then
        raise exception 'Each group must have every scheduled pairing before qualifying';
    end if;
    if mode='fixed' then
        perform public.tm_refresh_standings(d.id);
        select array_agg(s.entry_id order by s.group_id,s.position) into qualifiers from public.draw_standings s
            join public.draw_groups g on g.id=s.group_id and g.draw_id=d.id
            where s.draw_id=d.id and s.position<=d.advancers_per_group;
        if d.group_count is null or d.advancers_per_group is null or d.group_count*d.advancers_per_group<2
            or cardinality(qualifiers) is distinct from d.group_count*d.advancers_per_group
            or exists(select 1 from public.draw_standings where draw_id=d.id and requires_manual_resolution) then
            raise exception 'Resolve the group standings and any ties before reviewing qualifiers';
        end if;
        if not has_placement then
            perform private.tm_validate_host_elimination(reviewed_matches,qualifiers);
            perform private.tm_apply_group_qualification(p_event,d.id,expected,reviewed_matches,p_organisation);
        end if;
    else
        if p_payload->'p_group_results' is distinct from (
            select coalesce(jsonb_object_agg(m.id::text,jsonb_build_array(m.group_id,m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.status,m.result_summary)),'{}'::jsonb)
            from public.draw_matches m where m.draw_id=d.id and m.stage='group'
        ) then
            raise exception 'The reviewed group results changed. Refresh the qualifiers';
        end if;
        places:=d.advancers_per_group;
        extras:=coalesce((d.scoring_rules->'qualification'->>'extras')::integer,0);
        if mode='all' then
            select count(*) into expected_count from public.draw_entries where draw_id=d.id;
        else
            select sum(least(group_size,places))+extras,count(*) filter(where group_size>places)
                into expected_count,eligible_groups
            from (select count(*) group_size from public.draw_entries where draw_id=d.id group by group_id) groups;
            if places is null or places<1 or extras<1 or extras>eligible_groups then
                raise exception 'The saved best-placed qualification settings have no valid extra places';
            end if;
        end if;
        qualifiers:=private.tm_rank_group_qualifiers(d.id,mode,places,extras,d.scoring_rules->'qualification'->'rules');
        if cardinality(qualifiers) is distinct from expected_count or expected_count not between 2 and 512 then
            raise exception 'The ranked qualifiers changed. Refresh and review the group comparisons';
        end if;
        if reviewed_override is not null then
            if jsonb_typeof(reviewed_override) is distinct from 'object'
                or jsonb_typeof(reviewed_override->'entry_ids') is distinct from 'array'
                or jsonb_typeof(reviewed_override->'reason') is distinct from 'string' then
                raise exception 'Review the eligible next-place teams and enter an override reason';
            end if;
            override_reason:=regexp_replace(reviewed_override->>'reason','^[[:space:]]+|[[:space:]]+$','','g');
            if char_length(override_reason) not between 1 and 500 then
                raise exception 'Enter an override reason of 1 to 500 characters';
            end if;
            automatic_count:=expected_count-extras;
            default_selection:=qualifiers[automatic_count+1:expected_count];
            -- Rank all eligible next-place teams by asking the same calculator
            -- for one extra per eligible group. Keep automatic places intact.
            ranked_candidates:=private.tm_rank_group_qualifiers(d.id,mode,places,eligible_groups,d.scoring_rules->'qualification'->'rules');
            override_candidates:=ranked_candidates[automatic_count+1:cardinality(ranked_candidates)];
            if cardinality(override_candidates) is distinct from eligible_groups
                or reviewed_override->'candidate_ids' is distinct from to_jsonb(override_candidates) then
                raise exception 'The eligible next-place teams changed. Refresh and review the candidates';
            end if;
            if jsonb_array_length(reviewed_override->'entry_ids')<>extras then
                raise exception 'Choose exactly the saved number of eligible next-place teams';
            end if;
            select array_agg(entry_id order by rank) into override_selection
            from unnest(override_candidates) with ordinality candidate(entry_id,rank)
            where (reviewed_override->'entry_ids') ? entry_id::text;
            if cardinality(override_selection) is distinct from extras then
                raise exception 'Choose exactly the saved number of eligible next-place teams';
            end if;
            if override_selection=default_selection then
                raise exception 'Use the automatic selection when the advancing teams have not changed';
            end if;
            qualifiers:=qualifiers[1:automatic_count]||override_selection;
        end if;
        if p_payload->'p_ranked_qualifiers' is distinct from to_jsonb(qualifiers) then
            raise exception 'The ranked qualifiers changed. Refresh and review the group comparisons';
        end if;
    end if;
    if has_placement then
        perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
        perform 1 from public.tournament_schedules where event_id=p_event for update;
        if p_payload->'p_group_booking_token' is distinct from private.tm_group_booking_review(p_event,d.id)->'token' then
            raise exception 'The reserved court times changed. Reload and review the placement bracket';
        end if;
        bracket_plan:=private.tm_group_elimination_plan(cardinality(qualifiers),d.scoring_rules->'plate_mode',d.scoring_rules->>'playoff_mode');
        perform private.tm_validate_group_placement(reviewed_matches,qualifiers,bracket_plan);
    elsif mode<>'fixed' then
        perform private.tm_validate_host_elimination(reviewed_matches,qualifiers);
    end if;
    if has_placement or mode<>'fixed' then
        perform private.tm_validate_materialising_group_bookings(p_event,d.id,d.division_id,qualifiers,reviewed_matches);
        perform private.tm_write_ranked_elimination(p_event,d.id,reviewed_matches);
        perform public.tm_log(p_event,'groups.qualified',
            jsonb_build_object('draw_id',d.id,'mode',mode,'ranked_qualifiers',qualifiers)
            || case when not has_placement then '{}'::jsonb else jsonb_build_object(
                'plate_mode',d.scoring_rules->'plate_mode','playoff_mode',d.scoring_rules->'playoff_mode') end
            || case when override_reason is null then '{}'::jsonb else jsonb_build_object(
                'override_reason',override_reason,'override_entry_ids',override_selection,'automatic_entry_ids',default_selection,
                'eligible_entry_ids',override_candidates,'organisation_id',p_organisation) end);
    end if;

    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
        'divisionId',d.division_id,'drawId',d.id);
end;
$$;

revoke all on function private.tm_reviewed_group_qualification(uuid,bigint,text,jsonb)
    from public,anon,authenticated,service_role;

-- Preserve the existing organisation contract, including its exact organisation requirement.
create or replace function public.tm_host_group_qualification(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
    if p_organisation is null then
        raise exception 'Choose the exact host organisation' using errcode='42501';
    end if;
    return private.tm_reviewed_group_qualification(p_organisation,p_event,p_action,p_payload);
end $$;

create function public.tm_qualify_reviewed(p_event bigint,p_payload jsonb)
returns jsonb language sql security definer set search_path='' as $$
    select private.tm_reviewed_group_qualification(null::uuid,p_event,'qualify',p_payload);
$$;
revoke all on function public.tm_qualify_reviewed(bigint,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tm_qualify_reviewed(bigint,jsonb) to authenticated;

-- Keep the original simple fixed-mode signature for existing clients. Ranked
-- draws and placement routes require complete group and court evidence.
create or replace function public.tm_qualify(p_event bigint,p_draw uuid,p_expected timestamptz,p_matches jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
    perform public.tm_require(p_event,'draws');
    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    if exists(select 1 from public.draws where id=p_draw and event_id=p_event and (
        coalesce(scoring_rules->'qualification'->>'mode','fixed')<>'fixed'
        or coalesce(scoring_rules->'plate_mode','"none"'::jsonb) not in ('null'::jsonb,'"none"'::jsonb,'[]'::jsonb)
        or coalesce(scoring_rules->>'playoff_mode','none')<>'none')) then
        raise exception 'Review the group qualifiers and placement routes before creating elimination';
    end if;
    perform private.tm_apply_group_qualification(p_event,p_draw,p_expected,p_matches,null::uuid);
end $$;

create or replace function public.tm_snapshot(p_event bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
    with reviewed as materialized (select private.tm_review_snapshot(p_event,null::uuid) snapshot)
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
    from reviewed;
$$;

notify pgrst,'reload schema';
