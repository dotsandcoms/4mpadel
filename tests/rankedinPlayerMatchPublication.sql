\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_player_history_publication_test'
    or exists (select 1 from pg_tables where schemaname in ('public','private')) then
    raise exception 'Use an empty disposable player history database';
  end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create table public.players (id bigint primary key, approved boolean, account_type text, rankedin_id text, listed boolean);
create view public.players_public as select id from public.players where approved and listed;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201151800_serve_verified_player_rankedin_history.sql

insert into public.players values
 (1,true,'player',' r000000123 ',true),
 (2,false,'player','R000000123',false),
 (3,true,'player','R000000124',false),
 (4,true,'coach','R000000125',true),
 (5,true,'player','R000000126',true),
 (6,true,'player','R000000127',true);
insert into private.rankedin_history_records(kind,record_key,data) values
 ('player','R000000123','{"internal_id":"41"}'),
 ('player','R000000124','{"internal_id":"41"}'),
 ('player','R000000125','{"internal_id":"41"}'),
 ('player','R000000126','{"internal_id":"41"}'),
 ('player','R000000127','{"internal_id":"41"}'),
 ('match','challenge:999','{"player_ids":["R000000126"],"event_name":"Partial normalized history"}'),
 ('player','published-player-matches:R000000123:41','{"publication":{
   "version":1,"snapshotId":"01234567-0123-4123-8123-0123456789ab",
   "providerId":"R000000123","internalId":"41","coverage":"complete-provider-feed","total":2,
   "capturedAt":"2026-12-01T12:34:56Z","career":{"played":2,"wins":1,"losses":1,"internal":"private-fixture"},
   "matches":[
      {"ChallengeId":"12","Info":{"EventName":"Recent Open","Date":"08/06/2025 09:00",
       "Challenger":{"Name":"Opponent","RankedinId":"R000000456","Email":"private-fixture"},
       "Challenged":{"Name":"Owner","RankedinId":"R000000123","CountryShort":"ZA"},
       "IsWinner":false,"Notes":"private-fixture"},"Score":{"Score":[{"Score1":6,"Score2":0,"Note":"private-fixture"}]}},
      {"MatchId":"11","Info":{"EventName":"Earlier Open","Date":"05/06/2025 09:00",
       "Challenger":{"Name":"Owner","RankedinId":"R000000123","IsWinner":true},
       "Challenged":{"Name":"Opponent","RankedinId":"R000000456","CountryShort":"private-fixture"},"IsWinner":true}}
   ]
 }}'),
 ('player','published-player-matches:R000000127:41','{"publication":{
   "version":1,"snapshotId":"fedcba98-0123-4123-8123-0123456789ab",
   "providerId":"R000000127","internalId":"41","coverage":"complete-provider-feed","total":0,
   "capturedAt":"2026-12-01T12:34:56Z","matches":[],"career":{"played":0,"wins":0,"losses":0}
 }}');
insert into private.rankedin_history_records(kind,record_key,data)
select 'player','published-player-matches:'||id||':41',replace(data::text,'R000000123',id)::jsonb
from unnest(array['R000000124','R000000125']) as owners(id)
cross join private.rankedin_history_records
where record_key='published-player-matches:R000000123:41';

do $$begin
  if has_table_privilege('anon','private.rankedin_history_records','SELECT')
    or has_function_privilege('anon','private.public_rankedin_match_side(jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.rankedin_history_finish(text,uuid,text,integer,jsonb,text,jsonb,jsonb)','EXECUTE') then
    raise exception 'The private archive or writer became client-readable';
  end if;
end $$;

