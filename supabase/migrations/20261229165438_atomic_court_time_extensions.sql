-- Only extend an existing playing day to the reviewed last booking. The
-- caller saves the complete plan in this transaction, including all existing
-- revision, scope, fixture, rest, availability and player conflict checks.
create function private.tm_extend_schedule_hours(
    p_event bigint, p_source text, p_extensions jsonb, p_assignments jsonb
) returns text language plpgsql set search_path='' as $$
declare
    change record;
    closing time;
begin
    perform private.tm_fixed_schedule_lock_event(p_event);
    perform private.tm_fixed_schedule_lock_inputs(p_event);
    if private.tm_tournament_finished_at(p_event) is not null
        or p_source is distinct from public.tm_source_fingerprint(p_event) then
        raise exception 'The tournament changed. Review the schedule again' using errcode='40001';
    end if;
    if jsonb_typeof(p_extensions) is distinct from 'object' or p_extensions='{}' then
        raise exception 'Review the extra court hours' using errcode='22023';
    end if;
    for change in select * from jsonb_each_text(p_extensions) loop
        if change.value is null or change.value !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
            raise exception 'Choose a closing time before midnight' using errcode='22023';
        end if;
        closing:=change.value::time;
        update public.event_play_days p set end_time=closing, updated_at=clock_timestamp()
        where p.event_id=p_event and p.is_active and not coalesce(p.is_removed,false)
          and p.play_date::text=change.key and p.end_time<closing
          and p.play_date+closing=(
            select max((a.value->>'scheduled_end')::timestamptz at time zone 'Africa/Johannesburg')
            from jsonb_each(p_assignments) a
            where ((a.value->>'scheduled_start')::timestamptz at time zone 'Africa/Johannesburg')::date=p.play_date
          );
        if not found then
            raise exception 'Only extend an active day to the last scheduled finish' using errcode='22023';
        end if;
    end loop;
    -- Invalidate outstanding availability edits without rewriting per-day
    -- durations, breaks, court counts or any workspace preferences.
    insert into public.tournament_workspace as w(event_id,revision) values(p_event,1)
    on conflict (event_id) do update set revision=w.revision+1,updated_at=clock_timestamp();
    perform public.tm_log(p_event,'schedule.hours_extended',p_extensions);
    return public.tm_source_fingerprint(p_event);
end;
$$;
revoke all on function private.tm_extend_schedule_hours(bigint,text,jsonb,jsonb)
    from public,anon,authenticated,service_role;

-- Keep both existing gateways and grants. Accept a one-use extension request
-- only inside their authorised fixed-pair save paths. Never persist the request
-- as a default for subsequent saves.
do $patch$
declare
    change record;
    definition text;
begin
    for change in select * from (values
        ('public.tm_snapshot(bigint)'::regprocedure,
         $old$'privateSchedulePlanning',true,$old$,
         $new$'privateSchedulePlanning',true,'supportsCourtExtensions',true,$new$),
        ('public.tm_host_schedule(uuid,bigint,text,jsonb)'::regprocedure,
         $old$'privateSchedulePlanning',true,$old$,
         $new$'privateSchedulePlanning',true,'supportsCourtExtensions',true,$new$),
        ('public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb)'::regprocedure,
         $old$   PERFORM private.tm_fixed_schedule_save(p_event,p_expected,p_source,p_assignments,p_fixtures,$old$,
         $new$   IF p_settings ? 'courtExtensions' THEN
     PERFORM public.tm_require(p_event,'settings');
     p_source:=private.tm_extend_schedule_hours(p_event,p_source,p_settings->'courtExtensions',p_assignments);
     p_settings:=p_settings-'courtExtensions';
   END IF;
   PERFORM private.tm_fixed_schedule_save(p_event,p_expected,p_source,p_assignments,p_fixtures,$new$),
        ('public.tm_host_schedule(uuid,bigint,text,jsonb)'::regprocedure,
         $old$    if p_action in ('save_availability','save_schedule') then$old$,
         $new$    if p_action='save_schedule' and (p_payload->'p_settings') ? 'courtExtensions' then
        source:=private.tm_extend_schedule_hours(p_event,source,p_payload#>'{p_settings,courtExtensions}',p_payload->'p_assignments');
        p_payload:=p_payload#-'{p_settings,courtExtensions}';
    end if;
    if p_action in ('save_availability','save_schedule') then$new$)
    ) as patches(proc,anchor,replacement) loop
        definition:=pg_get_functiondef(change.proc);
        if cardinality(string_to_array(definition,change.anchor))<>2 then
            raise exception 'Unexpected scheduling definition for %',change.proc;
        end if;
        execute replace(definition,change.anchor,change.replacement);
    end loop;
end $patch$;
