\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_sapa_archived_award_sources_test'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_native_sapa_archived_award_sources_test database';
  end if;
end $$;
set client_min_messages to warning;
begin;
\ir schema.sql
alter table public.calendar add column cancelled_at timestamptz,add column sapa_status text default 'Gold',
  add column registration_access text default 'public',add column sanction_status text default 'approved',
  add column rankedin_id text,add column rankedin_url text,add column is_league boolean default false,
  add column is_quick_event boolean default false,add column is_weekly boolean default false;
alter table public.tournament_divisions add column cancelled_at timestamptz;
alter table public.players add column approved boolean default true,add column account_type text default 'player',
  add column rankedin_id text,add column visible boolean default true;
create view public.players_public as select id,name,approved,account_type from public.players where approved and visible;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select public.account_is_active() and current_setting('fixture.archive_session',true) is distinct from 'expired'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
  select public.is_super_admin() and lower(auth.email())=lower(p_email)
$$;
\ir ../../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql
\ir ../../supabase/migrations/20261201153834_serve_verified_team_league_publication.sql
\ir ../../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../../supabase/migrations/20261203082646_native_circuit_ranking_editions.sql
\ir ../../supabase/migrations/20261203104104_native_player_ranking_breakdowns.sql
\ir ../../supabase/migrations/20261203115003_resolve_archived_sapa_award_divisions.sql

create function pg_temp.archive_event(p_case integer) returns bigint language sql immutable strict as $$
  select 9223372036854775000::bigint+p_case
$$;
create function pg_temp.archive_actor(p_case integer,p_state text default 'active') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-00000000000'||p_case,true);
  perform set_config('fixture.archive_session',p_state,true);
end $$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % for %',p_state,p_query;
end $$;
create function pg_temp.archive_picker(p_category text default 'men',p_query text default null,
  p_limit integer default 50,p_offset integer default 0) returns jsonb language sql as $$
  select public.list_admin_archived_sapa_award_divisions(p_category,current_date-1,current_date-400,
    current_date-1,p_limit,p_offset,p_query)
$$;
create function pg_temp.archive_source(p_case integer,p_class text default '5001',p_category text default 'men')
returns jsonb language sql as $$
  select private.native_sapa_archived_award_division(p_category,current_date-1,pg_temp.archive_event(p_case),p_class)
