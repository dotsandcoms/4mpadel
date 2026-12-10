-- Review individual court moves with the same event locks and timetable inputs
-- used by Tournament Manager. Assigned event staff receive a separate endpoint
-- with checked session and exact-event authority.
create function private.tm_save_reviewed_native_match_schedule(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
    p_match_id uuid,p_expected_match timestamptz,p_changes jsonb,p_assigned boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare
    event_record public.calendar;
    draw_record public.draws;
    match_record public.draw_matches;
    reviewed_booking public.draw_matches;
    candidate public.draw_matches;
    timetable public.tournament_schedules;
    day public.event_play_days;
    saved_at timestamptz;
    local_day date;
    court_number integer;
    booking_changed boolean;
    published_slot jsonb;
    released_bookings jsonb;
    draft_bookings jsonb;
    next_slot jsonb;
    current_source text;
    settings jsonb;
    schedule_settings jsonb;
    restricted boolean := p_assigned or p_organisation_id is not null;
    private_pin boolean;
    rest_minutes integer;
    player_keys text[];
    conflict text;
begin
    if p_assigned is null or p_event_id is null or p_event_id<=0 or auth.uid() is null
        or auth.jwt()->>'role' is distinct from 'authenticated'
        or private.permission_actor_active() is distinct from true then
        raise exception 'An active event operator is required' using errcode='42501';
    end if;
    if p_assigned and (p_organisation_id is not null or private.tm_assigned_draw_score_allowed(p_event_id) is distinct from true) then
        raise exception 'A current assignment to this tournament is required' using errcode='42501';
    elsif not restricted and (public.is_super_admin() is distinct from true
            or public.can_manage_native_draw(p_event_id) is distinct from true) then
        raise exception 'An active platform administrator is required' using errcode='42501';
    end if;

    if p_organisation_id is not null then
        perform private.tm_fixed_draw_scope(p_event_id,p_organisation_id,false);
    end if;
    perform private.tm_fixed_schedule_lock_event(p_event_id);
    if p_assigned then
        perform private.tm_lock_assigned_draw_score_event(p_event_id);
        select c.* into event_record from public.calendar c where c.id=p_event_id;
    elsif p_organisation_id is not null then
        event_record:=private.tm_fixed_draw_scope(p_event_id,p_organisation_id,true);
    else
        perform from auth.users u join auth.sessions s on s.user_id=u.id
        where u.id=auth.uid() and s.id::text=auth.jwt()->>'session_id'
            and (s.not_after is null or s.not_after>clock_timestamp())
        for share of u,s nowait;
        if not found then raise exception 'An active event operator is required' using errcode='42501'; end if;
        perform from public.admin_sidebar_permissions p
        where lower(p.email)=lower(auth.email()) and p.role='super_admin' for share nowait;
        if not found or private.permission_actor_active() is distinct from true then
            raise exception 'An active platform administrator is required' using errcode='42501';
        end if;
        select c.* into event_record from public.calendar c where c.id=p_event_id for share nowait;
    end if;
    if event_record.id is null or event_record.is_manual is distinct from true or event_record.cancelled_at is not null
        or lower(coalesce(event_record.event_status,'')) in ('cancelled','canceled','withdrawn','archived') then
        raise exception 'Choose an active 4M event in the reviewed workspace' using errcode='42501';
    end if;
    if private.tm_tournament_finished_at(p_event_id) is not null then
        raise exception 'This tournament has already finished' using errcode='40001';
    end if;

    if jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}'::jsonb
        or (p_changes-array['court_name','scheduled_start','scheduled_end','match_duration_minutes','not_before'])<>'{}'::jsonb then
        raise exception 'Review only the court and timing fields before saving' using errcode='22023';
    end if;
    if exists (
        select from jsonb_each(p_changes) i(key,value)
        where case when i.key='match_duration_minutes'
            then jsonb_typeof(i.value)<>'null' and (jsonb_typeof(i.value)<>'number'
                or i.value#>>'{}' !~ '^[1-9][0-9]{0,3}$'
                or (case when pg_input_is_valid(i.value#>>'{}','integer')
                    then (i.value#>>'{}')::integer>1440 else true end))
            when i.key='court_name' then jsonb_typeof(i.value) not in ('null','string')
            else jsonb_typeof(i.value)<>'null' and (jsonb_typeof(i.value)<>'string'
                or i.value#>>'{}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
                or not pg_input_is_valid(i.value#>>'{}','timestamptz')) end
    ) then
        raise exception 'Enter a whole duration of 1 to 1440 minutes and explicit match times' using errcode='22023';
    end if;

    select d.* into draw_record from public.draws d
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.id=p_draw_id and d.event_id=p_event_id and v.is_active is true and v.cancelled_at is null
        and ((d.draw_kind='main' and d.format in ('knockout','group_only','group_knockout'))
            or (d.draw_kind in ('silver','bronze') and d.format='knockout'))
        and (d.status in ('published','in_progress') or (not restricted and d.status='draft'))
    for share of d,v nowait;
    if not found then raise exception 'Choose a scheduleable draw in this tournament' using errcode='42501'; end if;
    if p_expected_draw is distinct from draw_record.updated_at then
        raise exception 'The draw changed. Review the match again' using errcode='40001';
    end if;
    if p_assigned and draw_record.draw_kind in ('silver','bronze') then
        perform from public.draws parent where parent.event_id=p_event_id and parent.division_id=draw_record.division_id
            and parent.draw_kind=case when draw_record.draw_kind='silver' then 'main' else 'silver' end
            and (parent.format='knockout' or (parent.draw_kind='main' and parent.format='group_knockout'))
            and parent.status in ('published','in_progress','completed') for share nowait;
        if not found then raise exception 'Choose a plate with a published parent in this division' using errcode='42501'; end if;
    end if;
    select m.* into match_record from public.draw_matches m
      join public.draw_entries a on a.id=m.entry_one_id and a.draw_id=m.draw_id
      join public.draw_entries b on b.id=m.entry_two_id and b.draw_id=m.draw_id and a.id<>b.id
    where m.id=p_match_id and m.draw_id=p_draw_id and m.americano_fixture_key is null
      and ((m.stage='group' and draw_record.draw_kind='main' and draw_record.format in ('group_only','group_knockout')
          and m.group_id is not null and a.group_id=m.group_id and b.group_id=m.group_id)
        or (m.group_id is null and draw_record.format in ('knockout','group_knockout')
          and (m.stage='knockout' or (m.stage='placement' and draw_record.draw_kind='main'))))
    for update of m for share of a,b nowait;
    if not found then raise exception 'Choose an individual playable match in this draw' using errcode='42501'; end if;
    if p_expected_match is distinct from match_record.updated_at or match_record.status not in ('pending','scheduled')
        or match_record.winner_entry_id is not null or match_record.loser_entry_id is not null
        or match_record.result_type is not null or match_record.result_summary is not null
        or match_record.actual_start is not null or match_record.actual_finish is not null
        or exists(select from public.draw_match_sets s where s.match_id=match_record.id) then
        raise exception 'Match timing changed or play has started. Review the match again' using errcode='40001';
    end if;

    -- Older native writers may update rows before requesting the shared event
    -- lock. Never wait on them while holding that lock or reuse their stale view.
    perform from public.draw_matches m join public.draws d on d.id=m.draw_id
        where d.event_id=p_event_id and d.status<>'archived' and m.id<>p_match_id order by m.id for share of m nowait;
    perform from public.draw_entries e join public.draws d on d.id=e.draw_id
        where d.event_id=p_event_id and d.status<>'archived' order by e.id for share of e nowait;
    perform from public.event_play_days play where play.event_id=p_event_id order by play.play_date for share nowait;
    perform from public.tournament_workspace w where w.event_id=p_event_id for share nowait;
    select * into timetable from public.tournament_schedules s where s.event_id=p_event_id for update nowait;
    published_slot:=case when timetable.published_revision is not null then timetable.published_assignments->p_match_id::text end;
    private_pin:=timetable.event_id is not null and published_slot is null;
    released_bookings:=case when timetable.published_revision is not null
        then private.tm_fixed_schedule_assignments(p_event_id,timetable.published_assignments) else '{}'::jsonb end;
    draft_bookings:=case when timetable.status='draft'
        then private.tm_fixed_schedule_assignments(p_event_id,timetable.assignments) else '{}'::jsonb end;
    reviewed_booking:=jsonb_populate_record(match_record,case when private_pin
        and (not p_assigned or timetable.assignments->p_match_id::text @> '{"assigned_manual":true,"pinned":true}'::jsonb)
        then coalesce(draft_bookings->p_match_id::text,'{}'::jsonb)-'pinned' else '{}'::jsonb end);
    candidate:=jsonb_populate_record(reviewed_booking,p_changes);
    if (candidate.court_name,candidate.scheduled_start,candidate.scheduled_end,
        candidate.match_duration_minutes,candidate.not_before) is not distinct from
       (reviewed_booking.court_name,reviewed_booking.scheduled_start,reviewed_booking.scheduled_end,
        reviewed_booking.match_duration_minutes,reviewed_booking.not_before) then
        raise exception 'The reviewed match timing is already current' using errcode='40001';
    end if;
    if candidate.match_duration_minutes<=0 or candidate.not_before is not null and not isfinite(candidate.not_before)
       or candidate.scheduled_start is not null and not isfinite(candidate.scheduled_start)
       or candidate.scheduled_end is not null and not isfinite(candidate.scheduled_end) then
        raise exception 'Enter a positive duration and valid match times';
    end if;
    if candidate.scheduled_start<candidate.not_before then raise exception 'A match cannot start before its earliest start'; end if;

    booking_changed:=(candidate.court_name,candidate.scheduled_start,candidate.scheduled_end)
        is distinct from (reviewed_booking.court_name,reviewed_booking.scheduled_start,reviewed_booking.scheduled_end);
    if booking_changed and (published_slot is not null or (
        restricted and timetable.event_id is null
        and match_record.court_name is not null and match_record.scheduled_start is not null))
        and (candidate.court_name is null or candidate.scheduled_start is null or candidate.scheduled_end is null) then
        raise exception 'Keep a court and time for this published match';
    end if;

    if booking_changed and candidate.scheduled_start is not null then
        local_day:=(candidate.scheduled_start at time zone 'Africa/Johannesburg')::date;
        select * into day from public.event_play_days p where p.event_id=p_event_id and p.play_date=local_day;
        if not found and not p_assigned and local_day between event_record.start_date::date
            and greatest(event_record.start_date::date,coalesce(event_record.end_date::date,event_record.start_date::date)) then
            day.play_date:=local_day;
            day.is_active:=true;
            day.start_time:=coalesce((to_jsonb(event_record)->>'start_time')::time,time '08:00');
            day.end_time:=coalesce((to_jsonb(event_record)->>'end_time')::time,time '18:00');
            day.courts_count:=greatest((to_jsonb(event_record)->>'courts_count')::integer,1);
            day.minimum_break_minutes:=10;
            day.match_duration_minutes:=60;
        end if;
        court_number:=substring(candidate.court_name from '^Court ([1-9][0-9]{0,3})$')::integer;
        if day.is_active is distinct from true or coalesce(day.is_removed,false) or court_number is null or court_number>day.courts_count
            or candidate.scheduled_end is null or candidate.scheduled_end<=candidate.scheduled_start
            or candidate.scheduled_start<((day.play_date+day.start_time) at time zone 'Africa/Johannesburg')
            or candidate.scheduled_end>((day.play_date+day.end_time) at time zone 'Africa/Johannesburg') then
            raise exception 'Choose a court and time within the active playing hours';
        end if;
        if (candidate.scheduled_start,candidate.scheduled_end,candidate.match_duration_minutes) is distinct from
            (reviewed_booking.scheduled_start,reviewed_booking.scheduled_end,reviewed_booking.match_duration_minutes)
            and candidate.scheduled_end-candidate.scheduled_start is distinct from make_interval(mins=>
                coalesce(candidate.match_duration_minutes,day.match_duration_minutes)) then
            raise exception 'The reviewed end no longer matches the play-day duration';
        end if;
        select private.tm_fixed_schedule_settings(p_event_id,w.settings)
          into settings from public.tournament_workspace w where w.event_id=p_event_id;
        schedule_settings:=private.tm_fixed_schedule_settings(p_event_id,timetable.settings);
        if exists (select from (values (settings->'divisionDays'->draw_record.division_id::text),
                                      (schedule_settings->'divisionDays'->draw_record.division_id::text)) policy(days)
            where case when jsonb_typeof(policy.days)='array'
                then jsonb_array_length(policy.days)>0 and not policy.days?local_day::text end) then
            raise exception 'The division cannot play on this date';
        end if;
        rest_minutes:=greatest(coalesce((settings->>'rest')::integer,10),
            (schedule_settings->>'rest')::integer,day.minimum_break_minutes);
        player_keys:=public.tm_match_players(p_match_id);

        with booked_matches as materialized (
            select m.id,m.draw_id,m.court_name,least(m.scheduled_start,m.actual_start) as scheduled_start,
              greatest(m.scheduled_end,m.actual_finish,
                case when m.status='in_progress' then clock_timestamp() end) as scheduled_end,m.match_duration_minutes
            from public.draw_matches m join public.draws d on d.id=m.draw_id
            where d.event_id=p_event_id and d.status<>'archived' and m.id<>p_match_id and m.status not in ('cancelled','bye')
        ), other_bookings as (
            select id,draw_id,court_name,scheduled_start,
                coalesce(scheduled_end,scheduled_start+make_interval(mins=>coalesce(match_duration_minutes,30))) as scheduled_end
            from booked_matches where scheduled_start is not null
            union all
            select bm.id,coalesce(bm.draw_id,split_part(a.key,':',1)::uuid),a.value->>'court_name',
                (a.value->>'scheduled_start')::timestamptz,(a.value->>'scheduled_end')::timestamptz
            from (
                select value,key from jsonb_each(released_bookings)
                union
                select value,key from jsonb_each(draft_bookings)
            ) a
            left join booked_matches bm on bm.id::text=a.key
            where a.key<>p_match_id::text and (bm.id is not null or a.key like '%:future:%')
        ), intervals as (
            select b.*,make_interval(mins=>greatest(rest_minutes,p.minimum_break_minutes)) as rest
            from other_bookings b left join public.event_play_days p on p.event_id=p_event_id
                and p.play_date=(b.scheduled_start at time zone 'Africa/Johannesburg')::date
        ), collision as (
            select case when lower(btrim(b.court_name))=lower(candidate.court_name) and b.scheduled_start<candidate.scheduled_end
                       and b.scheduled_end>candidate.scheduled_start then 'Court overlap with another booking'
                when b.scheduled_start<candidate.scheduled_end+b.rest and b.scheduled_end+b.rest>candidate.scheduled_start
                    and player_keys && case when b.id is not null then public.tm_match_players(b.id)
                        else array(select distinct key from public.draw_matches m
                            cross join lateral unnest(public.tm_match_players(m.id)) key where m.draw_id=b.draw_id) end
                    then 'Player clash or insufficient rest' end as reason
            from intervals b
        ) select reason into conflict from collision where reason is not null limit 1;
        if conflict is not null then raise exception '%',conflict; end if;

        if exists (
            select from public.draw_matches m
            cross join lateral (
                select (case when private_pin then draft_bookings->m.id::text end)->>'scheduled_start' starts,
                       (case when private_pin then draft_bookings->m.id::text end)->>'scheduled_end' finishes
            ) draft
            where m.draw_id=p_draw_id and m.status not in ('cancelled','bye')
              and ((p_match_id in (m.winner_to_match_id,m.loser_to_match_id)
                    and case when m.status in ('completed','walkover','retired')
                      then coalesce(m.actual_finish,m.scheduled_end)+make_interval(mins=>rest_minutes)>candidate.scheduled_start
                      else coalesce(m.actual_finish,draft.finishes::timestamptz,m.scheduled_end,'infinity'::timestamptz)
                          +make_interval(mins=>rest_minutes)>candidate.scheduled_start end)
                or (m.id in (match_record.winner_to_match_id,match_record.loser_to_match_id)
                    and candidate.scheduled_end+make_interval(mins=>rest_minutes)>
                        coalesce(m.actual_start,draft.starts::timestamptz,m.scheduled_start)))
        ) then
            raise exception 'A preceding match must finish and leave enough rest';
        end if;
    elsif booking_changed and (candidate.scheduled_end is not null
        or (restricted and candidate.court_name is not null and candidate.court_name is distinct from match_record.court_name)) then
        raise exception 'Choose a match start time first';
    end if;

    if candidate.scheduled_start is not null and candidate.match_duration_minutes is not null
        and (candidate.scheduled_end is null or candidate.scheduled_end-candidate.scheduled_start<make_interval(mins=>candidate.match_duration_minutes)) then
        raise exception 'The court booking is shorter than the match duration';
    end if;

    if timetable.status='published' and timetable.source_fingerprint=public.tm_source_fingerprint(p_event_id) then
        current_source:=timetable.source_fingerprint;
    end if;
    -- Older public match readers query these rows directly. Keep any booking
    -- which has not been released in the private assignments JSON until publish.
    update public.draw_matches m set
        court_name=case when private_pin then m.court_name else candidate.court_name end,
        scheduled_start=case when private_pin then m.scheduled_start else candidate.scheduled_start end,
        scheduled_end=case when private_pin then m.scheduled_end else candidate.scheduled_end end,
        match_duration_minutes=candidate.match_duration_minutes,not_before=candidate.not_before,
        updated_at=clock_timestamp() where m.id=p_match_id and m.draw_id=p_draw_id returning updated_at into saved_at;

    if booking_changed and published_slot is not null then
        next_slot:=published_slot||jsonb_build_object('court_name',candidate.court_name,'scheduled_start',candidate.scheduled_start,
            'scheduled_end',candidate.scheduled_end);
        update public.tournament_schedules set published_assignments=jsonb_set(published_assignments,array[p_match_id::text],next_slot),
            assignments=case when timetable.status='published' then jsonb_set(assignments,array[p_match_id::text],next_slot) else assignments end,
            published_revision=case when timetable.status='published' then revision+1 else published_revision end,
            revision=revision+1,source_fingerprint=case when current_source is not null then public.tm_source_fingerprint(p_event_id)
                else source_fingerprint end,updated_at=clock_timestamp(),updated_by=auth.uid() where event_id=p_event_id;
    elsif booking_changed and timetable.event_id is not null and candidate.scheduled_start is not null then
        -- A new booking in a managed timetable is a private pin. The timetable
        -- must be rebuilt and reviewed before the new slot becomes public.
        next_slot:=jsonb_build_object('court_name',candidate.court_name,'scheduled_start',candidate.scheduled_start,
            'scheduled_end',candidate.scheduled_end,'pinned',true)
            || case when p_assigned then '{"assigned_manual":true}'::jsonb else '{}'::jsonb end;
        update public.tournament_schedules set assignments=jsonb_set(assignments,array[p_match_id::text],next_slot),
            status='draft',revision=revision+1,updated_at=clock_timestamp(),updated_by=auth.uid() where event_id=p_event_id;
    elsif booking_changed and timetable.assignments ? p_match_id::text and p_changes ? 'scheduled_start' then
        update public.tournament_schedules set assignments=assignments-p_match_id::text,
            status='draft',revision=revision+1,updated_at=clock_timestamp(),updated_by=auth.uid() where event_id=p_event_id;
    elsif current_source is not null and published_slot is not null then
        update public.tournament_schedules set revision=revision+1,published_revision=revision+1,
            source_fingerprint=public.tm_source_fingerprint(p_event_id),updated_at=clock_timestamp(),updated_by=auth.uid()
            where event_id=p_event_id;
    end if;
    perform public.tm_log(p_event_id,'schedule.match_updated',jsonb_build_object(
        'drawId',p_draw_id,'matchId',p_match_id,'privatePin',private_pin and booking_changed));
    return jsonb_build_object('eventId',p_event_id::text,'drawId',p_draw_id,'matchId',p_match_id,'updatedAt',saved_at,
        'needsSchedulePublication',private_pin and candidate.scheduled_start is not null);
exception when lock_not_available then
    raise exception 'The tournament is changing. Review the match again' using errcode='40001';
end;
$$;


-- Deliberately preserve any regional deployment of the earlier reviewed
-- contract. Its callers use these argument names and the same receipt shape.
do $legacy_schedule_contract$
begin
    if to_regprocedure('public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)') is null then
        execute $definition$
            create function public.native_save_reviewed_match_schedule(
                p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
                p_match_id uuid,p_expected_match timestamptz,p_changes jsonb
            ) returns jsonb language sql security definer set search_path='' as $body$
                select private.tm_save_reviewed_native_match_schedule(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,
                    p_match_id,p_expected_match,p_changes,false)
            $body$
        $definition$;
        revoke all on function public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)
            from public,anon,authenticated,service_role;
        grant execute on function public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)
            to authenticated;
    end if;
end;
$legacy_schedule_contract$;

create function public.native_assigned_match_play_days(p_event_id bigint,p_draw_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
    if private.tm_assigned_draw_score_allowed(p_event_id) is distinct from true
        or private.tm_tournament_finished_at(p_event_id) is not null
        or not exists (
            select from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
            where d.event_id=p_event_id and d.id=p_draw_id and d.status in ('published','in_progress')
                and v.is_active is true and v.cancelled_at is null
                and ((d.draw_kind='main' and d.format in ('knockout','group_only','group_knockout'))
                    or (d.draw_kind in ('silver','bronze') and d.format='knockout' and exists (
                        select from public.draws parent
                        where parent.event_id=d.event_id and parent.division_id=d.division_id
                          and parent.draw_kind=case when d.draw_kind='silver' then 'main' else 'silver' end
                          and (parent.format='knockout' or (parent.draw_kind='main' and parent.format='group_knockout'))
                          and parent.status in ('published','in_progress','completed')
                    )))
        ) then
        raise exception 'Choose a published draw in your assigned tournament' using errcode='42501';
    end if;
    return jsonb_build_object('eventId',p_event_id::text,'drawId',p_draw_id,
        'playDays',coalesce((select jsonb_agg(jsonb_build_object(
            'play_date',d.play_date,'start_time',d.start_time,'end_time',d.end_time,'courts_count',d.courts_count,
            'match_duration_minutes',d.match_duration_minutes,'minimum_break_minutes',d.minimum_break_minutes,
            'is_active',d.is_active,'is_removed',coalesce(d.is_removed,false)) order by d.play_date)
          from public.event_play_days d
          where d.event_id=p_event_id and d.is_active is true and not coalesce(d.is_removed,false)),'[]'::jsonb),
        'pinnedBookings',coalesce((
            select jsonb_agg(jsonb_build_object('match_id',m.id,'court_name',booking.value->'court_name',
                'scheduled_start',booking.value->'scheduled_start','scheduled_end',booking.value->'scheduled_end')
                order by booking.value->>'scheduled_start',m.id)
            from public.tournament_schedules s
            cross join lateral jsonb_each(private.tm_fixed_schedule_assignments(p_event_id,s.assignments)) booking
            join public.draw_matches m on m.id::text=booking.key and m.draw_id=p_draw_id
            join public.draw_entries a on a.id=m.entry_one_id and a.draw_id=m.draw_id
            join public.draw_entries b on b.id=m.entry_two_id and b.draw_id=m.draw_id and a.id<>b.id
            where s.event_id=p_event_id and s.status='draft'
                and s.assignments->booking.key @> '{"assigned_manual":true,"pinned":true}'::jsonb
                and (s.published_revision is null or not (s.published_assignments ? booking.key))
                and m.status in ('pending','scheduled') and m.americano_fixture_key is null
                and m.actual_start is null and m.actual_finish is null and m.result_type is null and m.result_summary is null
                and m.winner_entry_id is null and m.loser_entry_id is null
                and not exists (select from public.draw_match_sets x where x.match_id=m.id)
                and pg_input_is_valid(booking.value->>'scheduled_start','timestamptz')
                and pg_input_is_valid(booking.value->>'scheduled_end','timestamptz')
        ),'[]'::jsonb));
end;
$$;

create function public.native_save_assigned_match_schedule(
    p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,p_match_id uuid,p_expected_match timestamptz,p_changes jsonb
) returns jsonb language sql security definer set search_path='' as $$
    select private.tm_save_reviewed_native_match_schedule(null,p_event_id,p_draw_id,p_expected_draw,p_match_id,p_expected_match,p_changes,true)
$$;

revoke all on function private.tm_save_reviewed_native_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean),
    public.native_assigned_match_play_days(bigint,uuid),
    public.native_save_assigned_match_schedule(bigint,uuid,timestamptz,uuid,timestamptz,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function public.native_assigned_match_play_days(bigint,uuid),
    public.native_save_assigned_match_schedule(bigint,uuid,timestamptz,uuid,timestamptz,jsonb)
    to authenticated;
notify pgrst,'reload schema';
