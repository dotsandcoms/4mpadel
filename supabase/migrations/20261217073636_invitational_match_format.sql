-- Safe to run again after manual installation in the SQL Editor.
-- Only skip a patch if the entire replacement is already present.
-- The preset uses the existing one-set storage and winner routing. Keep existing
-- draws untouched and patch only the reviewed validation/projection points.
do $invitational$
declare
    change record;
    definition text;
    signature regprocedure;
    original_definition text;
    updated_count integer := 0;
    check_preset constant text := $check$
        if p_payload ? 'match_format' and (
            not (p_payload @> '{"format":"group_knockout","match_format":"invitational","sets_to_win":1}'::jsonb)
            or coalesce(p_payload->>'match_tiebreak','false') <> 'false'
        ) then
            raise exception 'Invitational requires groups + knockout and one set without a match tiebreak'
                using errcode='22023';
        end if;
$check$;
begin
    for change in select * from (values
        -- Platform and organiser confirmation, including reviewed SAPA seeds.
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
            $old$cfg:=p_payload;$old$,
            $new$cfg:=p_payload;$new$ || check_preset),
        ('private.tm_fixed_draw_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
            $old$select jsonb_object_agg(key,value) into confirmed_configuration from jsonb_each(p_payload)
        where key in ('format','groups',$old$,
            check_preset || $new$        select jsonb_object_agg(key,value) into confirmed_configuration from jsonb_each(p_payload)
        where key in ('format','match_format','groups',$new$),
        -- Expose only the recognised preset to results-only staff.
        ('public.tm_snapshot(bigint)'::regprocedure,
            $old$jsonb_build_object('sets_to_win',d.scoring_rules->'sets_to_win'$old$,
            $new$case when d.scoring_rules->>'match_format'='invitational'
                then '{"match_format":"invitational"}'::jsonb else '{}'::jsonb end
                || jsonb_build_object('sets_to_win',d.scoring_rules->'sets_to_win'$new$),
        -- The legacy Tournament Manager sends pairs of numbers. Keep its
        -- access, start and correction checks, then use the reviewed writer.
        ('public.tm_record_result(bigint,uuid,timestamptz,jsonb)'::regprocedure,
            $old$ELSIF d.format='americano' THEN$old$,
            $new$ELSIF d.draw_kind='main' AND d.format='group_knockout' AND d.scoring_rules->>'match_format'='invitational' THEN
  IF kind NOT IN ('played','retirement','walkover') OR p_result->>'winner' IS NULL THEN
   RAISE EXCEPTION 'Choose a participating winner';
  END IF;
  PERFORM private.tm_score_store_fixed_pair(d,m,jsonb_build_object(
    'kind',kind,'winner',p_result->'winner','reason',p_result->'reason',
    'sets',coalesce((select jsonb_agg(jsonb_build_object('games',pair) order by ord)
        from jsonb_array_elements(p_result->'sets') with ordinality as scores(pair,ord)), '[]'::jsonb)));
  PERFORM public.tm_log(p_event,CASE WHEN correction THEN 'result.corrected' ELSE 'result.recorded' END,
    jsonb_build_object('match_id',m.id,'reason',p_result->>'reason'));
  RETURN;
 ELSIF d.format='americano' THEN$new$)
    ) as changes(proc,anchor,replacement) loop
        definition:=pg_get_functiondef(change.proc);
        if strpos(definition,change.replacement)>0 then
            continue;
        end if;
        if strpos(definition,'invitational')>0 then
            raise exception 'Unexpected existing Invitational rules in %',change.proc using errcode='55000';
        end if;
        if length(definition)-length(replace(definition,change.anchor,''))<>length(change.anchor) then
            raise exception 'Unexpected draw preparation or scoring definition in %',change.proc using errcode='55000';
        end if;
        execute replace(definition,change.anchor,change.replacement);
        updated_count:=updated_count+1;
    end loop;

    -- Apply the same game limits to reviewed scores and Current Admin, before
    -- their existing winner, live score, retirement and correction checks.
    foreach signature in array array[
        'private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)'::regprocedure,
        'public.native_record_draw_result(uuid,timestamptz,jsonb)'::regprocedure
    ] loop
        original_definition:=pg_get_functiondef(signature);
        definition:=original_definition;
        for change in select * from (values
            ('target integer; complete boolean;', 'target integer; games_target integer; complete boolean;'),
            ($old$IF jsonb_array_length(p_result->'sets')>target*2-1$old$,
             $new$IF d.draw_kind='main' AND d.format='group_knockout' AND d.scoring_rules->>'match_format'='invitational' THEN
  IF target<>1 OR coalesce((d.scoring_rules->>'match_tiebreak')::boolean,false) THEN
   RAISE EXCEPTION 'Unsupported Invitational settings';
  END IF;
  -- Knockout round codes count backwards from the final (r1).
  games_target:=CASE WHEN m.stage='group' THEN 3 WHEN m.stage='knockout' AND m.round_code='r3' THEN 4 END;
  IF games_target IS NOT NULL AND kind='played' AND jsonb_array_length(p_result->'sets')=0 THEN
   RAISE EXCEPTION 'Enter the game scores for both teams';
  END IF;
 END IF;
 IF jsonb_array_length(p_result->'sets')>target*2-1$new$),
            ('complete:=CASE WHEN match_tb THEN',
             'complete:=CASE WHEN games_target IS NOT NULL THEN hi=games_target AND lo<games_target WHEN match_tb THEN'),
            ('CASE WHEN match_tb THEN hi<10 OR hi-lo<2 ELSE hi<=6 END',
             'CASE WHEN games_target IS NOT NULL THEN hi<games_target WHEN match_tb THEN hi<10 OR hi-lo<2 ELSE hi<=6 END')
        ) as changes(anchor,replacement) loop
            if strpos(definition,change.replacement)>0 then
                continue;
            end if;
            if strpos(original_definition,'invitational')>0 then
                raise exception 'Unexpected existing Invitational scoring in %',signature using errcode='55000';
            end if;
            if length(definition)-length(replace(definition,change.anchor,''))<>length(change.anchor) then
                raise exception 'Unexpected score validation in % at %',signature,change.anchor using errcode='55000';
            end if;
            definition:=replace(definition,change.anchor,change.replacement);
        end loop;
        if definition is distinct from original_definition then
            execute definition;
            updated_count:=updated_count+1;
        end if;
    end loop;
    if updated_count=0 then
        raise notice 'Invitational match format is already installed. No changes made.';
    else
        raise notice 'Invitational match format installed. Updated % functions.',updated_count;
    end if;
end;
$invitational$;
