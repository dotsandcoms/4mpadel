\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_team_league_publication_test'
    or exists(select 1 from pg_tables where schemaname in ('public','private'))
  then raise exception 'Use an empty disposable team league database'; end if;
end $$;
create role anon;
create role authenticated;
create role service_role bypassrls;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql

create temporary table fixture(snapshot jsonb not null);
\if :{?real_source}
\i :real_source
\else
insert into fixture select jsonb_build_object(
  'version',1,'leagueId','940','poolId','12616','coverage','complete-published-season',
  'teams',(select jsonb_agg(n) from generate_series(1,8) n),
  'board',jsonb_build_object(
    'Standings',jsonb_build_object('ScoresViewModels',(select jsonb_agg(n) from generate_series(1,8) n)),
    'MatchesSectionModel',jsonb_build_object('Rounds',(select jsonb_agg(n) from generate_series(1,7) n))
  ),
  'games',(select jsonb_object_agg(n,jsonb_build_array(1,2,3,4)) from generate_series(1,28) n)
);
\endif
grant select on fixture to service_role;

set local role service_role;
select public.rankedin_history_seed(false,'[
  {"key":"teamleague:publication:940:12616","kind":"teamleague","args":{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}},
  {"key":"teamleague:940","kind":"teamleague","args":{"event_id":"940","event_key":"teamleague:940"}},
  {"key":"tournament:publication:75314","kind":"tournament","args":{"event_id":"75314","event_key":"tournament:75314","publication":true}}
]');
do $$
declare
  task jsonb;
  valid jsonb;
begin
  task:=public.rankedin_history_claim_publications(array['teamleague:publication:940:12616']);
  if task->>'key' is distinct from 'teamleague:publication:940:12616'
    or public.rankedin_history_claim_publications(array['teamleague:publication:940:12616']) is not null
  then raise exception 'Expected an exclusive exact league lease'; end if;
  if (select lease_id from private.rankedin_history_jobs where job_key='teamleague:940') is not null then
    raise exception 'An unrelated league job was leased';
  end if;
  select snapshot into valid from fixture;
  if not public.rankedin_history_finish(task->>'key',(task->>'lease_id')::uuid,'done',900,p_records=>jsonb_build_array(
     jsonb_build_object('kind','event','key','published-team-league:940:12616','event_key','teamleague:940',
        'data',jsonb_build_object('publication',valid,'private_meta','omit'))
  )) then raise exception 'Could not save exact league'; end if;
  if public.rankedin_history_claim_publications(array['tournament:publication:75314'])->>'kind' is distinct from 'tournament'
  then raise exception 'Approval of league jobs broke existing tournament publication'; end if;
  begin
    perform public.rankedin_history_claim_publications(array['teamleague:940']);
    raise exception 'An ordinary job must be refused';
  exception when raise_exception then
    if sqlerrm <> 'Choose exact publication jobs' then raise; end if;
  end;
end $$;

set local role anon;
do $$declare result jsonb;
begin
  result:=public.get_public_team_league_season(940,12616);
  if result->>'source' is distinct from 'archive' or result->>'coverage' is distinct from 'complete-published-season'
    or result ? 'private_meta' or jsonb_array_length(result->'teams') is distinct from 8
    or (select sum(jsonb_array_length(value)) from jsonb_each(result->'games')) is distinct from 112
  then raise exception 'The exact published season was not returned'; end if;
  if public.get_public_team_league_season(940,12617) is not null or public.get_public_team_league_season(941,12616) is not null
    or public.get_public_team_league_season(null,12616) is not null
    or has_function_privilege('rankedin_history_claim_publications(text[])','execute')
  then raise exception 'Public access escaped league scope'; end if;
end $$;

set local role service_role;
update private.rankedin_history_records set data=data #- '{publication,games}'
where record_key='published-team-league:940:12616';
set local role authenticated;
do $$begin
  if public.get_public_team_league_season(940,12616) is not null then
    raise exception 'An incomplete edition appeared available';
  end if;
end $$;
rollback;
do $$begin
  if to_regclass('private.rankedin_history_records') is not null then raise exception 'Source fixture did not roll back'; end if;
end $$;
