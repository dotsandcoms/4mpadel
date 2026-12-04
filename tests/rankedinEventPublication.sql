\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_rankedin_publication_test'
    or exists (select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use an empty disposable historical publication database';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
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

-- Run from the repository root. The fixture feeds synthetic responses to the production capture.
\set capture `node tests/fixtures/build-rankedin-event-publication.mjs`
set local fixture.rankedin_capture=:'capture';
set local role service_role;
do $$
declare
  capture jsonb:=current_setting('fixture.rankedin_capture')::jsonb;
  page jsonb:=capture->'page';
  job jsonb;
  saved boolean;
begin
  perform public.rankedin_history_seed(false,jsonb_build_array(capture->'target')||'[
    {"key":"tournament:75314","kind":"tournament","args":{"event_id":"75314","event_key":"tournament:75314"}},
    {"key":"tournament:publication:75315","kind":"tournament","args":{"event_id":"75315","event_key":"tournament:75315","publication":true}}
  ]'::jsonb);
  job:=public.rankedin_history_claim_publications(array['tournament:publication:75314']);
  if job->>'key' is distinct from 'tournament:publication:75314'
    or job->'args' is distinct from capture#>'{target,args}'
    or public.rankedin_history_claim_publications(array['tournament:publication:75314']) is not null then
    raise exception 'A publication pilot claimed an unrelated job'; end if;
  saved:=public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,page->>'state',
    (page->>'nextSeconds')::integer,coalesce(page->'cursor','{}'),page->>'issue',page->'records',page->'jobs');
  if saved is distinct from true then raise exception 'The worker could not save a whole publication'; end if;
  if (select count(*) from private.rankedin_history_records)<>1
    or exists (select from private.rankedin_history_jobs where job_key<>job->>'key'
      and (lease_id is not null or completed_at is not null)) then
    raise exception 'The exact capture affected unrelated archive work'; end if;
end $$;
reset role;
do $$begin
  if has_table_privilege('anon','private.rankedin_history_records','select')
    or has_function_privilege('authenticated','public.rankedin_history_claim_publications(text[])','EXECUTE')
    or has_function_privilege('anon','public.rankedin_history_finish(text,uuid,text,integer,jsonb,text,jsonb,jsonb)','EXECUTE') then
    raise exception 'Public clients gained access to the private archive'; end if;
end $$;
set local role anon;
do $$declare snapshot jsonb; matches jsonb; points jsonb; draw jsonb; event_id integer; begin
  snapshot:=public.get_rankedin_event_publication(10,'75314','summary');
  if snapshot->>'eventId' is distinct from '10' or snapshot->>'providerId' is distinct from '75314'
    or snapshot->>'section' is distinct from 'summary' or snapshot->>'source' is distinct from 'archive'
    or snapshot->'stale' is distinct from 'false'::jsonb or snapshot->>'updatedAt' is null
    or jsonb_array_length(snapshot#>'{payload,classes}') is distinct from 2
    or snapshot#>>'{payload,classes,0,Id}' is distinct from '21' or snapshot#>>'{payload,hasResults}' is distinct from 'true'
    or jsonb_array_length(snapshot#>'{payload,winners}') is distinct from 2
    or snapshot#>>'{payload,winners,0,Winner,Name}' is distinct from 'Winner 21 & Partner' then
    raise exception 'Invalid public summary projection'; end if;
  matches:=public.get_rankedin_event_publication(10,'75314','matches');
  points:=public.get_rankedin_event_publication(10,'75314','points');
  draw:=public.get_rankedin_event_publication(10,'75314','draw','21',0,0);
  if jsonb_array_length(matches->'payload') is distinct from 3 or matches#>>'{payload,0,Id}' is distinct from '112'
    or jsonb_array_length(points#>'{payload,divisions}') is distinct from 2
    or points#>>'{payload,divisions,0,rows,0,points}' is distinct from '0'
    or draw#>>'{payload,0,BaseType}' is distinct from 'Elimination'
    or jsonb_array_length(draw->'payload') is distinct from 8
    or public.get_rankedin_event_publication(10,'75314','draw','22',1,0)#>>'{payload,0,BaseType}' is distinct from 'RoundRobin'
    or public.get_rankedin_event_publication(10,'75314','draw','21',0,2)->'payload' is distinct from 'null'::jsonb
    or public.get_rankedin_event_publication(10,'75314','draw','456',0,1)->'payload' is distinct from 'null'::jsonb
    or public.get_rankedin_event_publication(10,'75314','classes','21',0,0) is not null then
    raise exception 'Archive sections must use the exact requested division, stage and strength'; end if;
  if jsonb_build_array(snapshot,matches,points,draw)::text like '%private-data-do-not-publish%' then
    raise exception 'Private provider values appeared in the public archive'; end if;
  foreach event_id in array array[11,12,13,14,15,16,18,19] loop
    if public.get_rankedin_event_publication(event_id,'75314','classes') is not null then
      raise exception 'The archived publication crossed scope for event %', event_id; end if;
  end loop;
  if public.get_rankedin_event_publication(17,'75314','classes') is null
    or public.get_rankedin_event_publication(20,'75314','classes') is null
    or public.get_rankedin_event_publication(10,'75315','classes') is not null then
    raise exception 'Exact historical links must retain the publication'; end if;
  snapshot:=public.get_rankedin_event_roster(10,'75314');
  if snapshot->>'section' is distinct from 'roster' or jsonb_array_length(snapshot->'payload') is distinct from 2
    or snapshot->'updatedAt' is distinct from matches->'updatedAt'
    or snapshot#>'{payload,0,teams}' is distinct from '[
      {"entryId":"171","position":1,"players":[{"name":"Fixture Player","rankedinId":"R000000123","country":"ZA"},{"name":"Pair Partner"}]},
      {"entryId":"172","position":2,"players":[{"name":"Archived Solo","rankedinId":"R000000124"}]}
    ]'::jsonb then raise exception 'Only ordered public roster fields may appear'; end if;
  foreach event_id in array array[11,12,13,14,15,16,18,19] loop
    if public.get_rankedin_event_roster(event_id,'75314') is not null then
      raise exception 'The archived roster crossed scope for event %', event_id; end if;
  end loop;
end $$;
reset role;
savepoint before_private_fields;
update private.rankedin_history_records
set data=jsonb_set(
  jsonb_set(data||'{"internal":"Archive-only metadata"}','{roster,0,teams,0,paymentStatus}','"keep-private"'),
  '{roster,0,teams,0,players,1}',
  data#>'{roster,0,teams,0,players,1}'||'{"email":"keep-private@example.test","rankedinId":"wrong-id","country":"private"}')
where kind='event';
set local role anon;
do $$declare roster jsonb:=public.get_rankedin_event_roster(10,'75314'); begin
  if roster::text like '%keep-private%'
    or roster#>'{payload,0,teams,0,players,1}' is distinct from '{"name":"Pair Partner"}'::jsonb
    or public.get_rankedin_event_publication(10,'75314','summary')::text like '%Archive-only metadata%' then
    raise exception 'Archive storage fields crossed the public projection'; end if;
end $$;
rollback to savepoint before_private_fields;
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
do $$begin
  if to_regclass('private.rankedin_history_records') is not null or to_regclass('private.rankedin_history_jobs') is not null then
    raise exception 'The rehearsal left archive tables after rollback'; end if;
end $$;
\echo 'Verified historical publication SQL fixture passed'
