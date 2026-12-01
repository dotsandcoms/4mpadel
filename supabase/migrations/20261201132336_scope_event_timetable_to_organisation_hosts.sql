-- Share the existing timetable transactions across separately authorised entry points.
create function private.tm_save_event_schedule(p_event bigint,p_expected integer,p_source text,p_assignments jsonb,
    p_fixtures jsonb,p_settings jsonb,allow_drafts boolean,allow_retry boolean)
returns jsonb language plpgsql set search_path = public as $$
#variable_conflict use_column
DECLARE s public.tournament_schedules;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
 -- A zero-revision retry must not expose a private plan to schedule-only staff.
 IF NOT allow_drafts AND private.tm_schedule_has_draft_draws(p_event) THEN
  RAISE EXCEPTION 'Publish every active division draw before scheduling';
 END IF;
 SELECT * INTO s FROM public.tournament_schedules WHERE event_id=p_event FOR UPDATE;
 IF allow_retry AND p_expected=0 AND s.event_id IS NOT NULL THEN RETURN to_jsonb(s); END IF;
 IF COALESCE(s.revision,0) IS DISTINCT FROM p_expected OR p_source IS DISTINCT FROM public.tm_source_fingerprint(p_event) THEN RAISE EXCEPTION 'The tournament changed. Reload and review the schedule.'; END IF;
 PERFORM private.tm_validate_schedule(p_event,p_assignments,p_fixtures,p_settings,allow_drafts);
 INSERT INTO public.tournament_schedules(event_id,source_fingerprint,assignments,fixtures,settings,updated_by) VALUES(p_event,p_source,p_assignments,p_fixtures,p_settings,auth.uid())
 ON CONFLICT(event_id) DO UPDATE SET source_fingerprint=p_source,assignments=p_assignments,fixtures=p_fixtures,settings=p_settings,status='draft',revision=tournament_schedules.revision+1,updated_at=clock_timestamp(),updated_by=auth.uid() RETURNING * INTO s;
 PERFORM public.tm_log(p_event,'schedule.draft_saved',jsonb_build_object('revision',s.revision)); RETURN to_jsonb(s);
END $$;

create function private.tm_publish_event_schedule(p_event bigint,p_expected integer,p_host_scoped boolean)
returns void language plpgsql set search_path = public as $$
#variable_conflict use_column
DECLARE s public.tournament_schedules; d record;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
 SELECT * INTO s FROM public.tournament_schedules WHERE event_id=p_event FOR UPDATE;
 IF s.event_id IS NULL OR s.revision IS DISTINCT FROM p_expected OR s.source_fingerprint IS DISTINCT FROM public.tm_source_fingerprint(p_event) THEN RAISE EXCEPTION 'The tournament changed. Reload and review the schedule.'; END IF;
 PERFORM public.tm_validate_schedule(p_event,s.assignments,s.fixtures,s.settings);
 UPDATE public.draw_matches m SET scheduled_start=NULL,scheduled_end=NULL FROM public.draws d WHERE d.id=m.draw_id AND d.event_id=p_event AND m.status IN('pending','scheduled') AND s.assignments?m.id::text;
 UPDATE public.draw_matches m SET court_name=a.value->>'court_name',scheduled_start=(a.value->>'scheduled_start')::timestamptz,scheduled_end=(a.value->>'scheduled_end')::timestamptz,status='scheduled',updated_at=clock_timestamp()
 FROM jsonb_each(s.assignments) a,public.draws d WHERE d.id=m.draw_id AND d.event_id=p_event AND m.id::text=a.key AND m.status IN('pending','scheduled');
 FOR d IN SELECT draw.* FROM public.draws draw WHERE draw.event_id=p_event AND draw.format='americano'
    AND (NOT p_host_scoped OR (draw.draw_kind='main' AND draw.status IN ('published','in_progress')
        AND EXISTS(SELECT 1 FROM public.tournament_divisions v WHERE v.id=draw.division_id AND v.event_id=p_event AND v.is_active)
        AND EXISTS(SELECT 1 FROM public.draw_matches m WHERE m.draw_id=draw.id AND s.assignments ? m.id::text))) LOOP
  UPDATE public.draws SET scoring_rules=jsonb_set(scoring_rules,'{americano,fixtures}',(SELECT jsonb_agg(f||jsonb_build_object('scheduled_start',m.scheduled_start,'scheduled_end',m.scheduled_end,'court',substring(m.court_name FROM '[0-9]+$')::integer) ORDER BY ord) FROM jsonb_array_elements(d.scoring_rules->'americano'->'fixtures') WITH ORDINALITY x(f,ord) JOIN public.draw_matches m ON m.draw_id=d.id AND m.americano_fixture_key=f->>'id')),updated_at=clock_timestamp() WHERE id=d.id;
 END LOOP;
 UPDATE public.tournament_schedules SET status='published',published_assignments=assignments,published_revision=revision,source_fingerprint=public.tm_source_fingerprint(p_event),updated_at=clock_timestamp() WHERE event_id=p_event;
 PERFORM public.tm_log(p_event,'schedule.published',jsonb_build_object('revision',s.revision));
