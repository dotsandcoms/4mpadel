\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_rankedin_publication_test'
    or exists (select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use an empty disposable historical publication database';
  end if;
end $$;
create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.calendar (
  id bigint primary key, rankedin_id text, rankedin_url text, is_visible boolean,
  is_league boolean, is_manual boolean, event_status text, registration_access text,
  sanction_status text, start_date date, end_date date
);
create table public.draws (event_id bigint, status text);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../supabase/migrations/20261201150504_serve_verified_historical_tournament_rosters.sql

insert into public.calendar select n, '75314',null,true,false,false,'completed','public','approved',current_date-10,current_date-9
from generate_series(10,20) n;
update public.calendar set rankedin_id='75315' where id=11;
update public.calendar set is_visible=false where id=12;
update public.calendar set registration_access='code' where id=13;
update public.calendar set sanction_status='pending' where id=14;
update public.calendar set event_status='cancelled' where id=15;
update public.calendar set is_manual=true where id in (16,17);
insert into public.draws values (16,'published'),(17,'draft');
update public.calendar set is_league=true where id=18;
update public.calendar set event_status='active',end_date=current_date+4 where id=19;
update public.calendar set rankedin_id=null,rankedin_url='https://www.rankedin.com/en/tournament/75314/test' where id=20;

set local role service_role;
select public.rankedin_history_seed(false, '[
  {"key":"tournament:75314","kind":"tournament","args":{"event_id":"75314"}},
  {"key":"tournament:publication:75314","kind":"tournament","args":{"event_id":"75314","publication":true}},
  {"key":"tournament:publication:75315","kind":"tournament","args":{"event_id":"75315","publication":true}}
]');
do $$declare job jsonb; saved boolean; begin
  job:=public.rankedin_history_claim_publications(array['tournament:publication:75314']);
  if job->>'key' is distinct from 'tournament:publication:75314'
    or public.rankedin_history_claim_publications(array['tournament:publication:75314']) is not null then
    raise exception 'A publication pilot claimed an unrelated job'; end if;
  saved:=public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'done',2592000,'{}',null,
    '[{"kind":"event","key":"published-tournament:75314","event_key":"tournament:75314","data":{
      "version":1,"providerId":"75314","capturedAt":"2026-11-01T14:00:00Z",
      "classes":[{"Id":123,"Name":"Open","IsPublished":true,"TournamentDraws":[{"Id":555,"Stage":0,"Strength":1}]}],
      "matches":[{"Id":455,"ShowResult":true,"MatchResult":{"IsPlayed":true}}],
      "draws":[{"classId":"123","stage":0,"strength":1,"payload":[{"BaseType":"Elimination"}]}],
      "winners":[{"className":"Open","Winner":{"Name":"Public fixture"}}],
      "pointsStatus":"verified","points":{"rankingId":15809,"divisions":[{"name":"Open","rows":[{"points":0}]}]},
      "rosterStatus":"verified","roster":[{"classId":"123","name":"Open","teams":[
        {"entryId":"999","position":1,"withdrawn":false,"players":[{"name":"Solo Fixture","rankedinId":"R999999990","email":"keep-private@example.test","country":"ZA"}]},
        {"entryId":"1000","position":2,"paymentStatus":"keep-private","players":[{"name":"Public Match","rankedinId":"wrong-id","country":"private"},{"name":"Partner Fixture"}]}
      ]}],
      "internal":"Archive-only metadata"
    }}]');
  if saved is distinct from true then raise exception 'The worker could not save a whole publication'; end if;
end $$;
reset role;
do $$begin
  if has_table_privilege('anon','private.rankedin_history_records','select')
    or has_function_privilege('authenticated','public.rankedin_history_claim_publications(text[])','EXECUTE')
    or has_function_privilege('anon','public.rankedin_history_finish(text,uuid,text,integer,jsonb,text,jsonb,jsonb)','EXECUTE') then
    raise exception 'Public clients gained access to the private archive'; end if;
