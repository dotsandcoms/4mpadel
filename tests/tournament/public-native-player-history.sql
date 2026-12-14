-- Run from the repository root with a fresh fourm_public_player_completed_matches_test database.
-- psql -X -d fourm_public_player_completed_matches_test -v public_native_history_migration=/absolute/reader.sql -f tests/tournament/public-native-player-history.sql
\set ON_ERROR_STOP on
\if :{?public_native_history_migration}
\else
  do $$ begin raise exception 'Supply -v public_native_history_migration=/absolute/path/to/reader.sql'; end $$;
\endif
do $$begin
  if current_database()<>'fourm_public_player_completed_matches_test'
    or inet_server_addr() is not null
    or exists(select from pg_namespace where nspname in ('private','auth'))
    or exists(select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_public_player_completed_matches_test database';
  end if;
end $$;
set client_min_messages to warning;
begin;
\i tests/tournament/schema.sql
alter table public.calendar add column rankedin_id text, add column rankedin_url text,
  add column event_status text, add column is_visible boolean default true, add column is_league boolean default false,
  add column registration_access text, add column sanction_status text, add column cancelled_at timestamptz;
alter table public.tournament_divisions add column cancelled_at timestamptz;
-- The installed native score migration adds this column after the base fixture schema.
alter table public.draw_matches add column result_summary smallint[];
alter table public.players add column listed boolean not null default true,
  add column approved boolean not null default true, add column account_type text default 'player',
  add column rankedin_id text, add column rankedin_profile_url text;
create view public.players_public as select id,name from public.players where listed;
grant usage on schema auth to anon;
grant select on public.players_public, public.calendar, public.tournament_divisions,
  public.draws,public.draw_entries,public.draw_matches,public.draw_match_sets to anon;
grant select on public.players_public to authenticated;
\i mobile/supabase/migrations/20261116090531_published_event_points_sheet.sql
create temp table installed_points_api as
select pg_get_functiondef('public.get_event_points_sheet(bigint)'::regprocedure) definition,
    (select proacl from pg_proc where oid='public.get_event_points_sheet(bigint)'::regprocedure) permissions;
\i supabase/migrations/20261123114507_rankedin_history_archive.sql
\i :public_native_history_migration

-- Staging already has these exact native readers. Add only the remaining archive readers.
create temp table installed_native_history as
select oid, pg_get_functiondef(oid) definition, proacl permissions
from pg_proc
where oid in ('public.get_public_player_native_matches(bigint)'::regprocedure,
  'public.get_public_player_completed_matches(bigint)'::regprocedure);
\i supabase/migrations/20261208140101_verified_player_match_archive_readback.sql
\i supabase/migrations/20261208151813_serve_reviewed_historical_event_archive.sql
\i supabase/migrations/20261208154215_archived_tournament_matches_for_exact_players.sql
do $$begin
  assert (select count(*)=2 and bool_and(pg_get_functiondef(p.oid)=saved.definition and p.proacl=saved.permissions)
    from pg_proc p join installed_native_history saved on p.oid=saved.oid);
end $$;

create function pg_temp.completed_id(p_category integer,p_number integer)
returns uuid language sql immutable as $$
  select format('%s-0000-4000-8000-%s',lpad(p_category::text,8,'0'),lpad(p_number::text,12,'0'))::uuid
$$;

insert into public.players(id,name,email,listed) values
  (9007199254740995,'A same-name player','fixture-one@example.invalid',true),
  (2,'First opponent','fixture-two@example.invalid',true),
  (3,'Other partner','fixture-three@example.invalid',true),
  (4,'A same-name player','fixture-four@example.invalid',true),
  (5,'Hidden partner','fixture-five@example.invalid',false);

insert into public.calendar(id,event_name,start_date,is_visible,event_status,registration_access,sanction_status,rankedin_id,rankedin_url)
select 9007199254740996+n,'Completed fixture '||n,date '2026-10-01',n<>4,
  case when n=7 then 'cancelled' else 'completed' end,case when n=5 then 'code' else 'public' end,
  case when n=6 then 'pending' else 'approved' end,
  case n when 1 then '9007199254741999' when 2 then '7002' end,
  case n when 1 then 'https://www.rankedin.com/en/tournament/9007199254741999/complete'
    when 2 then 'https://www.rankedin.com/en/tournament/7003/conflict'
    when 3 then 'https://www.rankedin.com/en/tournament/7004/legacy-url' end
from generate_series(1,12) n;

insert into public.tournament_divisions(id,event_id,name,cancelled_at)
select pg_temp.completed_id(1,n),9007199254740996+n,'Open',case when n=9 then now() end
from generate_series(1,12) n;

insert into public.draws(id,event_id,division_id,format,status)
select pg_temp.completed_id(2,n),9007199254740996+n,pg_temp.completed_id(1,n),
  case when n=2 then 'group_knockout' when n=3 then 'group_only' else 'knockout' end,
  case when n=8 then 'draft' else 'completed' end
from generate_series(1,12) n;

insert into public.draw_entries(id,draw_id,player_one_id,player_one_name,player_two_id,player_two_name,team_name)
select pg_temp.completed_id(3,n*2),pg_temp.completed_id(2,n),
  case when n=1 then 2 when n=12 then 4 else 9007199254740995 end,
  case when n=1 then 'First opponent' else 'A same-name player' end,
  case when n=1 then 5 end,case when n=1 then 'Historical partner' end,'Team A'
from generate_series(1,12) n
union all
select pg_temp.completed_id(3,n*2+1),pg_temp.completed_id(2,n),
  case when n=1 then 9007199254740995 else 2 end,
  case when n=1 then 'A same-name player' else 'First opponent' end,
  case when n=1 then 3 when n=10 then 9007199254740995 end,
  case when n=1 then 'Other partner' when n=10 then 'A same-name player' end,'Team B'
from generate_series(1,12) n;

insert into public.draw_matches(id,draw_id,stage,round_code,round_label,entry_one_id,entry_two_id,winner_entry_id,
  status,result_type,scheduled_start,result_summary)
select pg_temp.completed_id(4,n),pg_temp.completed_id(2,n),'knockout','F','Final',
  pg_temp.completed_id(3,n*2),pg_temp.completed_id(3,n*2+1),pg_temp.completed_id(3,n*2+1),
  case n when 2 then 'retired' when 11 then 'walkover' else 'completed' end,
  case n when 2 then 'retirement' when 11 then 'walkover' else 'played' end,
  case when n<>3 then timestamptz '2026-10-19 19:00:00+02' - n*interval '1 day' end,
  case when n=2 then array[0,1]::smallint[] end
from generate_series(1,12) n;

insert into public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games) values
  (pg_temp.completed_id(4,1),1,0,6), (pg_temp.completed_id(4,1),2,4,6), (pg_temp.completed_id(4,3),1,1,6);

