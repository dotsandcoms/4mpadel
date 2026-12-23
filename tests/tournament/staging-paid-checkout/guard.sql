\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'fourm_staging_paid_checkout_test'
    or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture', true) is distinct from 'on'
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or to_regclass('public.payments') is not null then
    raise exception 'Use an empty socket-only fourm_staging_paid_checkout_test database.';
  end if;
end $$;
