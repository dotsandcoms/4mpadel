\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';

select current_database()='postgres' and :'DBNAME'='postgres'
  and ((:'HOST'='db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER'='postgres')
    or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER'='postgres.cefmzkwabdqqoagxhekc'))
  and coalesce((select ssl from pg_catalog.pg_stat_ssl where pid=pg_backend_pid()),false)
  as group_qualification_staging_target \gset
\if :group_qualification_staging_target
\else
do $$ begin raise exception 'Use the verified isolated 4M Staging database over TLS' using errcode='55000'; end $$;
\endif

set local fourm.rehearsal_target = 'isolated-staging';
