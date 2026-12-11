-- Reverse the qualified fixture identities while preserving group results
-- and the organiser's separate draft and published court reservations.
create function private.tm_group_reopening_snapshot(
    p_event bigint,p_draw uuid,p_organisation uuid,p_timetable public.tournament_schedules
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
    draw_row public.draws;
    plan jsonb;
    fixture_ids jsonb;
    booking_keys jsonb;
    matches jsonb;
    match_audit jsonb;
    published_count integer;
begin
    select d.* into draw_row
    from public.draws d
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.id=p_draw and d.event_id=p_event and d.draw_kind='main' and d.format='group_knockout'
      and d.status in ('published','in_progress') and v.is_active is distinct from false and v.cancelled_at is null;
    if not found then
        raise exception 'Choose an active group-to-knockout draw for this tournament' using errcode='42501';
    end if;
    if private.tm_tournament_finished_at(p_event) is not null
        or exists (select from public.tournament_finalisations f
            where f.event_id=p_event and f.division_id=draw_row.division_id)
        or exists (select from public.draws d where d.id<>p_draw
            and (d.scoring_rules->>'parent_draw_id'=p_draw::text
                or (d.division_id=draw_row.division_id and d.draw_kind in ('silver','bronze')))) then
        raise exception 'Qualification can only reopen before division finalisation and linked plates' using errcode='40001';
    end if;
    if not exists (select from public.draw_matches m where m.draw_id=p_draw and m.stage='knockout') then
        raise exception 'Qualification is already open. Refresh the draw to review the group results' using errcode='40001';
    end if;

    plan:=private.tm_fixed_schedule_future_groups(
        p_draw,draw_row.scoring_rules,draw_row.group_count,draw_row.advancers_per_group);
    select jsonb_object_agg(f.key,m.id) into fixture_ids
    from jsonb_each(plan) f
    join public.draw_matches m on m.draw_id=p_draw and m.stage=f.value->>'stage'
      and m.round_code=f.value->>'round_code' and m.round_number=(f.value->>'round_number')::integer
      and m.bracket_position=(f.value->>'bracket_position')::integer;
    if fixture_ids is null
        or (select count(*) from jsonb_object_keys(plan))<>(select count(*) from jsonb_object_keys(fixture_ids))
        or (select count(*) from jsonb_object_keys(plan))<>
            (select count(*) from public.draw_matches m where m.draw_id=p_draw and m.stage<>'group') then
        raise exception 'The elimination fixtures no longer match the saved bracket' using errcode='40001';
    end if;

    select jsonb_object_agg(f.match_id,p_draw::text||':future:'||f.key) into booking_keys
    from jsonb_each_text(fixture_ids) f(key,match_id);
    if exists (
        select from jsonb_each(plan) expected
        join public.draw_matches m on m.id=(fixture_ids->>expected.key)::uuid
        where m.group_id is not null or m.americano_fixture_key is not null
          or (m.winner_to_match_id::text,m.winner_to_slot,m.loser_to_match_id::text,m.loser_to_slot)
            is distinct from (fixture_ids->>(expected.value->>'winner_target'),(expected.value->>'winner_slot')::integer,
                fixture_ids->>(expected.value->>'loser_target'),(expected.value->>'loser_slot')::integer)
          or m.actual_start is not null or m.actual_finish is not null or m.result_summary is not null
          or m.loser_entry_id is not null
          or not (
            (m.status in ('pending','scheduled') and m.result_type is null and m.winner_entry_id is null)
            or ((expected.value->>'entry_count')::integer=1 and m.status='walkover'
                and m.result_type is not distinct from 'walkover'
                and num_nonnulls(m.entry_one_id,m.entry_two_id)=1
                and m.winner_entry_id is not distinct from coalesce(m.entry_one_id,m.entry_two_id))
            or ((expected.value->>'entry_count')::integer=0 and m.status='cancelled'
                and m.result_type is not distinct from 'cancelled'
                and num_nonnulls(m.entry_one_id,m.entry_two_id,m.winner_entry_id)=0)
          )
          or exists (select from public.draw_match_sets s where s.match_id=m.id)
          or exists (select from public.draw_match_audit a where a.match_id=m.id
              and a.action in ('score_recorded','score_corrected','status_changed','entry_replaced'))
    ) or exists (
        select from public.draw_matches m where not booking_keys ? m.id::text
          and (booking_keys ? m.winner_to_match_id::text or booking_keys ? m.loser_to_match_id::text)
    ) then
        raise exception 'Qualification can only reopen before elimination play and before any linked or edited fixtures' using errcode='40001';
    end if;

    if exists (
        select from public.draw_matches m where m.draw_id=p_draw and booking_keys ? m.id::text
          and (m.is_featured or m.not_before is not null or m.match_duration_minutes is not null
               or nullif(btrim(m.notes),'') is not null)
    ) then
        raise exception 'Clear the custom elimination match settings before reopening qualification' using errcode='40001';
    end if;

    if p_timetable.event_id is not null and (
        jsonb_typeof(p_timetable.assignments) is distinct from 'object'
        or jsonb_typeof(p_timetable.published_assignments) is distinct from 'object'
        or jsonb_typeof(p_timetable.fixtures) is distinct from 'array'
        or exists (select from jsonb_each_text(booking_keys) f(match_id,virtual_id)
            where p_timetable.assignments ? f.virtual_id or p_timetable.published_assignments ? f.virtual_id
            or exists (select from jsonb_array_elements(p_timetable.fixtures) slot where slot->>'id'=f.virtual_id))
    ) then
        raise exception 'Review the saved elimination court reservations before reopening qualification' using errcode='40001';
    end if;
    if exists (
        select from jsonb_each_text(booking_keys) f(match_id,virtual_id)
        join public.draw_matches m on m.id=f.match_id::uuid
        cross join lateral (select p_timetable.published_assignments->f.match_id value) b
        where (m.court_name,m.scheduled_start,m.scheduled_end) is distinct from
            (b.value->>'court_name',(b.value->>'scheduled_start')::timestamptz,(b.value->>'scheduled_end')::timestamptz)
          or (b.value is not null and p_timetable.published_revision is null)
          or ((p_timetable.assignments ? f.match_id or p_timetable.published_assignments ? f.match_id)
              and (select count(*) from jsonb_array_elements(p_timetable.fixtures) slot
                where slot->>'id'=f.match_id and slot->>'draw_id'=p_draw::text)<>1)
    ) then
        raise exception 'Review the saved elimination court reservations before reopening qualification' using errcode='40001';
    end if;

    select count(*) into published_count from jsonb_object_keys(booking_keys) f(match_id)
    where p_timetable.published_assignments ? f.match_id;
    select jsonb_agg(to_jsonb(m) order by m.id) into matches
    from public.draw_matches m where m.draw_id=p_draw;
    select coalesce(jsonb_agg(to_jsonb(a)-'actor_email' order by a.match_id,a.id),'[]') into match_audit
    from public.draw_match_audit a where booking_keys ? a.match_id::text;
    return jsonb_build_object(
        'eventId',p_event::text,'drawId',p_draw,'matchCount',(select count(*) from jsonb_each(booking_keys)),
        'publishedBookingCount',published_count,'bookingKeys',booking_keys,'matchAudit',match_audit,
        'matches',(select jsonb_agg(m) from jsonb_array_elements(matches) m where booking_keys ? (m->>'id')),
        'reviewToken',encode(sha256(convert_to(jsonb_build_array(p_event,p_organisation,auth.uid(),to_jsonb(draw_row),
            matches,match_audit,booking_keys,to_jsonb(p_timetable),
            (select jsonb_agg(to_jsonb(s) order by s.match_id,s.set_number)
             from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id where m.draw_id=p_draw)
        )::text,'UTF8')),'hex'));
end;
$$;

create function public.tm_review_group_reopening(p_event bigint,p_draw uuid,p_organisation uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    timetable public.tournament_schedules;
begin
    perform private.tm_finish_event_scope(p_event,p_organisation);
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event;
    return private.tm_group_reopening_snapshot(p_event,p_draw,p_organisation,timetable)
        - array['bookingKeys','matches','matchAudit'];
end;
$$;

create function public.tm_reopen_group_qualification(
    p_event bigint,p_draw uuid,p_organisation uuid,p_token text,p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    timetable public.tournament_schedules;
    snapshot jsonb;
    booking_keys jsonb;
    new_draft jsonb;
    new_public jsonb;
    new_fixtures jsonb;
    current_source boolean;
    reason text := regexp_replace(coalesce(p_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
begin
    perform private.tm_finish_event_scope(p_event,p_organisation);
    if length(reason) not between 1 and 500 then
        raise exception 'Enter a reason for reopening qualification' using errcode='22023';
    end if;
    perform private.tm_fixed_schedule_lock_event(p_event);
    perform private.tm_finish_event_lock(p_event,p_organisation);
    perform private.tm_fixed_schedule_lock_inputs(p_event);
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event for update nowait;
    perform 1 from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
        where m.draw_id=p_draw and m.draw_id in (select id from public.draws where event_id=p_event)
        order by s.match_id,s.set_number for share of s nowait;
    perform 1 from public.draw_match_audit a join public.draw_matches m on m.id=a.match_id
        where m.draw_id=p_draw and m.stage<>'group' and m.draw_id in (select id from public.draws where event_id=p_event)
        order by a.match_id,a.id for share of a nowait;
    snapshot:=private.tm_group_reopening_snapshot(p_event,p_draw,p_organisation,timetable);
    if p_token is distinct from snapshot->>'reviewToken' then
        raise exception 'Qualification or court reservations changed. Review the current bracket again' using errcode='40001';
    end if;

    booking_keys:=snapshot->'bookingKeys';
    current_source:=timetable.source_fingerprint=public.tm_source_fingerprint(p_event);
    delete from public.draw_matches m where m.draw_id=p_draw and booking_keys ? m.id::text;
    update public.draws d set updated_at=clock_timestamp() where d.id=p_draw and d.event_id=p_event;
    if timetable.event_id is not null then
        select coalesce(jsonb_object_agg(coalesce(booking_keys->>a.key,a.key),a.value),'{}') into new_draft
        from jsonb_each(timetable.assignments) a;
        select coalesce(jsonb_object_agg(coalesce(booking_keys->>a.key,a.key),a.value),'{}') into new_public
        from jsonb_each(timetable.published_assignments) a;
        new_fixtures:=private.tm_host_group_remap_fixture_values(timetable.fixtures,booking_keys);
        if not exists (select from jsonb_array_elements(new_fixtures) f
            where jsonb_typeof(f) is distinct from 'object' or f-array['id','draw_id']<>'{}'::jsonb) then
            select coalesce(jsonb_agg(f order by f->>'id'),'[]') into new_fixtures from jsonb_array_elements(new_fixtures) f;
        end if;
        update public.tournament_schedules s
        set assignments=new_draft,published_assignments=new_public,fixtures=new_fixtures,revision=s.revision+1,
            published_revision=case when s.status='published' and s.published_revision=s.revision
                then s.revision+1 else s.published_revision end,
            source_fingerprint=case when current_source then public.tm_source_fingerprint(p_event) else s.source_fingerprint end,
            updated_at=clock_timestamp(),updated_by=auth.uid()
        where s.event_id=p_event;
    end if;
    perform public.tm_log(p_event,'groups.qualification_reopened',jsonb_build_object(
        'draw_id',p_draw,'organisation_id',p_organisation,'reason',reason,'previous_matches',snapshot->'matches',
        'previous_match_audit',snapshot->'matchAudit','court_reservation_keys',booking_keys));
    return jsonb_build_object('eventId',p_event::text,'drawId',p_draw,'reopened',true,'matchCount',snapshot->'matchCount');
exception when lock_not_available then
    raise exception 'The tournament is being updated. Review qualification again' using errcode='40001';
end;
$$;

revoke all on function private.tm_group_reopening_snapshot(bigint,uuid,uuid,public.tournament_schedules),
    public.tm_review_group_reopening(bigint,uuid,uuid),
    public.tm_reopen_group_qualification(bigint,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.tm_review_group_reopening(bigint,uuid,uuid),
    public.tm_reopen_group_qualification(bigint,uuid,uuid,text,text) to authenticated;

notify pgrst,'reload schema';
