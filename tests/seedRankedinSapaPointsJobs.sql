\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_sapa_points_jobs_test' or to_regclass('public.players') is not null then
    raise exception 'Use the empty disposable fourm_sapa_points_jobs_test database';
  end if;
end $$;
begin;
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create table public.players(id bigint primary key,rankedin_id text,approved boolean,account_type text,listed boolean);
create view public.players_public as select id from public.players where listed;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../supabase/migrations/20261202150000_seed_rankedin_sapa_points_jobs.sql

insert into public.players values
  (1,'r000000101',true,'player',true),(2,'R000000103',true,'player',false),
  (3,'R000000104',true,'player',true),(4,'R000000104',true,'player',true),
  (5,'R000000105',false,'player',false);
insert into private.rankedin_history_jobs(job_key,kind,args) values ('points:existing-linked','points','{"player_id":"R000000103"}');

create function pg_temp.cohort() returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('providerId',id,'participantId',participant,'name','Player '||rank,
    'rank',rank,'points',100.25-rank,'change',null) order by rank)
  from (values ('R000000101','101',1),('R000000102','102',2),('R000000103','103',3),
    ('R000000104','104',4),('R000000105','105',5)) a(id,participant,rank)
$$;

set local role service_role;
select public.publish_sapa_main_ranking_edition('men',date '2026-11-23',5,pg_temp.cohort());
do $$begin
  if public.rankedin_history_seed_sapa_points() is distinct from '{"eligible":3,"queued":3,"retired":0}'::jsonb
    then raise exception 'Initial seeding did not create exactly the published eligible jobs'; end if;
end $$;
do $$begin
  if public.rankedin_history_seed_sapa_points() is distinct from '{"eligible":3,"queued":0,"retired":0}'::jsonb
    then raise exception 'Reseeding the same edition changed jobs'; end if;
end $$;
reset role;

do $$begin
  if exists (select 1 from private.rankedin_history_jobs where job_key like 'points:published-sapa:%'
    and args->>'provider_id' in ('R000000103','R000000104')) then raise exception 'Private or ambiguous player was queued'; end if;
  if not exists (select 1 from private.rankedin_history_jobs where job_key='points:published-sapa:R000000102:102:82'
    and args is not distinct from '{"provider_id":"R000000102","participant_id":"102","age_group":82,"ranking_id":"15809",
      "edition":"2026-11-23","rank":2,"points":98.25}'::jsonb) then raise exception 'Unlinked player job was not bound to the cohort'; end if;
  if has_function_privilege('anon','public.rankedin_history_seed_sapa_points()','EXECUTE')
    or has_function_privilege('authenticated','public.rankedin_history_seed_sapa_points()','EXECUTE')
    then raise exception 'A client can seed the private worker queue'; end if;
end $$;

update private.rankedin_history_jobs set lease_id=gen_random_uuid(),lease_until=now()+interval '10 minutes',
  cursor_data='{"skip":100}' where job_key='points:published-sapa:R000000102:102:82';
update public.players set listed=false where id=1;

set local role service_role;
select public.publish_sapa_main_ranking_edition('men',date '2026-11-30',5,pg_temp.cohort());
do $$begin
  if public.rankedin_history_seed_sapa_points() is distinct from '{"eligible":2,"queued":1,"retired":1}'::jsonb
    then raise exception 'Next edition interrupted a lease or failed to retire a now-private job'; end if;
end $$;
reset role;

do $$begin
  if not exists (select 1 from private.rankedin_history_jobs where job_key='points:published-sapa:R000000102:102:82'
    and args->>'edition'='2026-11-23' and cursor_data->>'skip'='100' and lease_id is not null)
    then raise exception 'The next edition changed an active leased job'; end if;
  if not exists (select 1 from private.rankedin_history_jobs where job_key='points:published-sapa:R000000101:101:82'
    and not enabled and issue='unverified_sapa_main_scope')
    then raise exception 'A newly hidden player remained eligible for archival'; end if;
  if not exists (select 1 from private.rankedin_history_jobs where job_key='points:existing-linked' and enabled)
    then raise exception 'The new seeder touched the existing linked-player jobs'; end if;
end $$;

update private.rankedin_history_jobs set lease_until=now()-interval '1 minute'
  where job_key='points:published-sapa:R000000102:102:82';
update public.players set listed=true where id=1;
set local role service_role;
do $$begin
  if public.rankedin_history_seed_sapa_points() is distinct from '{"eligible":3,"queued":2,"retired":0}'::jsonb
    then raise exception 'An expired lease or restored profile did not resume in the current edition'; end if;
end $$;
reset role;
do $$begin
  if not exists (select 1 from private.rankedin_history_jobs where job_key='points:published-sapa:R000000102:102:82'
    and args->>'edition'='2026-11-30' and cursor_data='{}' and lease_id is null)
    then raise exception 'The restored job kept a partial cursor from the older edition'; end if;
end $$;
rollback;
