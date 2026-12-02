\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_club_league_round_test' or
    exists(select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use an empty disposable fourm_club_league_round_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create table public.calendar (
  id bigint primary key,rankedin_id text,rankedin_url text,is_visible boolean default true,
  event_status text default 'completed',sanction_status text default 'approved',
  registration_access text default 'public',start_date date default '2022-03-15',end_date date default '2022-03-31',
  is_league boolean default true,is_manual boolean default false,is_quick_event boolean default false
);
create table private_fixture_native(event_id bigint primary key);
create function public.get_public_native_team_league_with_pools(p_event bigint)
returns jsonb language sql stable as $$
  select jsonb_build_object('state','published','eventId',event_id::text) from public.private_fixture_native where event_id=p_event
$$;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql

create policy fixture_archive_worker on private.rankedin_history_jobs to service_role using (true) with check (true);
create policy fixture_archive_worker on private.rankedin_history_records to service_role using (true) with check (true);

create temp table fixture(snapshot jsonb not null);
\if :{?real_source}
\i :real_source
select set_config('fixture.real_source','true',true);
\else
insert into fixture values ('{
  "version":1,"leagueId":"4322","coverage":"complete-published-round","title":"Example Box League",
  "startsOn":"2022-03-15","endsOn":"2022-03-31","pointsStatus":"unverified","adminEmail":"private@fixture.invalid",
  "pools":[{"id":"10","name":"Pool A","hostPhone":"never project", "entries":[
    {"id":"11","name":"Team A","email":"never project","players":[{"name":"Player A","providerId":"R000000001","phone":"never project"}]},
    {"id":"12","name":"Team B","players":[{"name":"Player B"}]},
    {"id":"13","name":"Team C","players":[{"name":"Player C"}]}
  ],"standings":[
    {"entryId":"11","position":1,"wins":1,"internalPoints":800},
    {"entryId":"12","position":2,"draws":0,"losses":1},
    {"entryId":"13","position":2}
  ],"fixtures":[
    {"id":"91","homeId":"11","awayId":"12","status":"played","sets":[{"home":6,"away":4,"referee":"never project"}]},
    {"id":"92","homeId":"11","awayId":"13","status":"unplayed","rawDate":"never project","rawCourt":"never project"},
    {"id":"93","homeId":"12","awayId":"13","status":"played","scoreSummary":{"home":2,"away":1,"internal":"never project"},"dateLabel":"30/03/2022 17:00","court":"Court 1"}
  ]}]}');
\endif
grant select on fixture to service_role;

insert into public.calendar(id,rankedin_id,rankedin_url) values (104,'4322','https://www.rankedin.com/tr/clubleague/4322/padelton');
insert into public.calendar(id,rankedin_id,rankedin_url) values
  (105,'4322','https://www.rankedin.com/en/teamleague/4322/another-event'),
  (106,'4322',null),(107,'43220','https://www.rankedin.com/tr/clubleague/43220/unrelated');

set local role service_role;
select public.rankedin_history_seed(false,'[
  {"key":"clubleague:publication:4322","kind":"clubleague","args":{"event_id":"4322","event_key":"clubleague:4322","publication":true}}
]');
do $$declare task jsonb; snapshot jsonb;
begin
  task:=public.rankedin_history_claim();
  select f.snapshot into snapshot from fixture f;
  if task->>'key' is distinct from 'clubleague:publication:4322' or not public.rankedin_history_finish(
    task->>'key',(task->>'lease_id')::uuid,'done',2592000,
    p_records=>jsonb_build_array(jsonb_build_object('kind','event','key','published-club-league:4322',
      'event_key','clubleague:4322','data',jsonb_build_object('publication',snapshot,'internal','never project')))
  ) then raise exception 'Expected an exact, verified archive receipt from the worker'; end if;
end $$;
reset role;

set local role anon;
do $$declare receipt jsonb; teams int; rounds int; fixtures int; played int; dated int;
begin
  receipt:=public.get_public_club_league_round(104,4322);
  if receipt->>'source' is distinct from 'archive' or receipt->'eventId' is distinct from '"104"'::jsonb
    or receipt->'providerId' is distinct from '"4322"'::jsonb or receipt->>'updatedAt' is null
    or receipt::text like '%never project%' or receipt::text like '%@fixture.invalid%'
    or receipt::text like '%internalPoints%' or receipt::text like '%rawDate%'
    or has_schema_privilege('private','USAGE')
    then raise exception 'Missing public receipt or private fields escaped'; end if;
  if public.get_public_club_league_round(105,4322) is not null or public.get_public_club_league_round(106,4322) is not null
    or public.get_public_club_league_round(104,43220) is not null or public.get_public_club_league_round(null,null) is not null
    then raise exception 'A different type, missing URL or mismatched ID resolved to the archive'; end if;
  select count(*),sum(jsonb_array_length(p->'entries')) into rounds,teams from jsonb_array_elements(receipt#>'{publication,pools}') p;
  select count(*),count(*) filter(where f->>'status'='played'),count(*) filter(where f ? 'dateLabel') into fixtures,played,dated
  from jsonb_array_elements(receipt#>'{publication,pools}') p cross join lateral jsonb_array_elements(p->'fixtures') f;
  if current_setting('fixture.real_source',true)='true' then
    if (rounds,teams,fixtures,played,dated) is distinct from (4,24,60,59,0) then
      raise exception 'Live Padelton evidence changed: %, %, %, %, %',rounds,teams,fixtures,played,dated;
    end if;
  elsif (rounds,teams,fixtures,played,dated) is distinct from (1,3,3,2,1)
    or receipt#>'{publication,pools,0,fixtures,2,scoreSummary}' is distinct from '{"home":2,"away":1}'::jsonb then
    raise exception 'Wrong projected round counts or score summary';
  end if;
end $$;
reset role;

do $$declare evidence jsonb; raw jsonb; mutation jsonb;
begin
  evidence:=private.admin_migration_club_league_archive(104,'4322');
  if evidence->'verified' is distinct from 'true'::jsonb or evidence->'results' is distinct from 'true'::jsonb
    or evidence->'schedule' is distinct from 'false'::jsonb
    then raise exception 'Archive evidence did not match the published round'; end if;
  if current_setting('fixture.real_source',true)='true' then
    if evidence->>'scheduleStatus' is distinct from 'withheld' or evidence->>'points' is distinct from 'not_applicable' then
      raise exception 'Padelton exposes hidden dates or official points';
    end if;
  elsif evidence->>'scheduleStatus' is distinct from 'partial' or evidence->'points' is distinct from 'null'::jsonb then
    raise exception 'Partial scheduling and unverified linked points were treated as complete';
  end if;
  if private.admin_migration_club_league_archive(104,'9223372036854775808') is not null then raise exception 'Invalid provider accepted'; end if;

  update public.calendar set is_visible=false where id=104;
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Hidden event appeared'; end if;
  update public.calendar set is_visible=true,registration_access='code' where id=104;
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Restricted event appeared'; end if;
  update public.calendar set registration_access='public',sanction_status='pending' where id=104;
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Pending sanction appeared'; end if;
  update public.calendar set sanction_status='approved',event_status='cancelled' where id=104;
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Cancelled event appeared'; end if;
  update public.calendar set event_status='active',start_date=current_date+10,end_date=current_date+12 where id=104;
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Upcoming event appeared'; end if;
  update public.calendar set event_status='completed',start_date='2022-03-15',end_date='2022-03-31' where id=104;
  insert into public.private_fixture_native values (104);
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Historical source overrode native publication'; end if;
  delete from public.private_fixture_native;
  insert into public.calendar(id,rankedin_id,rankedin_url,is_visible) values
    (108,'1234','https://rankedin.com/clubleague/4322',false);
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Conflicting alias was ignored'; end if;
  delete from public.calendar where id=108;
  update public.calendar set rankedin_id='1234' where id=104;
  if public.get_public_club_league_round(104,4322) is not null then raise exception 'Mismatched Calendar ID appeared'; end if;
  update public.calendar set rankedin_id='4322' where id=104;

  select snapshot into raw from fixture;
  foreach mutation in array array[raw #- '{pools,0,fixtures,0}',raw #- '{pools,0,standings,0}',
    jsonb_set(raw,'{pools,0,fixtures,0,awayId}','"9999999"'),
    jsonb_set(raw,'{pools,0,fixtures,0}',raw#>'{pools,0,fixtures,1}'),
    jsonb_set(raw,'{pools,0,fixtures,0,sets}','"not scores"'),
    jsonb_set(raw,'{pools,0,fixtures,0,scoreSummary}','null'),
    jsonb_set(raw,'{pointsStatus}','"source points"')]
  loop
    if private.club_league_round_publication(mutation,4322) is not null then
      raise exception 'Malformed or incomplete publication appeared';
    end if;
  end loop;
end $$;

set local role authenticated;
do $$begin
  if public.get_public_club_league_round(104,4322) is null then raise exception 'Authenticated public route failed'; end if;
end $$;
rollback;
do $$ begin
  if to_regclass('private.rankedin_history_records') is not null then raise exception 'Historical rehearsal did not roll back'; end if;
end $$;
