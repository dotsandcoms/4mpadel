-- A public Quick Event can use the same reviewed division and tournament
-- confirmations. Do not widen the shared gates for assigned scorers, court
-- changes, reopening draws, linked plates or settlement.
-- Keep the installed actor, session, organisation and locking checks intact.
do $quick_confirmation$
declare
    edit record;
    definition text;
begin
    for edit in select * from (values
        ('private.tm_finish_public_tournament(public.calendar)'::regprocedure,
         'private.tm_finish_public_tournament(', 'private.tm_confirmation_event(',
         ' and event.is_quick_event is not true', '', 1),
        ('private.tm_finish_event_scope(bigint,uuid)'::regprocedure,
         'private.tm_finish_event_scope(', 'private.tm_confirmation_scope(',
         'private.tm_finish_public_tournament(event)', 'private.tm_confirmation_event(event)', 1),
        ('private.tm_finish_event_lock(bigint,uuid)'::regprocedure,
         'private.tm_finish_event_lock(', 'private.tm_confirmation_lock(',
         'private.tm_finish_event_scope(', 'private.tm_confirmation_scope(', 2)
    ) helpers(routine, original_name, new_name, original, replacement, occurrences) loop
        definition := pg_get_functiondef(edit.routine);
        if cardinality(string_to_array(definition, edit.original_name)) <> 2
            or cardinality(string_to_array(definition, edit.original)) <> edit.occurrences + 1 then
            raise exception 'Review the installed confirmation dependency %', edit.routine using errcode='55000';
        end if;
        execute replace(replace(definition, edit.original_name, edit.new_name), edit.original, edit.replacement);
    end loop;
    revoke all on function private.tm_confirmation_event(public.calendar),
        private.tm_confirmation_scope(bigint,uuid), private.tm_confirmation_lock(bigint,uuid)
        from public, anon, authenticated, service_role;

    -- Opt in only the review, its receipt and the existing post-confirmation
    -- readers. Suppress the legacy division alert so players hear from the
    -- finish trigger once, after the organiser explicitly confirms.
    for edit in select * from (values
        ('private.tm_review_or_finalise_division(bigint,uuid,uuid,text)'::regprocedure,
         'private.tm_finish_event_scope(', 'private.tm_confirmation_scope('),
        ('private.tm_review_or_finalise_division(bigint,uuid,uuid,text)'::regprocedure,
         'private.tm_finish_event_lock(', 'private.tm_confirmation_lock('),
        ('private.tm_tournament_finish_status(bigint)'::regprocedure,
         'private.tm_finish_public_tournament(', 'private.tm_confirmation_event('),
        ('public.tm_review_tournament_finish(bigint,uuid)'::regprocedure,
         'private.tm_finish_event_scope(', 'private.tm_confirmation_scope('),
        ('public.tm_finish_reviewed_tournament(bigint,uuid,text)'::regprocedure,
         'private.tm_finish_event_lock(', 'private.tm_confirmation_lock('),
        ('public.tm_rankings_handoff_status(bigint,uuid)'::regprocedure,
         'private.tm_finish_event_scope(p_event,p_organisation)', 'private.tm_confirmation_scope(p_event,p_organisation)'),
        ('public.notify_tournament_finalisation()'::regprocedure,
         'private.tm_finish_public_tournament(', 'private.tm_confirmation_event('),
        ('private.queue_tournament_results()'::regprocedure,
         'private.tm_finish_public_tournament(', 'private.tm_confirmation_event('),
        ('private.tournament_result_summary(bigint)'::regprocedure,
         'private.tm_finish_public_tournament(', 'private.tm_confirmation_event(')
    ) changes(routine, original, replacement) loop
        definition := pg_get_functiondef(edit.routine);
        if cardinality(string_to_array(definition, edit.original)) <> 2 then
            raise exception 'Review the installed confirmation caller %', edit.routine using errcode='55000';
        end if;
        execute replace(definition, edit.original, edit.replacement);
    end loop;
end $quick_confirmation$;
