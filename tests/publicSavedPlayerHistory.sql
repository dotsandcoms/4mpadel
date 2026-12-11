\set ON_ERROR_STOP on
begin;
do $$begin
  if current_database()<>'fourm_saved_player_history_test'
    or exists(select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_saved_player_history_test database';
  end if;
end $$;
do $$begin create role anon; exception when duplicate_object then null; end $$;
do $$begin create role authenticated; exception when duplicate_object then null; end $$;
do $$begin create role service_role; exception when duplicate_object then null; end $$;

create table public.players(id bigint primary key,approved boolean,account_type text,rankedin_id text,
  rankedin_profile_url text,listed boolean);
create view public.players_public as select id from public.players where listed;
create table public.rankedin_cache(url text primary key,payload jsonb);
create table public.player_matches(rankedin_id text primary key,past_matches jsonb);
insert into public.players values
  (9007199254740993,true,'player','R000000001',null,true),
  (2,true,'player','R000000002',null,true),(3,true,'player','R000000002',null,false),
  (4,true,'player','R000000004',null,true),
  (5,true,'player','R000000005','https://www.rankedin.com/en/player/R000000009',true);

\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261202075501_enforce_rankedin_player_identity.sql
\ir ../supabase/migrations/20261208140101_verified_player_match_archive_readback.sql
\ir ../supabase/migrations/20261208141617_saved_sapa_main_ranking_editions.sql
\ir ../supabase/migrations/20261210100000_public_saved_player_match_history.sql

insert into public.rankedin_cache values
 ('https://api.rankedin.com/v1/player/playerprofileinfoasync?rankedinId=R000000001&language=en',
  '{"Id":101,"Header":{"RankedinId":"R000000001","PlayerId":101}}');
insert into public.player_matches values ('R000000001', '[
  {"MatchId":"11","Info":{"EventName":"Fictional open","Date":"02/04/2025 09:30","Challenger":{"Name":"North","RankedinId":"R000000001","Email":"hidden@invalid.example"},"Challenged":{"Name":"South"}},"Score":{"Score":[{"Score1":6,"Score2":2}]}},
  {"Info":{"EventName":"Fictional numeric result","Date":"2025-02-01","Challenger":{"Name":"North","Id":101},"Challenged":{"Name":"South","Id":102}},"Score":{"Score":[{"Score1":6,"Score2":1}]}},
  {"MatchId":"12","Info":{"EventName":"EventName","Date":"2025-04-02","Challenger":{"Name":"North","RankedinId":"R000000001"},"Challenged":{"Name":"South"}},"Score":{"Score":[{"Score1":6,"Score2":2}]}},
  {"MatchId":"13","Info":{"EventName":"Fictional future","Date":"2099-04-02","Challenger":{"Name":"North","RankedinId":"R000000001"},"Challenged":{"Name":"South"}},"Score":{"Score":[{"Score1":6,"Score2":2}]}},
  {"MatchId":"14","Info":{"EventName":"Fictional unrelated","Date":"2025-04-02","Challenger":{"Name":"North","RankedinId":"R000000002"},"Challenged":{"Name":"South"}},"Score":{"Score":[{"Score1":6,"Score2":2}]}},
  {"MatchId":"15","Info":{"EventName":"Fictional malformed","Date":"31/02/2025","Challenger":{"Name":"North","RankedinId":"R000000001"},"Challenged":{"Name":"South"}},"Score":{"Score":[{"Score1":6,"Score2":2}]}},
  {"MatchId":"16","ShowResult":false,"Info":{"EventName":"Fictional withheld","Date":"2025-04-02","Challenger":{"Name":"North","RankedinId":"R000000001"},"Challenged":{"Name":"South"}},"Score":{"Score":[{"Score1":6,"Score2":2}]}}
]'),('R000000002','[]'),('R000000005','[]');
set local role anon;
do $$
declare receipt jsonb;
begin
  receipt:=public.get_public_player_saved_match_history(9007199254740993,'R000000001');
  assert receipt->>'coverage'='partial' and receipt->>'playerId'='9007199254740993';
  assert jsonb_array_length(receipt->'matches')=2 and receipt#>>'{matches,0,MatchId}'='11';
  assert receipt::text not like '%hidden@invalid.example%';
  assert public.get_public_player_saved_match_history(4,'R000000004') is null;
  assert public.get_public_player_saved_match_history(2,'R000000002') is null;
  assert public.get_public_player_saved_match_history(5,'R000000005') is null;
  assert public.get_public_player_saved_match_history(4,'R000000001') is null;
  assert public.get_public_sapa_main_ranking_edition('men',100) is null;
end $$;
reset role;
insert into public.rankedin_cache values
 ('https://api.rankedin.com/v1/player/playerprofileinfoasync?rankedinId=R000000004&language=en',
  '{"Id":101,"Header":{"RankedinId":"R000000004","PlayerId":101}}');
do $$begin
  assert jsonb_array_length(public.get_public_player_saved_match_history(9007199254740993,'R000000001')->'matches')=1;
end $$;
insert into public.player_matches values(' r000000001 ','[]');
do $$begin
  assert public.get_public_player_saved_match_history(9007199254740993,'R000000001') is null;
end $$;
rollback;
