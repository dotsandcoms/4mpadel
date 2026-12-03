\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_sapa_awards_edition_test' or current_user<>'postgres'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_native_sapa_awards_edition_test database';
  end if;
end $$;
set client_min_messages to warning;
begin;
\ir schema.sql
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
\ir ../../supabase/migrations/20260916120000_tournament_operations.sql
alter table public.calendar add column cancelled_at timestamptz,add column sapa_status text default 'Gold',
  add column registration_access text default 'public',add column sanction_status text default 'approved',
  add column rankedin_id text,add column rankedin_url text,add column is_league boolean default false,
  add column is_quick_event boolean default false,add column is_weekly boolean default false;
alter table public.tournament_divisions add column cancelled_at timestamptz,add column gender text,add column format text;
alter table public.players add column approved boolean default true,add column account_type text default 'player',
  add column rankedin_id text,add column visible boolean default true;
create view public.players_public as select id,name,approved,account_type from public.players where approved and visible;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select public.account_is_active()
$$;
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
  select public.is_super_admin() and auth.email()=p_email
$$;
\ir ../../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../../supabase/migrations/20261203082646_native_circuit_ranking_editions.sql
\ir ../../supabase/migrations/20261203104104_native_player_ranking_breakdowns.sql
\ir ../../supabase/migrations/20261203110807_admin_native_ranking_award_planner.sql
\ir ../../supabase/migrations/20261203110833_admin_native_ranking_award_confirmation.sql
\ir ../../supabase/migrations/20261203113122_native_sapa_edition_from_awards_calculator.sql

create function pg_temp.fixture_id(p_case integer,p_row integer)
returns uuid language sql immutable strict as $$
  select format('83600000-0000-4000-8000-%s',lpad((p_case*1000+p_row)::text,12,'0'))::uuid
$$;
create function pg_temp.fixture_event(p_case integer) returns bigint language sql immutable strict as $$
  select 9007199254740993::bigint + case when p_case=11 then 1 else p_case end
$$;
create function pg_temp.pick(
  p_category text default 'men',p_limit integer default 50,p_offset integer default 0,p_query text default null,
  p_from date default '2025-12-03',p_through date default '2026-12-03'
) returns jsonb language sql as $$
  select public.list_admin_native_sapa_award_divisions(p_category,'2026-12-03',p_from,p_through,p_limit,p_offset,p_query)
$$;
create function pg_temp.calculate(p_cases integer[],p_limit integer default 8) returns jsonb language sql as $$
  select private.plan_admin_native_sapa_ranking_edition('men','2026-12-03',
    array(select pg_temp.fixture_id(n,1) from unnest(p_cases) n),p_limit)
$$;
create function pg_temp.expect_error(p_sql text,p_state text,p_message text default null) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate=p_state and (p_message is null or strpos(sqlerrm,p_message)>0) then return; end if;
    raise;
  end;
  raise exception 'Expected % for %',p_state,p_sql;
end $$;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000000001','platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000002','host@fixture.invalid');
insert into public.players(id,name,email) values
  (9223372036854775807,'Exact winner','one@fixture.invalid'),(102,'Exact partner','two@fixture.invalid'),
  (103,'Runner-up A','three@fixture.invalid'),(104,'Runner-up B','four@fixture.invalid'),
  (105,'Unrelated player','five@fixture.invalid'),
  (106,'Semifinalist A','six@fixture.invalid'),(107,'Semifinalist B','seven@fixture.invalid'),
  (108,'Semifinalist C','eight@fixture.invalid'),(109,'Semifinalist D','nine@fixture.invalid');
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status)
select pg_temp.fixture_event(n),case when n=13 then 'Synthetic 100% final' else 'Synthetic tournament '||n end,
  finished-2,finished,true,'completed'
from generate_series(1,13) n
cross join lateral (select case when n=10 then date '2025-12-03'
  when n in (8,9) then date '2026-11-13' else date '2026-12-03'-n end finished) d
