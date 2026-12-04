-- Event messaging uses the existing event-manager assignment. Keep step-up
-- verification for moderation and for the separate private messaging APIs.
do $migration$
declare
  patch record;
  definition text;
  matches integer;
begin
  for patch in
    select * from (values
      ('messaging.require_manager(bigint)',
        chr(10) || $old$  if auth.jwt()->>'aal' is distinct from 'aal2' then raise exception 'Verify your account with two-factor authentication to manage event messages.' using errcode='42501'; end if;$old$,
        '', 1),
      ('messaging.event_directory(text)',
        chr(10) || $old$  if auth.jwt()->>'aal' is distinct from 'aal2' then raise exception 'Verify your account with two-factor authentication.' using errcode='42501'; end if;$old$,
        '', 1),
      ('messaging.api_before_groups(text,jsonb)',
        $old$elsif p_action in ('pause','pin','remove','approve','entrants','reports','resolve_report') then
    perform messaging.require_manager(c.event_id);$old$,
        $new$elsif p_action in ('pause','pin','remove','approve','entrants','reports','resolve_report') then
    perform messaging.require_manager(c.event_id);
    if auth.jwt()->>'aal' is distinct from 'aal2' then
      raise exception 'Verify your account with two-factor authentication to moderate event messages.' using errcode='42501';
    end if;$new$, 1),
      ('messaging.can_read_before_groups(uuid,uuid)',
        $old$ and auth.jwt()->>'aal'='aal2'$old$, '', 1),
      ('messaging.visible_before_groups(uuid,uuid)',
        $old$ and auth.jwt()->>'aal'='aal2'$old$, '', 2),
      ('messaging.conversation_json_before_groups(uuid,uuid)',
        $old$ and auth.jwt()->>'aal'='aal2'$old$, '', 1),
      ('messaging.capture_sender_role()',
        $old$ and auth.jwt()->>'aal'='aal2'$old$, '', 1)
    ) as changes(signature, old_clause, new_clause, expected_matches)
  loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    matches := (length(definition) - length(replace(definition, patch.old_clause, ''))) / length(patch.old_clause);
    if matches <> patch.expected_matches then
      raise exception 'Unexpected event messaging function definition for %', patch.signature;
    end if;
    execute replace(definition, patch.old_clause, patch.new_clause);
  end loop;
end $migration$;
