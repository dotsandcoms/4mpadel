\set ON_ERROR_STOP on
begin;

do $$
begin
  if current_database() <> 'fourm_kit_kat_archive_test' or
    exists (select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use the empty disposable Kit Kat archive database';
  end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql

create temporary table before_reader as
select pg_get_functiondef('public.rankedin_history_claim()'::regprocedure) as claim_definition;

\ir ../supabase/migrations/20261209115030_serve_verified_kit_kat_league_archive.sql

do $$
begin
  if (select claim_definition from before_reader) is distinct from pg_get_functiondef('public.rankedin_history_claim()'::regprocedure)
    or exists (select from private.rankedin_history_jobs)
    or exists (select from private.rankedin_history_records) then
    raise exception 'The reader changed archive records or collection workers';
  end if;
  if has_table_privilege('anon','private.rankedin_history_records','select')
    or has_table_privilege('authenticated','private.rankedin_history_records','select')
    or has_function_privilege('service_role','public.get_public_team_league_season(bigint,bigint)','execute') then
    raise exception 'The private archive or reader grants expanded';
  end if;
end $$;

set local role anon;
do $$
begin
  if public.get_public_team_league_season(940,12616) is not null then
    raise exception 'The missing edition was exposed';
  end if;
end $$;
reset role;

with snapshot as (
  select jsonb_build_object(
    'version',1,'leagueId','940','poolId','12616','coverage','complete-published-season',
    'teams',(select jsonb_agg(jsonb_build_object('Id',i::text,'Name','Fixture Team '||i)) from generate_series(1,8) i),
    'board',jsonb_build_object(
      'Standings',jsonb_build_object('ScoresViewModels',(select jsonb_agg(i) from generate_series(1,8) i)),
      'MatchesSectionModel',jsonb_build_object('Rounds',(select jsonb_agg(jsonb_build_object('RoundNumber',i)) from generate_series(1,7) i))),
    'games',(select jsonb_object_agg(i::text,jsonb_build_array(1,2,3,4)) from generate_series(1,28) i),
    'privateMetadata','must stay private'
  ) as data
)
insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-team-league:940:12616','teamleague:940',jsonb_build_object('publication',data) from snapshot
union all select 'event','published-team-league:941:12617','teamleague:941',jsonb_build_object('publication',data) from snapshot
union all select 'event','published-tournament:940','tournament:940',jsonb_build_object('publication',data) from snapshot;

set local role anon;
do $$
declare edition jsonb:=public.get_public_team_league_season(940,12616);
begin
  if edition->>'source' is distinct from 'archive' or edition->>'leagueId' is distinct from '940'
    or edition->>'poolId' is distinct from '12616' or edition->>'coverage' is distinct from 'complete-published-season'
    or jsonb_array_length(edition->'teams')<>8
    or jsonb_array_length(edition#>'{board,Standings,ScoresViewModels}')<>8
    or jsonb_array_length(edition#>'{board,MatchesSectionModel,Rounds}')<>7
    or (select count(*) from jsonb_object_keys(edition->'games'))<>28
    or edition?'privateMetadata' or edition?'publication'
    or public.get_public_team_league_season(941,12617) is not null
    or public.get_public_team_league_season(940,12617) is not null
    or public.get_public_team_league_season(null,12616) is not null then
    raise exception 'The signed-out reader returned an incorrect edition or shape';
  end if;
end $$;
reset role;

set local role authenticated;
do $$
begin
  if public.get_public_team_league_season(940,12616)->>'source' is distinct from 'archive' then
    raise exception 'The signed-in reader could not load the same exact edition';
  end if;
end $$;
reset role;

update private.rankedin_history_records
set data=jsonb_set(data,'{publication,games}','[]')
where record_key='published-team-league:940:12616';
set local role anon;
do $$
begin
  if public.get_public_team_league_season(940,12616) is not null then
    raise exception 'A malformed archive or another provider competition was exposed';
  end if;
end $$;
reset role;

rollback;
