\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_public_player_native_matches_test'
    or exists(select 1 from pg_tables where schemaname='public') then raise exception 'Empty isolated match history database required'; end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;

create table public.players(id bigint primary key, name text, approved boolean, rankedin_id text, email text);
create view public.players_public as select id, name from public.players where approved;
create table public.calendar(id bigint primary key, event_name text, start_date date, is_visible boolean,
  registration_access text, sanction_status text, event_status text);
create table public.tournament_divisions(id uuid primary key, event_id bigint, name text, cancelled_at timestamptz);
create table public.draws(id uuid primary key, event_id bigint, division_id uuid, status text, format text);
create table public.draw_entries(id uuid primary key, draw_id uuid, player_one_id bigint, player_two_id bigint,
  player_one_name text, player_two_name text, snapshot jsonb not null default '{}');
create table public.draw_matches(id uuid primary key, draw_id uuid, entry_one_id uuid, entry_two_id uuid,
  winner_entry_id uuid, scheduled_start timestamptz, round_label text, status text, result_type text, result_summary smallint[]);
create table public.draw_match_sets(match_id uuid, set_number integer, entry_one_games smallint, entry_two_games smallint);
alter table public.draws enable row level security;
create policy public_fixture_draws on public.draws for select using (status <> 'draft' or current_user = 'authenticated');
revoke all on all tables in schema public from public, anon, authenticated;
grant select on public.players_public, public.calendar, public.tournament_divisions, public.draws,
  public.draw_entries, public.draw_matches, public.draw_match_sets to anon, authenticated;

\ir ../supabase/migrations/20261201150613_public_player_native_match_history.sql

create function pg_temp.fixture_id(kind text, slot integer) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-' || kind || lpad(slot::text, 11, '0'))::uuid
$$;

insert into public.players values
  (101,'Sam Fixture',true,null,'native@example.invalid'),
  (102,'Lebo Fixture',true,'R000000102','linked@example.invalid'),
  (103,'Sam Fixture',true,'R000000103','other@example.invalid'),
  (104,'Hidden Fixture',false,null,'hidden@example.invalid'),
  (105,'Busy Fixture',true,null,'busy@example.invalid'),
  (106,'Busy Opponent Fixture',true,null,'opponent@example.invalid');

insert into public.calendar
select i, 'Event ' || i, date '2026-11-07', i<>2,
  case when i=3 then 'code' else 'public' end,
  case when i=4 then 'pending' else 'approved' end,
  case when i=5 then 'cancelled' end
from generate_series(1,10) i;
insert into public.tournament_divisions
select pg_temp.fixture_id('d', i),i,'Open',case when i=7 then now() end from generate_series(1,10) i;
insert into public.draws
select pg_temp.fixture_id('a', i),i,pg_temp.fixture_id('d', i),
  case when i=6 then 'draft' else 'in_progress' end, case when i=8 then 'americano' else 'knockout' end
from generate_series(1,10) i;
insert into public.draw_entries(id,draw_id,player_one_id,player_two_id,player_one_name,player_two_name,snapshot)
select pg_temp.fixture_id('e', i),pg_temp.fixture_id('a', i),104,
  case when i=10 then 105 else 101 end,'Hidden Fixture','Sam Fixture','{"registration_email":"private@example.invalid"}'::jsonb
from generate_series(1,10) i
union all
select pg_temp.fixture_id('f', i),pg_temp.fixture_id('a', i),case when i=10 then 106 else 102 end,
  null::integer,'Lebo Fixture',null::text,'{}'::jsonb
from generate_series(1,10) i;
insert into public.draw_matches
select pg_temp.fixture_id('b', i),pg_temp.fixture_id('a', i),pg_temp.fixture_id('e', i),
  pg_temp.fixture_id('f', case when i=9 then 2 else i end),
  pg_temp.fixture_id('e', i), timestamp with time zone '2026-11-07 08:00:00+00','Semi-final','completed','played',array[2,0]::smallint[]
from generate_series(1,9) i;
insert into public.draw_matches values
  (pg_temp.fixture_id('b',11),pg_temp.fixture_id('a',1),pg_temp.fixture_id('f',1),pg_temp.fixture_id('e',1),
   pg_temp.fixture_id('e',1),'2026-11-07 10:00:00+00','Final','retired','retirement',array[0,1]::smallint[]),
  (pg_temp.fixture_id('b',12),pg_temp.fixture_id('a',1),pg_temp.fixture_id('e',1),null,
   pg_temp.fixture_id('e',1),'2026-11-07 11:00:00+00','Bye','walkover','walkover',null);
insert into public.draw_matches
select pg_temp.fixture_id('b', i),pg_temp.fixture_id('a',10),pg_temp.fixture_id('e',10),pg_temp.fixture_id('f',10),
  pg_temp.fixture_id('f',10), timestamp with time zone '2026-11-08 12:00:00+00','Round','completed',null,array[0,2]::smallint[]
from generate_series(20,45) i;
insert into public.draw_match_sets values
  (pg_temp.fixture_id('b',1),2,6,0),
  (pg_temp.fixture_id('b',1),1,7,6);

set role anon;
do $$
declare
  result jsonb;
begin
  select jsonb_agg(to_jsonb(r)) into result from public.get_public_player_native_matches(101) r;
  if jsonb_array_length(result) is distinct from 2
    or result#>>'{0,round_label}' is distinct from 'Final'
    or result#>'{0,retired}' is distinct from 'true'::jsonb
    or result#>'{0,team_one}' is distinct from '["Lebo Fixture"]'::jsonb
    or result#>'{0,team_two}' is distinct from '["Hidden Fixture","Sam Fixture"]'::jsonb
    or result#>'{0,winner_slot}' is distinct from '2'::jsonb
    or result#>'{0,result_summary}' is distinct from '[0,1]'::jsonb
    or result#>'{1,sets}' is distinct from '[[7,6],[6,0]]'::jsonb then
      raise exception 'Eligible native matches must retain exact player, score and team order'; end if;
  if result::text like '%@%' or has_table_privilege('anon','public.players','SELECT') then raise exception 'Private player data exposed'; end if;
  if not exists(select 1 from public.get_public_player_native_matches(102) where event_name='Event 1') then
    raise exception 'Linked profiles must also receive exact native results'; end if;
  if exists(select 1 from public.get_public_player_native_matches(103))
    or exists(select 1 from public.get_public_player_native_matches(104))
    or exists(select 1 from public.get_public_player_native_matches(-1)) then
      raise exception 'Duplicate names, unapproved profiles and invalid IDs cannot claim matches'; end if;
  if (select count(*) from public.get_public_player_native_matches(105))<>20 then raise exception 'Recent results must be bounded'; end if;
end $$;
reset role;

set role authenticated;
do $$begin
  if not exists(select 1 from public.draws where status='draft')
    or (select count(*) from public.get_public_player_native_matches(101))<>2 then
      raise exception 'The public projection must exclude visible organiser drafts'; end if;
end $$;
reset role;

\echo 'Public player native matches DB: exact IDs, public draw and event gates, score order, private data and bounded history passed.'
