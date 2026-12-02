\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_admin_event_migration_review_test'
    or exists(select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use the empty disposable fourm_admin_event_migration_review_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('migration_review.email',true),'')
$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and current_setting('migration_review.active',true)='true'
$$;
create function public.is_super_admin(email text) returns boolean language sql immutable as $$
  select email='super@example.invalid'
$$;
create table public.calendar(
  id bigint primary key,event_name text,start_date date,end_date date,rankedin_id text,rankedin_url text,
  is_manual boolean,is_league boolean,is_quick_event boolean,is_visible boolean,event_status text,
  registration_access text,sanction_status text,sapa_status text
);
create table public.tournament_divisions(id bigint primary key,event_id bigint,is_active boolean,cancelled_at timestamptz);
create table public.draws(id bigint primary key,event_id bigint,division_id bigint,format text,status text,scoring_rules jsonb);
create table public.draw_entries(id bigint primary key,draw_id bigint,status text,player_one_name text);
create table public.draw_matches(
  id bigint primary key,draw_id bigint,status text,result_type text,entry_one_id bigint,entry_two_id bigint,
  americano_fixture_key text,scheduled_start timestamptz,court_name text
);
create table public.tournament_schedules(event_id bigint primary key,published_revision integer,published_assignments jsonb,assignments jsonb);
create table public.event_registrations_public(event_id bigint,division_id bigint,status text,full_name text);
create function public.get_public_native_team_league_with_pools(p_event bigint) returns jsonb language sql stable as $$
  select jsonb_build_object('eventId',p_event,'state','published','teams','[{"id":"team1"},{"id":"team2"}]'::jsonb,
    'fixtures','[{"startsAt":"2026-10-03T09:00:00Z","court":"League court","games":[]}]'::jsonb)
  where p_event=213
$$;
create function public.get_event_points_sheet(p_event bigint) returns jsonb language sql stable as $$
  select '{"divisions":[{"name":"Internal fixture ward","rows":[]}]}'::jsonb where p_event=201
$$;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql
\ir ../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202180000_admin_event_migration_review.sql

insert into public.calendar values
  (201,'Review Native National',current_date-6,current_date-5,null,null,true,false,false,true,'active','public','approved','Gold'),
  (202,'Review Verified Archive',current_date-7,current_date-6,'8001',null,false,false,false,true,'active','public','approved','Bronze'),
  (203,'Review Partial Award Evidence',current_date-8,current_date-7,'8002',null,false,false,false,true,'active','public','approved','Bronze'),
  (204,'Review Setup',null,null,null,null,true,false,false,true,'active','public','approved','None'),
  (205,'Review Hidden',current_date-2,current_date-1,'8010',null,false,false,false,false,'active','public','approved','Bronze'),
  (206,'Review Native Conflict',current_date-1,current_date-1,'8003','https://www.rankedin.com/en/clubleague/9999',true,false,false,true,'active','public','approved','Silver'),
  (207,'Review Conflicting External',current_date-9,current_date-8,'8004','https://www.rankedin.com/en/tournament/8005',false,false,false,true,'active','public','approved','None'),
  (208,'Review Duplicate A',current_date-9,current_date-8,'8006',null,false,false,false,true,'active','public','approved','Bronze'),
  (209,'Other Duplicate B',current_date-12,current_date-11,null,'https://www.rankedin.com/en/tournament/8006',false,false,false,true,'active','public','approved','Bronze'),
  (210,'Review Upcoming',current_date+9,current_date+10,'8011',null,false,false,false,true,'active','public','approved','Bronze'),
  (211,'Review KitKat',current_date-20,current_date-10,'940','https://www.rankedin.com/en/teamleague/940',false,true,false,true,'active','public','approved','None'),
  (212,'Review Club Unsupported',current_date-4,current_date-3,'1234','https://www.rankedin.com/en/clubleague/1234',false,true,false,true,'active','public','approved','None'),
  (213,'Review Native League',current_date-3,current_date+3,null,null,true,true,false,true,'active','public','approved','Bronze'),
  (214,'Review Running',current_date-17,current_date-16,'8014',null,false,false,false,true,'active','public','approved','None'),
  (215,'Review Queued',current_date-16,current_date-15,'8015',null,false,false,false,true,'active','public','approved','None'),
  (216,'Review Needs Work',current_date-15,current_date-14,'8016',null,false,false,false,true,'active','public','approved','None'),
  (217,'Review Quick',current_date-4,current_date-3,null,null,true,false,true,true,'active','public','approved','None'),
  (218,'Review Native Before Release',current_date+1,current_date+2,null,null,true,false,false,true,'active','public','approved','Silver'),
  (219,'Review Secret Registration',current_date-4,current_date-3,'8019',null,false,false,false,true,'active','code','approved','Bronze'),
  (220,'Review Unapproved',current_date-4,current_date-3,'8020',null,false,false,false,true,'active','public','pending','Bronze'),
  (221,'Review Cancelled',current_date-4,current_date-3,'8021',null,false,false,false,true,'cancelled','public','approved','Bronze'),
  (222,'Review No-SAPA Archive',current_date-4,current_date-3,'8022',null,false,false,false,true,'active','public','approved','None');

