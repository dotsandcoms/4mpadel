-- Remove or rebook an individual published fixed-pair match without republishing
-- every other booking. Existing match edits and assigned-staff grants stay intact.
create function private.tm_change_reviewed_published_match_booking(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
    p_match_id uuid,p_expected_match timestamptz,p_expected_schedule integer,p_booking jsonb
) returns jsonb language plpgsql set search_path='' as $$
declare
    reviewed_draw public.draws;
    reviewed_match public.draw_matches;
    timetable public.tournament_schedules;
    previous_slot jsonb;
    next_slot jsonb;
    validated jsonb;
    match_key text:=p_match_id::text;
    current_source boolean;
    saved_at timestamptz;
    next_revision integer;
begin
    reviewed_draw:=private.tm_lock_native_fixed_pair_draw(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,false);
    if p_organisation_id is null and public.can_manage_native_draw(p_event_id) is distinct from true then
        raise exception 'An active platform administrator is required' using errcode='42501';
    end if;
    if reviewed_draw.status not in ('published','in_progress') then
        raise exception 'Choose a match in an active published draw' using errcode='40001';
    end if;
    reviewed_match:=private.tm_lock_native_fixed_pair_match(reviewed_draw,p_match_id,p_expected_match);
    if reviewed_match.americano_fixture_key is not null or reviewed_match.status not in ('pending','scheduled')
        or reviewed_match.actual_start is not null or reviewed_match.actual_finish is not null
        or reviewed_match.result_type is not null or reviewed_match.result_summary is not null
        or reviewed_match.winner_entry_id is not null or reviewed_match.loser_entry_id is not null
        or exists(select from public.draw_match_sets s where s.match_id=p_match_id) then
        raise exception 'Only a match that has yet to start can be rebooked or removed' using errcode='40001';
    end if;

    perform private.tm_fixed_schedule_lock_inputs(p_event_id);
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event_id for update nowait;
    if not found or timetable.status is distinct from 'published'
        or p_expected_schedule is null or timetable.revision is distinct from p_expected_schedule
        or timetable.published_revision is distinct from p_expected_schedule
        or jsonb_typeof(timetable.assignments) is distinct from 'object'
        or jsonb_typeof(timetable.published_assignments) is distinct from 'object' then
        raise exception 'Review the current published timetable before changing this booking' using errcode='40001';
    end if;
    next_revision:=timetable.revision+1;
    previous_slot:=timetable.published_assignments->match_key;
    current_source:=timetable.source_fingerprint=public.tm_source_fingerprint(p_event_id);

    if p_booking is null then
        if jsonb_typeof(previous_slot) is distinct from 'object'
            or timetable.assignments->match_key is distinct from previous_slot
            or nullif(btrim(reviewed_match.court_name),'') is null or reviewed_match.scheduled_start is null
            or reviewed_match.scheduled_end is null or not isfinite(reviewed_match.scheduled_start)
            or not isfinite(reviewed_match.scheduled_end) or reviewed_match.scheduled_end<=reviewed_match.scheduled_start
            or not coalesce(pg_input_is_valid(previous_slot->>'scheduled_start','timestamptz'),false)
            or not coalesce(pg_input_is_valid(previous_slot->>'scheduled_end','timestamptz'),false) then
            raise exception 'Review the exact published court and time before removing this booking' using errcode='40001';
        end if;
        if (reviewed_match.court_name,reviewed_match.scheduled_start,reviewed_match.scheduled_end) is distinct from
           (previous_slot->>'court_name',(previous_slot->>'scheduled_start')::timestamptz,(previous_slot->>'scheduled_end')::timestamptz) then
            raise exception 'The published court or time changed. Review this match again' using errcode='40001';
        end if;
    else
        if timetable.published_assignments ? match_key or timetable.assignments ? match_key
            or reviewed_match.status is distinct from 'pending' or reviewed_match.court_name is not null
            or reviewed_match.scheduled_start is not null or reviewed_match.scheduled_end is not null then
            raise exception 'Choose a match without an existing court booking' using errcode='40001';
        end if;
        -- The installed single-match writer validates court hours, the player's
        -- rest, collisions and bracket dependencies. Promote its exact private
        -- pin within this transaction, without touching the other bookings.
        validated:=private.tm_save_reviewed_native_match_schedule(p_organisation_id,p_event_id,p_draw_id,
            p_expected_draw,p_match_id,p_expected_match,p_booking,false);
        select s.assignments->match_key into next_slot from public.tournament_schedules s
            where s.event_id=p_event_id and s.status='draft' and s.revision=next_revision
              and s.published_revision=p_expected_schedule and s.published_assignments=timetable.published_assignments;
        if validated->'needsSchedulePublication' is distinct from 'true'::jsonb
            or jsonb_typeof(next_slot) is distinct from 'object' then
            raise exception 'Could not verify the reviewed replacement booking' using errcode='40001';
        end if;
    end if;

    update public.draw_matches m set court_name=next_slot->>'court_name',
        scheduled_start=(next_slot->>'scheduled_start')::timestamptz,
        scheduled_end=(next_slot->>'scheduled_end')::timestamptz,
        status=case when next_slot is null then 'pending' else 'scheduled' end,updated_at=clock_timestamp()
    where m.id=p_match_id and m.draw_id=p_draw_id returning m.updated_at into saved_at;
    update public.tournament_schedules s set
        assignments=case when next_slot is null then s.assignments-match_key else s.assignments end,
        published_assignments=case when next_slot is null then s.published_assignments-match_key
            else jsonb_set(s.published_assignments,array[match_key],next_slot) end,
        status='published',revision=next_revision,published_revision=next_revision,
        source_fingerprint=case when current_source then public.tm_source_fingerprint(p_event_id) else s.source_fingerprint end,
        updated_at=clock_timestamp(),updated_by=auth.uid()
    where s.event_id=p_event_id;
    perform public.tm_log(p_event_id,case when next_slot is null then 'schedule.booking_removed' else 'schedule.booking_rebooked' end,
        jsonb_build_object('drawId',p_draw_id,'matchId',p_match_id,'revision',next_revision,
            'previousBooking',previous_slot,'booking',next_slot));
    return jsonb_build_object('eventId',p_event_id::text,'drawId',p_draw_id,'matchId',p_match_id,'updatedAt',saved_at,
        'scheduleRevision',next_revision,'publishedRevision',next_revision,
        'status',case when next_slot is null then 'removed' else 'rebooked' end);
