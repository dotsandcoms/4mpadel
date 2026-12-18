select set_config('fourm.staging_checkout_before', :'staging_checkout_before', true) as staging_checkout_snapshot \gset

do $verify$
declare
  relation regclass;
begin
  if pg_temp.staging_checkout_existing_data() is distinct from current_setting('fourm.staging_checkout_before')::jsonb
    or exists (select from public.calendar where paystack_subaccount_checkout is distinct from false)
    or exists (select from private.event_checkout_holds)
    or exists (select from private.event_checkout_security_quotes)
    or exists (select from private.native_checkout_references) then
    raise exception 'The checkout package changed existing data or created rehearsal transactions.' using errcode='55000';
  end if;

  foreach relation in array array[
    'private.event_checkout_policy'::regclass,'private.event_checkout_holds'::regclass,
    'private.security_release_state'::regclass,'private.event_checkout_security_quotes'::regclass,
    'private.native_checkout_references'::regclass
  ] loop
    if not (select relrowsecurity from pg_class where oid=relation)
      or exists (select from pg_roles r where r.rolname in ('anon','authenticated','service_role')
        and (has_any_column_privilege(r.oid,relation,'SELECT,INSERT,UPDATE,REFERENCES')
          or has_table_privilege(r.oid,relation,'DELETE,TRUNCATE,TRIGGER'))) then
      raise exception 'An internal checkout table has unexpected API access.' using errcode='55000';
    end if;
  end loop;
end
$verify$;

notify pgrst,'reload schema';
commit;
