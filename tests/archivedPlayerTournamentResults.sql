\set ON_ERROR_STOP on
begin;

do $$
begin
  if current_database()<>'fourm_archived_player_tournament_results_test'
    or exists(select from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use the empty disposable archived player results database';
  end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create table public.calendar (
  id bigint primary key, event_name text, rankedin_id text, rankedin_url text, is_visible boolean, is_league boolean,
  is_manual boolean, event_status text, registration_access text, sanction_status text, start_date date, end_date date,
  cancelled_at timestamptz
);
create table public.draws (event_id bigint, status text);
create table public.players (
  id bigint primary key, rankedin_id text, rankedin_profile_url text, approved boolean, account_type text, is_listed boolean
);
create view public.players_public as select id from public.players where is_listed;

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261208151813_serve_reviewed_historical_event_archive.sql
\ir ../supabase/migrations/20261208154215_archived_tournament_matches_for_exact_players.sql

insert into public.players values
  (9007199254740993,'R000000001','https://www.rankedin.com/en/player/R000000001',true,'player',true),
  (8,'R000000008',null,true,'player',true),(9,'R000000009',null,true,'player',false);
insert into private.rankedin_history_records(kind,record_key,data) values
  ('player','R000000001','{"player_ids":["R000000001"],"internal_id":"7001"}'),
  ('player','R000000008','{"player_ids":["R000000008"],"internal_id":"7008"}'),
  ('player','R000000009','{"player_ids":["R000000009"],"internal_id":"7009"}');

insert into public.calendar
select event_id,'Fictional Archive Open',provider_id,null,visible,false,false,status,'public','approved',
  '2024-08-12','2024-08-13',case when event_id=15 then now() end
from (values
  (9007199254740995,'75001',true,'completed'),(11,'75002',false,'completed'),(12,'75003',true,'cancelled'),
  (13,'75004',true,'draft'),(14,'75005',true,'withdrawn'),(15,'75006',true,'open')
) v(event_id,provider_id,visible,status);

with result as (
  select jsonb_build_object('Id',id,'Date',played_at,'ScheduleWithheld',withheld,'ShowResult',shown,
    'Challenger',jsonb_build_object('Player1Id',first_id,'Name','Fictional player A',
      'Player2Id',second_id,'Player2Name','Fictional player B','email','fictional-private@example.test'),
    'Challenged',jsonb_build_object('Player1Id',case when id=502 then to_jsonb(third_id::text) else to_jsonb(third_id) end,'Name','Fictional player C'),
    'MatchResult',jsonb_build_object('IsPlayed',played,'HasCancellation',cancelled,'IsFirstParticipantWinner',winner,'Score',score)) data
  from (values
    (501,7000,7001,7002,null,true,true,true,false,false,'{"FirstParticipantScore":0,"SecondParticipantScore":1}'::jsonb),
    (502,7000,7002,7001,'2024-08-13T09:00:00+02:00',false,true,true,false,false,
      '{"FirstParticipantScore":0,"SecondParticipantScore":2,"DetailedScoring":[{"FirstParticipantScore":1,"SecondParticipantScore":6},{"FirstParticipantScore":0,"SecondParticipantScore":6}]}'::jsonb),
    (503,7000,7001,7002,null,true,false,true,false,true,'{"FirstParticipantScore":2,"SecondParticipantScore":0}'::jsonb),
    (504,7000,7001,7002,null,true,true,false,false,true,'{"FirstParticipantScore":2,"SecondParticipantScore":0}'::jsonb),
    (505,7000,7001,7002,null,true,true,true,true,true,'{"FirstParticipantScore":2,"SecondParticipantScore":0}'::jsonb),
    (506,7001,7000,7001,null,true,true,true,false,true,'{"FirstParticipantScore":2,"SecondParticipantScore":0}'::jsonb),
    (507,7001,7000,7002,null,true,true,true,false,true,'{"FirstParticipantScore":2,"SecondParticipantScore":"not a numeric score"}'::jsonb),
    (508,7001,7000,7002,null,true,true,true,false,true,'{"FirstParticipantScore":2,"SecondParticipantScore":0}'::jsonb),
    (508,7001,7000,7002,null,true,true,true,false,true,'{"FirstParticipantScore":2,"SecondParticipantScore":0}'::jsonb)
  ) m(id,first_id,second_id,third_id,played_at,withheld,shown,played,cancelled,winner,score)
)
insert into private.rankedin_history_records(kind,record_key,event_key,data)
select 'event','published-tournament:'||rankedin_id,'tournament:'||rankedin_id,
  jsonb_build_object('version',1,'providerId',rankedin_id,'classes','[{"IsPublished":true}]'::jsonb,
    'draws','[{}]'::jsonb,'winners','[]'::jsonb,'matches',(
      select jsonb_agg(case when c.id=9007199254740995 then data
        else jsonb_set(data,'{Id}',to_jsonb((data->>'Id')::bigint+c.id*1000)) end)
      from result))
from public.calendar c;

set local role anon;
do $$
declare first_page jsonb; second_page jsonb; empty_history jsonb; observed jsonb;
begin
  first_page:=public.get_public_player_archived_tournament_results(9007199254740993,'R000000001',0,1);
  second_page:=public.get_public_player_archived_tournament_results(9007199254740993,'R000000001',1,1);
  if first_page is null or not first_page @> '{"source":"archive","coverage":"published-tournament-results",
    "playerId":"9007199254740993","rankedinId":"R000000001","total":2}'
    or first_page->>'revision' !~ '^[a-f0-9]{32}$'
    or first_page->>'revision' is distinct from second_page->>'revision'
    or first_page#>>'{matches,0,MatchId}' is distinct from '502'
    or first_page#>'{matches,0,Info,ArchivedCalendarEventId}' is distinct from '"9007199254740995"'::jsonb
    or second_page#>'{matches,0,Info,ArchivedCalendarEventId}' is distinct from '"9007199254740995"'::jsonb
    or first_page#>'{matches,0,Info,IsWinner}' is distinct from 'true'::jsonb
    or first_page#>>'{matches,0,Info,Date}' is distinct from '2024-08-13T09:00:00+02:00'
    or first_page#>'{matches,0,Score}' is distinct from '{"Score":[{"Score1":1,"Score2":6},{"Score1":0,"Score2":6}],"IsSummary":false}'::jsonb
    or second_page#>>'{matches,0,MatchId}' is distinct from '501'
    or second_page#>>'{matches,0,Info,EventStartDate}' is distinct from '2024-08-12'
    or second_page#>>'{matches,0,Info,Date}' is not null
    or second_page#>>'{matches,0,Info,Challenger1,RankedinId}' is distinct from 'R000000001'
    or second_page#>'{matches,0,Info,IsWinner}' is distinct from 'false'::jsonb
    or second_page#>'{matches,0,Score}' is distinct from '{"Score":[{"Score1":0,"Score2":1}],"IsSummary":true}'::jsonb
    or position('fictional-private' in (first_page::text||second_page::text))>0 then
    raise exception 'Public archive results did not match exact sides, dates, scores and privacy';
  end if;

  perform set_config('TimeZone','America/Los_Angeles',true);
  perform set_config('DateStyle','SQL, DMY',true);
  observed:=public.get_public_player_archived_tournament_results(9007199254740993,'R000000001',0,1);
  if observed is distinct from first_page then
    raise exception 'The same result page must stay stable across caller time zones and date styles';
  end if;

  empty_history:=public.get_public_player_archived_tournament_results(8,'R000000008');
  if empty_history#>'{total}' is distinct from '0'::jsonb
    or empty_history#>>'{coverage}' is distinct from 'published-tournament-results'
    or empty_history ? 'career'
    or public.get_public_player_archived_tournament_results(9,'R000000009') is not null
    or public.get_public_player_archived_tournament_results(8,'R000000001') is not null
    or public.get_public_player_archived_tournament_results(8,'R000000008',0,101) is not null
    or public.get_public_player_archived_tournament_results(8,'R000000008',10001,1) is not null then
    raise exception 'An empty archive must stay partial and exact player and pagination scope must be enforced';
  end if;
