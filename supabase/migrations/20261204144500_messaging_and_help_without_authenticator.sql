-- Keep the signed-in actor, event scope and support role checks.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in
    select * from (values
      ('messaging.api_before_groups(text,jsonb)',
        $old$auth.jwt()->>'aal' is distinct from 'aal2' or not (public.is_super_admin(auth.email())$old$,
        'not (public.is_super_admin(auth.email())'),
      ('messaging.api_before_groups(text,jsonb)',
        $old$    if auth.jwt()->>'aal' is distinct from 'aal2' then
      raise exception 'Verify your account with two-factor authentication to moderate event messages.' using errcode='42501';
    end if;$old$, ''),
      ('private.help_staff(bigint)',
        $old$auth.jwt()->>'aal'='aal2' and$old$, 'auth.uid() is not null and'),
      ('private.help_api(text,jsonb)',
        $old$elsif auth.jwt()->>'aal'='aal2' then$old$, 'else'),
      ('private.help_api(text,jsonb)',
        $old$private.help_can_staff() and auth.jwt()->>'aal' is distinct from 'aal2'$old$, 'false'),
      ('private.help_api(text,jsonb)',
        $old$staff_list and auth.jwt()->>'aal' is distinct from 'aal2' then raise exception 'Verify your authenticator to manage help requests.'$old$,
        $new$staff_list and not private.help_can_staff() then raise exception 'This help request is unavailable to your account.'$new$)
    ) as changes(signature, old_clause, new_clause)
  loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    if (length(definition)-length(replace(definition,patch.old_clause,'')))/length(patch.old_clause) <> 1 then
      raise exception 'Unexpected messaging or help function definition for %',patch.signature;
    end if;
    execute replace(definition,patch.old_clause,patch.new_clause);
  end loop;
end $migration$;
