\set ON_ERROR_STOP on
begin;

do $$
begin
  if current_database() <> 'fourm_historical_event_archive_test' or
    exists (select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use an empty disposable historical archive database';
  end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create table public.calendar (
  id bigint primary key, rankedin_id text, rankedin_url text, is_visible boolean, is_league boolean,
  is_manual boolean, event_status text, registration_access text, sanction_status text, start_date date, end_date date,
  cancelled_at timestamptz
);
create table public.draws (event_id bigint, status text);

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261208151813_serve_reviewed_historical_event_archive.sql

insert into public.calendar
select id, '75314', null, true, false, false, 'completed', 'public', 'approved', current_date-10, current_date-9, null
from generate_series(10, 27) id;
update public.calendar set rankedin_id='75315' where id=11;
update public.calendar set is_visible=false where id=12;
update public.calendar set registration_access='code' where id=13;
update public.calendar set sanction_status='pending' where id=14;
update public.calendar set event_status='cancelled' where id=15;
update public.calendar set is_manual=true where id=16;
insert into public.draws values (16,'published');
update public.calendar set is_league=true where id=17;
update public.calendar set event_status='open', end_date=current_date+6 where id=18;
update public.calendar set rankedin_id=null, rankedin_url='https://rankedin.com/en/tournament/75314/fixture' where id=19;
update public.calendar set rankedin_id=null, rankedin_url='https://rankedin.com/en/tournament/753140/other' where id=20;
update public.calendar set event_status=' Draft ' where id=21;
update public.calendar set event_status='pending' where id=22;
update public.calendar set event_status='PRIVATE' where id=23;
update public.calendar set event_status='withdrawn' where id=24;
update public.calendar set event_status='canceled' where id=25;
update public.calendar set event_status='open', cancelled_at=now() where id=26;
update public.calendar set event_status=' Finished ' where id=27;

insert into private.rankedin_history_records (kind, record_key, event_key, data) values (
  'event', 'published-tournament:75314', 'tournament:75314', '{
    "version":1,"providerId":"75314","internal":"fixture-private",
    "classes":[{"Id":18,"Name":"Open","IsPublished":true,"TournamentDraws":[{"Id":21,"Stage":0,"Strength":1}]}],
    "draws":[{"classId":"18","stage":0,"strength":1,"payload":[{"BaseType":"RoundRobin"}]}],
    "matches":[{"Id":11,"MatchResult":{"IsPlayed":true,"Score":{"FirstParticipantScore":2,"SecondParticipantScore":0}}}],
    "winners":[],"pointsStatus":"verified","points":{"rankingId":15809,"divisions":[{"name":"Open","rows":[{"position":"1","players":["Player A"],"points":0}]}]},
    "rosterStatus":"verified","roster":[{"classId":"18","teams":[{"position":1,"entryId":"88","players":[
      {"name":"Player A","rankedinId":"R000000123","country":"ZA","email":"fixture-private"}
    ]}]}]
  }'
);

do $$
begin
  if has_table_privilege('anon','private.rankedin_history_records','SELECT')
    or has_table_privilege('authenticated','private.rankedin_history_records','SELECT') then
    raise exception 'Public clients received private archive table access';
  end if;
  if not has_function_privilege('anon','public.get_rankedin_event_publication(bigint,text,text,text,integer,integer)','EXECUTE')
    or not has_function_privilege('authenticated','public.get_rankedin_event_roster(bigint,text)','EXECUTE') then
    raise exception 'The signed-out publication or signed-in roster grant is missing';
  end if;
end $$;

set local role anon;
do $$
declare summary jsonb; draw jsonb; roster jsonb; points jsonb; event_id bigint;
begin
  summary := public.get_rankedin_event_publication(10,'75314','summary');
  draw := public.get_rankedin_event_publication(10,'75314','draw','18',0,1);
  roster := public.get_rankedin_event_roster(10,'75314');
  points := public.get_rankedin_event_publication(10,'75314','points');
  if summary->>'source' is distinct from 'archive' or summary->>'eventId' is distinct from '10'
    or summary->>'providerId' is distinct from '75314' or summary#>'{payload,hasResults}' is distinct from 'true'::jsonb
    or draw#>>'{payload,0,BaseType}' is distinct from 'RoundRobin'
    or public.get_rankedin_event_publication(10,'75314','matches')#>>'{payload,0,MatchResult,Score,FirstParticipantScore}' is distinct from '2'
    or points#>'{payload,divisions,0,rows,0,points}' is distinct from '0'::jsonb
    or roster#>'{payload,0,teams,0,players,0}' is distinct from '{"name":"Player A","rankedinId":"R000000123","country":"ZA"}'::jsonb
    or jsonb_build_array(summary,draw,roster,points)::text like '%fixture-private%' then
    raise exception 'Verified public archive data or its privacy contract did not match the fixture';
  end if;
  if public.get_rankedin_event_publication(10,'75314','draw','18',0,11)->'payload' is distinct from 'null'::jsonb
    or public.get_rankedin_event_publication(10,'75314','draw','18',-1,1) is not null
    or public.get_rankedin_event_publication(10,'75314','classes','18') is not null
    or public.get_rankedin_event_publication(19,'75314','classes') is null
    or public.get_rankedin_event_publication(27,'75314','classes') is null then
    raise exception 'Archive coordinates must read the exact covered event, division and draw';
  end if;
  foreach event_id in array array[11,12,13,14,15,16,17,18,20,21,22,23,24,25,26,999] loop
    if public.get_rankedin_event_publication(event_id,'75314','classes') is not null
      or public.get_rankedin_event_roster(event_id,'75314') is not null then
      raise exception 'Public archive leaked event %', event_id;
    end if;
  end loop;
end $$;
reset role;

update private.rankedin_history_records
set data=jsonb_set(jsonb_set(data,'{pointsStatus}','"no-sapa"'),'{rosterStatus}','"unverified"');

set local role authenticated;
do $$
begin
  if public.get_rankedin_event_publication(10,'75314','points')->'payload' is distinct from 'null'::jsonb
    or public.get_rankedin_event_roster(10,'75314') is not null then
    raise exception 'Published absence must not expose stale points or an unverified roster';
  end if;
end $$;
reset role;

rollback;