$$;
create function pg_temp.archive_publication(p_provider text) returns jsonb language sql as $$
  with classes as (
    select jsonb_agg(jsonb_build_object('Id',r.class_id::text,'Name',r.name,'IsPublished',true,
      'TournamentDraws',jsonb_build_array(jsonb_build_object('Stage',1,'Strength',0))) order by r.class_id) data
    from (values (5001,'Confirmed Men Open'),(5002,'Unclassified qualifier'),(5003,'Confirmed Ladies Open'),
      (5004,'Singles fixture'),(5005,'Conflicting category fixture'),(5006,'Unverified draw format'),
      (5007,'A different provider division'),(5008,'Unmatched teams')) r(class_id,name)
  )
  select jsonb_build_object('version',1,'providerId',p_provider,'classes',classes.data,
    'matches','[{"Id":"501","ShowResult":true,"MatchResult":{"IsPlayed":true}}]'::jsonb,
    'draws','[{"classId":"5001","stage":1,"strength":0,"payload":[{"BaseType":"Elimination"}]}]'::jsonb,
    'winners','[]'::jsonb,'pointsStatus','verified',
    'points','{"rankingId":15809,"divisions":[{"name":"Confirmed Men Open","rows":[{"position":"1","players":["Ghost fixture"],"points":180.115}]}]}'::jsonb,
    'rankingAwardEvidenceStatus','verified',
    'rankingAwardEvidence',jsonb_build_object('version',1,'rankingId',15809,'providerId',p_provider,
      'divisions','[
      {"classId":"5001","category":"men","sourceScope":{"matchType":3,"ageGroup":82},"entryType":"doubles","rows":[
        {"entryId":"7001","position":"1st","points":180.115,"providerIds":["R000000001","R000000002"]},
        {"entryId":"7002","position":"2","points":90,"providerIds":["R000000003",null]},
        {"entryId":"7003","position":"3-4","points":50,"providerIds":["R000000004","R000000005"]}
      ]},
      {"classId":"5002","category":null,"entryType":"doubles","rows":[
        {"entryId":"7001","position":"1","points":32,"providerIds":["R000000006",null]}
      ]},
      {"classId":"5003","sourceScope":{"matchType":4,"ageGroup":83},"entryType":"doubles","rows":[
        {"entryId":"7001","position":"1","points":42,"providerIds":["R000000007",null]}
      ]},
      {"classId":"5004","category":"men","entryType":"singles","rows":[
        {"entryId":"7001","position":"1","points":20,"providerIds":["R000000001",null]}
      ]},
      {"classId":"5005","category":"men","sourceScope":{"matchType":4,"ageGroup":83},"entryType":"doubles","rows":[
        {"entryId":"7001","position":"1","points":20,"providerIds":["R000000001",null]}
      ]},
      {"classId":"5006","category":"men","entryType":"unknown","rows":[
        {"entryId":"7001","position":"1","points":20,"providerIds":["R000000001",null]}
      ]},
      {"classId":"5007","category":"other","sourceScope":{"matchType":7,"ageGroup":84},"entryType":"doubles","rows":[
        {"entryId":"7001","position":"1","points":20,"providerIds":["R000000001",null]}
      ]},
      {"classId":"5008","category":"men","entryType":"doubles","rows":[
        {"entryId":"7001","position":"1","points":30,"providerIds":["R000000004",null]}
      ]}
      ]'::jsonb)) from classes
$$;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000000001','platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000002','organiser@fixture.invalid');
insert into public.players(id,name,email,rankedin_id,visible) values
  (9223372036854775807,'Exact public fixture','one@fixture.invalid','R000000001',true),
  (102,'Private person no leak','two@fixture.invalid','R000000002',false),
  (103,'Ambiguous public person','three@fixture.invalid','R000000003',true),
  (104,'Ambiguous hidden person','four@fixture.invalid','R000000003',false),
  (105,'Another exact public fixture','five@fixture.invalid',' r000000005 ',true),
  (106,'Unclassified exact public fixture','six@fixture.invalid','R000000006',true),
  (107,'Ladies exact public fixture','seven@fixture.invalid','R000000007',true),
  (198,'Ghost fixture','ghost@fixture.invalid',null,true);
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status,rankedin_id)
values (pg_temp.archive_event(1),'Archived SAPA Nationals',current_date-12,current_date-10,false,'completed','81001'),
  (pg_temp.archive_event(2),'Older SAPA Open',current_date-16,current_date-14,false,'active','81002'),
  (pg_temp.archive_event(3),'Unpublished private event',current_date-18,current_date-16,false,'draft','81003'),
  (pg_temp.archive_event(4),'Old award outside window',(current_date-1-interval '12 months')::date,
    (current_date-1-interval '12 months')::date,false,'completed','81004'),
  (pg_temp.archive_event(5),'Missing archive proof',current_date-16,current_date-14,false,'completed','81005'),
  (pg_temp.archive_event(6),'This window is in the future',current_date,current_date+1,false,'completed','81006');

-- Seed a full private worker receipt with the actual archive ingest RPC.
set local role service_role;
select public.rankedin_history_seed(false, '[{"key":"tournament:publication:81001","kind":"tournament",
  "args":{"event_id":"81001","event_key":"tournament:81001","publication":true}}]');
do $$declare job jsonb; saved boolean;
begin
  job:=public.rankedin_history_claim_publications(array['tournament:publication:81001']);
  assert job->>'key'='tournament:publication:81001';
  saved:=public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'done',2592000,'{}',null,
    jsonb_build_array(jsonb_build_object('kind','event','key','published-tournament:81001','event_key','tournament:81001',
      'data',pg_temp.archive_publication('81001'))));
  assert saved;
end $$;
reset role;
insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-tournament:'||id,'tournament:'||id,
  case when id='81005' then jsonb_set(pg_temp.archive_publication(id),'{rankingAwardEvidenceStatus}','"unavailable"')
    else pg_temp.archive_publication(id) end
from (values('81002'),('81003'),('81004'),('81005'),('81006')) source(id);