where n<>11;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into public.tournament_divisions(id,event_id,name,gender,format,ranking_tier_id,ranking_category)
select pg_temp.fixture_id(n,1),pg_temp.fixture_event(n),case when n=11 then 'Men Second' else 'Open' end,
  case when n=12 then 'Ladies' else 'Men' end,'Knockout',
  (select id from public.ranking_tiers where code='gold'),1
from generate_series(1,13) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,published_at,completed_at)
select pg_temp.fixture_id(n,2),pg_temp.fixture_event(n),pg_temp.fixture_id(n,1),'main','knockout','completed',
  now()-interval '7 days',now()-interval '1 day'
from generate_series(1,13) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
select pg_temp.fixture_id(n,i),pg_temp.fixture_id(n,2),case when i=4 then 'Winner' else 'Runner-up' end,
  case when i=4 then 9223372036854775807 else 103 end,case when i=4 then 102 else 104 end,
  case when i=4 then 'Exact winner' else 'Runner-up A' end,case when i=4 then 'Exact partner' else 'Runner-up B' end
from generate_series(1,13) n cross join generate_series(4,5) i;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type)
select pg_temp.fixture_id(n,6),pg_temp.fixture_id(n,2),'knockout','final','Final',1,1,
  pg_temp.fixture_id(n,4),pg_temp.fixture_id(n,5),pg_temp.fixture_id(n,4),pg_temp.fixture_id(n,5),'completed','played'
from generate_series(1,13) n;
insert into public.draw_match_sets(id,match_id,set_number,entry_one_games,entry_two_games)
select pg_temp.fixture_id(n,6+i),pg_temp.fixture_id(n,6),i,6,2
from generate_series(1,13) n cross join generate_series(1,2) i;

create function pg_temp.record_awards(p_case integer) returns void language plpgsql as $$
declare
  review jsonb:=public.review_admin_native_ranking_awards(pg_temp.fixture_event(p_case),
    pg_temp.fixture_id(p_case,1),pg_temp.fixture_id(p_case,2));
begin
  assert review->>'state'='ready',review::text;
  assert public.confirm_admin_native_ranking_awards(pg_temp.fixture_event(p_case),
    pg_temp.fixture_id(p_case,1),pg_temp.fixture_id(p_case,2),(review->>'reviewToken')::uuid)->'awardCount'='4';
end $$;

set role authenticated;
select pg_temp.record_awards(n) from generate_series(1,12) n;
reset role;
update public.ranking_points_table r set points=0
where r.tier_id=(select id from public.ranking_tiers where code='gold') and r.category=1;
set role authenticated;
select pg_temp.record_awards(13);
reset role;
update public.ranking_points_table r set points=500
where r.tier_id=(select id from public.ranking_tiers where code='gold') and r.category=1;

do $$declare
  plan jsonb:=pg_temp.calculate(array[9,8,7,6,5,4,3,2,1]);
  tied jsonb;
begin
  assert plan=pg_temp.calculate(array[1,2,3,4,5,6,7,8,9]),'source ordering changed the reviewed plan';
  assert plan->'divisionIds'->>0=pg_temp.fixture_id(1,1)::text;
  assert plan->'standings' @> '[{"playerId":"9223372036854775807","rank":1,"points":8000},{"playerId":"103","rank":3}]';
  assert plan#>'{standings,1,rank}'='1' and plan#>'{standings,3,rank}'='3';
  assert jsonb_array_length(plan->'results')=36;
  assert jsonb_array_length(plan->'tieBreaks')=4;
  assert (select count(*) from jsonb_array_elements(plan->'results') a
    where a->>'playerId'='9223372036854775807' and a->'counted'='true')=8;
  assert (select count(*) from jsonb_array_elements(plan->'results') a
    where a->>'playerId'='9223372036854775807' and a->>'position'='1st')=9;
  select t into tied from jsonb_array_elements(plan->'tieBreaks') t where t->>'playerId'='9223372036854775807';
  assert tied#>>'{counted,eventId}'=pg_temp.fixture_event(8)::text;
  assert tied#>>'{additional,eventId}'=pg_temp.fixture_event(9)::text;
  assert tied#>>'{counted,eventDate}'='2026-11-13';
  assert private.native_breakdown_input('Fixture SAPA policy',plan->'results') @> '[{"position":"1","points":1000}]';

  plan:=pg_temp.calculate(array[13]);
  assert plan->'standings' @> '[{"playerId":"9223372036854775807","rank":1,"points":0}]';
  assert plan->'results' @> '[{"playerId":"9223372036854775807","counted":true,"points":0}]';
