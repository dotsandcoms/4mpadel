-- A removed public booking keeps its match active but leaves the time and court pending.
do $removed_match_booking$
declare
  definition text:=pg_get_functiondef(to_regprocedure('public.refresh_tournament_notifications()'));
  original constant text:=$old$       IF (state->'start',state->'court') IS DISTINCT FROM (old_state->'start',old_state->'court') AND at_time IS NOT NULL THEN$old$;
  replacement constant text:=$new$       IF at_time IS NULL AND nullif(old_state->>'start','') IS NOT NULL THEN
        kind:='schedule_changed';
        body:='The booking for '||coalesce(m.round_label,'your match')||' at '||label||' was removed. The new time and court are to be confirmed.';
       ELSIF (state->'start',state->'court') IS DISTINCT FROM (old_state->'start',old_state->'court') AND at_time IS NOT NULL THEN$new$;
begin
  if definition is null or length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Could not identify the installed published-booking notification check' using errcode='55000';
  end if;
  execute replace(definition,original,replacement);
end;
$removed_match_booking$;
