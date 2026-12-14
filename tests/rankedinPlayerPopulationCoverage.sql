\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database() <> 'fourm_rankedin_player_population_coverage_test'
    or exists (select 1 from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use an empty disposable player population coverage database';
  end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create table public.players (id bigint primary key,name text,approved boolean,account_type text,
  rankedin_id text,rankedin_profile_url text,listed boolean);
create view public.players_public as select id from public.players where approved and listed;
create table public.player_matches (rankedin_id text primary key,past_matches jsonb,past_matches_updated_at timestamptz,
  upcoming_matches_updated_at timestamptz,updated_at timestamptz);
create table public.calendar (id bigint primary key,event_name text,start_date date,is_visible boolean,
  event_status text,registration_access text,sanction_status text,cancelled_at timestamptz);
create table public.tournament_divisions (id uuid primary key,event_id bigint,name text,cancelled_at timestamptz);
create table public.draws (id uuid primary key,event_id bigint,division_id uuid,format text,status text);
create table public.draw_entries (id uuid primary key,draw_id uuid,player_one_id bigint,player_two_id bigint,
  player_one_name text,player_two_name text);
create table public.draw_matches (id uuid primary key,draw_id uuid,entry_one_id uuid,entry_two_id uuid,winner_entry_id uuid,
  status text,result_type text,result_summary smallint[],round_label text,scheduled_start timestamptz);
create table public.draw_match_sets (match_id uuid,set_number smallint,entry_one_games smallint,entry_two_games smallint);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261208140101_verified_player_match_archive_readback.sql
\ir ../supabase/migrations/20261208140100_scoped_public_native_match_readback.sql

insert into public.players values
  (9007199254740993,'fixture verified archive',true,'player',' r000000001 ',null,true),
  (2,'fixture verified zero',true,'player','R000000002',null,true),
  (3,'fixture public duplicate',true,'player','R000000003',null,true),
  (4,'fixture hidden duplicate',true,'player',' r000000003 ',null,false),
  (5,'fixture native only',true,'player','   ',null,true),
  (6,'fixture cancelled native',true,'player',null,' ',true),
  (7,'fixture URL only',true,'player',null,'https://www.rankedin.com/en/Player/r000000007?x=1',true),
  (8,'fixture URL claimed by canonical ID',true,'player',null,'https://rankedin.com/player/R000000001',true),
  (9,'fixture conflicting stored links',true,'player','R000000009','https://rankedin.com/player/R000000099',true),
  (10,'fixture old cache',true,'player','R000000010',null,true),
  (11,'fixture mixed cache',true,'player','R000000011',null,true),
  (12,'fixture invalid archive',true,'player','R000000012',null,true),
  (13,'fixture invalid link',true,'player','private-invalid-id','https://rankedin.com.example.invalid/player/R000000013',true),
  (14,'fixture duplicate URL',true,'player',null,'https://rankedin.com/player/R000000014',true),
  (15,'fixture approved coach',true,'coach','R000000002',null,true),
  (16,'fixture hidden URL claimant',true,'player',null,'https://rankedin.com/player/R000000014',false),
  (17,'fixture unapproved player',false,'player','R000000001',null,true),
  (18,'fixture matching links',true,'player','R000000018','https://rankedin.com/player/R000000018',true);

insert into public.player_matches values
  ('R000000001','[{"Info":{"EventName":"fixture verified cache"}}]',now()-interval '12 days',now(),now()),
  ('R000000003','[{"Info":{"EventName":"fixture duplicate cache"}}]',now(),now(),now()),
  ('R000000007','[{"Info":{"EventName":"fixture URL candidate cache"}}]',now(),now(),now()),
  ('R000000009','[{"Info":{"EventName":"fixture conflicting cache"}}]',now(),now(),now()),
  ('R000000010','[{"Info":{"EventName":"fixture old cache"}}]',now()-interval '8 days',now(),now()),
  ('R000000011','[{"Info":{"EventName":"fixture usable row"}},{"Info":{"EventName":" \t eVeNTNamE \n "}}]',null,now(),now()),
  (' r000000011 ','[{"Info":{"EventName":"fixture wrong cache key"}}]',now(),now(),now()),
  ('R000000012','[{"Info":{"EventName":" EventName "}},{"Info":{"EventName":12}}]',now(),now(),now()),
  ('R000000018','[{"Info":{"EventName":"fixture fresh cache"}}]',now()-interval '2 days',now(),now());

create function pg_temp.history_publication(p_provider text,p_internal text,p_played boolean) returns jsonb
language sql immutable as $$
  select jsonb_build_object('publication',jsonb_build_object(
    'version',1,'snapshotId','01234567-0123-4123-8123-0123456789ab','providerId',p_provider,
    'internalId',p_internal,'coverage','complete-provider-feed','total',p_played::integer,
    'career',jsonb_build_object('played',p_played::integer,'wins',p_played::integer,'losses',0),
    'matches',case when p_played then jsonb_build_array(jsonb_build_object('MatchId','123','Info',jsonb_build_object(
      'EventName','fixture archive match','Date','08/06/2025 09:00','Challenger',
      jsonb_build_object('Name','fixture owner','RankedinId',p_provider),'Challenged',jsonb_build_object('Name','fixture opponent')
    ))) else '[]'::jsonb end))
$$;
insert into private.rankedin_history_records(kind,record_key,data,last_seen_at) values
  ('player','R000000001','{"internal_id":"101","player_ids":["R000000001"]}',now()),
  ('player','R000000002','{"internal_id":"102","player_ids":["R000000002"]}',now()),
  ('player','R000000003','{"internal_id":"103","player_ids":["R000000003"]}',now()),
  ('player','R000000007','{"internal_id":"107","player_ids":["R000000007"]}',now()),
  ('player','R000000009','{"internal_id":"109","player_ids":["R000000009"]}',now()),
  ('player','R000000010','{"internal_id":"110","player_ids":["R000000010"]}',now()),
  ('player','R000000011','{"internal_id":"112","player_ids":["R000000011"]}',now()),
  ('player','R000000012','{"internal_id":"112","player_ids":["R000000012"]}',now()),
  ('player','R000000018','{"internal_id":"118","player_ids":["R000000018","R000000013"]}',now()),
  ('player','published-player-matches:R000000001:101',pg_temp.history_publication('R000000001','101',true),now()),
  ('player','published-player-matches:R000000002:102',pg_temp.history_publication('R000000002','102',false),now()),
  ('player','published-player-matches:R000000003:103',pg_temp.history_publication('R000000003','103',true),now()),
  ('player','published-player-matches:R000000007:107',pg_temp.history_publication('R000000007','107',true),now()),
  ('player','published-player-matches:R000000009:109',pg_temp.history_publication('R000000009','109',true),now()),
  ('player','published-player-matches:R000000012:112',
    jsonb_set(pg_temp.history_publication('R000000012','112',true),'{publication,matches,0,ShowResult}','false'),now()),
  ('player','published-player-participation:R000000001:101','{}',now()),
  ('event','published-tournament:70008','{}',now()),
  ('event','tournament:70009','{}',now());

create function pg_temp.normalized_match(p_challenge text,p_first jsonb,p_second jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object('challenge_id',p_challenge,'first_players',p_first,'second_players',p_second,
    'player_ids',jsonb_build_array('R000000018'),'first_won',true,
    'score',jsonb_build_object('Score','[{"Score1":6,"Score2":4},{"Score1":7,"Score2":5}]'::jsonb))
$$;
insert into private.rankedin_history_records(kind,record_key,event_key,data,last_seen_at) values
  ('match','challenge:201','tournament:70008',pg_temp.normalized_match('201',
    '[{"id":"R000000001","internal_id":"101"}]','[{"internal_id":"110"}]'),now()),
  ('match','challenge:202','tournament:70008',pg_temp.normalized_match('202',
    '[{"id":"R000000010"}]','[{"internal_id":"110"}]'),now()),
  ('match','challenge:203','tournament:70009',pg_temp.normalized_match('203',
    '[{"id":"R000000001","internal_id":"110"}]','[{"id":"R000000018"}]'),now()),
  ('match','challenge:204','tournament:70009',pg_temp.normalized_match('204',
    '[{"internal_id":"112"},{"id":"R000000003"}]','[{"id":"R000000009"}]'),now()),
  ('match','challenge:205','tournament:70009',jsonb_set(pg_temp.normalized_match('205',
    '[{"id":"R000000010"}]','[{"id":"R000000002"}]'),'{score,Score}',
    '[{"Score1":"6","Score2":4},{"Score1":7,"Score2":-1}]'),now()),
  ('match','challenge:206','tournament:70009',pg_temp.normalized_match('206',
    '"fixture invalid side"','[{"id":"R000000001"}]'),now()),
  ('match','challenge:207','teamleague:70009',pg_temp.normalized_match('207',
    '[{"id":"R000000010"}]','[{"id":"R000000002"}]'),now()),
  ('match','player-match:208','tournament:70008',pg_temp.normalized_match('201',
    '[{"id":"R000000001"}]','[{"id":"R000000010"}]'),now()),
  ('participation','R000000001:tournament:70008','tournament:70008','{"player_ids":["R000000001"]}',now()),
  ('participation','R000000010:tournament:70008','tournament:70008','{"player_ids":["R000000010"]}',now()),
  ('participation','R000000010:tournament:70009','tournament:70009','{"player_ids":["R000000010"]}',now()),
  ('participation','R000000003:tournament:70008','tournament:70008','{"player_ids":["R000000003"]}',now()),
  ('participation','R000000009:tournament:70008','tournament:70008','{"player_ids":["R000000009"]}',now()),
  ('participation','R000000007:tournament:70008','tournament:70008','{"player_ids":["R000000007"]}',now()),
  ('participation','R000000001:tournament:70009','tournament:70009','{"player_ids":["R000000010"]}',now()),
  ('participation','R000000010:tournament:70010','tournament:70009','{"player_ids":["R000000010"]}',now());

insert into private.rankedin_history_jobs(job_key,kind,args,completed_at,next_attempt_at,issue) values
  ('player_matches:R000000012:112','player_matches','{"player_id":"R000000012","internal_id":"112"}',now(),now(),'fixture provider gap');

insert into public.calendar values
  (1,'fixture public event','2026-05-01',true,'completed','public','approved'),
  (2,'fixture cancelled event','2026-05-01',true,'cancelled','public','approved');
insert into public.tournament_divisions values
  ('00000000-0000-4000-8001-000000000001',1,'fixture public division',null),
  ('00000000-0000-4000-8001-000000000002',2,'fixture cancelled division',null);
insert into public.draws values
  ('00000000-0000-4000-8002-000000000001',1,'00000000-0000-4000-8001-000000000001','knockout','completed'),
  ('00000000-0000-4000-8002-000000000002',2,'00000000-0000-4000-8001-000000000002','knockout','completed');
insert into public.draw_entries values
  ('00000000-0000-4000-8003-000000000001','00000000-0000-4000-8002-000000000001',5,null,'fixture native only',null),
  ('00000000-0000-4000-8003-000000000002','00000000-0000-4000-8002-000000000001',2,null,'fixture verified zero',null),
  ('00000000-0000-4000-8003-000000000003','00000000-0000-4000-8002-000000000002',6,null,'fixture cancelled native',null),
  ('00000000-0000-4000-8003-000000000004','00000000-0000-4000-8002-000000000002',2,null,'fixture verified zero',null);
insert into public.draw_matches values
  ('00000000-0000-4000-8004-000000000001','00000000-0000-4000-8002-000000000001','00000000-0000-4000-8003-000000000001',
    '00000000-0000-4000-8003-000000000002','00000000-0000-4000-8003-000000000001','completed','played',array[2,0],'Final',null),
  ('00000000-0000-4000-8004-000000000002','00000000-0000-4000-8002-000000000002','00000000-0000-4000-8003-000000000003',
    '00000000-0000-4000-8003-000000000004','00000000-0000-4000-8003-000000000003','completed','played',array[2,0],'Final',null);
insert into public.draw_match_sets values
  ('00000000-0000-4000-8004-000000000001',1,6,2),('00000000-0000-4000-8004-000000000001',2,6,3);

create function pg_temp.assert_population(
  report jsonb,archive_available boolean,native_available boolean,cache_available boolean,timestamps_available boolean,
  inventory_available boolean default true
)
returns void language plpgsql as $$
declare
  coverage jsonb := report->'rankedInMatchCoverage';
  inventory jsonb := report->'storedRankedInEditions';
  evidence jsonb := report->'storedRankedInEvidence';
  expected_stamp timestamptz;
begin
  if current_setting('transaction_read_only') <> 'on' then
    raise exception 'The report must work in a read-only transaction';
  end if;
  if inventory_available then
    if inventory-'latestProviderIdentity' is distinct from
        '{"providerIdentityRecords":9,"playerMatchEditions":6,"playerParticipationEditions":1,"tournamentEditions":1}'::jsonb
      or inventory->>'latestProviderIdentity' is null then
      raise exception 'Stored editions must be counted independently of public receipts: %',inventory;
    end if;
    if evidence-'latestScoredTournamentMatch'-'latestParticipationRecord' is distinct from '{
        "tournamentMatchRecords":7,"scoredTournamentMatchRecords":6,"participationRecords":8,
        "linkedParticipation":{"records":3,"events":2,"players":2},
        "linkedScoredTournamentMatches":{"matches":2,"playerMatches":3,"players":3},
        "captureCohorts":{"withoutUniqueStoredIdentity":3,"withUniqueStoredIdentity":3,
          "withIdentityMissingStoredMatchEdition":1,"withIdentityMissingStoredParticipationEdition":2,
          "withIdentityAndSavedScoresMissingStoredMatchEdition":1}}'::jsonb
      or evidence->>'latestScoredTournamentMatch' is null or evidence->>'latestParticipationRecord' is null then
      raise exception 'Normalized evidence double-counted a match, used an ambiguous identity or misclassified a stored edition: %',evidence;
    end if;
  elsif inventory is distinct from 'null'::jsonb or evidence is distinct from 'null'::jsonb then
    raise exception 'An unavailable archive inventory must be unassessed: % %',inventory,evidence;
  end if;
  if report->'readers' is distinct from jsonb_build_object(
      'verifiedMatchArchive',archive_available,'nativeTournamentResults',native_available,
      'legacyMatchCache',cache_available,'legacyPastRefreshTimestamps',timestamps_available)
    or report->'publicPlayers' is distinct from '14'::jsonb
    or report->'canonicalIds' is distinct from '{"unique":7,"duplicate":1,"duplicateWithHiddenClaimant":1,"invalid":1,"missing":5}'::jsonb
    or report->'storedLinks' is distinct from jsonb_build_object('urlOnlyCandidate',1,'urlOnlyAmbiguous',2,
      'conflictingUrl',1,'invalidUrl',1,'neitherIdNorUrl',2,'noLinkWithPublishedNativeResults',case when native_available then 1 end)
    or report::text ~ 'fixture|9007199254740993|R00000000|private-invalid-id|internalId' then
    raise exception 'Incorrect population, link classification or privacy: %', report;
  end if;
  if coverage->'eligible' is distinct from '6'::jsonb or coverage->'withheldForUrlConflict' is distinct from '1'::jsonb
    or coverage->'verifiedComplete' is distinct from coalesce(to_jsonb(case when archive_available then 1 end),'null'::jsonb)
    or coverage->'verifiedZero' is distinct from coalesce(to_jsonb(case when archive_available then 1 end),'null'::jsonb)
    or coverage->'unresolved' is distinct from coalesce(to_jsonb(case when archive_available then 4 end),'null'::jsonb)
    or coverage->'notAssessed' is distinct from to_jsonb(case when archive_available then 0 else 6 end)
    or coverage->'legacyOnly' is distinct from coalesce(to_jsonb(case when archive_available and cache_available then 2 end),'null'::jsonb)
    or coverage->'partialLegacyOnly' is distinct from coalesce(to_jsonb(case when archive_available and cache_available then 1 end),'null'::jsonb) then
    raise exception 'Incorrect archive receipt and unresolved coverage: %', coverage;
  end if;
  if timestamps_available then
    select past_matches_updated_at into expected_stamp from public.player_matches where rankedin_id='R000000018';
  end if;
  if coverage->'legacyCachePages' is distinct from coalesce(to_jsonb(case when cache_available then 3 end),'null'::jsonb)
    or coverage->'partialLegacyCachePages' is distinct from coalesce(to_jsonb(case when cache_available then 1 end),'null'::jsonb)
    or coverage->'usableLegacyCacheRows' is distinct from coalesce(to_jsonb(case when cache_available then 4 end),'null'::jsonb)
    or coverage->'cacheRefreshedLast7Days' is distinct from coalesce(to_jsonb(case when timestamps_available then 1 end),'null'::jsonb)
    or (coverage->>'lastCachePastRefresh')::timestamptz is distinct from expected_stamp then
    raise exception 'Independent past-cache evidence is incorrect or used an upcoming refresh: %', coverage;
  end if;
end $$;
commit;

\set capture_player_history_coverage 1
begin read only;
\ir ../scripts/check-player-history-coverage.sql
select pg_temp.assert_population(:'player_history_coverage'::jsonb,true,true,true,true);
rollback;

-- Reproduce the deployed capability mix without changing the actual report.
alter function public.get_public_player_rankedin_match_history(bigint,text,integer,integer) rename to fixture_unavailable_archive;
alter function public.get_public_player_completed_matches(bigint) rename to fixture_unavailable_completed;
begin read only;
\ir ../scripts/check-player-history-coverage.sql
select pg_temp.assert_population(:'player_history_coverage'::jsonb,false,true,true,true);
rollback;

alter function public.get_public_player_native_matches(bigint) rename to fixture_unavailable_native;
alter table public.player_matches rename column past_matches_updated_at to fixture_unavailable_stamp;
begin read only;
\ir ../scripts/check-player-history-coverage.sql
select pg_temp.assert_population(:'player_history_coverage'::jsonb,false,false,true,false);
rollback;

alter table public.player_matches rename to fixture_unavailable_cache;
begin read only;
\ir ../scripts/check-player-history-coverage.sql
select pg_temp.assert_population(:'player_history_coverage'::jsonb,false,false,false,false);
rollback;

-- A connection that has SELECT but is subject to RLS must not report a misleading zero.
grant select on public.players,public.players_public to authenticated;
grant usage on schema private to authenticated;
grant select on private.rankedin_history_records to authenticated;
begin read only;
set local role authenticated;
\ir ../scripts/check-player-history-coverage.sql
reset role;
select pg_temp.assert_population(:'player_history_coverage'::jsonb,false,false,false,false,false);
rollback;

alter table private.rankedin_history_records rename to fixture_unavailable_records;
begin read only;
\ir ../scripts/check-player-history-coverage.sql
select pg_temp.assert_population(:'player_history_coverage'::jsonb,false,false,false,false,false);
rollback;
