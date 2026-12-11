-- Run at the repository root with an empty fictional fourm_verified_import_reader_test database.
-- psql -X -d fourm_verified_import_reader_test -v verified_import_reader=/absolute/path/to/reader.sql -f tests/tournament/public-verified-player-history.sql
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_verified_import_reader_test' or inet_server_addr() is not null
     or exists(select from pg_namespace where nspname='private')
     or exists(select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty fourm_verified_import_reader_test database over its local Unix socket';
  end if;
end $$;
begin;
set local plpgsql.check_asserts=on;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role; exception when duplicate_object then null; end $$;

create table public.players(id bigint primary key,approved boolean,account_type text,rankedin_id text,listed boolean);
alter table public.players add column rankedin_profile_url text;
create view public.players_public as select id,approved,account_type,rankedin_id from public.players where approved and listed;
create table public.player_matches(rankedin_id varchar primary key,past_matches jsonb,past_matches_updated_at timestamptz);
grant select on public.player_matches to anon,authenticated;
\i supabase/migrations/20261123114507_rankedin_history_archive.sql

insert into public.players(id,approved,account_type,rankedin_id,listed) values
  (9007199254740993,true,'player',' r900000001 ',true),(2,true,'player','R900000002',true),
  (3,true,'player','R900000003',true),(4,true,'player','R900000004',false),
  (5,true,'coach','R900000005',true),(6,false,'player','R900000006',false);
insert into public.player_matches values
  ('R900000001','[{"MatchId":"990","Info":{"EventName":"Fictional legacy result"}}]',now()-interval '100 days'),
  ('R900000003','[{"MatchId":"991","Info":{"EventName":"Fictional cached result"}}]',now()-interval '200 days');

create function pg_temp.snapshot(p_provider text,p_internal text,p_snapshot uuid,p_match bigint,p_coverage text default 'complete-provider-feed')
returns jsonb language sql stable as $$
  select jsonb_build_object('publication',jsonb_build_object('version',1,'snapshotId',p_snapshot,
    'providerId',p_provider,'internalId',p_internal,'coverage',p_coverage,'total',2,'capturedAt','2026-01-01T12:00:00Z',
    'private_note','fictional-archive-marker','career',jsonb_build_object('played',2,'wins',1,'losses',1),
    'matches',jsonb_build_array(jsonb_build_object('ChallengeId',p_match::text,'Info',jsonb_build_object(
      'EventName','Fictional Historical Open','Date','01/01/2025 12:00','IsWinner',true,
      'Challenger',jsonb_build_object('Name','Fictional Team A','RankedinId',p_provider,'private_note','fictional-archive-marker'),
      'Challenged',jsonb_build_object('Name','Fictional Team B')),
      'Score',jsonb_build_object('Score','[{"Score1":6,"Score2":0,"private_note":"fictional-archive-marker"}]'::jsonb)),
    jsonb_build_object('MatchId',(p_match-1)::text,'Info',jsonb_build_object('EventName','Fictional Earlier Open',
      'Date','15/12/2024 12:00','IsWinner',false,'Challenger',jsonb_build_object('Name','Fictional Team C'),
      'Challenged',jsonb_build_object('Name','Fictional Team A','RankedinId',p_provider)))))
  )
$$;
insert into private.rankedin_history_records(kind,record_key,data,last_seen_at)
select 'player','R90000000'||i,jsonb_build_object('internal_id',(1500+i)::text),'2026-01-01T12:00:00Z' from generate_series(1,6) i;
insert into private.rankedin_history_records(kind,record_key,data,last_seen_at)
select 'player','published-player-matches:R90000000'||i||':'||(1500+i),
  pg_temp.snapshot('R90000000'||i,(1500+i)::text,'a0000000-0000-4000-8000-000000000001',100*i),
  '2026-01-01T12:00:00Z' from generate_series(1,6) i where i<>3;
insert into private.rankedin_history_records(kind,record_key,data) values
  ('player','published-player-matches:R900000003:1503',pg_temp.snapshot('R900000003','1503',
     'b0000000-0000-4000-8000-000000000001',301,'partial')),
  ('match','challenge:303','{"first_players":[{"id":"R900000003","internal_id":"1503"}],"first_won":true}');
create temp table archive_before_reader as select * from private.rankedin_history_records;
create temp table cache_before_reader as select * from public.player_matches;
do $$ begin
  assert to_regprocedure('public.get_public_player_rankedin_match_history(bigint,text,integer,integer)') is null;
end $$;
\i :verified_import_reader

set local role anon;
do $$
declare first_page jsonb; second_page jsonb; alternate jsonb;
begin
  first_page:=public.get_public_player_rankedin_match_history(9007199254740993,'R900000001',0,1);
  second_page:=public.get_public_player_rankedin_match_history(9007199254740993,'R900000001',1,1);
  alternate:=public.get_public_player_rankedin_match_history(2,'R900000002');
  assert first_page @> '{"source":"archive","coverage":"complete-provider-feed","playerId":"9007199254740993","total":2}';
  assert first_page->'snapshotId'=second_page->'snapshotId' and first_page->'updatedAt'=second_page->'updatedAt';
  assert first_page#>>'{matches,0,ChallengeId}'='100' and second_page#>>'{matches,0,MatchId}'='99';
  assert first_page#>'{matches,0,Score,Score,0,Score2}'='0'::jsonb;
  assert alternate @> '{"playerId":"2","rankedinId":"R900000002","total":2}';
  assert alternate#>>'{matches,0,ChallengeId}'='200' and first_page#>>'{matches,0,ChallengeId}'<>'200';
  assert not (first_page::text||second_page::text||alternate::text) like '%fictional-archive-marker%';
  assert public.get_public_player_rankedin_match_history(2,'R900000001') is null;
  assert public.get_public_player_rankedin_match_history(3,'R900000003') is null;
  assert public.get_public_player_rankedin_match_history(4,'R900000004') is null;
  assert public.get_public_player_rankedin_match_history(5,'R900000005') is null;
  assert public.get_public_player_rankedin_match_history(6,'R900000006') is null;
  assert (select past_matches#>>'{0,MatchId}' from public.player_matches where rankedin_id='R900000003')='991';
end $$;
reset role;

savepoint conflicting_provider_identity;
insert into private.rankedin_history_records(kind,record_key,data) values ('player','R900000099','{"internal_id":"1501"}');
set local role authenticated;
do $$ begin
  assert public.get_public_player_rankedin_match_history(9007199254740993,'R900000001') is null;
  assert public.get_public_player_rankedin_match_history(2,'R900000002') is not null;
end $$;
reset role;
rollback to conflicting_provider_identity;

savepoint conflicting_4m_identity;
update public.players set rankedin_id=' R900000001 ' where id=2;
set local role authenticated;
do $$ begin
  assert public.get_public_player_rankedin_match_history(9007199254740993,'R900000001') is null;
  assert public.get_public_player_rankedin_match_history(2,'R900000001') is null;
end $$;
reset role;
rollback to conflicting_4m_identity;

do $$ begin
  assert not exists(select * from private.rankedin_history_records except select * from archive_before_reader);
  assert not exists(select * from archive_before_reader except select * from private.rankedin_history_records);
  assert not exists(select * from public.player_matches except select * from cache_before_reader);
  assert not exists(select * from cache_before_reader except select * from public.player_matches);
  assert not has_table_privilege('anon','private.rankedin_history_records','SELECT');
  assert not has_table_privilege('authenticated','private.rankedin_history_records','SELECT');
  assert has_function_privilege('anon','public.get_public_player_rankedin_match_history(bigint,text,integer,integer)','EXECUTE');
  assert has_function_privilege('authenticated','public.get_public_player_rankedin_match_history(bigint,text,integer,integer)','EXECUTE');
  assert not has_function_privilege('service_role','public.get_public_player_rankedin_match_history(bigint,text,integer,integer)','EXECUTE');
  assert not has_function_privilege('authenticated','private.public_rankedin_match_side(jsonb)','EXECUTE');
  assert not has_function_privilege('authenticated','public.rankedin_history_finish(text,uuid,text,integer,jsonb,text,jsonb,jsonb)','EXECUTE');
end $$;
rollback;
\echo PASS: exact saved historical editions, private projections, ambiguous identity denials, and unchanged legacy cache
