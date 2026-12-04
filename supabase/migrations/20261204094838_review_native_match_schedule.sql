-- One reviewed booking uses the same event locks as timetable publication.
create function public.native_save_reviewed_match_schedule(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
    p_match_id uuid,p_expected_match timestamptz,p_changes jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    event_record public.calendar;
    match_record public.draw_matches;
    candidate public.draw_matches;
    timetable public.tournament_schedules;
    day public.event_play_days;
    saved_at timestamptz;
    local_day date;
    court_number integer;
    booking_changed boolean;
    published_slot jsonb;
    next_slot jsonb;
    current_source text;
    division_days jsonb;
    settings jsonb;
    rest_minutes integer;
    player_keys text[];
    conflict text;
begin
    if auth.uid() is null or not coalesce(public.account_is_active(),false) or p_event_id is null then
        raise exception 'An active administrator is required' using errcode='42501';
    end if;
    if p_organisation_id is null then
        if not coalesce(public.is_super_admin(),false) or not coalesce(public.can_manage_native_draw(p_event_id),false) then
            raise exception 'An active platform administrator is required' using errcode='42501';
        end if;
    elsif not exists(select 1 from public.organisation_members m join public.organisations o on o.id=m.organisation_id
        join public.calendar c on c.organisation_id=o.id and c.id=p_event_id and c.is_manual is true
        where m.organisation_id=p_organisation_id and o.status='approved' and c.event_status is distinct from 'cancelled'
        and lower(btrim(m.user_email))=lower(btrim(auth.email())) and m.role in ('owner','admin')) then
        raise exception 'Current owner or admin access to the event host is required' using errcode='42501';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event_id,0));
    perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event_id,0));

    if p_organisation_id is null then
        select * into event_record from public.calendar c where c.id=p_event_id and c.is_manual is true
            and c.event_status is distinct from 'cancelled' for share;
    else
        perform 1 from public.organisation_members m where m.organisation_id=p_organisation_id
            and lower(btrim(m.user_email))=lower(btrim(auth.email())) and m.role in ('owner','admin') for share;
        if not found then raise exception 'Current owner or admin access to the host organisation is required' using errcode='42501'; end if;
        select c.* into event_record from public.calendar c join public.organisations o on o.id=c.organisation_id
            where c.id=p_event_id and c.organisation_id=p_organisation_id and c.is_manual is true
            and c.event_status is distinct from 'cancelled' and o.status='approved' for share of c,o;
    end if;
    if event_record.id is null then
        raise exception 'Choose an active 4M event in the selected workspace' using errcode='42501';
    end if;

    if jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}'::jsonb then
        raise exception 'Review the match timing before saving';
    end if;
    if (p_changes-array['court_name','scheduled_start','scheduled_end','match_duration_minutes','not_before'])<>'{}'::jsonb then
        raise exception 'Only reviewed court and timing fields may be saved';
    end if;

    -- A compatible older writer may already hold this row before taking the court lock.
    -- Ask for a fresh review if it is in flight instead of waiting while holding that lock.
    begin
        perform 1 from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
            where d.id=p_draw_id and d.event_id=p_event_id and d.updated_at=p_expected_draw and v.is_active
            and d.format in ('knockout','group_only','group_knockout')
            and (d.status in ('published','in_progress') or (p_organisation_id is null and d.status='draft'))
            for share of d,v nowait;
        if not found then raise exception 'The draw changed or is unavailable. Reload before reviewing the match'; end if;
        select m.* into match_record from public.draw_matches m where m.id=p_match_id and m.draw_id=p_draw_id
            and m.updated_at=p_expected_match and m.status in ('pending','scheduled') and m.winner_entry_id is null
            and m.result_type is null and m.result_summary is null
            and m.entry_one_id is not null and m.entry_two_id is not null and m.americano_fixture_key is null
            for update nowait;
    exception when lock_not_available then
        raise exception 'The match or draw is being updated. Reload before reviewing the match' using errcode='40001';
    end;
    if match_record.id is null or exists(select 1 from public.draw_match_sets s where s.match_id=match_record.id) then
        raise exception 'Match timing changed or play has started. Reload before reviewing the match';
    end if;

    candidate:=jsonb_populate_record(match_record,p_changes);
    if candidate.match_duration_minutes<=0 or candidate.not_before is not null and not isfinite(candidate.not_before)
       or candidate.scheduled_start is not null and not isfinite(candidate.scheduled_start)
       or candidate.scheduled_end is not null and not isfinite(candidate.scheduled_end) then
        raise exception 'Enter a positive duration and valid match times';
    end if;
    if candidate.scheduled_start<candidate.not_before then raise exception 'A match cannot start before its earliest start'; end if;

    booking_changed:=(candidate.court_name,candidate.scheduled_start,candidate.scheduled_end)
        is distinct from (match_record.court_name,match_record.scheduled_start,match_record.scheduled_end);
    select * into timetable from public.tournament_schedules s where s.event_id=p_event_id for update;
    published_slot:=case when timetable.published_revision is not null then timetable.published_assignments->p_match_id::text end;
    if booking_changed and (published_slot is not null or (
        p_organisation_id is not null and event_record.is_visible is true and timetable.event_id is null
        and match_record.court_name is not null and match_record.scheduled_start is not null))
        and (candidate.court_name is null or candidate.scheduled_start is null or candidate.scheduled_end is null) then
        raise exception 'Keep a court and time for this published match';
    end if;

    if booking_changed and candidate.scheduled_start is not null then
        local_day:=(candidate.scheduled_start at time zone 'Africa/Johannesburg')::date;
        select * into day from public.event_play_days p where p.event_id=p_event_id and p.play_date=local_day;
        if not found and local_day between event_record.start_date::date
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
        if (candidate.scheduled_start,candidate.match_duration_minutes) is distinct from (match_record.scheduled_start,match_record.match_duration_minutes)
            and candidate.scheduled_end-candidate.scheduled_start is distinct from make_interval(mins=>
                coalesce(candidate.match_duration_minutes,day.match_duration_minutes)) then
            raise exception 'The reviewed end no longer matches the play-day duration';
        end if;
        select private.tm_host_schedule_settings(p_event_id,w.settings),w.settings->'divisionDays'->d.division_id::text
            into settings,division_days from public.tournament_workspace w join public.draws d on d.id=p_draw_id
            where w.event_id=p_event_id;
        if jsonb_typeof(division_days)='array' and division_days<>'[]'::jsonb and not division_days?local_day::text then
            raise exception 'The division cannot play on this date';
        end if;
        rest_minutes:=greatest(coalesce((settings->>'rest')::integer,10),day.minimum_break_minutes);
        player_keys:=public.tm_match_players(p_match_id);

        with booked_matches as materialized (
            select m.id,m.draw_id,m.court_name,m.scheduled_start,m.scheduled_end,m.match_duration_minutes
            from public.draw_matches m join public.draws d on d.id=m.draw_id
            where d.event_id=p_event_id and d.status<>'archived' and m.id<>p_match_id and m.status not in ('cancelled','bye')
        ), other_bookings as (
            select id,draw_id,court_name,scheduled_start,
                coalesce(scheduled_end,scheduled_start+make_interval(mins=>coalesce(match_duration_minutes,30))) as scheduled_end
            from booked_matches where scheduled_start is not null
            union all
            select bm.id,coalesce(bm.draw_id,split_part(a.key,':',1)::uuid),a.value->>'court_name',
                (a.value->>'scheduled_start')::timestamptz,(a.value->>'scheduled_end')::timestamptz
            from jsonb_each(private.tm_host_schedule_assignments(p_event_id,timetable.published_assignments)) a
            left join booked_matches bm on bm.id::text=a.key
            where a.key<>p_match_id::text and (bm.id is not null or a.key like '%:future:%')
        ), intervals as (
            select b.*,make_interval(mins=>greatest(rest_minutes,p.minimum_break_minutes)) as rest
            from other_bookings b left join public.event_play_days p on p.event_id=p_event_id
                and p.play_date=(b.scheduled_start at time zone 'Africa/Johannesburg')::date
        ), collision as (
            select case when b.court_name=candidate.court_name and b.scheduled_start<candidate.scheduled_end
                       and b.scheduled_end>candidate.scheduled_start then 'Court overlap with another booking'
                when b.scheduled_start<candidate.scheduled_end+b.rest and b.scheduled_end+b.rest>candidate.scheduled_start
                    and player_keys && case when b.id is not null then public.tm_match_players(b.id)
                        else array(select distinct key from public.draw_matches m
                            cross join lateral unnest(public.tm_match_players(m.id)) key where m.draw_id=b.draw_id) end
                    then 'Player clash or insufficient rest' end as reason
            from intervals b
        ) select reason into conflict from collision where reason is not null limit 1;
        if conflict is not null then raise exception '%',conflict; end if;

        if exists(select 1 from public.draw_matches m where m.draw_id=p_draw_id
            and m.status not in ('completed','walkover','retired','cancelled','bye') and (
                ((m.winner_to_match_id=p_match_id or m.loser_to_match_id=p_match_id)
                    and (m.scheduled_end is null or m.scheduled_end+make_interval(mins=>rest_minutes)>candidate.scheduled_start))
                or (m.id in (match_record.winner_to_match_id,match_record.loser_to_match_id) and m.scheduled_start is not null
                    and candidate.scheduled_end+make_interval(mins=>rest_minutes)>m.scheduled_start))) then
            raise exception 'A preceding match must finish and leave enough rest';
        end if;
    elsif booking_changed and candidate.scheduled_end is not null then
        raise exception 'Choose a match start time first';
    end if;

    if candidate.scheduled_start is not null and candidate.match_duration_minutes is not null
        and (candidate.scheduled_end is null or candidate.scheduled_end-candidate.scheduled_start<make_interval(mins=>candidate.match_duration_minutes)) then
        raise exception 'The court booking is shorter than the match duration';
    end if;

    if timetable.status='published' and timetable.source_fingerprint=public.tm_source_fingerprint(p_event_id) then
        current_source:=timetable.source_fingerprint;
    end if;
    update public.draw_matches set court_name=candidate.court_name,scheduled_start=candidate.scheduled_start,
        scheduled_end=candidate.scheduled_end,match_duration_minutes=candidate.match_duration_minutes,not_before=candidate.not_before,
        updated_at=clock_timestamp() where id=p_match_id returning updated_at into saved_at;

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
            'scheduled_end',candidate.scheduled_end,'pinned',true);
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
    perform public.tm_log(p_event_id,'schedule.match_updated',jsonb_build_object('drawId',p_draw_id,'matchId',p_match_id));
    return jsonb_build_object('eventId',p_event_id::text,'drawId',p_draw_id,'matchId',p_match_id,'updatedAt',saved_at,
        'needsSchedulePublication',timetable.event_id is not null and published_slot is null and candidate.scheduled_start is not null);
end;
$$;

revoke all on function public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function public.native_save_reviewed_match_schedule(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb) to authenticated;
notify pgrst,'reload schema';