END $$;

revoke all on function private.tm_save_event_schedule(bigint,integer,text,jsonb,jsonb,jsonb,boolean,boolean),
    private.tm_publish_event_schedule(bigint,integer,boolean) from public,anon,authenticated,service_role;

create or replace function public.tm_save_schedule(p_event bigint,p_expected integer,p_source text,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
    perform public.tm_require(p_event,'schedule');
    return private.tm_save_event_schedule(p_event,p_expected,p_source,p_assignments,p_fixtures,p_settings,
        'draws'=any(public.tm_capabilities(p_event)),true);
end;
$$;

create or replace function public.tm_publish_schedule(p_event bigint,p_expected integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform public.tm_require(p_event,'schedule');
    perform private.tm_publish_event_schedule(p_event,p_expected,false);
end;
$$;

-- Project the known scheduling options without copying other workspace fields.
create function private.tm_host_schedule_settings(p_event bigint,p_settings jsonb) returns jsonb
language sql stable set search_path = '' as $$
    with input as (select * from jsonb_each(case when jsonb_typeof(p_settings)='object' then p_settings else '{}' end)),
    scalars as (
        select key,value from input where case key
            when 'duration' then case when value#>>'{}' ~ '^[0-9]{1,4}$' then (value#>>'{}')::integer between 1 and 1440 end
            when 'rest' then case when value#>>'{}' ~ '^[0-9]{1,4}$' then (value#>>'{}')::integer between 0 and 1440 end
            when 'centreCourt' then value#>>'{}' ~ '^Court [1-9][0-9]{0,3}$'
            when 'finalsTime' then value#>>'{}' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        end
    ), division_options as (
        select i.key,coalesce(jsonb_object_agg(option.key,option.value) filter(where v.id is not null and case i.key
            when 'divisionRoles' then option.value#>>'{}' in ('ladies_open','mens_advanced','mens_open','other')
            when 'divisionFinalTimes' then option.value#>>'{}' ~ '^$|^([01][0-9]|2[0-3]):[0-5][0-9]$'
            when 'divisionDurations' then case when option.value#>>'{}' ~ '^[0-9]{1,4}$' then (option.value#>>'{}')::integer between 1 and 1440 end
            when 'divisionDays' then jsonb_typeof(option.value)='array' and not exists (
                select 1 from jsonb_array_elements_text(case when jsonb_typeof(option.value)='array' then option.value else '[]' end) day
                where day is null or day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
        end),'{}') value
        from input i left join lateral jsonb_each(case when jsonb_typeof(i.value)='object' then i.value else '{}' end) option on true
        left join public.tournament_divisions v on v.id::text=option.key and v.event_id=p_event
        where i.key in ('divisionRoles','divisionFinalTimes','divisionDurations','divisionDays') and jsonb_typeof(i.value)='object'
        group by i.key
    )
    select coalesce(jsonb_object_agg(key,value),'{}') from (select * from scalars union all select * from division_options) options;
$$;

-- A host may see and assign bookings for the event's active fixtures only. Old
-- platform schedules can contain additional client metadata, so project only
-- court times and the pin bit in host snapshots.
create function private.tm_host_schedule_assignments(p_event bigint,p_assignments jsonb) returns jsonb
language sql stable set search_path = '' as $$
    with event_draws as materialized (
        select d.id,d.format from public.draws d
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id and v.is_active
        where d.event_id=p_event and d.status in ('draft','published','in_progress','completed')
    ), event_matches as materialized (
        select m.id::text id from public.draw_matches m join event_draws d on d.id=m.draw_id
    )
    select coalesce(jsonb_object_agg(a.key,jsonb_strip_nulls(jsonb_build_object(
        'court_name',a.value->'court_name','scheduled_start',a.value->'scheduled_start','scheduled_end',a.value->'scheduled_end',
        'pinned',case when jsonb_typeof(a.value->'pinned')='boolean' then a.value->'pinned' end))),'{}')
    from jsonb_each(case when jsonb_typeof(p_assignments)='object' then p_assignments else '{}' end) a
    where a.value->>'court_name' ~ '^Court [1-9][0-9]{0,3}$'
      and a.value->>'scheduled_start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
      and a.value->>'scheduled_end' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
      and (
        exists(select 1 from event_matches m where m.id=a.key)
        or (a.key ~ '^[0-9a-f-]{36}:future:(r[0-9]+-m[0-9]+|placement-3-4|places_[0-9]+_[0-9]+_r[0-9]+_m[0-9]+)$'
            and exists(select 1 from event_draws d where d.format='group_knockout' and d.id::text=split_part(a.key,':',1)))
      );
$$;

create function private.tm_host_save_availability(p_event bigint,p_expected integer,p_settings jsonb,p_days jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
    workspace public.tournament_workspace;
    revision integer;
    day record;
    dates date[]:='{}';
    duration integer:=(p_settings->>'duration')::integer;
    rest integer:=(p_settings->>'rest')::integer;
begin
    select * into workspace from public.tournament_workspace where event_id=p_event for update;
    if coalesce(workspace.revision,0) is distinct from p_expected then
        raise exception 'Court availability changed elsewhere. Reload before saving';
    end if;
    if duration is null or rest is null or jsonb_typeof(p_days) is distinct from 'array' then
        raise exception 'Choose match duration, rest and playing days';
    end if;
    for day in select * from jsonb_to_recordset(p_days)
        day(event_id bigint,play_date date,start_time time,end_time time,courts_count integer,is_active boolean)
    loop
        if (day.event_id is not null and day.event_id<>p_event) or day.play_date is null
            or day.start_time is null or day.end_time is null or day.end_time<=day.start_time
            or day.courts_count is null or day.courts_count not between 1 and 9999
            or day.play_date=any(dates) then raise exception 'Check the playing date, opening hours and court count'; end if;
        dates:=array_append(dates,day.play_date);
        insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,match_duration_minutes,minimum_break_minutes,is_active)
        values(p_event,day.play_date,day.start_time,day.end_time,day.courts_count,duration,rest,coalesce(day.is_active,true))
        on conflict(event_id,play_date) do update set start_time=excluded.start_time,end_time=excluded.end_time,
            courts_count=excluded.courts_count,match_duration_minutes=excluded.match_duration_minutes,
            minimum_break_minutes=excluded.minimum_break_minutes,is_active=excluded.is_active,
            is_removed=case when excluded.is_active then false else event_play_days.is_removed end;
    end loop;
    if exists (
        with bookings as (
            select m.court_name,m.scheduled_start,m.scheduled_end from public.draw_matches m join public.draws d on d.id=m.draw_id
            where d.event_id=p_event and d.status in ('published','in_progress','completed') and m.status<>'cancelled'
            union all
            select a.value->>'court_name',(a.value->>'scheduled_start')::timestamptz,(a.value->>'scheduled_end')::timestamptz
            from public.tournament_schedules s cross join lateral
                jsonb_each(private.tm_host_schedule_assignments(p_event,s.published_assignments)) a
            where s.event_id=p_event and position(':future:' in a.key)>0
        )
        select 1 from bookings m join public.event_play_days p on p.event_id=p_event
            and p.play_date=(m.scheduled_start at time zone 'Africa/Johannesburg')::date
        where p.play_date=any(dates) and (not p.is_active or coalesce(p.is_removed,false)
            or m.scheduled_start<(p.play_date+p.start_time) at time zone 'Africa/Johannesburg'
            or coalesce(m.scheduled_end,m.scheduled_start)>(p.play_date+p.end_time) at time zone 'Africa/Johannesburg'
            or substring(m.court_name from '^Court ([0-9]{1,4})$')::integer>p.courts_count)
    ) then raise exception 'A published match needs the existing court hours'; end if;
    insert into public.tournament_workspace(event_id,settings,revision) values(p_event,p_settings,1)
    on conflict(event_id) do update set settings=tournament_workspace.settings||excluded.settings,
        revision=tournament_workspace.revision+1,updated_at=clock_timestamp() returning tournament_workspace.revision into revision;
    perform public.tm_log(p_event,'settings.court_availability_saved');
    return revision;
end;
$$;

revoke all on function private.tm_host_schedule_settings(bigint,jsonb),private.tm_host_schedule_assignments(bigint,jsonb),
    private.tm_host_save_availability(bigint,integer,jsonb,jsonb) from public,anon,authenticated,service_role;

create function public.tm_host_schedule(p_organisation uuid,p_event bigint,p_action text,p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    event public.calendar;
    timetable public.tournament_schedules;
    reviewed jsonb;
    settings jsonb;
    assignments jsonb;
    fixtures jsonb;
    expected integer;
    revision integer;
    response_status text;
begin
    if auth.uid() is null or not coalesce(public.account_is_active(),false)
        or p_action is null or p_action not in ('snapshot','save_availability','save_schedule','publish_schedule') then
        raise exception 'Event-wide court planning requires an active organisation administrator' using errcode='42501';
    end if;
    if p_action<>'snapshot' then
        perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
        perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    end if;
    perform 1 from public.organisation_members m where m.organisation_id=p_organisation
        and lower(btrim(m.user_email))=lower(btrim(auth.email())) and m.role in ('owner','admin') for share;
    if not found then raise exception 'Current owner or admin access to the host organisation is required' using errcode='42501'; end if;
    select c.* into event from public.calendar c join public.organisations o on o.id=c.organisation_id
        where c.id=p_event and c.organisation_id=p_organisation and o.status='approved' and c.is_manual is true
            and c.event_status is distinct from 'cancelled' for share of c,o;
    if not found then raise exception 'Choose an active 4M event in the selected approved organisation' using errcode='42501'; end if;

    if p_action='snapshot' then
        reviewed:=public.tm_host_draw_preparation(p_organisation,p_event,'snapshot','{}');
        select * into timetable from public.tournament_schedules where event_id=p_event;
        select private.tm_host_schedule_settings(p_event,w.settings) into settings
            from public.tournament_workspace w where w.event_id=p_event;
        return reviewed||jsonb_build_object(
            'hostSchedule',true,'event',(reviewed->'event')||jsonb_build_object('is_visible',event.is_visible),
            'capabilities',(reviewed->'capabilities')||'["schedule","host_schedule_settings"]'::jsonb,
            'privateSchedulePlanning',true,'privateScheduleBlockers',private.tm_private_schedule_blockers(p_event),
            'automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event),
            'sourceFingerprint',public.tm_source_fingerprint(p_event),'settings',coalesce(settings,'{}')||(reviewed->'settings'),
            'playDays',coalesce((select jsonb_agg(jsonb_build_object('event_id',p_event,'play_date',p.play_date,
                'start_time',p.start_time,'end_time',p.end_time,'courts_count',p.courts_count,'is_active',p.is_active,
                'match_duration_minutes',p.match_duration_minutes,'minimum_break_minutes',p.minimum_break_minutes) order by p.play_date)
                from public.event_play_days p where p.event_id=p_event and not coalesce(p.is_removed,false)),'[]'),
            'schedule',case when timetable.event_id is not null then jsonb_build_object(
                'revision',timetable.revision,'status',timetable.status,'source_fingerprint',timetable.source_fingerprint,
                'assignments',private.tm_host_schedule_assignments(p_event,timetable.assignments),
                'settings',private.tm_host_schedule_settings(p_event,timetable.settings),
                'published_revision',timetable.published_revision,
                'published_assignments',private.tm_host_schedule_assignments(p_event,timetable.published_assignments)) end
        );
    end if;

    expected:=(p_payload->>'p_expected')::integer;
    if expected is null or p_payload->>'p_source' is distinct from public.tm_source_fingerprint(p_event) then
        raise exception 'The tournament changed. Reload and review the schedule';
    end if;
    if p_action in ('save_availability','save_schedule') then
        settings:=private.tm_host_schedule_settings(p_event,p_payload->'p_settings');
        if settings is distinct from p_payload->'p_settings' then raise exception 'Check the event court settings'; end if;
    end if;

    if p_action='save_availability' then
        revision:=private.tm_host_save_availability(p_event,expected,settings,p_payload->'p_days');
        response_status:='saved';
    elsif p_action='save_schedule' then
        assignments:=private.tm_host_schedule_assignments(p_event,p_payload->'p_assignments');
        if jsonb_typeof(p_payload->'p_assignments') is distinct from 'object' or jsonb_typeof(p_payload->'p_fixtures') is distinct from 'array'
            or exists(select 1 from jsonb_object_keys(p_payload->'p_assignments') a(key) where not assignments ? a.key) then
            raise exception 'Use only the reviewed courts and fixtures for this active event';
        end if;
        select coalesce(jsonb_agg(jsonb_build_object('id',f.item->>'id','draw_id',d.id) order by f.ordinality),'[]') into fixtures
        from jsonb_array_elements(p_payload->'p_fixtures') with ordinality f(item,ordinality)
        join public.draws d on d.id::text=f.item->>'draw_id' and d.event_id=p_event
        where assignments ? (f.item->>'id') and (
            starts_with(f.item->>'id',d.id::text||':future:')
            or exists(select 1 from public.draw_matches m where m.id::text=f.item->>'id' and m.draw_id=d.id)
        );
        reviewed:=private.tm_save_event_schedule(p_event,expected,p_payload->>'p_source',assignments,fixtures,settings,true,false);
        revision:=(reviewed->>'revision')::integer;
        response_status:='draft';
    else
        if event.is_visible is distinct from true then raise exception 'Make the event public before publishing the court schedule'; end if;
        select * into timetable from public.tournament_schedules where event_id=p_event for update;
        if timetable.status is distinct from 'draft' or timetable.revision is distinct from expected then
            raise exception 'Open the current private schedule before publishing';
        end if;
        assignments:=private.tm_host_schedule_assignments(p_event,timetable.assignments);
        if exists(select 1 from jsonb_object_keys(timetable.assignments) a(key) where not assignments ? a.key) then
            raise exception 'Review the schedule for active event fixtures before publishing';
        end if;
        perform private.tm_publish_event_schedule(p_event,expected,true);
        revision:=expected;
        response_status:='published';
    end if;
    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
        'revision',revision,'status',response_status);
end;
$$;

revoke all on function public.tm_host_schedule(uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tm_host_schedule(uuid,bigint,text,jsonb) to authenticated;
