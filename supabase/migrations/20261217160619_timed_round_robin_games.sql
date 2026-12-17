-- Extend the round-format contract without changing existing draws or permissions.
-- Keep the same one-row score storage in both Admin result writers.
do $timed_games$
declare
    change record;
    definition text;
    original text;
    -- Only project reviewed round settings to results staff, never arbitrary JSON.
    timed_rule constant text := $rule$when %1$s->>'group'='timed_games_30' then
                %2$s and %1$s - 'courts' = '{"group":"timed_games_30"}'::jsonb
                and (not (%1$s ? 'courts') or (
                    (%1$s->'courts')::text ~ '^\[[1-9][0-9]{0,3}, [1-9][0-9]{0,3}\]$'
                    and %1$s#>>'{courts,0}' <> %1$s#>>'{courts,1}'))
            $rule$;
    payload_rule constant text := format(timed_rule,$arg$(p_payload->'match_format')$arg$,
        $arg$p_payload @> '{"format":"group_only","groups":1}'::jsonb$arg$);
    draw_rule constant text := format(timed_rule,$arg$(d.scoring_rules->'match_format')$arg$,
        $arg$d.format='group_only' and d.draw_kind='main' and d.group_count=1$arg$);
    score_change record;
begin
    -- Apply only to the exact reviewed definitions, including the redacted staff snapshot.
    for change in select * from (values
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
            $anchor$when (p_payload->'match_format') = '"invitational"'::jsonb$anchor$, payload_rule),
        ('private.tm_fixed_draw_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
            $anchor$when (p_payload->'match_format') = '"invitational"'::jsonb$anchor$, payload_rule),
        ('public.tm_snapshot(bigint)'::regprocedure,
            $anchor$when (d.scoring_rules->'match_format') = '"invitational"'::jsonb$anchor$, draw_rule),
        ('private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)'::regprocedure,
            $anchor$when (d.scoring_rules->'match_format') = '"invitational"'::jsonb$anchor$, draw_rule),
        ('public.native_record_draw_result(uuid,timestamptz,jsonb)'::regprocedure,
            $anchor$when (d.scoring_rules->'match_format') = '"invitational"'::jsonb$anchor$, draw_rule),
        ('public.tm_refresh_standings(uuid)'::regprocedure,
            $anchor$EXISTS (SELECT 1 FROM private.tournament_group_tie_decisions WHERE draw_id=p_draw)$anchor$,
            $rule$EXISTS (SELECT FROM public.draws WHERE id=p_draw AND format='group_only'
    AND scoring_rules#>>'{match_format,group}'='timed_games_30') OR $rule$)
    ) as changes(proc,anchor,addition) loop
        original:=pg_get_functiondef(change.proc);
        definition:=original;
        if strpos(definition,change.addition||change.anchor)=0 then
            if length(definition)-length(replace(definition,change.anchor,''))<>length(change.anchor) then
                raise exception 'Unexpected round-format definition in %', change.proc;
            end if;
            definition:=replace(definition,change.anchor,change.addition||change.anchor);
        end if;
        if change.proc in ('private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)'::regprocedure,
                           'public.native_record_draw_result(uuid,timestamptz,jsonb)'::regprocedure) then
            for score_change in select * from (values
                ('games_target integer; complete boolean;', 'games_target integer; timed boolean:=false; complete boolean;'),
                ($old$WHEN 'first_to_3' THEN games_target:=3;$old$,
                 $new$WHEN 'timed_games_30' THEN
     timed:=true;
     IF kind='played' AND jsonb_array_length(p_result->'sets')<>1 THEN
      RAISE EXCEPTION 'Enter the game scores for both teams';
     END IF;
    WHEN 'first_to_3' THEN games_target:=3;$new$),
                ('complete:=CASE WHEN games_target IS NOT NULL THEN',
                 $new$IF timed AND kind='played' AND a=b
    AND ((p_result->>'winner')::uuid IS NULL OR (p_result->>'winner')::uuid NOT IN (m.entry_one_id,m.entry_two_id)) THEN
   RAISE EXCEPTION 'Choose the golden point winner. No draws are allowed.';
  END IF;
  IF timed AND s->>'tiebreak' IS NOT NULL THEN
   RAISE EXCEPTION 'Enter games only, without set tiebreak points.';
  END IF;
  complete:=CASE WHEN timed THEN kind='played' WHEN games_target IS NOT NULL THEN$new$),
                ('IF complete THEN IF a>b THEN wins[1]:=wins[1]+1;',
                 $new$IF complete THEN IF a>b OR (timed AND a=b AND (p_result->>'winner')::uuid=m.entry_one_id) THEN wins[1]:=wins[1]+1;$new$),
                ('CASE WHEN games_target IS NOT NULL THEN hi<games_target',
                 'CASE WHEN timed THEN true WHEN games_target IS NOT NULL THEN hi<games_target')
            ) as edits(anchor,replacement) loop
                if strpos(definition,score_change.replacement)>0 then continue; end if;
                if length(definition)-length(replace(definition,score_change.anchor,''))<>length(score_change.anchor) then
                    raise exception 'Unexpected score validation in % at %',change.proc,score_change.anchor;
                end if;
                definition:=replace(definition,score_change.anchor,score_change.replacement);
            end loop;
        end if;
        if definition is distinct from original then execute definition; end if;
    end loop;
end;
$timed_games$;

-- For timed matches, narrow ties by game difference before checking a direct
-- meeting. Unresolved cohorts go to the existing organiser tie review. The
-- ordinary set-based ranking keys remain unchanged for every other format.
do $timed_standings$
declare
    original text := pg_get_functiondef('private.tm_group_rank_rows(uuid)'::regprocedure);
    definition text := original;
    change record;
begin
    for change in select * from (values
        ($old$when s.is_match_tiebreak or ($old$,
         $new$when d.format='group_only' and d.scoring_rules#>>'{match_format,group}'='timed_games_30' then false
                    when s.is_match_tiebreak or ($new$),
        ($old$), with_head_to_head as ($old$,
         $new$), ranking_keys as (
        select t.*,case when timed then gf-ga else 0 end priority_games,
            case when timed then 0 else sf-sa end set_margin,
            case when timed then 0 else gf end total_games
        from totals t cross join (
            select format='group_only' and scoring_rules#>>'{match_format,group}'='timed_games_30' as timed
            from public.draws where id=p_draw
        ) rules
    ), with_head_to_head as ($new$),
        ('from totals o where o.group_id=t.group_id and o.won=t.won',
         'from ranking_keys o where o.group_id=t.group_id and o.won=t.won and o.priority_games=t.priority_games'),
        ('join totals o on o.group_id=t.group_id and o.won=t.won',
         'join ranking_keys o on o.group_id=t.group_id and o.won=t.won and o.priority_games=t.priority_games'),
        ($old$from totals t
    )$old$, $new$from ranking_keys t
    )$new$),
        ('won desc,h2h desc,sf-sa desc,gf-ga desc,gf desc,seed_number',
         'won desc,priority_games desc,h2h desc,set_margin desc,gf-ga desc,total_games desc,seed_number'),
        ('group_id,won,h2h,sf-sa,gf-ga,gf order by id',
         'group_id,won,priority_games,h2h,set_margin,gf-ga,total_games order by id')
    ) as edits(anchor,replacement) loop
        if strpos(definition,change.replacement)>0 then continue; end if;
        if length(definition)-length(replace(definition,change.anchor,''))<>length(change.anchor) then
            raise exception 'Unexpected group standings definition at %',change.anchor;
        end if;
        definition:=replace(definition,change.anchor,change.replacement);
    end loop;
    if definition is distinct from original then execute definition; end if;
end;
$timed_standings$;

-- A two-court booking can use venue numbers other than 1 and 2. Only map
-- courts for a single active timed draw. Preserve all time and clash checks.
create or replace function private.tm_timed_courts(p_event bigint)
returns jsonb language sql stable set search_path='' as $$
    select case when count(*)=1 then (jsonb_agg(d.scoring_rules#>'{match_format,courts}')
        filter (where d.format='group_only' and d.draw_kind='main' and d.group_count=1
            and d.scoring_rules#>>'{match_format,group}'='timed_games_30'
            and (d.scoring_rules#>'{match_format,courts}')::text ~ '^\[[1-9][0-9]{0,3}, [1-9][0-9]{0,3}\]$'
            and d.scoring_rules#>>'{match_format,courts,0}' <> d.scoring_rules#>>'{match_format,courts,1}'))->0 end
    from public.draws d where d.event_id=p_event and d.status<>'archived'
$$;
revoke all on function private.tm_timed_courts(bigint) from public,anon,authenticated,service_role;

do $timed_courts$
declare
    change record;
    definition text;
begin
    for change in select * from (values
        ('private.tm_fixed_schedule_validate(bigint,jsonb,jsonb,boolean)'::regprocedure,
         'court not between 1 and day.courts_count',
         $new$(case when private.tm_timed_courts(p_event) is not null
                then day.courts_count<>2 or not (private.tm_timed_courts(p_event) @> to_jsonb(court))
                  or assignment.value->>'court_name' <> 'Court '||court
                else court not between 1 and day.courts_count end)$new$),
        ('private.tm_fixed_schedule_validate(bigint,jsonb,jsonb,boolean)'::regprocedure,
         'if match_row.match_duration_minutes is not null',
         $new$if draw_row.format='group_only' and draw_row.scoring_rules#>>'{match_format,group}'='timed_games_30'
                and finishes-starts<>interval '30 minutes' then
                raise exception 'Timed game bookings must last 30 minutes';
            end if;
            if match_row.match_duration_minutes is not null$new$),
        ('private.tm_fixed_schedule_save_availability(public.calendar,integer,text,jsonb,jsonb)'::regprocedure,
         $old$substring(m.court_name from '^Court ([0-9]{1,4})$')::integer > p.courts_count$old$,
         $new$case when private.tm_timed_courts(p_event.id) is not null
                then p.courts_count<>2 or not (private.tm_timed_courts(p_event.id)
                    @> to_jsonb(substring(m.court_name from '^Court ([0-9]{1,4})$')::integer))
                else substring(m.court_name from '^Court ([0-9]{1,4})$')::integer > p.courts_count end$new$)
    ) as edits(proc,anchor,replacement) loop
        definition:=pg_get_functiondef(change.proc);
        if strpos(definition,change.replacement)>0 then continue; end if;
        if length(definition)-length(replace(definition,change.anchor,''))<>length(change.anchor) then
            raise exception 'Unexpected booking validation in %',change.proc;
        end if;
        execute replace(definition,change.anchor,change.replacement);
    end loop;
end;
$timed_courts$;
