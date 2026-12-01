create function private.tm_schedule_has_draft_draws(p_event bigint) returns boolean
language sql stable set search_path = '' as $$
    select exists (
        select 1 from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
        where d.event_id=p_event and d.status='draft' and v.is_active
    );
$$;

-- The same readiness gate powers the organiser's checklist and private saves.
create function private.tm_private_schedule_blockers(p_event bigint) returns jsonb
language sql stable set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('divisionId',v.id,'reason',blocked.reason) order by v.sort_order,v.id)
        filter(where blocked.reason is not null),'[]')
    from public.tournament_divisions v
    left join public.draws d on d.event_id=v.event_id and d.division_id=v.id and d.draw_kind='main'
        and d.status in ('draft','published','in_progress','completed')
    left join public.tournament_confirmations c on c.event_id=v.event_id and c.division_id=v.id
    cross join lateral (select case
        when d.id is null then 'missing-draw'
        when exists (select 1 from public.draws other where other.event_id=v.event_id and other.division_id=v.id
            and other.id<>d.id and other.status='draft') then 'publish-other-draw'
        when d.status<>'draft' then null
        when exists (select 1 from private.host_rotation_draft_schedules plan where plan.draw_id=d.id) then 'review-rotation-courts'
        when c.players_confirmed_at is null or c.format_confirmed_at is null
            or (d.format<>'americano' and c.seeds_confirmed_at is null)
            or c.players_fingerprint is distinct from public.tm_player_fingerprint(v.id)
            or d.scoring_rules->>'preparation_revision' is distinct from c.revision::text
            or d.format is distinct from case when c.configuration->>'format'='team_americano' then 'americano' else c.configuration->>'format' end
            or not exists (select 1 from public.draw_matches m where m.draw_id=d.id) then 'refresh-draft'
    end reason) blocked
    where v.event_id=p_event and v.is_active;
$$;

-- Allow the existing exact fingerprint to be carried forward only across a
-- checked draw publication whose entire scheduling input is otherwise unchanged.
create function private.tm_draw_publication_schedule_inputs(p_event bigint,p_draw uuid) returns text
language sql stable set search_path = '' as $$
    select md5(jsonb_build_array(
        (select jsonb_agg(case when d.id=p_draw then to_jsonb(d)-array['status','published_at','updated_at']
            else to_jsonb(d) end order by d.id) from public.draws d where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(e) order by e.id) from public.draw_entries e join public.draws d on d.id=e.draw_id where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(g) order by g.id) from public.draw_groups g join public.draws d on d.id=g.draw_id where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r where r.event_id=p_event),
        (select jsonb_agg(to_jsonb(c) order by c.division_id) from public.tournament_confirmations c where c.event_id=p_event),
        (select jsonb_agg(to_jsonb(v) order by v.id) from public.tournament_divisions v where v.event_id=p_event),
        (select jsonb_agg(to_jsonb(p) order by p.play_date) from public.event_play_days p where p.event_id=p_event),
        (select settings from public.tournament_workspace where event_id=p_event)
    )::text);
$$;

revoke all on function private.tm_schedule_has_draft_draws(bigint), private.tm_private_schedule_blockers(bigint),
    private.tm_draw_publication_schedule_inputs(bigint,uuid) from public,anon,authenticated,service_role;