end $$;
select pg_temp.expect_error('select pg_temp.calculate(array[10])','22023','outside');
select pg_temp.expect_error('select pg_temp.calculate(array[1,11])','22023','multiple selected divisions');
select pg_temp.expect_error('select pg_temp.calculate(array[12])','22023','matching saved');
select pg_temp.expect_error('select pg_temp.calculate(array[1,1])','22023','exact source division once');
select pg_temp.expect_error('select pg_temp.calculate(array[1],7)','22023','Best 8');

set role authenticated;
do $$declare
  first_page jsonb:=pg_temp.pick(p_limit=>1);
  second_page jsonb:=pg_temp.pick(p_limit=>1,p_offset=>1);
  search_page jsonb:=pg_temp.pick(p_query=>'  100% FINAL ');
  women_page jsonb:=pg_temp.pick(p_category=>'women');
  boundary jsonb:=pg_temp.pick(p_query=>'Synthetic tournament 10');
  exact_date jsonb:=pg_temp.pick(p_from=>'2026-11-13',p_through=>'2026-11-13');
begin
  assert first_page->'nextOffset'='1' and first_page->'hasMore'='true';
  assert first_page#>>'{divisions,0,divisionId}'=pg_temp.fixture_id(1,1)::text;
  assert second_page#>>'{divisions,0,divisionId}'=pg_temp.fixture_id(11,1)::text;
  assert search_page->>'query'='100% FINAL' and search_page->'nextOffset'='null';
  assert search_page#>>'{divisions,0,eventId}'=pg_temp.fixture_event(13)::text;
  assert women_page#>>'{divisions,0,divisionId}'=pg_temp.fixture_id(12,1)::text;
  assert boundary->'divisions'='[]' and boundary->'hasMore'='false';
  assert jsonb_array_length(exact_date->'divisions')=2;
  assert exact_date#>>'{divisions,0,eventId}'=pg_temp.fixture_event(9)::text;
  assert exact_date#>>'{divisions,1,eventId}'=pg_temp.fixture_event(8)::text;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
select pg_temp.expect_error('select pg_temp.pick()','42501');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
reset role;
set role anon;
select pg_temp.expect_error('select pg_temp.pick()','42501');
reset role;

savepoint check_mutations;
update public.players set visible=false where id=104;
do $$declare p jsonb:=pg_temp.calculate(array[1]);
begin
  assert jsonb_array_length(p->'standings')=3 and jsonb_array_length(p->'results')=3;
  assert p#>'{divisions,0,awardCount}'='3' and p#>'{divisions,0,nonpublicAwardCount}'='1';
  assert not p->'results' @> '[{"playerId":"104"}]';
end $$;
update public.player_ranking_points set points=points+1
where event_id=pg_temp.fixture_event(1) and division_id=pg_temp.fixture_id(1,1) and player_id=104;
select pg_temp.expect_error('select pg_temp.calculate(array[1])','22023','confirmed 4M receipt');
rollback to savepoint check_mutations;