do $$declare first_source jsonb:=pg_temp.archive_source(1);
begin
  assert first_source#>>'{summary,eventId}'=pg_temp.archive_event(1)::text;
  assert first_source#>>'{summary,divisionId}'='archive:5001';
  assert first_source#>>'{summary,eventName}'='Archived SAPA Nationals';
  assert first_source#>>'{summary,divisionName}'='Confirmed Men Open';
  assert first_source#>>'{summary,source}'='archive';
  assert first_source#>'{summary,awardCount}'='2';
  assert first_source#>'{summary,nonpublicAwardCount}'='1';
  assert first_source#>'{summary,unmatchedAwardCount}'='3';
  assert first_source#>'{summary,categoryUnverified}'='false';
  assert first_source#>>'{awards,1,playerId}'='9223372036854775807';
  assert first_source#>>'{awards,1,position}'='1' and first_source#>'{awards,1,points}'='180.115';
  assert first_source#>>'{awards,0,playerId}'='105' and first_source#>'{awards,0,points}'='50';
  assert not (first_source #> '{awards,0}' ? 'providerId') and first_source::text not like '%Private person no leak%';
  assert first_source->>'evidenceKey' ~ '^[a-f0-9]{64}$';
  assert pg_temp.archive_source(1,'5002')#>'{summary,categoryUnverified}'='true';
  assert pg_temp.archive_source(1,'5002','women')#>'{summary,categoryUnverified}'='true';
  assert pg_temp.archive_source(1,'5003','women')#>'{summary,categoryUnverified}'='false';
  assert pg_temp.archive_source(1,'5008')#>'{summary,awardCount}'='0';
  assert pg_temp.archive_source(1,'5008')#>'{summary,unmatchedAwardCount}'='2';
  assert pg_temp.archive_source(1,'5008')->'awards'='[]';
  assert pg_temp.archive_source(1,'5001','women') ? 'issue';
  assert pg_temp.archive_source(1,'5003') ? 'issue';
  assert pg_temp.archive_source(1,'5004') ? 'issue';
  assert pg_temp.archive_source(1,'5005') ? 'issue';
  assert pg_temp.archive_source(1,'5005','women') ? 'issue';
  assert pg_temp.archive_source(1,'5006') ? 'issue';
  assert pg_temp.archive_source(1,'5007','women') ? 'issue';
  assert pg_temp.archive_source(1,'05001') ? 'issue';
  assert pg_temp.archive_source(1,'archive:5001') ? 'issue';
  assert pg_temp.archive_source(1,'9999') ? 'issue';
  assert pg_temp.archive_source(3) ? 'issue';
  assert pg_temp.archive_source(4) ? 'issue';
  assert pg_temp.archive_source(5) ? 'issue';
  assert pg_temp.archive_source(6) ? 'issue';
  assert not has_function_privilege('authenticated',
    'private.native_sapa_archived_award_division(text,date,bigint,text)','EXECUTE');
  assert not has_function_privilege('anon',
    'public.list_admin_archived_sapa_award_divisions(text,date,date,date,integer,integer,text)','EXECUTE');
  assert not has_function_privilege('service_role',
    'public.list_admin_archived_sapa_award_divisions(text,date,date,date,integer,integer,text)','EXECUTE');
end $$;

set local role authenticated;
select pg_temp.archive_actor(2);
select pg_temp.expect_error('select pg_temp.archive_picker()','42501');
select pg_temp.archive_actor(1,'expired');
select pg_temp.expect_error('select pg_temp.archive_picker()','42501');
select pg_temp.archive_actor(1);
select pg_temp.expect_error('select pg_temp.archive_picker(''men'',null,0)','22023');
do $$declare first_page jsonb:=pg_temp.archive_picker('men',null,2); second_page jsonb; archive_search jsonb;
begin
  assert first_page->>'policy'='sapa_main_best_8_rolling_12_months';
  assert first_page->>'edition'=to_char(current_date-1,'YYYY-MM-DD') and first_page->'query'='null';
  assert first_page->'hasMore'='true' and first_page->'nextOffset'='2';
  assert first_page#>>'{divisions,0,divisionId}'='archive:5001';
  assert first_page#>>'{divisions,1,divisionId}'='archive:5002';
  second_page:=pg_temp.archive_picker('men',null,2,2);
  assert second_page#>>'{divisions,0,divisionId}'='archive:5008';
  assert second_page#>>'{divisions,1,eventId}'=pg_temp.archive_event(2)::text;
  archive_search:=pg_temp.archive_picker('men','Archived SAPA');
  assert jsonb_array_length(archive_search->'divisions')=3 and archive_search->'hasMore'='false';
  assert archive_search->'nextOffset'='null';
  assert pg_temp.archive_picker('men','Ladies Open')->'divisions'='[]';
  assert pg_temp.archive_picker('women','Ladies Open')#>>'{divisions,0,divisionId}'='archive:5003';
  assert pg_temp.archive_picker('men','  Qualifier  ')->>'query'='Qualifier';
  assert pg_temp.archive_picker('men','Qualifier')#>'{divisions,0,categoryUnverified}'='true';
  assert archive_search::text not like '%R0000000%' and archive_search::text not like '%no leak%'
    and archive_search::text not like '%evidenceKey%';
end $$;
reset role;

savepoint duplicate_source;
update public.calendar set rankedin_id=null,rankedin_url='https://www.rankedin.com/en/tournament/81001/duplicate'
  where id=pg_temp.archive_event(2);
do $$begin assert pg_temp.archive_source(1) ? 'issue'; end $$;
rollback to duplicate_source;

savepoint invalid_source;
update public.calendar set rankedin_url='https://www.rankedin.com/en/tournament/81002/conflict'
  where id=pg_temp.archive_event(1);
do $$begin assert pg_temp.archive_source(1) ? 'issue'; end $$;
rollback to invalid_source;

savepoint ineligible_event;
update public.calendar set registration_access='code' where id=pg_temp.archive_event(1);
do $$begin assert pg_temp.archive_source(1) ? 'issue'; end $$;
rollback to ineligible_event;

savepoint native_predecessor;
update public.calendar set is_manual=true where id=pg_temp.archive_event(1);
insert into public.tournament_divisions(id,event_id,name)
  values('93000000-0000-4000-8000-000000000001',pg_temp.archive_event(1),'Owned native draws');
insert into public.draws(event_id,division_id,format,status)
  values(pg_temp.archive_event(1),'93000000-0000-4000-8000-000000000001','knockout','published');
do $$begin assert pg_temp.archive_source(1) ? 'issue'; end $$;
rollback to native_predecessor;

do $$begin perform set_config('fixture.source_evidence',pg_temp.archive_source(1)->>'evidenceKey',true); end $$;
update private.rankedin_history_records set last_seen_at=last_seen_at+interval '1 minute'
  where record_key='published-tournament:81001';
do $$begin
  assert pg_temp.archive_source(1)->>'evidenceKey'=current_setting('fixture.source_evidence');
end $$;
savepoint visibility_change;
update public.players set visible=false where id=105;
do $$begin
  assert pg_temp.archive_source(1)->>'evidenceKey'<>current_setting('fixture.source_evidence');
  assert pg_temp.archive_source(1)#>'{summary,nonpublicAwardCount}'='2';
end $$;
rollback to visibility_change;

savepoint bad_player_proof;
update private.rankedin_history_records
  set data=jsonb_set(data,'{rankingAwardEvidence,divisions,0,rows,1,providerIds,1}','"R000000001"')
  where record_key='published-tournament:81001';
do $$begin assert pg_temp.archive_source(1) ? 'issue'; end $$;
rollback to bad_player_proof;

-- An old public client receives the existing public summary/points shape, even
-- after a newer worker captures private exact-identity evidence.
set local role anon;
do $$declare summary jsonb:=public.get_rankedin_event_publication(pg_temp.archive_event(1),'81001','summary');
  points jsonb:=public.get_rankedin_event_publication(pg_temp.archive_event(1),'81001','points');
begin
  assert summary#>'{payload,hasResults}'='true' and summary::text not like '%rankingAwardEvidence%';
  assert points#>'{payload,rankingId}'='15809' and points::text not like '%R0000000%';
end $$;
reset role;
\ir native-sapa-archived-award-identity-read.sql
rollback;
