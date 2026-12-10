-- Add set totals only when a completed fixed-pair result has no detailed sets.
-- Keep the existing state shape, detailed-score hashes and Americano scores.
do $summary_only_match_revisions$
declare
  definition text:=pg_get_functiondef(to_regprocedure('public.notification_match_state(uuid)'));
  original constant text:=$old$coalesce(jsonb_agg(jsonb_build_array(entry_one_games,entry_two_games) ORDER BY set_number),'[]')$old$;
  replacement constant text:=$new$coalesce(jsonb_agg(jsonb_build_array(entry_one_games,entry_two_games) ORDER BY set_number),
   CASE WHEN m.status IN ('completed','retired') AND m.result_summary IS NOT NULL
     THEN jsonb_build_array(m.result_summary) END,'[]'::jsonb)$new$;
begin
  if definition is null or length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Could not identify the installed fixed-pair notification score' using errcode='55000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tournament-notifications',0));
  execute replace(definition,original,replacement);

  -- Existing completed scores are a baseline, not a new correction. Carry
  -- forward only valid queued result revisions and retain their delivery IDs.
  with baselines as (
    update public.notification_match_snapshots s
    set state=jsonb_set(s.state,'{scores}',jsonb_build_array(m.result_summary),false)
    from public.draw_matches m
    where s.match_id=m.id and m.americano_fixture_key is null and m.result_summary is not null
      and m.status in ('completed','retired') and s.state->>'status' in ('completed','retired')
      and s.state->'scores'='[]'::jsonb
      and not exists(select from public.draw_match_sets ds where ds.match_id=m.id)
    returning s.match_id,s.state,
      md5(jsonb_set(s.state,'{scores}','[]'::jsonb,false)::text) old_revision,md5(s.state::text) new_revision
  ), preserved_jobs as (
    update public.tournament_notification_jobs j
    set revision=b.new_revision,
      fired_revision=case when j.fired_revision=j.revision then b.new_revision else j.fired_revision end,
      data=j.data||jsonb_build_object('state',b.new_revision)
    from baselines b
    where j.topic='match-update:'||b.match_id and j.data->>'match_id'=b.match_id::text
      and j.type in ('result_confirmed','result_corrected') and j.active and j.expires_at>now()
      and j.revision=b.old_revision and j.data->>'state'=b.old_revision
      and b.state=public.notification_match_state(b.match_id)
      and (j.fired_revision is distinct from j.revision or exists (
        select from public.push_outbox o where o.id=j.outbox_id and o.status='pending' and not o.obsolete
          and o.expires_at>now() and o.data->>'revision'=b.old_revision and o.data->>'state'=b.old_revision
      ))
    returning j.outbox_id,b.old_revision,b.new_revision
  )
  update public.push_outbox o set data=o.data||jsonb_build_object('state',j.new_revision,'revision',j.new_revision)
  from preserved_jobs j
  where o.id=j.outbox_id and o.status='pending' and not o.obsolete and o.expires_at>now()
    and o.data->>'revision'=j.old_revision and o.data->>'state'=j.old_revision;
end;
$summary_only_match_revisions$;