update public.calendar set registration_access='private' where id=pg_temp.fixture_event(1);
update public.calendar set event_status='pending' where id=pg_temp.fixture_event(2);
update public.calendar set is_visible=false where id=pg_temp.fixture_event(3);
update public.calendar set event_status='cancelled' where id=pg_temp.fixture_event(4);
update public.tournament_divisions set gender=null where id=pg_temp.fixture_id(5,1);
update public.tournament_divisions set format='Singles' where id=pg_temp.fixture_id(6,1);
update public.draw_match_sets set entry_two_games=1 where match_id=pg_temp.fixture_id(7,6) and set_number=1;
delete from public.player_ranking_points
where event_id=pg_temp.fixture_event(8) and division_id=pg_temp.fixture_id(8,1) and player_id=104;
insert into public.player_ranking_points(player_id,event_id,division_id,round_code,points)
values(105,pg_temp.fixture_event(9),pg_temp.fixture_id(9,1),'winner',1000);
update public.calendar set sapa_status='None' where id=pg_temp.fixture_event(13);
select pg_temp.expect_error('select pg_temp.calculate(array[1])','22023','public, approved and finalised');
select pg_temp.expect_error('select pg_temp.calculate(array[2])','22023','completed tournament');
select pg_temp.expect_error('select pg_temp.calculate(array[3])','22023','public, approved and finalised');
select pg_temp.expect_error('select pg_temp.calculate(array[4])','22023','completed tournament');
select pg_temp.expect_error('select pg_temp.calculate(array[5])','22023','matching saved');
select pg_temp.expect_error('select pg_temp.calculate(array[6])','22023','matching saved');
select pg_temp.expect_error('select pg_temp.calculate(array[7])','22023','unchanged 4M results');
select pg_temp.expect_error('select pg_temp.calculate(array[8])','22023','confirmed 4M receipt');
select pg_temp.expect_error('select pg_temp.calculate(array[9])','22023','confirmed 4M receipt');
select pg_temp.expect_error('select pg_temp.calculate(array[13])','22023','SAPA sanction tier');
rollback to savepoint check_mutations;

-- Re-finalising an expanded bracket preserves the booked final placements.
-- It must still fail until the new placed teams have reviewed award records.
update public.draw_matches set round_number=2 where id=pg_temp.fixture_id(2,6);
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
values
  (pg_temp.fixture_id(2,14),pg_temp.fixture_id(2,2),'Semifinalists AB',106,107,'Semifinalist A','Semifinalist B'),
  (pg_temp.fixture_id(2,15),pg_temp.fixture_id(2,2),'Semifinalists CD',108,109,'Semifinalist C','Semifinalist D');
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id,
  winner_entry_id,loser_entry_id,status,result_type,winner_to_match_id,winner_to_slot)
select pg_temp.fixture_id(2,15+n),pg_temp.fixture_id(2,2),'knockout','semifinal','Semifinal',1,n,
  pg_temp.fixture_id(2,3+n),pg_temp.fixture_id(2,13+n),pg_temp.fixture_id(2,3+n),pg_temp.fixture_id(2,13+n),
  'completed','played',pg_temp.fixture_id(2,6),n
from generate_series(1,2) n;
insert into public.draw_match_sets(id,match_id,set_number,entry_one_games,entry_two_games)
select pg_temp.fixture_id(2,10*n+i),pg_temp.fixture_id(2,15+n),i,6,2
from generate_series(1,2) n cross join generate_series(1,2) i;
update public.tournament_finalisations f set fingerprint=public.tm_result_fingerprint(f.division_id)
where f.division_id=pg_temp.fixture_id(2,1);
do $$begin
  assert private.native_breakdown_event(pg_temp.fixture_event(2),pg_temp.fixture_id(2,1)::text,'2026-12-03') is not null;
end $$;
select pg_temp.expect_error('select pg_temp.calculate(array[2])','22023','confirmed 4M receipt');
rollback to savepoint check_mutations;

insert into public.player_ranking_points(player_id,event_id,division_id,round_code,points,reversal_of)
select 105,p.event_id,p.division_id,'reversal',0,p.id from public.player_ranking_points p
where p.event_id=pg_temp.fixture_event(1) and p.division_id=pg_temp.fixture_id(1,1) and p.player_id=104;
do $$declare p jsonb:=pg_temp.calculate(array[1]);
begin
  assert p#>'{divisions,0,awardCount}'='3' and p#>'{divisions,0,nonpublicAwardCount}'='0';
  assert not (p->'results' @> '[{"playerId":"104"}]' or p->'results' @> '[{"playerId":"105"}]');
  assert not has_function_privilege('authenticated','private.native_sapa_award_division(text,date,uuid)','execute');
  assert not has_function_privilege('authenticated','private.plan_admin_native_sapa_ranking_edition(text,date,uuid[],integer)','execute');
end $$;
rollback;
