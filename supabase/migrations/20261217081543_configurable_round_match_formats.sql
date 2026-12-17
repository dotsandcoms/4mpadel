-- Extends 20261217073636. Run this entire statement in the SQL Editor.
-- All six changes install together. Repeating the update skips installed changes.
-- No draw, confirmation or score is rewritten.
do $round_formats$
declare
    change record;
    definition text;
    updated_count integer := 0;
    -- Keep the same allowlist in both confirmation paths, the limited results
    -- snapshot and both score writers, including the security-invoker writer.
    -- %1$s is the competition format, %2$s the match_format JSON value.
    valid_rules constant text := $valid$(case
            when %2$s = '"invitational"'::jsonb then %1$s = 'group_knockout'
            when jsonb_typeof(%2$s) = 'object' then
                (case %1$s
                    when 'group_only' then %2$s ? 'group' and %2$s - 'group' = '{}'::jsonb
                    when 'knockout' then %2$s ?& array['r1','r2','r3'] and not (%2$s ? 'group')
                    when 'group_knockout' then %2$s ?& array['group','r1','r2','r3']
                    else false
                end)
                and not exists (
                    select from jsonb_each_text(%2$s) as rule
                    where (rule.key not in ('group','placement') and rule.key !~ '^r([1-9]|1[0-6])$')
                        or rule.value is null
                        or rule.value not in ('first_to_3','first_to_4','one_set','best_of_3')
                )
            else false
        end)$valid$;
    valid_draw constant text := format(valid_rules,'d.format',$arg$(d.scoring_rules->'match_format')$arg$);
    old_check constant text := $old$if p_payload ? 'match_format' and (
            not (p_payload @> '{"format":"group_knockout","match_format":"invitational","sets_to_win":1}'::jsonb)
            or coalesce(p_payload->>'match_tiebreak','false') <> 'false'
        ) then
            raise exception 'Invitational requires groups + knockout and one set without a match tiebreak'
                using errcode='22023';
        end if;$old$;
    new_check constant text := $new$if p_payload ? 'match_format' and (
            not (p_payload @> '{"sets_to_win":1}'::jsonb)
            or coalesce(p_payload->>'match_tiebreak','false') <> 'false'
            or $new$ || format(valid_rules,$arg$(p_payload->>'format')$arg$,$arg$(p_payload->'match_format')$arg$) || $new$ is not true
        ) then
            raise exception 'Choose a valid match format for each round' using errcode='22023';
        end if;$new$;
    old_route constant text := $old$d.draw_kind='main' AND d.format='group_knockout' AND d.scoring_rules->>'match_format'='invitational'$old$;
    new_route constant text := $new$d.draw_kind='main' AND d.format IN ('group_only','group_knockout','knockout') AND d.scoring_rules ? 'match_format'$new$;
    old_score constant text := 'IF ' || old_route || $old$ THEN
  IF target<>1 OR coalesce((d.scoring_rules->>'match_tiebreak')::boolean,false) THEN
   RAISE EXCEPTION 'Unsupported Invitational settings';
  END IF;
  -- Knockout round codes count backwards from the final (r1).
  games_target:=CASE WHEN m.stage='group' THEN 3 WHEN m.stage='knockout' AND m.round_code='r3' THEN 4 END;$old$;
    -- Knockout round codes count back from r1 (final). Earlier rounds and
    -- placement matches default to a full set when not explicitly configured.
    new_score constant text := 'IF ' || new_route || $new$ THEN
  IF target<>1 OR coalesce((d.scoring_rules->>'match_tiebreak')::boolean,false)
     OR $new$ || valid_draw || $new$ IS NOT TRUE THEN
   RAISE EXCEPTION 'Unsupported match format settings';
  END IF;
  IF d.scoring_rules->>'match_format'='invitational' THEN
   games_target:=CASE WHEN m.stage='group' THEN 3 WHEN m.stage='knockout' AND m.round_code='r3' THEN 4 END;
  ELSE
   CASE coalesce((d.scoring_rules->'match_format')->>(CASE WHEN m.stage='knockout' THEN m.round_code ELSE m.stage END),'one_set')
    WHEN 'first_to_3' THEN games_target:=3;
    WHEN 'first_to_4' THEN games_target:=4;
    WHEN 'one_set' THEN target:=1;
    WHEN 'best_of_3' THEN target:=2;
    ELSE RAISE EXCEPTION 'Unsupported match format for this round';
   END CASE;
  END IF;$new$;
begin
    for change in select * from (values
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure, old_check, new_check),
        ('private.tm_fixed_draw_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure, old_check, new_check),
        ('public.tm_snapshot(bigint)'::regprocedure,
            $old$case when d.scoring_rules->>'match_format'='invitational'
                then '{"match_format":"invitational"}'::jsonb else '{}'::jsonb end$old$,
            'case when ' || valid_draw || $new$
                then jsonb_build_object('match_format',d.scoring_rules->'match_format') else '{}'::jsonb end$new$),
        ('public.tm_record_result(bigint,uuid,timestamptz,jsonb)'::regprocedure,
            'ELSIF ' || old_route || ' THEN', 'ELSIF ' || new_route || ' THEN'),
        ('private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)'::regprocedure, old_score, new_score),
        ('public.native_record_draw_result(uuid,timestamptz,jsonb)'::regprocedure, old_score, new_score)
    ) as changes(proc,anchor,replacement) loop
        definition:=pg_get_functiondef(change.proc);
        if strpos(definition,change.replacement)>0 then
            continue;
        end if;
        if length(definition)-length(replace(definition,change.anchor,''))<>length(change.anchor) then
            raise exception 'Unexpected definition in %. Check that migration 20261217073636 is installed.',change.proc
                using errcode='55000';
        end if;
        execute replace(definition,change.anchor,change.replacement);
        updated_count:=updated_count+1;
    end loop;
    raise notice 'Round match formats installed. Updated % functions.',updated_count;
end;
$round_formats$;