end $$;
reset role;

-- Duplicate identities count even when they belong to an omitted profile.
insert into public.players values (19,null,'https://rankedin.com/en/player/R000000001',true,'player',false);
do $$
begin
  if public.get_public_player_archived_tournament_results(9007199254740993,'R000000001') is not null then
    raise exception 'Ambiguous player link was exposed';
  end if;
end $$;
delete from public.players where id=19;

insert into public.calendar select 20,event_name,rankedin_id,rankedin_url,false,is_league,is_manual,event_status,
  registration_access,sanction_status,start_date,end_date,cancelled_at from public.calendar where id=9007199254740995;
do $$
begin
  if public.get_public_player_archived_tournament_results(9007199254740993,'R000000001')->'total' is distinct from '0'::jsonb then
    raise exception 'An ambiguous Calendar link was exposed';
  end if;
end $$;
delete from public.calendar where id=20;
update public.calendar set is_manual=true where id=9007199254740995;
insert into public.draws values(9007199254740995,'published');

set local role authenticated;
do $$
begin
  if public.get_public_player_archived_tournament_results(9007199254740993,'R000000001')->'total' is distinct from '0'::jsonb then
    raise exception 'Historical match was exposed after native publication';
  end if;
end $$;
reset role;

do $$
begin
  if has_table_privilege('anon','private.rankedin_history_records','SELECT')
    or has_function_privilege('anon','private.project_archived_tournament_score(jsonb)','EXECUTE')
    or has_function_privilege('service_role','public.get_public_player_archived_tournament_results(bigint,text,integer,integer)','EXECUTE') then
    raise exception 'Unexpected archive permissions';
  end if;
end $$;
rollback;
\echo E2E passed for exact historic tournament score projection.