do $$begin
  assert not has_function_privilege('service_role','public.get_public_player_completed_matches(bigint)','execute');
  assert not has_function_privilege('service_role','public.get_public_player_native_matches(bigint)','execute');
  assert not (select prosecdef from pg_proc where oid='public.get_public_player_completed_matches(bigint)'::regprocedure);
  assert not (select prosecdef from pg_proc where oid='public.get_public_player_native_matches(bigint)'::regprocedure);
end $$;

set local role anon;
do $$declare results jsonb:=public.get_public_player_completed_matches(9007199254740995);
begin
  assert results->>'playerId'='9007199254740995';
  assert jsonb_array_length(results->'matches')=3,results::text;
  assert results->'matches'->0 @> jsonb_build_object('id','00000004-0000-4000-8000-000000000001',
    'eventId','9007199254740997','divisionName','Open','roundLabel','Final',
    'playerTeam',2,'winnerTeam',2,'teamOne','["First opponent","Historical partner"]'::jsonb,
    'teamTwo','["A same-name player","Other partner"]'::jsonb,'sets','[[0,6],[4,6]]'::jsonb,'retired',false);
  assert (results#>>'{matches,0,playedAt}')::timestamptz='2026-10-18 19:00:00+02';
  assert results->'matches'->1 @> '{"eventId":"9007199254740998",
    "playerTeam":1,"winnerTeam":2,"sets":[],"resultSummary":[0,1],"retired":true}'::jsonb;
  assert results#>>'{matches,2,eventId}'='9007199254740999';
  assert (results#>>'{matches,2,playedAt}')::timestamptz='2026-10-01 00:00:00+02';
  assert public.get_public_player_completed_matches(5) is null;
  assert public.get_public_player_completed_matches(0) is null;
  assert public.get_public_player_completed_matches(6) is null;
  assert public.get_public_player_completed_matches(4)->'matches' @> '[{"eventId":"9007199254741008"}]'::jsonb;
  assert (select count(*) from public.get_public_player_native_matches(9007199254740995))=3;
  assert results::text !~ 'example\.invalid|email|snapshot|source_registration_id';
end $$;
reset role;

update public.calendar set event_status='canceled' where id=9007199254740998;
update public.calendar set event_status='draft' where id=9007199254740999;
-- These newer rows would fill all 20 slots before a post-limit visibility check.
insert into public.draw_matches(draw_id,stage,round_code,round_label,entry_one_id,entry_two_id,winner_entry_id,status,result_type,scheduled_start)
select pg_temp.completed_id(2,3),'knockout','F','Final',pg_temp.completed_id(3,6),pg_temp.completed_id(3,7),pg_temp.completed_id(3,7),
  'completed','played',timestamptz '2026-10-30 13:00:00+02' + n*interval '1 hour'
from generate_series(1,22) n;
set local role anon;
do $$declare results jsonb:=public.get_public_player_completed_matches(9007199254740995);
begin
  assert jsonb_array_length(results->'matches')=1;
  assert results#>>'{matches,0,id}'='00000004-0000-4000-8000-000000000001';
  assert (select array_agg(match_id) from public.get_public_player_native_matches(9007199254740995))
    =array['00000004-0000-4000-8000-000000000001'::uuid];
end $$;
reset role;

-- Publishing additional real rows preserves v1's bound and response shape.
insert into public.draw_matches(draw_id,stage,round_code,round_label,entry_one_id,entry_two_id,winner_entry_id,status,result_type,scheduled_start)
select pg_temp.completed_id(2,1),'knockout','F','Final',pg_temp.completed_id(3,2),pg_temp.completed_id(3,3),pg_temp.completed_id(3,3),
  'completed','played',timestamptz '2026-10-20 13:00:00+02' + n*interval '1 hour'
from generate_series(1,22) n;
set local role authenticated;
do $$begin
  assert jsonb_array_length(public.get_public_player_completed_matches(9007199254740995)->'matches')=20;
  assert (select count(*) from public.get_public_player_native_matches(9007199254740995))=20;
end $$;
reset role;
do $$ begin
    assert (select definition=pg_get_functiondef('public.get_event_points_sheet(bigint)'::regprocedure)
        and permissions=(select proacl from pg_proc where oid='public.get_event_points_sheet(bigint)'::regprocedure)
        from installed_points_api);
end $$;
\i supabase/migrations/20261209113023_public_player_upcoming_fixtures.sql

insert into public.calendar(id,event_name,start_date,venue,is_visible,event_status,registration_access,sanction_status,cancelled_at)
select 920000+n,'Upcoming fixture '||n,current_date,'4M Site',n<>27,
  case when n=28 then 'completed' else 'active' end,case when n=21 then 'code' else 'public' end,
  'approved',case when n=23 then now() end
from generate_series(20,30) n;

insert into public.tournament_divisions(id,event_id,name,cancelled_at)
select pg_temp.completed_id(1,n),920000+n,'Open',case when n=29 then now() end
from generate_series(20,30) n;

insert into public.draws(id,event_id,division_id,format,status)
select pg_temp.completed_id(2,n),920000+n,pg_temp.completed_id(1,n),'knockout',
  case when n=25 then 'draft' else 'published' end
from generate_series(20,30) n;

insert into public.draw_entries(id,draw_id,player_one_id,player_one_name,player_two_id,player_two_name,team_name,snapshot)
select pg_temp.completed_id(3,n*2),pg_temp.completed_id(2,n),2,'First opponent',null,null,'Team A','{}'::jsonb
from generate_series(20,30) n
union all
select pg_temp.completed_id(3,n*2+1),pg_temp.completed_id(2,n),
  case when n=24 then 4 else 9007199254740995 end,'A same-name player',3,'Other partner','Team B',
  '{"registration_email":"private-fixture@example.invalid"}'::jsonb
from generate_series(20,30) n;

insert into public.draw_matches(id,draw_id,stage,round_code,round_label,entry_one_id,entry_two_id,
  status,court_name,scheduled_start,scheduled_end)
select pg_temp.completed_id(4,n),pg_temp.completed_id(2,n),'knockout','F','Final',
  pg_temp.completed_id(3,n*2),pg_temp.completed_id(3,n*2+1),
  case when n=26 then 'in_progress' else 'scheduled' end,'Unreleased Court',
  now()+case when n=30 then interval '-5 hours' else interval '5 hours' end,
  now()+case when n=30 then interval '-4 hours' else interval '6 hours' end
from generate_series(20,30) n;

insert into public.tournament_schedules(event_id,source_fingerprint,published_assignments,published_revision,assignments,status)
select 920020,'fake-stale-draft',
  jsonb_build_object(pg_temp.completed_id(4,20)::text,jsonb_build_object(
    'court_name','Published Court', 'scheduled_start',now()+interval '1 hour', 'scheduled_end',now()+interval '2 hours')),
  1, jsonb_build_object(pg_temp.completed_id(4,20)::text,jsonb_build_object(
    'court_name','Another Draft Court', 'scheduled_start',now()+interval '10 hours', 'scheduled_end',now()+interval '11 hours')),
  'draft'
union all
select 920022,'fake-draft-only','{}'::jsonb,null,'{}'::jsonb,'draft';

set local role anon;
do $$declare fixtures jsonb := public.get_public_player_upcoming_fixtures(9007199254740995);
begin
  assert fixtures->>'playerId'='9007199254740995';
  assert jsonb_array_length(fixtures->'fixtures')=2,fixtures::text;
  assert fixtures#>>'{fixtures,0,eventId}'='920020';
  assert fixtures#>>'{fixtures,0,court}'='Published Court';
  assert (fixtures#>>'{fixtures,0,startsAt}')::timestamptz=now()+interval '1 hour';
  assert (fixtures#>'{fixtures,0,teamTwo}')='["A same-name player","Other partner"]'::jsonb;
  assert fixtures#>>'{fixtures,0,playerTeam}'='2';
  assert fixtures#>>'{fixtures,1,eventId}'='920026';
  assert fixtures#>>'{fixtures,1,status}'='live';
  assert fixtures::text !~ 'private-fixture|Another Draft Court|registration_email';
  assert public.get_public_player_upcoming_fixtures(5) is null;
  assert public.get_public_player_upcoming_fixtures(0) is null;
end $$;
reset role;
do $$begin
  assert not has_table_privilege('anon','public.tournament_schedules','SELECT');
  assert not has_table_privilege('authenticated','public.tournament_schedules','SELECT');
  assert not has_function_privilege('service_role','public.get_public_player_upcoming_fixtures(bigint)','execute');
  assert not has_function_privilege('authenticated','private.published_player_fixture_timestamp(text)','execute');
end $$;
rollback;
\echo 'PASS: published upcoming bookings, exact player results and installed points readback'