insert into public.tournament_divisions values(201,201,true,null),(204,204,true,null),(206,206,true,null),(218,218,true,null);
insert into public.draws values
  (201,201,201,'knockout','completed','{}'),(206,206,206,'knockout','published','{}'),(218,218,218,'knockout','draft','{}');
insert into public.draw_entries values(201,201,'active','Private fixture player'),(203,218,'active','Private draft player');
insert into public.draw_matches values(201,201,'completed','played',201,202,null,now(),'Direct court'),
  (206,206,'scheduled',null,206,207,null,now(),'Removed old court'),(218,218,'scheduled',null,203,204,null,now(),'Draft court');
insert into public.tournament_schedules values
  (201,2,'{"201":{"scheduled_start":"2026-10-03T09:00:00Z","court_name":"Released Court"}}',
    '{"201":{"scheduled_start":"2035-10-03T09:00:00Z","court_name":"Private draft court"}}'),
  (206,1,'{}','{"206":{"scheduled_start":"2035-10-03T09:00:00Z","court_name":"Private draft court"}}'),
  (218,null,'{}','{"218":{"scheduled_start":"2035-10-03T09:00:00Z","court_name":"Private draft court"}}');
insert into public.event_registrations_public values(204,204,'confirmed','Private fake signup'),(204,204,'withdrawn','Not eligible');

create function pg_temp.migration_publication(p_provider text,p_full boolean,p_points text) returns jsonb language sql as $$
  select jsonb_build_object('version',1,'providerId',p_provider,
    'classes','[{"Id":"9001","Name":"Men Open","IsPublished":true,"TournamentDraws":[{"Stage":0,"Strength":0}]}]'::jsonb,
    'draws','[{"classId":"9001","stage":0,"strength":0,"payload":[{"BaseType":"Elimination","Elimination":{"PrivateTag":"do-not-return"}}]}]'::jsonb,
    'matches',case when p_full then '[{"Id":"4001","Date":"2026-10-03T09:00:00Z","Court":"Court 1","MatchResult":{"IsPlayed":true}}]'::jsonb
      else '[{"Id":"4001","MatchResult":{"IsPlayed":true}}]'::jsonb end,
    'winners','[]'::jsonb,'rosterStatus',case when p_full then 'verified' else 'unavailable' end,
    'roster','[{"classId":"9001","teams":[{"entryId":"1","position":1,"players":[{"name":"Hidden archive player"}]}]}]'::jsonb,
    'pointsStatus',p_points,'points','{"rankingId":15809,"divisions":[{"name":"Private award evidence","rows":[{"points":1}]}]}'::jsonb)
$$;
insert into private.rankedin_history_records(kind,record_key,event_key,data) values
  ('event','published-tournament:8001','tournament:8001',pg_temp.migration_publication('8001',true,'verified')),
  ('event','published-tournament:8002','tournament:8002',pg_temp.migration_publication('8002',false,'unverified')),
  ('event','published-tournament:8006','tournament:8006',pg_temp.migration_publication('8006',true,'verified')),
  ('event','published-tournament:8011','tournament:8011',pg_temp.migration_publication('8011',true,'no-sapa')),
  ('event','published-tournament:8022','tournament:8022',pg_temp.migration_publication('8022',true,'no-sapa'));

insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-team-league:940:12616','teamleague:940',jsonb_build_object('publication',jsonb_build_object(
  'version',1,'leagueId','940','poolId','12616','coverage','complete-published-season',
  'teams',(select jsonb_agg(jsonb_build_object('Id',n)) from generate_series(1,8) n),
  'board',jsonb_build_object('Standings',jsonb_build_object('ScoresViewModels',(select jsonb_agg(n) from generate_series(1,8) n)),
    'MatchesSectionModel',jsonb_build_object('Rounds',(select jsonb_agg(jsonb_build_object('Matches',(
      select jsonb_agg(jsonb_build_object('MatchId',id::text,'Details',jsonb_build_object('Date','03/10/2026','Time','10:00')))
      from generate_series((round_number-1)*4+1,round_number*4) id
    ))) from generate_series(1,7) round_number))),
  'games',(select jsonb_object_agg(id::text,'[1,2,3,4]'::jsonb) from generate_series(1,28) id)));

insert into private.rankedin_history_jobs(job_key,kind,args,attempts,lease_id,lease_until,completed_at,issue)
select 'tournament:publication:'||id,'tournament',jsonb_build_object('event_id',id,'event_key','tournament:'||id,'publication',true),
  case when id='8002' then 2 else 0 end,
  case when id='8014' then gen_random_uuid() end,case when id='8014' then now()+interval '5 minutes' end,
  case when id='8016' then now() end,case when id in ('8002','8016') then 'synthetic-worker-only' end
from unnest(array['8002','8011','8014','8015','8016']) id;
update private.rankedin_history_jobs set next_attempt_at=now()+interval '1 day' where job_key='tournament:publication:8016';

create function pg_temp.review_event(report jsonb,p_event text) returns jsonb language sql immutable as $$
  select value from jsonb_array_elements(report->'events') where value->>'eventId'=p_event
$$;
create function pg_temp.expect_review_error(command text,expected_state text) returns void language plpgsql as $$
begin
  begin execute command;
  exception when others then if sqlstate=expected_state then return; end if; raise;
  end;
  raise exception 'Expected SQLSTATE % for %',expected_state,command;
end $$;

do $$begin
  if has_function_privilege('anon','public.get_admin_event_migration_review(text,text,integer,integer)','EXECUTE')
    or has_function_privilege('service_role','public.get_admin_event_migration_review(text,text,integer,integer)','EXECUTE')
    or has_function_privilege('authenticated','private.admin_migration_tournament_archive(bigint,text)','EXECUTE')
    or has_table_privilege('authenticated','private.rankedin_history_jobs','SELECT')
    or not has_function_privilege('authenticated','public.get_admin_event_migration_review(text,text,integer,integer)','EXECUTE')
  then raise exception 'Migration review widened private access'; end if;
end $$;