set local role anon;
do $$declare first_page jsonb; second_page jsonb; zero_history jsonb; player_id bigint; begin
  first_page:=public.get_public_player_rankedin_match_history(1,'R000000123',0,1);
  second_page:=public.get_public_player_rankedin_match_history(1,'R000000123',1,1);
  if first_page->>'source' is distinct from 'archive' or first_page->>'coverage' is distinct from 'complete-provider-feed'
    or first_page->>'rankedinId' is distinct from 'R000000123' or first_page->'playerId' is distinct from '1'::jsonb
    or first_page->'total' is distinct from '2'::jsonb or first_page->>'updatedAt' is null
    or first_page->>'snapshotId' is distinct from second_page->>'snapshotId'
    or first_page->>'updatedAt' is distinct from second_page->>'updatedAt'
    or first_page#>>'{matches,0,ChallengeId}' is distinct from '12'
    or second_page#>>'{matches,0,MatchId}' is distinct from '11'
    or first_page#>'{matches,0,Info,IsWinner}' is distinct from 'false'::jsonb
    or first_page#>'{matches,0,Score,Score,0,Score2}' is distinct from '0'::jsonb
    or first_page->'career' is distinct from '{"played":2,"wins":1,"losses":1}'::jsonb
    or first_page::text like '%private-fixture%' or second_page::text like '%private-fixture%' then
    raise exception 'Public snapshot paging, privacy or score projection is wrong';
  end if;
  if jsonb_array_length(public.get_public_player_rankedin_match_history(1,'R000000123')->'matches') is distinct from 2
    or (public.get_public_player_rankedin_match_history(1,'R000000123',2,100)->'matches') is distinct from '[]'::jsonb then
    raise exception 'Default or exhausted pagination is wrong';
  end if;
  zero_history:=public.get_public_player_rankedin_match_history(6,'R000000127');
  if zero_history->'matches' is distinct from '[]'::jsonb or zero_history->'total' is distinct from '0'::jsonb then
    raise exception 'Verified zero-history players should not fall back to live provider history';
  end if;
  for player_id in select n from generate_series(2,5) n loop
    if public.get_public_player_rankedin_match_history(player_id,'R00000012'||(player_id+1)::text) is not null then
      raise exception 'An unapproved, hidden, wrong-type or partial archive identity was disclosed';
    end if;
  end loop;
  if public.get_public_player_rankedin_match_history(1,'R000000124') is not null
    or public.get_public_player_rankedin_match_history(1,'r000000123') is not null
    or public.get_public_player_rankedin_match_history(1,'R000000123',-1,1) is not null
    or public.get_public_player_rankedin_match_history(1,'R000000123',0,101) is not null then
    raise exception 'Malformed arguments or a different provider identity were accepted';
  end if;
end $$;
reset role;

savepoint exact_mapping;
update public.players set approved=true,listed=true where id=2;
set local role authenticated;
do $$begin
  if public.get_public_player_rankedin_match_history(1,'R000000123') is not null then
    raise exception 'A shared local RankedIn identity was treated as verified';
  end if;
end $$;
rollback to savepoint exact_mapping;

savepoint previous_internal_identity;
update private.rankedin_history_records set data='{"internal_id":"42"}' where record_key='R000000123';
set local role anon;
do $$begin
  if public.get_public_player_rankedin_match_history(1,'R000000123') is not null then
    raise exception 'A stale provider internal identity was offered';
  end if;
end $$;
rollback to savepoint previous_internal_identity;

savepoint invalid_total;
update private.rankedin_history_records set data=jsonb_set(data,'{publication,total}','4')
where record_key='published-player-matches:R000000123:41';
set local role anon;
do $$begin
  if public.get_public_player_rankedin_match_history(1,'R000000123') is not null then
    raise exception 'An incomplete snapshot was accepted';
  end if;
end $$;
rollback to savepoint invalid_total;

set local role service_role;
select public.rankedin_history_seed(false,'[{"key":"player_matches:R000000123:41","kind":"player_matches","args":{"player_id":"R000000123","internal_id":"41"}}]');
do $$declare job jsonb; begin
  job:=public.rankedin_history_claim();
  if not public.rankedin_history_finish(job->>'key',(job->>'lease_id')::uuid,'done',100,'{}',null,'[
    {"kind":"player","key":"published-player-matches:R000000123:41","data":{"publication":{
      "version":1,"snapshotId":"43210987-0123-4123-8123-0123456789ab",
      "providerId":"R000000123","internalId":"41","coverage":"complete-provider-feed","total":1,
      "capturedAt":"2026-12-01T13:34:56Z","matches":[{"MatchId":"13","Info":{"EventName":"New edition",
       "Date":"08/06/2025 10:00","Challenger":{"Name":"Owner","RankedinId":"R000000123"},"Challenged":{"Name":"Opponent"},"IsWinner":true}}]
    }}}
  ]') then raise exception 'Could not save a replacement edition with the existing lease'; end if;
end $$;
reset role;
set local role anon;
do $$declare updated jsonb; begin
  updated:=public.get_public_player_rankedin_match_history(1,'R000000123');
  if updated->>'snapshotId' is distinct from '43210987-0123-4123-8123-0123456789ab' or updated->'total' is distinct from '1'::jsonb
    or updated#>>'{matches,0,MatchId}' is distinct from '13' or updated ? 'career' then
    raise exception 'Partial or obsolete fields were retained across full editions';
  end if;
end $$;
rollback;