end $$;
set local role anon;
do $$declare snapshot jsonb; event_id integer; begin
  snapshot:=public.get_rankedin_event_publication(10,'75314','summary');
  if snapshot->>'eventId' is distinct from '10' or snapshot->>'section' is distinct from 'summary'
    or snapshot#>>'{payload,classes,0,Id}' is distinct from '123' or snapshot#>>'{payload,hasResults}' is distinct from 'true'
    or snapshot#>>'{payload,winners,0,Winner,Name}' is distinct from 'Public fixture'
    or snapshot::text like '%Archive-only metadata%' then raise exception 'Invalid public summary projection'; end if;
  if public.get_rankedin_event_publication(10,'75314','matches')#>>'{payload,0,Id}' is distinct from '455'
    or public.get_rankedin_event_publication(10,'75314','points')#>>'{payload,divisions,0,rows,0,points}' is distinct from '0'
    or public.get_rankedin_event_publication(10,'75314','draw','123',0,1)#>>'{payload,0,BaseType}' is distinct from 'Elimination'
    or public.get_rankedin_event_publication(10,'75314','draw','123',0,2)->'payload' is distinct from 'null'::jsonb
    or public.get_rankedin_event_publication(10,'75314','draw','456',0,1)->'payload' is distinct from 'null'::jsonb
    or public.get_rankedin_event_publication(10,'75314','classes','123',0,1) is not null then
    raise exception 'Archive sections must use the exact requested division, stage and strength'; end if;
  foreach event_id in array array[11,12,13,14,15,16,18,19] loop
    if public.get_rankedin_event_publication(event_id,'75314','classes') is not null then
      raise exception 'The archived publication crossed scope for event %', event_id; end if;
  end loop;
  if public.get_rankedin_event_publication(17,'75314','classes') is null
    or public.get_rankedin_event_publication(20,'75314','classes') is null
    or public.get_rankedin_event_publication(10,'75315','classes') is not null then
    raise exception 'Exact historical links must retain the publication'; end if;
  snapshot:=public.get_rankedin_event_roster(10,'75314');
  if snapshot->>'section' is distinct from 'roster'
    or snapshot#>'{payload,0,teams}' is distinct from '[
      {"entryId":"999","position":1,"players":[{"name":"Solo Fixture","rankedinId":"R999999990","country":"ZA"}]},
      {"entryId":"1000","position":2,"players":[{"name":"Public Match"},{"name":"Partner Fixture"}]}
    ]'::jsonb then raise exception 'Only ordered public roster fields may appear'; end if;
  foreach event_id in array array[11,12,13,14,15,16,18,19] loop
    if public.get_rankedin_event_roster(event_id,'75314') is not null then
      raise exception 'The archived roster crossed scope for event %', event_id; end if;
  end loop;
end $$;
reset role;
savepoint before_malformed_roster;
update private.rankedin_history_records set data=jsonb_set(data,'{roster,0,teams,0,players}','{}') where kind='event';
set local role anon;
do $$begin
  if public.get_rankedin_event_roster(10,'75314') is not null then raise exception 'A malformed roster was exposed'; end if;
end $$;
rollback to savepoint before_malformed_roster;
update private.rankedin_history_records set data=jsonb_set(data,'{rosterStatus}','"unavailable"') where kind='event';
set local role authenticated;
do $$begin
  if public.get_rankedin_event_roster(10,'75314') is not null
    or public.get_rankedin_event_publication(10,'75314','summary') is null then
    raise exception 'Failed roster verification must hide the roster while preserving the draw'; end if;
end $$;
reset role;
update private.rankedin_history_records set data=jsonb_set(data,'{pointsStatus}','"no-sapa"') where kind='event';
set local role anon;
do $$begin
  if public.get_rankedin_event_publication(10,'75314','points')->'payload' is distinct from 'null'::jsonb then
    raise exception 'Previously saved award data must not be served after the ranking is no longer published'; end if;
end $$;
reset role;
update private.rankedin_history_records set data=jsonb_set(data,'{pointsStatus}','"unverified"') where kind='event';
set local role anon;
do $$begin
  if public.get_rankedin_event_publication(10,'75314','points') is not null then
    raise exception 'Unverified ranking points must remain unavailable'; end if;
end $$;
reset role;
update private.rankedin_history_records set data=jsonb_set(data,'{classes,0,IsPublished}','false') where kind='event';
set local role authenticated;
do $$begin
  if public.get_rankedin_event_publication(10,'75314','matches') is not null then
    raise exception 'An unverified archive must never supply a public match'; end if;
end $$;
rollback;
\echo 'Verified historical publication SQL fixture passed'
