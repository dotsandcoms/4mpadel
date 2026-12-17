-- Quick Events use the same verified host, session and exact draw as other
-- tournaments. Keep the finish, ranking and court rebooking rules separate.
-- Derive private match-day helpers from the installed checks so the session,
-- permission, row locks and draw version checks stay identical.
do $upgrade$
declare
  edit record;
  definition text;
begin
  for edit in select * from (values
    ('private.tm_finish_event_scope(bigint,uuid)'::regprocedure,
     'private.tm_finish_event_scope(', 'private.tm_match_day_scope(',
     'if private.tm_finish_public_tournament(event) is distinct from true then',
     'if private.tm_finish_public_tournament(event) is distinct from true
        and not (p_organisation is not null and event.is_quick_event is true
          and private.tm_public_draw_event(event) is true) then',1),
    ('private.tm_finish_event_lock(bigint,uuid)'::regprocedure,
     'private.tm_finish_event_lock(', 'private.tm_match_day_lock(',
     'private.tm_finish_event_scope(', 'private.tm_match_day_scope(',2),
    ('private.tm_lock_native_fixed_pair_draw(uuid,bigint,uuid,timestamptz,boolean)'::regprocedure,
     'private.tm_lock_native_fixed_pair_draw(', 'private.tm_lock_match_day_draw(',
     'private.tm_finish_event_lock(p_event,p_org)', 'private.tm_match_day_lock(p_event,p_org)',1)
  ) helpers(routine,original,new_name,before_text,after_text,occurrences) loop
    definition:=pg_get_functiondef(edit.routine);
    if cardinality(string_to_array(definition,edit.original))<>2
        or cardinality(string_to_array(definition,edit.before_text))<>edit.occurrences+1 then
      raise exception 'Review the installed match day dependency %',edit.routine using errcode='55000';
    end if;
    execute replace(replace(definition,edit.original,edit.new_name),edit.before_text,edit.after_text);
  end loop;
  revoke all on function private.tm_match_day_scope(bigint,uuid), private.tm_match_day_lock(bigint,uuid),
    private.tm_lock_match_day_draw(uuid,bigint,uuid,timestamptz,boolean) from public,anon,authenticated,service_role;

  -- Only match controls, score entry and tie decisions opt in. Existing
  -- grants and the separate assigned-scorer branch are unchanged.
  for edit in select * from (values
    -- The organiser needs to see Mark draw complete for a Quick Event.
    ('private.tm_fixed_draw_snapshot(public.calendar,uuid)'::regprocedure,
      $old$'is_manual',p_event.is_manual,$old$, $new$'is_manual',p_event.is_manual,'is_quick_event',p_event.is_quick_event,$new$),
    ('public.native_manage_organisation_draw(uuid,bigint,uuid,timestamptz,text,uuid,timestamptz,jsonb)'::regprocedure,
      'private.tm_lock_native_fixed_pair_draw(p_organisation_id,p_event_id,p_draw_id,p_expected_draw)',
      'private.tm_lock_match_day_draw(p_organisation_id,p_event_id,p_draw_id,p_expected_draw,false)'),
    ('private.tm_record_native_fixed_pair_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean,boolean)'::regprocedure,
      'private.tm_lock_native_fixed_pair_draw(p_org,p_event,p_draw,p_expected_draw,p_assigned)',
      'private.tm_lock_match_day_draw(p_org,p_event,p_draw,p_expected_draw,p_assigned)'),
    ('public.tm_review_group_ties(bigint,uuid,uuid)'::regprocedure,
      'private.tm_finish_event_scope(p_event,p_organisation)','private.tm_match_day_scope(p_event,p_organisation)'),
    ('public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text)'::regprocedure,
      'private.tm_finish_event_scope(p_event,p_organisation)','private.tm_match_day_scope(p_event,p_organisation)'),
    ('public.tm_resolve_group_tie(bigint,uuid,uuid,uuid,text,uuid[],text)'::regprocedure,
      'private.tm_finish_event_lock(p_event,p_organisation)','private.tm_match_day_lock(p_event,p_organisation)'),
    -- Each qualifier has one slot per round. The graph has already verified
    -- the keys and feeders. Still reject double-booked courts and short rest
    -- between rounds, on placement routes or against existing matches.
    ('private.tm_host_group_check_published(public.draws,jsonb,jsonb,uuid[],interval,jsonb)'::regprocedure,
      $old$a.finishes>a2.starts,true
        from reserved a join reserved a2$old$,
      $new$a.finishes>a2.starts,
            not (a.key ~ ':future:r[0-9]+-m[0-9]+$' and a2.key ~ ':future:r[0-9]+-m[0-9]+$'
              and split_part(a.key,'-m',1)=split_part(a2.key,'-m',1))
        from reserved a join reserved a2$new$)
  ) edits(routine,before_text,after_text) loop
    definition:=pg_get_functiondef(edit.routine);
    if cardinality(string_to_array(definition,edit.before_text))<>2 then
      raise exception 'Review the installed match day dependency %',edit.routine using errcode='55000';
    end if;
    execute replace(definition,edit.before_text,edit.after_text);
  end loop;
end $upgrade$;
