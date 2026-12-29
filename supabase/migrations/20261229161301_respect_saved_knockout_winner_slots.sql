-- Keep review and confirmation on the same planner, including its existing
-- eligibility, placement, points, receipt and unlinked-player checks.
set local lock_timeout = '3s';

do $migration$
declare
  planner regprocedure := 'private.plan_admin_native_ranking_awards(uuid,jsonb,boolean)'::regprocedure;
  definition text := pg_get_functiondef(planner);
  original text := $old$    select 1 from public.draw_matches m
    join public.draw_matches next on next.draw_id=p_draw and next.stage='knockout'
      and next.round_number=m.round_number+1 and next.bracket_position=(m.bracket_position+1)/2
    where m.draw_id=p_draw and m.stage='knockout' and (
      m.winner_entry_id is distinct from case when m.bracket_position%2=1 then next.entry_one_id else next.entry_two_id end
      or (m.winner_to_match_id is not null and (m.winner_to_match_id,m.winner_to_slot)
        is distinct from (next.id,case when m.bracket_position%2=1 then 1 else 2 end))
    )$old$;
  replacement text := $new$    select 1 from public.draw_matches m
    join public.draw_matches next on next.draw_id=p_draw and next.stage='knockout'
      and next.round_number=m.round_number+1 and next.bracket_position=(m.bracket_position+1)/2
    -- A saved draw can reverse the sides of a match. Only unlinked legacy
    -- matches infer the destination side from the bracket position.
    cross join lateral (select case when m.winner_to_match_id is null
      then case when m.bracket_position%2=1 then 1 else 2 end
      else m.winner_to_slot end as slot) route
    where m.draw_id=p_draw and m.stage='knockout'
    group by next.id
    having count(*)<>2 or count(distinct route.slot)<>2 or bool_or(
      (m.winner_to_match_id is null) <> (m.winner_to_slot is null)
      or (m.winner_to_match_id is not null and m.winner_to_match_id<>next.id)
      or route.slot not in (1,2)
      or m.winner_entry_id is distinct from case route.slot when 1 then next.entry_one_id else next.entry_two_id end
    )$new$;
begin
  if cardinality(string_to_array(definition,original)) <> 2 then
    raise exception 'Expected exactly one knockout advancement check in %', planner;
  end if;
  execute replace(definition,original,replacement);
end $migration$;
