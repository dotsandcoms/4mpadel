-- Release an unplayed published main bracket back to preparation. Retain its
-- identity until the organiser generates a replacement and keep the old
-- bracket and exact reservations in the existing tournament audit.
create function private.tm_unstarted_draw_reopening_snapshot(
    p_event bigint,p_draw uuid,p_organisation uuid,p_timetable public.tournament_schedules
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
    draw_row public.draws;
    confirmation public.tournament_confirmations;
    match_ids uuid[];
    entry_ids uuid[];
    group_ids uuid[];
    future_keys text[] := '{}';
    booking_keys text[];
    booking_count integer;
    published_count integer;
    previous_groups jsonb;
    previous_entries jsonb;
    previous_matches jsonb;
    previous_match_audit jsonb;
begin
    select d.* into draw_row
    from public.draws d
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.id=p_draw and d.event_id=p_event and d.draw_kind='main'
        and d.format in ('knockout','group_only','group_knockout')
        and v.is_active is distinct from false and v.cancelled_at is null;
    if not found then
        raise exception 'Choose the exact 4M main draw for this tournament' using errcode='42501';
    end if;
    select c.* into confirmation from public.tournament_confirmations c
        where c.event_id=p_event and c.division_id=draw_row.division_id;
    if draw_row.status<>'published' or draw_row.published_at is null or draw_row.completed_at is not null
        or draw_row.generated_at is null or confirmation.division_id is null
        or draw_row.scoring_rules->>'preparation_revision' is distinct from confirmation.revision::text
        or draw_row.format is distinct from confirmation.configuration->>'format'
        or not exists (select from public.tournament_audit a where a.event_id=p_event and a.action='draw.saved'
            and a.details @> jsonb_build_object('draw_id',p_draw,'division_id',draw_row.division_id)) then
        raise exception 'Only a currently published bracket saved in 4M Tournament Manager can reopen' using errcode='40001';
    end if;
    if private.tm_tournament_finished_at(p_event) is not null
        or draw_row.scoring_rules->>'parent_draw_id' is not null
        or exists (select from public.tournament_finalisations f
            where f.event_id=p_event and f.division_id=draw_row.division_id)
        or exists (select from public.player_ranking_points r
            where r.event_id=p_event and r.division_id=draw_row.division_id)
        or exists (select from public.draws d where d.id<>p_draw
            and (d.scoring_rules->>'parent_draw_id'=p_draw::text
                or (d.division_id=draw_row.division_id and d.draw_kind in ('silver','bronze')))) then
        raise exception 'A finished draw or a draw with ranking points or linked plates cannot reopen' using errcode='40001';
    end if;

    select array_agg(m.id order by m.id),jsonb_agg(to_jsonb(m) order by m.id)
        into match_ids,previous_matches from public.draw_matches m where m.draw_id=p_draw;
    select coalesce(array_agg(e.id),'{}'),coalesce(jsonb_agg(to_jsonb(e)-'snapshot' order by e.id),'[]')
        into entry_ids,previous_entries from public.draw_entries e where e.draw_id=p_draw;
    select coalesce(array_agg(g.id),'{}'),coalesce(jsonb_agg(to_jsonb(g) order by g.id),'[]')
        into group_ids,previous_groups from public.draw_groups g where g.draw_id=p_draw;
    if match_ids is null or cardinality(entry_ids)<2 or exists (
        select from public.draw_matches m where m.draw_id=p_draw and (
            m.actual_start is not null or m.actual_finish is not null or m.americano_fixture_key is not null
            or m.result_summary is not null or m.loser_entry_id is not null
            or (draw_row.format<>'knockout' and m.stage<>'group')
            or not (
                (m.status in ('pending','scheduled') and m.result_type is null and m.winner_entry_id is null)
                or (draw_row.format='knockout' and m.stage='knockout' and m.round_number=1
                    and m.status='walkover' and m.result_type is not distinct from 'walkover'
                    and num_nonnulls(m.entry_one_id,m.entry_two_id)=1
                    and m.winner_entry_id is not distinct from coalesce(m.entry_one_id,m.entry_two_id)
                    and num_nonnulls(m.court_name,m.scheduled_start,m.scheduled_end)=0)
            )
            or exists (select from public.draw_match_sets s where s.match_id=m.id)
            or exists (select from public.draw_match_audit a where a.match_id=m.id
                and a.action in ('score_recorded','score_corrected','status_changed','entry_replaced'))
        )
    ) or exists (
        select from public.draw_standings s where s.draw_id=p_draw and s.played<>0
    ) then
        raise exception 'A draw can only reopen before any match starts or receives a result' using errcode='40001';
    end if;
    if exists (
        select from public.draw_matches m where m.draw_id=p_draw and
            (m.is_featured or m.not_before is not null or m.match_duration_minutes is not null
                or nullif(btrim(m.notes),'') is not null)
    ) then
        raise exception 'Clear the custom match settings before reopening this draw' using errcode='40001';
    end if;

    -- Guard both directions, including archived draws and their child rows.
    -- The next reviewed save is allowed to replace only this draw's matches.
    if exists (
        select from public.draw_matches m where
            (m.draw_id<>p_draw and (m.winner_to_match_id=any(match_ids) or m.loser_to_match_id=any(match_ids)
                or m.group_id=any(group_ids) or m.entry_one_id=any(entry_ids)
                or m.entry_two_id=any(entry_ids) or m.winner_entry_id=any(entry_ids)
                or m.loser_entry_id=any(entry_ids)))
            or (m.draw_id=p_draw and exists (
                select from unnest(array[m.winner_to_match_id,m.loser_to_match_id]) route(id)
                where route.id is not null and not route.id=any(match_ids)))
    ) or exists (
        select from public.draw_entries e where
            (e.draw_id<>p_draw and e.group_id=any(group_ids))
            or (e.draw_id=p_draw and e.group_id is not null and not e.group_id=any(group_ids))
    ) or exists (
        select from public.draw_matches m where m.draw_id=p_draw and
            ((m.group_id is not null and not m.group_id=any(group_ids)) or exists (
                select from unnest(array[m.entry_one_id,m.entry_two_id,m.winner_entry_id]) e(id)
                where e.id is not null and not e.id=any(entry_ids)))
    ) or exists (
        select from public.draw_standings s where s.draw_id<>p_draw
            and (s.entry_id=any(entry_ids) or s.group_id=any(group_ids))
    ) then
        raise exception 'This draw has fixtures or teams linked to another bracket' using errcode='40001';
    end if;

    if p_timetable.event_id is not null and (
        jsonb_typeof(p_timetable.assignments) is distinct from 'object'
        or jsonb_typeof(p_timetable.published_assignments) is distinct from 'object'
        or jsonb_typeof(p_timetable.fixtures) is distinct from 'array'
        or (p_timetable.published_assignments<>'{}' and p_timetable.published_revision is null)
    ) then
        raise exception 'Review the current court plan before reopening this draw' using errcode='40001';
    end if;
    if draw_row.format='group_knockout' and p_timetable.event_id is not null then
        select coalesce(array_agg(p_draw::text||':future:'||f.key),'{}') into future_keys
        from jsonb_object_keys(private.tm_fixed_schedule_future_groups(
            p_draw,draw_row.scoring_rules,draw_row.group_count,draw_row.advancers_per_group)) f(key);
    end if;
    booking_keys := array(select id::text from unnest(match_ids) m(id)) || future_keys;

    -- A removed one-match booking may leave a fixture identity, and a private
    -- pin need not write one yet. Trust real match ownership and generated
    -- future identities, while declining any conflicting stored ownership.
    if exists (
        select from jsonb_array_elements(p_timetable.fixtures) f(fixture)
        where ((f.fixture->>'id')=any(booking_keys) and f.fixture->>'draw_id' is distinct from p_draw::text)
            or (f.fixture->>'draw_id'=p_draw::text and not coalesce((f.fixture->>'id')=any(booking_keys),false))
            or (starts_with(f.fixture->>'id',p_draw::text||':future:') and not (f.fixture->>'id')=any(future_keys))
    ) or exists (
        select from jsonb_object_keys(p_timetable.assignments||p_timetable.published_assignments) a(key)
        where starts_with(a.key,p_draw::text||':future:') and not a.key=any(future_keys)
    ) or exists (
        select from (values (p_timetable.assignments),(p_timetable.published_assignments)) plan(assignments)
        cross join lateral jsonb_each(plan.assignments) a
        where a.key=any(booking_keys) and case
            when jsonb_typeof(a.value) is distinct from 'object'
                or nullif(btrim(a.value->>'court_name'),'') is null
                or not coalesce(pg_input_is_valid(a.value->>'scheduled_start','timestamptz'),false)
                or not coalesce(pg_input_is_valid(a.value->>'scheduled_end','timestamptz'),false) then true
            else not isfinite((a.value->>'scheduled_start')::timestamptz)
                or not isfinite((a.value->>'scheduled_end')::timestamptz)
                or (a.value->>'scheduled_end')::timestamptz<=(a.value->>'scheduled_start')::timestamptz
            end
    ) then
        raise exception 'The saved court reservations do not match this draw. Review the court plan first' using errcode='40001';
    end if;
    if exists (
        select from public.draw_matches m
        cross join lateral (select p_timetable.published_assignments->m.id::text as slot) b
        where m.draw_id=p_draw and (
            (m.court_name,m.scheduled_start,m.scheduled_end) is distinct from
                (b.slot->>'court_name',(b.slot->>'scheduled_start')::timestamptz,(b.slot->>'scheduled_end')::timestamptz)
            or (m.status='scheduled' and b.slot is null)
            or (m.status='walkover' and (
                p_timetable.assignments ? m.id::text or p_timetable.published_assignments ? m.id::text))
        )
    ) then
        raise exception 'The published court and time no longer match this draw. Review the court plan first' using errcode='40001';
    end if;

    select count(*) filter (where p_timetable.assignments ? a.key or p_timetable.published_assignments ? a.key),
        count(*) filter (where p_timetable.published_assignments ? a.key) into booking_count,published_count
    from unnest(booking_keys) a(key);
    select coalesce(jsonb_agg(to_jsonb(a)-'actor_email' order by a.match_id,a.id),'[]') into previous_match_audit
    from public.draw_match_audit a where a.match_id=any(match_ids);

    return jsonb_build_object(
        'eventId',p_event::text,'drawId',p_draw,'matchCount',cardinality(match_ids),
        'bookingCount',booking_count,'publishedBookingCount',published_count,'bookingKeys',to_jsonb(booking_keys),
        'oldDraw',to_jsonb(draw_row),'oldGroups',previous_groups,'oldEntries',previous_entries,
        'oldMatches',previous_matches,'oldMatchAudit',previous_match_audit,
        'reviewToken',encode(sha256(convert_to(jsonb_build_array(
            p_event,p_draw,p_organisation,auth.uid(),auth.jwt()->>'session_id',
            private.tm_fixed_draw_token(p_draw),to_jsonb(confirmation),previous_match_audit,to_jsonb(p_timetable)
        )::text,'UTF8')),'hex'));
end;
$$;

create function public.tm_review_unstarted_draw_reopening(p_event bigint,p_draw uuid,p_organisation uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    timetable public.tournament_schedules;
begin
    perform private.tm_finish_event_scope(p_event,p_organisation);
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event;
    return private.tm_unstarted_draw_reopening_snapshot(p_event,p_draw,p_organisation,timetable)
        - array['bookingKeys','oldDraw','oldGroups','oldEntries','oldMatches','oldMatchAudit'];
end;
$$;

create function public.tm_reopen_unstarted_draw(
    p_event bigint,p_draw uuid,p_organisation uuid,p_token text,p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    timetable public.tournament_schedules;
    reviewed_division uuid;
    snapshot jsonb;
    keys text[];
    remaining_fixtures jsonb;
    previous_assignments jsonb;
    previous_published_assignments jsonb;
    previous_source_current boolean;
    changed_at timestamptz := clock_timestamp();
    reason text := regexp_replace(coalesce(p_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
begin
    perform private.tm_finish_event_scope(p_event,p_organisation);
    if length(reason) not between 1 and 500 then
        raise exception 'Enter a reason for reopening this draw' using errcode='22023';
    end if;
    perform private.tm_fixed_schedule_lock_event(p_event);
    perform private.tm_finish_event_lock(p_event,p_organisation);
    perform private.tm_fixed_schedule_lock_inputs(p_event);
    select d.division_id into reviewed_division from public.draws d where d.id=p_draw and d.event_id=p_event;
    if not found then
        raise exception 'Choose the exact 4M main draw for this tournament' using errcode='42501';
    end if;
    -- Take exclusive child locks so a concurrent cross-draw reference cannot
    -- be introduced while reviewing. The common event locks pin the draw,
    -- fixtures, event settings and all schedule writers until commit.
    perform 1 from public.tournament_confirmations c
        where c.event_id=p_event and c.division_id=reviewed_division for update nowait;
    perform 1 from public.draw_groups g where g.draw_id=p_draw order by g.id for update nowait;
    perform 1 from public.draw_entries e where e.draw_id=p_draw order by e.id for update nowait;
    perform 1 from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
        where m.draw_id=p_draw order by s.match_id,s.set_number for share of s nowait;
    perform 1 from public.draw_match_audit a join public.draw_matches m on m.id=a.match_id
        where m.draw_id=p_draw order by a.match_id,a.id for share of a nowait;
    select s.* into timetable from public.tournament_schedules s where s.event_id=p_event for update nowait;
    snapshot:=private.tm_unstarted_draw_reopening_snapshot(p_event,p_draw,p_organisation,timetable);
    if p_token is distinct from snapshot->>'reviewToken' then
        raise exception 'The draw or court plan changed. Review reopening again' using errcode='40001';
    end if;

    select array_agg(k.key) into keys from jsonb_array_elements_text(snapshot->'bookingKeys') k(key);
    previous_source_current:=timetable.source_fingerprint=public.tm_source_fingerprint(p_event);
    select coalesce(jsonb_object_agg(a.key,a.value),'{}') into previous_assignments
        from jsonb_each(timetable.assignments) a where a.key=any(keys);
    select coalesce(jsonb_object_agg(a.key,a.value),'{}') into previous_published_assignments
        from jsonb_each(timetable.published_assignments) a where a.key=any(keys);

    update public.draws d set status='draft',published_at=null,updated_at=changed_at
        where d.id=p_draw and d.event_id=p_event and d.division_id=reviewed_division;
    update public.draw_matches m set status='pending',court_name=null,
        scheduled_start=null,scheduled_end=null,updated_at=changed_at
        where m.draw_id=p_draw and (m.status='scheduled'
            or num_nonnulls(m.court_name,m.scheduled_start,m.scheduled_end)>0);
    update public.tournament_confirmations c set revision=c.revision+1,updated_by=auth.uid()
        where c.event_id=p_event and c.division_id=reviewed_division;

    if timetable.event_id is not null then
        select coalesce(jsonb_agg(f.fixture order by f.position),'[]') into remaining_fixtures
        from jsonb_array_elements(timetable.fixtures) with ordinality f(fixture,position)
        where (f.fixture->>'draw_id') is distinct from p_draw::text;
        update public.tournament_schedules s
        set assignments=s.assignments-keys,published_assignments=s.published_assignments-keys,
            fixtures=remaining_fixtures,status='draft',revision=s.revision+1,
            source_fingerprint=case when previous_source_current then public.tm_source_fingerprint(p_event)
                else s.source_fingerprint end,updated_at=changed_at,updated_by=auth.uid()
        where s.event_id=p_event and (previous_assignments<>'{}' or previous_published_assignments<>'{}'
            or remaining_fixtures is distinct from s.fixtures);
    end if;
    perform public.tm_log(p_event,'draw.reopened',jsonb_build_object(
        'draw_id',p_draw,'division_id',reviewed_division,'organisation_id',p_organisation,'reason',reason,
        'previous_draw',snapshot->'oldDraw','previous_groups',snapshot->'oldGroups',
        'previous_entries',snapshot->'oldEntries','previous_matches',snapshot->'oldMatches',
        'previous_match_audit',snapshot->'oldMatchAudit',
        'previous_assignments',previous_assignments,'previous_published_assignments',previous_published_assignments,
        'booking_count',snapshot->'bookingCount','published_booking_count',snapshot->'publishedBookingCount'));
    return (snapshot-array['bookingKeys','oldDraw','oldGroups','oldEntries','oldMatches','oldMatchAudit','reviewToken'])
        || jsonb_build_object('reopened',true);
exception when lock_not_available then
    raise exception 'The tournament is being updated. Review reopening again' using errcode='40001';
end;
$$;

revoke all on function private.tm_unstarted_draw_reopening_snapshot(bigint,uuid,uuid,public.tournament_schedules),
    public.tm_review_unstarted_draw_reopening(bigint,uuid,uuid),
    public.tm_reopen_unstarted_draw(bigint,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.tm_review_unstarted_draw_reopening(bigint,uuid,uuid),
    public.tm_reopen_unstarted_draw(bigint,uuid,uuid,text,text) to authenticated;

notify pgrst,'reload schema';
