-- Standalone fixture for an empty disposable PostgreSQL database.
\set ON_ERROR_STOP on
begin;
create role authenticated;
create role service_role;
create role anon;
create schema auth;
create schema private;
create table auth.users(id uuid primary key, email text);
create table public.players(id bigint primary key,email text,approved boolean,account_type text,rankedin_id text);
create table private.rankedin_player_claims(rankedin_id text primary key,player_ids bigint[]);
create table private.rankedin_history_records(kind text,record_key text,event_key text,data jsonb,last_seen_at timestamptz default now(),primary key(kind,record_key));
create function private.own_profile_actor() returns uuid language sql stable as $$
  select nullif(current_setting('test.actor',true),'')::uuid
$$;
\ir ../supabase/migrations/20261218062313_own_profile_career.sql

insert into auth.users values ('00000000-0000-0000-0000-000000000001','one@example.test'),
 ('00000000-0000-0000-0000-000000000002','two@example.test');
insert into public.players values (1,'One@example.test',true,'player','r123456789'),(2,'two@example.test',true,'player','R987654321');
insert into private.rankedin_player_claims values ('R123456789','{1}'),('R987654321','{2,3}');
insert into private.rankedin_history_records(kind,record_key,event_key,data) values
 ('player','R123456789',null,'{"internal_id":"100","player_ids":["R123456789"],"doubles_record":"50-24","singles_record":"1-1"}'),
 ('player','R987654321',null,'{"internal_id":"200","player_ids":["R987654321"],"doubles_record":"5-4","singles_record":"0-0"}'),
 ('event','tournament:1','tournament:1','{"name":"Local test","starts_at":"2026-01-01"}'),
 ('match','challenge:11','tournament:1','{"player_ids":["R123456789"],"challenge_id":"11","date":"0001-01-01T00:00:00","first_players":[{"id":"R123456789","name":"Player","internal_id":"100"}],"second_players":[{"name":"Opponent"}],"score":{"Score":[{"Score1":6,"Score2":4}]},"first_won":true}'),
 ('match','challenge:12','tournament:1','{"player_ids":["R123456789"],"challenge_id":"12","first_players":[{"id":"R123456789"}],"second_players":[{"id":"R123456789"}],"score":{"Score":[{"Score1":6,"Score2":4}]},"first_won":true}'),
 ('match','challenge:13','tournament:1','{"player_ids":["R123456789"],"challenge_id":"13","first_players":[{"name":"Opponent"}],"second_players":[{"id":"R123456789","name":"Player"}],"score":{"Score":[{"Score1":6,"Score2":4}]},"first_won":true}');
do $$
begin
  if has_function_privilege('anon','public.get_own_profile_career(boolean)','execute')
     or has_function_privilege('service_role','public.get_own_profile_career(boolean)','execute')
     or has_table_privilege('authenticated','private.rankedin_history_records','select') then
    raise exception 'Unexpected career access';
  end if;
end $$;
set local role authenticated;
set local test.actor='00000000-0000-0000-0000-000000000001';
do $$
declare result jsonb := public.get_own_profile_career();
begin
  if result is null or result ? 'matches' or (result->>'wins')::int<>51 or (result->>'losses')::int<>25
     or result->>'playerId'<>'1' or result->>'savedAt' is null then raise exception 'Incorrect career %',result; end if;
  result := public.get_own_profile_career(true);
  if jsonb_array_length(result->'matches') is distinct from 2 or result::text like '%internal_id%'
    or result::text like '%0001-01%' or not result->'matches' @> '[{"ChallengeId":"13","Info":{"IsWinner":false}}]' then
    raise exception 'Invalid history %',result;
  end if;
end $$;
set local test.actor='00000000-0000-0000-0000-000000000002';
do $$ begin
  if public.get_own_profile_career(true) is not null then raise exception 'Ambiguous claim'; end if;
end $$;
reset role;
update private.rankedin_history_records set data=data-'doubles_record' where kind='player';
set local role authenticated;
set local test.actor='00000000-0000-0000-0000-000000000001';
do $$ begin
  if public.get_own_profile_career() is not null then raise exception 'Incomplete records counted as zero'; end if;
end $$;
rollback;
