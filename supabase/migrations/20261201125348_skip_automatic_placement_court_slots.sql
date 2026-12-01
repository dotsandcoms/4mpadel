-- Derive court-free placement paths from the stored bracket. Missing or
-- ambiguous feeds leave their fixtures subject to normal schedule validation.
create function private.tm_automatic_placement_routes(p_event bigint) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    fixture record;
    known jsonb := '{}';
    automatic jsonb := '{}';
    one_count integer;
    two_count integer;
    entrants integer;
    predecessors jsonb;
begin
    for fixture in
        with scoped as materialized (
            select m.*,one.id is not null has_one,two.id is not null has_two
            from public.draw_matches m
            join public.draws d on d.id=m.draw_id and d.event_id=p_event and d.draw_kind='main'
                and d.format in ('knockout','group_knockout') and d.status<>'archived'
            join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id and v.is_active
            left join public.draw_entries one on one.id=m.entry_one_id and one.draw_id=m.draw_id
            left join public.draw_entries two on two.id=m.entry_two_id and two.draw_id=m.draw_id
            where m.stage in ('knockout','placement')
        ), inbound as (
            select target.id,count(*) feed_count,
                bool_and(source.draw_id=target.draw_id and source.round_number<target.round_number and route.slot in (1,2)
                    and source.stage in ('knockout','placement')) valid,
                jsonb_agg(jsonb_build_object('id',source.id,'needed',route.needed)) filter(where route.slot=1)->0 one_source,
                jsonb_agg(jsonb_build_object('id',source.id,'needed',route.needed)) filter(where route.slot=2)->0 two_source
            from public.draw_matches source
            cross join lateral (values (source.winner_to_match_id,source.winner_to_slot,1),
                (source.loser_to_match_id,source.loser_to_slot,2)) route(target,slot,needed)
            join scoped target on target.id=route.target
            group by target.id
        )
        select m.*,coalesce(f.feed_count,0) feed_count,f.valid,f.one_source,f.two_source
        from scoped m left join inbound f on f.id=m.id
        order by m.round_number,m.id
    loop
        if (fixture.entry_one_id is not null and not fixture.has_one)
            or (fixture.entry_two_id is not null and not fixture.has_two)
            or (fixture.has_one and fixture.entry_one_id=fixture.entry_two_id) then continue; end if;
        if fixture.stage='knockout' and fixture.round_number=1 and fixture.feed_count=0 then
            if fixture.has_one and fixture.has_two then entrants:=2;
            elsif fixture.has_one<>fixture.has_two and fixture.status='walkover' and fixture.result_type='walkover'
                and fixture.winner_entry_id=coalesce(fixture.entry_one_id,fixture.entry_two_id)
                and fixture.loser_entry_id is null then entrants:=1;
            else continue;
            end if;
        elsif fixture.feed_count=2 and fixture.valid and fixture.one_source is not null and fixture.two_source is not null
            and fixture.one_source->>'id'<>fixture.two_source->>'id' then
            one_count:=(known->>(fixture.one_source->>'id'))::integer;
            two_count:=(known->>(fixture.two_source->>'id'))::integer;
            if one_count is null or two_count is null then continue; end if;
            one_count:=(one_count >= (fixture.one_source->>'needed')::integer)::integer;
            two_count:=(two_count >= (fixture.two_source->>'needed')::integer)::integer;
            if (fixture.has_one and one_count=0) or (fixture.has_two and two_count=0) then continue; end if;
            entrants:=one_count+two_count;
        else continue;
        end if;
        if (entrants=0 and fixture.winner_entry_id is not null)
            or (entrants<2 and fixture.loser_entry_id is not null) then continue; end if;
        known:=known||jsonb_build_object(fixture.id,entrants);
        if fixture.stage='placement' and entrants<2 and fixture.status='pending' and fixture.result_type is null
            and fixture.scheduled_start is null and fixture.scheduled_end is null
            and fixture.actual_start is null and fixture.actual_finish is null
            and fixture.winner_entry_id is null and fixture.loser_entry_id is null then
            select coalesce(jsonb_agg(distinct dependency.id order by dependency.id),'[]') into predecessors
            from unnest(array[fixture.one_source->>'id',fixture.two_source->>'id']) feeder(id)
            cross join lateral jsonb_array_elements_text(coalesce(automatic->feeder.id,jsonb_build_array(feeder.id))) dependency(id);
            automatic:=automatic||jsonb_build_object(fixture.id,predecessors);
        end if;
    end loop;
    return automatic;
end;
$$;

revoke all on function private.tm_automatic_placement_routes(bigint) from public,anon,authenticated,service_role;

-- An earlier client still submits a full schedule. A newer client only omits
-- slots when the currently connected database has independently proved them.
create or replace function public.tm_snapshot(p_event bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
    with reviewed as materialized (select private.tm_review_snapshot(p_event,null::uuid) snapshot)
    select snapshot || case when snapshot->'capabilities' ? 'schedule'
        then jsonb_build_object('automaticPlacementRoutes', private.tm_automatic_placement_routes(p_event))
        else '{}'::jsonb end
    from reviewed;
$$;

CREATE OR REPLACE FUNCTION public.tm_validate_schedule(p_event bigint,p_assignments jsonb,p_fixtures jsonb,p_settings jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
#variable_conflict use_column
DECLARE a record; b record; m public.draw_matches; d public.draws; day public.event_play_days; start_at timestamptz; end_at timestamptz; court integer; rest interval; player_keys text[]; other_keys text[]; fixture jsonb; graph jsonb; planned jsonb:='{}'; prefix text; automatic_slots jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.tournament_divisions WHERE event_id=p_event AND is_active) THEN RAISE EXCEPTION 'Add active divisions first'; END IF;
 IF EXISTS(SELECT 1 FROM public.tournament_divisions v WHERE event_id=p_event AND is_active AND NOT EXISTS(SELECT 1 FROM public.draws d WHERE d.division_id=v.id AND draw_kind='main' AND status IN('published','in_progress','completed'))) OR EXISTS(SELECT 1 FROM public.draws d JOIN public.tournament_divisions v ON v.id=d.division_id WHERE d.event_id=p_event AND v.is_active AND d.status='draft') THEN RAISE EXCEPTION 'Publish every active division draw before scheduling'; END IF;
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