create or replace function public.tm_snapshot(p_event bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
    with reviewed as materialized (select private.tm_review_snapshot(p_event,null::uuid) snapshot)
    select case
        when not (snapshot->'capabilities' ? 'schedule') then snapshot
        when snapshot->'capabilities' ? 'draws' then snapshot || jsonb_build_object(
            'automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event),
            'privateSchedulePlanning',true,'privateScheduleBlockers',private.tm_private_schedule_blockers(p_event))
        when private.tm_schedule_has_draft_draws(p_event) then jsonb_set(snapshot,'{schedule}','null'::jsonb)
        else snapshot || jsonb_build_object('automaticPlacementRoutes',private.tm_automatic_placement_routes(p_event))
    end from reviewed;
$$;

create function private.tm_validate_schedule(p_event bigint,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb,p_allow_drafts boolean)
returns void language plpgsql set search_path = public as $$
#variable_conflict use_column
DECLARE a record; b record; m public.draw_matches; d public.draws; day public.event_play_days; start_at timestamptz; end_at timestamptz; court integer; rest interval; player_keys text[]; other_keys text[]; fixture jsonb; graph jsonb; planned jsonb:='{}'; prefix text; automatic_slots jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.tournament_divisions WHERE event_id=p_event AND is_active) THEN RAISE EXCEPTION 'Add active divisions first'; END IF;
 IF private.tm_schedule_has_draft_draws(p_event) AND NOT p_allow_drafts THEN
  RAISE EXCEPTION 'Publish every active division draw before scheduling';
 END IF;
 IF private.tm_private_schedule_blockers(p_event)<>'[]'::jsonb THEN
  IF p_allow_drafts THEN RAISE EXCEPTION 'Save a current draw for every active division before planning courts'; END IF;
  RAISE EXCEPTION 'Publish every active division draw before scheduling';
 END IF;
 IF jsonb_typeof(p_assignments) IS DISTINCT FROM 'object' OR (p_settings->>'rest')::integer<0 THEN RAISE EXCEPTION 'Invalid schedule'; END IF;
 rest:=make_interval(mins=>GREATEST(COALESCE((p_settings->>'rest')::integer,10),COALESCE((SELECT max(minimum_break_minutes) FROM public.event_play_days WHERE event_id=p_event AND is_active),0)));
 automatic_slots:=private.tm_automatic_placement_routes(p_event);
 IF EXISTS(SELECT 1 FROM public.draw_matches m JOIN public.draws d ON d.id=m.draw_id JOIN public.tournament_divisions v ON v.id=d.division_id WHERE d.event_id=p_event AND v.is_active AND d.status<>'archived' AND m.status IN('pending','scheduled','in_progress') AND NOT p_assignments?m.id::text AND NOT automatic_slots?m.id::text) THEN RAISE EXCEPTION 'Every active match needs a court and time'; END IF;
 IF jsonb_typeof(p_fixtures) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Review the current tournament fixtures'; END IF;
 FOR d IN SELECT dd.* FROM public.draws dd JOIN public.tournament_divisions v ON v.id=dd.division_id AND v.event_id=dd.event_id
   WHERE dd.event_id=p_event AND v.is_active AND dd.format='group_knockout' AND dd.status<>'archived'
   AND NOT EXISTS(SELECT 1 FROM public.draw_matches m WHERE m.draw_id=dd.id AND m.stage='knockout') LOOP
   graph:=private.tm_future_group_elimination(d.id,d.scoring_rules,d.group_count,d.advancers_per_group);
   prefix:=d.id::text||':future:';
   IF EXISTS(SELECT 1 FROM jsonb_each(graph) f WHERE (f.value->>'entry_count')::integer=2
       AND (NOT p_assignments ? (prefix||f.key) OR
           (SELECT count(*) FROM jsonb_array_elements(p_fixtures) row WHERE row->>'id'=prefix||f.key AND row->>'draw_id'=d.id::text)<>1))
   THEN RAISE EXCEPTION 'Reserve the exact elimination and placement rounds before publication'; END IF;
   SELECT planned||coalesce(jsonb_object_agg(prefix||f.key,f.value),'{}') INTO planned
       FROM jsonb_each(graph) f WHERE (f.value->>'entry_count')::integer=2;
 END LOOP;
 FOR a IN SELECT * FROM jsonb_each(p_assignments) LOOP
  start_at:=(a.value->>'scheduled_start')::timestamptz; end_at:=(a.value->>'scheduled_end')::timestamptz;
  IF start_at IS NULL OR end_at IS NULL OR end_at<=start_at THEN RAISE EXCEPTION 'Invalid match times'; END IF;
  SELECT * INTO day FROM public.event_play_days WHERE event_id=p_event AND is_active AND NOT COALESCE(is_removed,false) AND play_date=(start_at AT TIME ZONE 'Africa/Johannesburg')::date;
  court:=substring(a.value->>'court_name' FROM '^Court ([0-9]+)$')::integer;
  IF day.id IS NULL OR court IS NULL OR court<1 OR court>day.courts_count OR start_at<((day.play_date+day.start_time) AT TIME ZONE 'Africa/Johannesburg') OR end_at>((day.play_date+day.end_time) AT TIME ZONE 'Africa/Johannesburg') THEN RAISE EXCEPTION 'A booking is outside court availability'; END IF;
  IF position(':future:' IN a.key)>0 THEN
   SELECT * INTO d FROM public.draws WHERE id=split_part(a.key,':',1)::uuid AND event_id=p_event AND format='group_knockout';
   IF d.id IS NULL THEN RAISE EXCEPTION 'Unknown provisional fixture'; END IF;
   fixture:=planned->a.key;
   IF fixture IS NULL THEN RAISE EXCEPTION 'Unknown or unplayable provisional fixture'; END IF;
   prefix:=d.id::text||':future:';
   IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(fixture->'predecessors') f(key)
        WHERE (p_assignments->(prefix||f.key)->>'scheduled_end')::timestamptz+rest>start_at)
      OR EXISTS(SELECT 1 FROM public.draw_matches m WHERE m.draw_id=d.id AND m.stage='group'
        AND m.status NOT IN ('completed','walkover','retired','cancelled') AND (
           NOT p_assignments ? m.id::text OR (p_assignments->m.id::text->>'scheduled_end')::timestamptz+rest>start_at))
   THEN RAISE EXCEPTION 'A predecessor must finish and leave enough rest'; END IF;
   SELECT COALESCE(array_agg(DISTINCT k),'{}') INTO player_keys FROM public.draw_matches mm CROSS JOIN LATERAL unnest(public.tm_match_players(mm.id)) k WHERE mm.draw_id=d.id;
  ELSE
   SELECT mm.* INTO m FROM public.draw_matches mm JOIN public.draws dd ON dd.id=mm.draw_id WHERE mm.id=a.key::uuid AND dd.event_id=p_event;
   IF m.id IS NULL THEN RAISE EXCEPTION 'Unknown match'; END IF;
   SELECT * INTO d FROM public.draws WHERE id=m.draw_id;
   IF m.status NOT IN('pending','scheduled') AND (m.scheduled_start IS DISTINCT FROM start_at OR m.scheduled_end IS DISTINCT FROM end_at OR m.court_name IS DISTINCT FROM a.value->>'court_name') THEN RAISE EXCEPTION 'Started or resolved matches cannot be moved'; END IF;
   IF m.not_before IS NOT NULL AND start_at<m.not_before THEN RAISE EXCEPTION 'Match scheduled before its earliest start'; END IF;
   IF m.match_duration_minutes IS NOT NULL AND end_at-start_at<make_interval(mins=>m.match_duration_minutes) THEN RAISE EXCEPTION 'Match duration is too short'; END IF;
   player_keys:=public.tm_match_players(m.id);
   IF EXISTS(SELECT 1 FROM public.draw_matches f
      CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(automatic_slots->f.id::text,jsonb_build_array(f.id))) dependency(id)
      JOIN public.draw_matches earlier ON earlier.id=dependency.id::uuid AND earlier.draw_id=m.draw_id
      WHERE f.draw_id=m.draw_id AND (f.winner_to_match_id=m.id OR f.loser_to_match_id=m.id)
      AND earlier.status NOT IN('completed','walkover','retired','cancelled')
      AND (NOT p_assignments?earlier.id::text OR (p_assignments->earlier.id::text->>'scheduled_end')::timestamptz+rest>start_at))
   THEN RAISE EXCEPTION 'A predecessor must finish and leave enough rest'; END IF;
  END IF;
  IF jsonb_array_length(COALESCE(p_settings->'divisionDays'->d.division_id::text,'[]'))>0 AND NOT (p_settings->'divisionDays'->d.division_id::text)?day.play_date::text THEN RAISE EXCEPTION 'Division cannot play on this day'; END IF;
  FOR b IN SELECT * FROM jsonb_each(p_assignments) WHERE key>a.key LOOP
   IF position(':future:' IN b.key)>0 THEN
    SELECT COALESCE(array_agg(DISTINCT k),'{}') INTO other_keys FROM public.draw_matches mm CROSS JOIN LATERAL unnest(public.tm_match_players(mm.id)) k WHERE mm.draw_id=split_part(b.key,':',1)::uuid;
   ELSE other_keys:=public.tm_match_players(b.key::uuid); END IF;
   IF a.value->>'court_name'=b.value->>'court_name' AND start_at<(b.value->>'scheduled_end')::timestamptz AND end_at>(b.value->>'scheduled_start')::timestamptz THEN RAISE EXCEPTION 'Court overlap'; END IF;
   IF player_keys && other_keys AND start_at<(b.value->>'scheduled_end')::timestamptz+rest AND end_at+rest>(b.value->>'scheduled_start')::timestamptz THEN RAISE EXCEPTION 'Player clash or insufficient rest'; END IF;
  END LOOP;
 END LOOP;
