\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';
set local fourm.rehearsal_target = 'isolated-staging';

select current_database()='postgres' and :'DBNAME'='postgres'
  and ((:'HOST'='db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER'='postgres')
    or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER'='postgres.cefmzkwabdqqoagxhekc'))
  or (current_database()='fourm_staging_paid_checkout_test' and inet_server_addr() is null
    and current_setting('fourm.disposable_fixture',true)='on') as paid_install_target \gset
\if :paid_install_target
\else
do $$ begin raise exception 'Use the verified isolated Staging project.' using errcode='55000'; end $$;
\endif

do $$ begin
  if not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or to_regclass('private.staging_fixed_pair_forward_events') is not null
    or to_regprocedure('public.tm_host_fixed_draw_preparation(uuid,bigint,text,jsonb)') is not null
    or to_regprocedure('public.tm_host_fixed_court_schedule(uuid,bigint,text,jsonb)') is not null
    or to_regprocedure('private.tm_staging_opt_in_scorer(bigint)') is not null then
    raise exception 'Check the isolated Staging install state before applying this package.' using errcode='55000';
  end if;
end $$;