set local role authenticated;
do $$
declare report jsonb; native jsonb; arch jsonb; draft jsonb; partial jsonb; quick jsonb; lookup jsonb;
begin
  perform pg_temp.expect_review_error('select public.get_admin_event_migration_review()','42501');
  perform set_config('migration_review.email','host@example.invalid',true);
  perform set_config('migration_review.active','true',true);
  perform pg_temp.expect_review_error('select public.get_admin_event_migration_review()','42501');
  perform set_config('migration_review.email','super@example.invalid',true);
  perform set_config('migration_review.active','false',true);
  perform pg_temp.expect_review_error('select public.get_admin_event_migration_review()','42501');
  perform set_config('migration_review.active','true',true);
  perform pg_temp.expect_review_error('select public.get_admin_event_migration_review(''a'',''unknown'',1,0)','22023');
  perform pg_temp.expect_review_error('select public.get_admin_event_migration_review(''a'',''all'',101,0)','22023');
  perform pg_temp.expect_review_error('select public.get_admin_event_migration_review(''a'',''all'',1,-1)','22023');

  report:=public.get_admin_event_migration_review();
  if report->'limit' is distinct from '25'::jsonb or report->'offset' is distinct from '0'::jsonb
    or report->'total' is distinct from '22'::jsonb
    or report->'counts' is distinct from '{"native":3,"archived":3,"rankedin":6,"setup":3,"excluded":7}'::jsonb
    or report#>>'{events,0,eventId}' is distinct from '210'
    or report#>>'{events,21,eventId}' is distinct from '204' then
    raise exception 'Unfiltered receipt count, date order or default page is incorrect: %',report;
  end if;
  native:=pg_temp.review_event(report,'201');
  arch:=pg_temp.review_event(report,'202');
  partial:=pg_temp.review_event(report,'203');
  draft:=pg_temp.review_event(report,'204');
  quick:=pg_temp.review_event(report,'217');
  if native->'evidence' is distinct from '{"draw":"published","schedule":"published","roster":"published","results":"published","points":"published"}'::jsonb
    or pg_temp.review_event(report,'206')->>'state' is distinct from 'native'
    or pg_temp.review_event(report,'206')->>'eventType' is distinct from 'tournament'
    or pg_temp.review_event(report,'206')#>'{evidence,schedule}' is distinct from '"pending"'::jsonb
    or pg_temp.review_event(report,'206')#>'{evidence,points}' is distinct from '"pending"'::jsonb
    or pg_temp.review_event(report,'206')->'linkConflict' is distinct from 'true'::jsonb
    or pg_temp.review_event(report,'206')->'queueEligible' is distinct from 'false'::jsonb
    or pg_temp.review_event(report,'213')->>'state' is distinct from 'native'
    or pg_temp.review_event(report,'213')#>'{evidence,results}' is distinct from '"pending"'::jsonb
    or pg_temp.review_event(report,'213')#>'{evidence,points}' is distinct from '"pending"'::jsonb
    or quick->>'eventType' is distinct from 'quick_event'
    or draft#>'{evidence,roster}' is distinct from '"published"'::jsonb
    or pg_temp.review_event(report,'218')#>'{evidence,schedule}' is distinct from '"pending"'::jsonb then
    raise exception 'Native evidence, incomplete setup or source conflict classification is incorrect';
  end if;
  if arch->'evidence' is distinct from '{"draw":"archived","schedule":"archived","roster":"archived","results":"archived","points":"archived"}'::jsonb
    or arch->>'archiveStatus' is distinct from 'complete' or arch->'queueEligible' is distinct from 'false'::jsonb
    or arch->>'archiveUpdatedAt' is null
    or partial->>'state' is distinct from 'rankedin' or partial->>'archiveStatus' is distinct from 'retry'
    or partial->'queueEligible' is distinct from 'false'::jsonb
    or partial->'evidence' is distinct from '{"draw":"archived","schedule":"provider","roster":"provider","results":"archived","points":"provider"}'::jsonb
    or pg_temp.review_event(report,'211')->>'state' is distinct from 'archived'
    or pg_temp.review_event(report,'211')#>>'{evidence,schedule}' is distinct from 'archived'
    or pg_temp.review_event(report,'212')->'queueEligible' is distinct from 'false'::jsonb
    or pg_temp.review_event(report,'212')->>'eventType' is distinct from 'club_league'
    or pg_temp.review_event(report,'222')#>>'{evidence,points}' is distinct from 'not_applicable' then
    raise exception 'Exact archive or provider dependencies were overstated';
  end if;
  if pg_temp.review_event(report,'210')->>'archiveStatus' is distinct from 'idle'
    or pg_temp.review_event(report,'210')->'queueEligible' is distinct from 'false'::jsonb
    or pg_temp.review_event(report,'214')->>'archiveStatus' is distinct from 'running'
    or pg_temp.review_event(report,'215')->>'archiveStatus' is distinct from 'queued'
    or pg_temp.review_event(report,'216')->>'archiveStatus' is distinct from 'needs_review'
    or pg_temp.review_event(report,'216')->'queueEligible' is distinct from 'true'::jsonb
    or report::text ~ '(Private fixture player|Hidden archive player|Internal fixture ward|synthetic-worker-only|do-not-return|Private draft court)' then
    raise exception 'Job status or metadata-only projection changed';
  end if;

  lookup:=public.get_admin_event_migration_review(' duplicate a ','excluded',1,0);
  if lookup->'total' is distinct from '1'::jsonb or lookup#>'{counts,excluded}' is distinct from '1'::jsonb
    or lookup#>'{events,0,linkConflict}' is distinct from 'true'::jsonb
    or lookup#>'{events,0,queueEligible}' is distinct from 'false'::jsonb
    or lookup#>'{events,0,archiveUpdatedAt}' is distinct from 'null'::jsonb
    or public.get_admin_event_migration_review('8006','all',100,0)->'total' is distinct from '2'::jsonb then
    raise exception 'Searching one duplicate row hid the overall link collision';
  end if;
  lookup:=public.get_admin_event_migration_review(' review ','archived',1,1);
  if lookup->'total' is distinct from '3'::jsonb or lookup#>'{counts,native}' is distinct from '3'::jsonb
    or lookup#>>'{events,0,eventId}' is distinct from '202'
    or public.get_admin_event_migration_review('review','archived',1,4)->'events' is distinct from '[]'::jsonb
    or public.get_admin_event_migration_review('%','all',25,0)->'total' is distinct from '0'::jsonb then
    raise exception 'State counters, search, order or offset did not remain exact';
  end if;
end $$;
rollback;