END $$;


revoke all on function private.tm_validate_schedule(bigint,jsonb,jsonb,jsonb,boolean) from public,anon,authenticated,service_role;

-- The unchanged publication endpoint still uses this strict validator.
create or replace function public.tm_validate_schedule(p_event bigint,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb)
returns void language sql security definer set search_path = '' as $$
    select private.tm_validate_schedule(p_event,p_assignments,p_fixtures,p_settings,false);
$$;

CREATE OR REPLACE FUNCTION public.tm_save_schedule(p_event bigint,p_expected integer,p_source text,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
#variable_conflict use_column
DECLARE s public.tournament_schedules; allow_drafts boolean;
BEGIN
 PERFORM public.tm_require(p_event,'schedule');
 PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
 allow_drafts:='draws'=ANY(public.tm_capabilities(p_event));
 -- A zero-revision retry must not expose a private plan to schedule-only staff.
 IF NOT allow_drafts AND private.tm_schedule_has_draft_draws(p_event) THEN
  RAISE EXCEPTION 'Publish every active division draw before scheduling';
 END IF;
 SELECT * INTO s FROM public.tournament_schedules WHERE event_id=p_event FOR UPDATE;
 IF p_expected=0 AND s.event_id IS NOT NULL THEN RETURN to_jsonb(s); END IF;
 IF COALESCE(s.revision,0)<>p_expected OR p_source IS DISTINCT FROM public.tm_source_fingerprint(p_event) THEN RAISE EXCEPTION 'The tournament changed. Reload and review the schedule.'; END IF;
 PERFORM private.tm_validate_schedule(p_event,p_assignments,p_fixtures,p_settings,allow_drafts);
 INSERT INTO public.tournament_schedules(event_id,source_fingerprint,assignments,fixtures,settings,updated_by) VALUES(p_event,p_source,p_assignments,p_fixtures,p_settings,auth.uid())
 ON CONFLICT(event_id) DO UPDATE SET source_fingerprint=p_source,assignments=p_assignments,fixtures=p_fixtures,settings=p_settings,status='draft',revision=tournament_schedules.revision+1,updated_at=clock_timestamp(),updated_by=auth.uid() RETURNING * INTO s;
 PERFORM public.tm_log(p_event,'schedule.draft_saved',jsonb_build_object('revision',s.revision)); RETURN to_jsonb(s);
END $$;

create or replace function private.tm_review_publish_draw(p_event bigint,p_draw uuid,p_expected timestamptz, p_host_organisation uuid) returns void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
#variable_conflict use_column
DECLARE d public.draws; c public.tournament_confirmations; bookings jsonb; planned_division uuid; previous_source text; previous_inputs text;
BEGIN
 IF p_host_organisation IS NULL THEN PERFORM public.tm_require(p_event,'draws'); END IF; PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
 SELECT x.division_id INTO planned_division FROM public.draws x
 JOIN private.host_rotation_draft_schedules p ON p.draw_id=x.id WHERE x.id=p_draw AND x.event_id=p_event;
 IF planned_division IS NOT NULL THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(planned_division::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
 END IF;
 SELECT * INTO d FROM public.draws WHERE id=p_draw AND event_id=p_event FOR UPDATE;
 IF d.id IS NULL OR d.status<>'draft' OR d.updated_at IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Draw changed. Reload and preview again'; END IF;
 SELECT * INTO c FROM public.tournament_confirmations WHERE division_id=d.division_id;
 IF c.players_confirmed_at IS NULL OR c.format_confirmed_at IS NULL OR c.players_fingerprint IS DISTINCT FROM public.tm_player_fingerprint(d.division_id) OR (d.format<>'americano' AND c.seeds_confirmed_at IS NULL) THEN RAISE EXCEPTION 'Preparation needs confirmation'; END IF;
 IF (d.scoring_rules->>'preparation_revision')::integer IS DISTINCT FROM c.revision THEN RAISE EXCEPTION 'Preparation changed. Generate and save a fresh preview'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.draw_matches WHERE draw_id=d.id) THEN RAISE EXCEPTION 'Generate a draw first'; END IF;
 IF planned_division IS NULL THEN
  SELECT s.source_fingerprint,private.tm_draw_publication_schedule_inputs(p_event,p_draw) INTO previous_source,previous_inputs
  FROM public.tournament_schedules s WHERE s.event_id=p_event AND s.status='draft'
   AND s.source_fingerprint=public.tm_source_fingerprint(p_event);
 END IF;
 IF planned_division IS NOT NULL THEN
  bookings:=private.tm_validate_rotation_draft_schedule(p_event,d.id);
  PERFORM private.tm_project_rotation_courts(d.id,bookings);
 END IF;
 UPDATE public.draws SET status='published',published_at=now(),updated_at=clock_timestamp() WHERE id=d.id;
 IF previous_source IS NOT NULL THEN
  UPDATE public.tournament_schedules SET source_fingerprint=public.tm_source_fingerprint(p_event),updated_at=clock_timestamp()
  WHERE event_id=p_event AND status='draft' AND source_fingerprint=previous_source
   AND previous_inputs=private.tm_draw_publication_schedule_inputs(p_event,p_draw)
   AND EXISTS(SELECT 1 FROM public.draws WHERE id=p_draw AND event_id=p_event AND status='published');
 END IF;
 IF planned_division IS NOT NULL THEN
  DELETE FROM private.host_rotation_draft_schedules WHERE draw_id=d.id;
  PERFORM public.tm_log(p_event,'rotation.draft_courts_published',jsonb_build_object('draw_id',d.id,'matches',jsonb_array_length(bookings)));
 END IF;
 PERFORM public.tm_log(p_event,'draw.published',jsonb_build_object('division_id',d.division_id));
END $$;
