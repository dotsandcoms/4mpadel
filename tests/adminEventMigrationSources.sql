\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_admin_event_migration_sources_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_admin_event_migration_sources_test database';
  end if;
end $$;
begin;
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create table public.calendar (
  id bigint primary key,rankedin_id text,rankedin_url text,is_visible boolean default true,is_league boolean,
  is_quick_event boolean,registration_access text,sanction_status text, event_status text,
  start_date date default '2026-10-11',end_date date default '2026-10-18',is_manual boolean
);
create table public.draws (event_id bigint,status text);
create schema private;
create function private.public_fixture_timestamp(p_value text) returns timestamptz language sql immutable strict
as $$ select p_value::timestamptz $$;
create function public.get_public_native_team_league_with_pools(bigint) returns jsonb language sql stable as $$
  select case when $1=9 then '{"state":"published"}'::jsonb end
$$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql

do $$begin
  if private.admin_migration_event_link(null,'https://www.rankedin.com/en/tournament/75314/nationals',false,false)
     is distinct from '{"providerId":"75314","eventType":"tournament","conflict":false}'::jsonb
    or private.admin_migration_event_link('940','https://rankedin.com/en/teamleague/940?pool=12616',true,false)
     is distinct from '{"providerId":"940","eventType":"team_league","conflict":false}'::jsonb
    or private.admin_migration_event_link('77','https://www.rankedin.com/en/clubleague/77',true,false)->>'eventType'<>'club_league'
    or private.admin_migration_event_link(null,null,false,true)
     is distinct from '{"providerId":null,"eventType":"quick_event","conflict":false}'::jsonb then
      raise exception 'A valid source was classified incorrectly';
  end if;
  if private.admin_migration_event_link('75000','https://www.rankedin.com/en/tournament/75314',false,false)->>'conflict' is distinct from 'true'
    or private.admin_migration_event_link('75314','https://rankedin.com.example.test/en/tournament/75314',false,false)->>'conflict' is distinct from 'true'
    or private.admin_migration_event_link(null,'https://www.rankedin.com/en/teamleague/940',false,false)->>'conflict' is distinct from 'true'
    or private.admin_migration_event_link('9223372036854775808',null,false,false)->>'conflict' is distinct from 'true' then
      raise exception 'An ambiguous or unsafe source was accepted';
  end if;
  if has_function_privilege('anon','private.admin_migration_archive_target(bigint)','EXECUTE')
    or has_function_privilege('authenticated','private.admin_migration_archive_target(bigint)','EXECUTE') then
      raise exception 'Private source helpers are exposed';
  end if;
end $$;

insert into public.calendar(id,rankedin_id,rankedin_url,is_league,is_quick_event,event_status,is_manual) values
  (1,null,'https://www.rankedin.com/en/tournament/75314/nationals',false,false,'completed',false),
  (2,'75315',null,false,false,'cancelled',false),
  (3,'75316',null,false,false,'completed',true),
  (4,'75317',null,false,true,'completed',false),
  (5,'75','https://www.rankedin.com/en/clubleague/75/test',true,false,'completed',false),
  (6,'75318',null,false,false,'active',false),
  (7,'75319',null,false,false,'completed',false),
  (8,'940','https://www.rankedin.com/en/teamleague/940',true,false,'completed',false),
  (9,'941','https://www.rankedin.com/en/teamleague/941',true,false,'completed',true);
update public.calendar set start_date='2035-01-01',end_date='2035-01-10' where id=6;
update public.calendar set registration_access='code' where id=7;
insert into public.draws values(3,'published');
do $$begin
  if private.admin_migration_archive_target(1) is distinct from
    '{"providerId":"75314","eventType":"tournament","kind":"tournament","key":"tournament:publication:75314",
      "args":{"event_id":"75314","event_key":"tournament:75314","publication":true}}'::jsonb
    or private.admin_migration_archive_target(8)->>'key' is distinct from 'teamleague:publication:940:12616' then
      raise exception 'A supported public archive target was not exact';
  end if;
  if exists(select 1 from unnest(array[2,3,4,5,6,7,9,987]) x where private.admin_migration_archive_target(x) is not null)
    then raise exception 'A restricted, native, unsupported or future event was queueable'; end if;
end $$;

savepoint duplicate_record;
insert into public.calendar(id,rankedin_id,is_league) values (11,'75314',false);
do $$begin
  if private.admin_migration_archive_target(1) is not null then raise exception 'Duplicate linked calendar events were queueable'; end if;
end $$;
rollback to duplicate_record;

insert into private.rankedin_history_records(kind,record_key,event_key,data) values (
  'event','published-tournament:75314','tournament:75314','{
    "version":1,"providerId":"75314","classes":[{"Id":21,"Name":"Men Main","IsPublished":true,
      "TournamentDraws":[{"Stage":0,"Strength":0}]}],
    "matches":[{"MatchResult":{"IsPlayed":true}}],"draws":[{"classId":"21","stage":0,"strength":0,"payload":[{}]}],
    "winners":[],"pointsStatus":"no-sapa"
  }'
);
do $$begin
  if private.admin_migration_archive_target(1) is null then raise exception 'A partial archive prevented a justified recapture'; end if;
end $$;
update private.rankedin_history_records set data=data||'{
  "rosterStatus":"verified","roster":[{"classId":"21","teams":[{"entryId":"4","position":1,"players":[{"name":"Public fixture player"}]}]}]
}'::jsonb where record_key='published-tournament:75314';
do $$begin
  if public.get_rankedin_event_roster(1,'75314') is null or private.admin_migration_archive_target(1) is not null
    then raise exception 'A verified complete archive could still be queued'; end if;
end $$;
update private.rankedin_history_records set data=jsonb_set(data,'{draws,0,payload}','[]'::jsonb)
  where record_key='published-tournament:75314';
do $$begin
  if private.admin_migration_archive_target(1) is null then raise exception 'An empty advertised draw blocked a required refresh'; end if;
end $$;
rollback;
