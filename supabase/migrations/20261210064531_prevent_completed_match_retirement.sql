-- Apply the same outcome rule to reviewed fixed-pair scoring and Current Admin.
-- Their existing validators count only completed sets and also handle set totals.
do $completed_match_retirement$
declare
  signature text;
  definition text;
  anchor constant text:=$old$ ELSE
  winner:=(p_result->>'winner')::uuid;$old$;
  guarded constant text:=$new$ ELSE
  IF kind='retirement' AND greatest(summary[1],summary[2])>=target THEN
   RAISE EXCEPTION 'These scores already decide the match. Choose Played to save the result.' USING ERRCODE='22023';
  END IF;
  winner:=(p_result->>'winner')::uuid;$new$;
begin
  foreach signature in array array[
    'private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)',
    'public.native_record_draw_result(uuid,timestamptz,jsonb)'
  ] loop
    definition:=pg_get_functiondef(to_regprocedure(signature));
    if definition is null or length(definition)-length(replace(definition,anchor,''))<>length(anchor) then
      raise exception 'Could not identify the retirement outcome check in %',signature using errcode='55000';
    end if;
    execute replace(definition,anchor,guarded);
  end loop;
end;
$completed_match_retirement$;