exception when lock_not_available then
    raise exception 'The tournament is changing. Review this booking again' using errcode='40001';
end;
$$;

create function public.native_can_remove_reviewed_match_booking(p_organisation_id uuid,p_event_id bigint)
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
    perform private.tm_finish_event_scope(p_event_id,p_organisation_id);
    if p_organisation_id is null and (public.is_super_admin() is distinct from true
        or public.can_manage_native_draw(p_event_id) is distinct from true) then
        return false;
    end if;
    return private.tm_tournament_finished_at(p_event_id) is null and exists (
        select from public.tournament_schedules s where s.event_id=p_event_id and s.status='published'
          and s.published_revision=s.revision and jsonb_typeof(s.assignments)='object'
          and jsonb_typeof(s.published_assignments)='object');
exception when insufficient_privilege then
    return false;
end;
$$;

create function public.native_remove_reviewed_match_booking(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
    p_match_id uuid,p_expected_match timestamptz,p_expected_schedule integer
) returns jsonb language sql security definer set search_path='' as $$
    select private.tm_change_reviewed_published_match_booking(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,
        p_match_id,p_expected_match,p_expected_schedule,null)
$$;

create function public.native_rebook_reviewed_match_booking(
    p_organisation_id uuid,p_event_id bigint,p_draw_id uuid,p_expected_draw timestamptz,
    p_match_id uuid,p_expected_match timestamptz,p_expected_schedule integer,p_booking jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
    if jsonb_typeof(p_booking) is distinct from 'object' or p_booking-array['court_name','scheduled_start','scheduled_end']<>'{}'::jsonb
        or jsonb_typeof(p_booking->'court_name') is distinct from 'string'
        or jsonb_typeof(p_booking->'scheduled_start') is distinct from 'string'
        or jsonb_typeof(p_booking->'scheduled_end') is distinct from 'string' then
        raise exception 'Review the court, start time and end time before rebooking' using errcode='22023';
    end if;
    return private.tm_change_reviewed_published_match_booking(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,
        p_match_id,p_expected_match,p_expected_schedule,p_booking);
end;
$$;

revoke all on function private.tm_change_reviewed_published_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer,jsonb),
    public.native_can_remove_reviewed_match_booking(uuid,bigint),
    public.native_remove_reviewed_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer),
    public.native_rebook_reviewed_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer,jsonb)
from public,anon,authenticated,service_role;
grant execute on function public.native_can_remove_reviewed_match_booking(uuid,bigint),
    public.native_remove_reviewed_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer),
    public.native_rebook_reviewed_match_booking(uuid,bigint,uuid,timestamptz,uuid,timestamptz,integer,jsonb)
to authenticated;
notify pgrst,'reload schema';
