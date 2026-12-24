\set ON_ERROR_STOP on
-- Run in an empty disposable PostgreSQL database. No production data.
begin;
create schema private;
create role anon;
create role authenticated;
create role service_role;
create table public.players(id bigint primary key, gender text, category text, preferred_ranking text, rankings jsonb, points int);
create view public.players_public as select id from public.players;
create table public.player_ranking_points(player_id bigint,event_date date,reversal_of uuid,awards jsonb);
create function private.sapa_profile_event_points(bigint) returns jsonb language sql as $$
 select awards from public.player_ranking_points where player_id=$1
$$;
create function private.sapa_main_event_limit(date) returns int language sql immutable as $$
 select case when $1>=date '2027-01-01' then 10 else 8 end
$$;
create table calendar(id bigint,event_name text,start_date date,is_visible boolean,cancelled_at timestamptz,
  registration_access text,sanction_status text,event_status text,is_manual boolean,is_league boolean,is_weekly boolean);
create table tournament_divisions(id int,event_id bigint,name text,cancelled_at timestamptz,is_active boolean);
create table draws(id int,event_id bigint,division_id int,status text,format text,published_at timestamptz);
create table draw_entries(id int,draw_id int,player_one_id bigint,player_two_id bigint,player_one_name text,player_two_name text);
create table draw_matches(id uuid,draw_id int,round_label text,entry_one_id int,entry_two_id int,winner_entry_id int,
  actual_finish timestamptz,actual_start timestamptz,scheduled_start timestamptz,status text,result_type text,result_summary smallint[]);
create table draw_match_sets(match_id uuid,set_number int,entry_one_games int,entry_two_games int);
grant select on calendar,tournament_divisions,draws,draw_entries,draw_matches,draw_match_sets,players_public to anon,authenticated;
insert into players values
 (1,'Male',null,null,'[{"ranking_id":15809,"age_group_id":82,"ranking_type":3,"rank":"200","points":"12","details":[{"points":12}]}]',12),
 (2,null,null,null,'[]',0),(3,null,null,null,'[]',40);
insert into player_ranking_points
 select id,current_date,null,jsonb_build_array(jsonb_build_object('eventId','5','divisionId','6','eventName','Cup',
  'division','Intermediate','date',(now() at time zone 'Africa/Johannesburg')::date,'points',300))
 from players where id in (1,2);
\ir ../supabase/migrations/20261219194736_publish_sapa_profile_totals_and_matches.sql

do $$
declare sample jsonb := '[{"eventId":"2","divisionId":"3","eventName":"Cup","division":"Intermediate","date":"2026-12-19","points":300}]';
 main jsonb := '{"points":"12","details":[{"points":12}]}';
begin
 assert (select array_agg(points order by id) from players)=array[312,300,40];
 assert private.refresh_sapa_profile_points()=0;
 update players set points=12 where id=1;
 assert (select points=312 and rankings#>>'{0,rank}'='200' from players where id=1);
 assert private.profile_sapa_total(main,sample||sample,date '2026-12-19')=312;
 assert private.profile_sapa_total(main,sample,date '2027-12-19')=12;
 assert private.profile_sapa_total(main,sample,date '2026-12-18')=12;
 assert private.profile_sapa_total('{"points":312,"details":[{"name":"  CUP ","date":"19/12/2026","class":"Men Intermediate","points":300}]}',sample,date '2026-12-19')=312;
 assert private.profile_sapa_total(jsonb_build_object('points',800,'details',
   (select jsonb_agg(jsonb_build_object('points',100)) from generate_series(1,8))),sample,date '2026-12-19')=1000;
 assert private.profile_sapa_total(main,sample||jsonb_set(sample,'{0,divisionId}','"4"'),date '2027-01-03')=312;
 assert private.profile_sapa_main('[{"age_group_id":83,"ranking_id":15809,"points":73}]','Female',null)->>'points'='73';
 assert private.profile_sapa_main('[{"age_group_id":83,"ranking_id":15809,"points":73}]','Male',null) is null;
 assert private.profile_sapa_main('[{"age_group_id":82,"ranking_id":16482,"points":73}]','Male',null) is null;
 update players set rankings=jsonb_set(rankings,'{0,points}','"22"'),points=22 where id=1;
 assert (select points=322 from players where id=1);
 update player_ranking_points set awards='[]';
 assert private.refresh_sapa_profile_points()=2;
 assert (select array_agg(points order by id) from players)=array[22,0,40];
 assert not has_table_privilege('anon','private.sapa_profile_sources','select');
 assert not has_function_privilege('authenticated','private.refresh_sapa_profile_points()','execute');
end $$;

insert into calendar values(5,'Cup',current_date,true,null,'public','approved','active',true,false,false);
insert into tournament_divisions values(6,5,'Open',null,true);
insert into draws values(7,5,6,'completed','knockout',now());
insert into draw_entries values(1,7,3,null,'Other','Partner'),(2,7,2,1,'Partner','Winner');
insert into draw_matches values(gen_random_uuid(),7,'Final',1,2,2,now(),null,null,'completed','played',null);
insert into draw_match_sets select id,1,2,6 from draw_matches;
set local role anon;
do $$
declare m jsonb := public.get_public_player_competition_results(1)#>'{matches,0}';
begin
 assert m->>'eventName'='Cup' and m->>'winnerTeam'='2' and m->>'playerTeam'='2' and m->'sets'='[[2,6]]'::jsonb;
 assert public.get_public_player_competition_results(3)#>>'{matches,0,playerTeam}'='1';
 assert public.get_public_player_competition_results(4) is null;
end $$;
reset role;
update calendar set registration_access='private';
do $$begin assert public.get_public_player_competition_results(1)->'matches'='[]'::jsonb; end$$;
update calendar set registration_access='public';
update draw_matches set result_type='walkover';
do $$begin assert public.get_public_player_competition_results(1)->'matches'='[]'::jsonb; end$$;

alter table calendar add column rankedin_id text, add column rankedin_url text;
\ir ../supabase/migrations/20261220071519_include_4m_competition_matches_in_profile_career.sql

-- Keep counting the older native matches after they drop off the 20-result list.
-- The existing Cup still appears in the list but is already covered by RankedIn.
update calendar set rankedin_id='123' where id=5;
update draw_matches set result_type='played',actual_finish='2026-12-20T08:00:00Z';
insert into calendar values
  (6,'Native Cup',current_date,true,null,'public','approved','active',true,false,false,null,null),
  (7,'Linked Cup',current_date,true,null,'public','approved','active',true,false,false,null,'https://www.rankedin.com/en/tournament/456'),
  (8,'Private Cup',current_date,true,null,'private','approved','active',true,false,false,null,null);
insert into tournament_divisions values (60,6,'Open',null,true),(70,7,'Open',null,true),(80,8,'Open',null,true);
insert into draws values (6,6,60,'completed','knockout',now()),(8,7,70,'completed','knockout',now()),(9,8,80,'completed','knockout',now());
insert into draw_entries
  select d.id*10+team,d.id,case team when 1 then 3 else 1 end,null,'Player '||team,null
  from draws d cross join generate_series(1,2) team where d.id in (6,8,9);
insert into draw_matches
  select gen_random_uuid(),6,'Final',61,62,case when n in (1,24) then 61 else 62 end,
    '2026-12-19T08:00:00Z'::timestamptz+make_interval(mins=>n),null,null,'completed','played',null
  from generate_series(1,25) n;
insert into draw_matches values
  (gen_random_uuid(),8,'Final',81,82,82,'2026-12-20T09:00:00Z',null,null,'completed','played',null),
  (gen_random_uuid(),9,'Final',91,92,92,'2026-12-20T10:00:00Z',null,null,'completed','played',null),
  (gen_random_uuid(),6,'Final',61,62,62,'2026-12-20T11:00:00Z',null,null,'completed','walkover',null);

set local role anon;
do $$
declare receipt jsonb := public.get_public_player_competition_results(1);
begin
  assert jsonb_array_length(receipt->'matches')=20;
  assert receipt#>>'{matches,0,eventName}'='Linked Cup';
  assert receipt#>>'{matches,1,eventName}'='Cup';
  assert (receipt->'career') - array['playedAt','oldestRecentAt'] = '{"wins":23,"losses":2,"lastFive":["W","L","W","W","W"]}';
  assert (receipt#>>'{career,playedAt}')::timestamptz='2026-12-19T08:25:00Z'::timestamptz;
  assert (receipt#>>'{career,oldestRecentAt}')::timestamptz='2026-12-19T08:21:00Z'::timestamptz;
  assert public.get_public_player_competition_results(2)->'career'=
    '{"wins":0,"losses":0,"playedAt":null,"oldestRecentAt":null,"lastFive":[]}';
  assert public.get_public_player_competition_results(4) is null;
end $$;
reset role;
do $$begin
  assert has_function_privilege('authenticated','public.get_public_player_competition_results(bigint)','execute');
  assert not has_function_privilege('service_role','public.get_public_player_competition_results(bigint)','execute');
end$$;

alter table players add column rankedin_id text, add column approved boolean default true,
  add column account_type text default 'player', add column name text;
update players set name='Local '||id;
create or replace view public.players_public as
  select id,rankedin_id,gender,category,rankings,name from public.players where approved;
create table public.rankedin_cache(url text primary key,payload jsonb);
\ir ../supabase/migrations/20261220073458_sapa_profile_points_position.sql
create function public.get_public_native_sapa_main_ranking_edition(text,integer)
returns jsonb language sql stable as $$
  select current_setting('test.reviewed',true)::jsonb where $1='men'
$$;
\ir ../supabase/migrations/20261224191817_sapa_main_standings.sql

update players set rankedin_id='R'||id,gender='Male';
update players set rankedin_id=null where id=2;
update players set rankings=jsonb_build_array(jsonb_build_object(
  'ranking_id',15809,'age_group_id',82,'ranking_type',3,'rank','4','points','12','details','[]'::jsonb,
  'ranking_date',current_date-1)),points=12 where id=1;
update player_ranking_points set awards=jsonb_build_array(jsonb_build_object(
  'eventId','5','divisionId','6','eventName','Cup','division','Intermediate',
  'date',(now() at time zone 'Africa/Johannesburg')::date,'points',case player_id when 1 then 300 else 320 end));
select private.refresh_sapa_profile_points();

insert into rankedin_cache
select 'https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=3&ageGroup=82&weekFromNow=0&language=en&skip=0&take=10000',
  jsonb_build_object('Complete',true,'TotalCount',4,'Edition',current_date-1,
    'Payload',jsonb_agg(jsonb_build_object('RankedinId',provider_id,'Name','Player '||provider_id,
      'Standing',case when provider_id='R98' then 1 else 4 end,'StandingDiff',-2,
      'Participant',jsonb_build_object('Id',substring(provider_id from 2)),
      'ParticipantPoints',jsonb_build_object('Points',points))))
from (values ('R98',400),('R3',312),('R99',250),('R1',12)) entrants(provider_id,points);

set local role anon;
do $$begin
  -- Keep competitors without 4M accounts, admit the new 320-point player,
  -- and give both competitors at 312 the same rank.
  assert public.get_public_sapa_profile_position(1,'men')->'rank'='3';
  assert public.get_public_sapa_profile_position(1,'men')->'points'='312';
  assert public.get_public_sapa_profile_position(2,'men')->'rank'='2';
  assert public.get_public_sapa_profile_position(3,'men')->'rank'='3';
  assert public.get_public_sapa_profile_position(1,'women') is null;
  assert public.get_public_sapa_profile_position(98,'men') is null;
end$$;
do $$
declare board jsonb := public.get_public_sapa_main_standings('men')->'rows';
  roster jsonb := public.get_public_sapa_main_standings('men',array['1','3'])->'rows';
begin
  assert jsonb_array_length(board)=5;
  assert board#>>'{0,rankedinId}'='R98' and board#>>'{0,playerId}' is null and board#>>'{0,change}'='-2';
  assert board#>>'{1,name}'='Local 2' and board#>>'{1,points}'='320' and board#>>'{1,participantId}' is null;
  assert jsonb_array_length(roster)=2 and roster= jsonb_build_array(board->2,board->3);
  assert roster#>>'{0,playerId}'='1' and roster#>>'{0,points}'='312' and roster#>>'{0,change}' is null;
  assert roster#>>'{0,rank}'='3' and roster#>>'{1,rank}'='3';
  assert public.get_public_sapa_main_standings('women') is null;
  assert public.get_public_sapa_main_standings('mens40') is null;
  assert public.get_public_sapa_main_standings('men',array['98'])->'rows'='[]';
  assert has_function_privilege('authenticated','public.get_public_sapa_main_standings(text,text[])','execute');
  assert not has_function_privilege('service_role','public.get_public_sapa_main_standings(text,text[])','execute');
end$$;
reset role;
update players set rankings=jsonb_set(rankings,'{0,ranking_date}',to_jsonb(current_date-2)) where id=1;
do $$begin
  assert public.get_public_sapa_profile_position(1,'men') is null;
  assert public.get_public_sapa_main_standings('men') is null;
  assert not has_function_privilege('anon','private.sapa_main_standings(text,bigint)','execute');
end$$;
update player_ranking_points set awards='[]' where player_id=1;
select private.refresh_sapa_profile_points();
do $$begin
  assert public.get_public_sapa_profile_position(1,'men')->'rank'='5';
  assert public.get_public_sapa_profile_position(1,'men')->'points'='12';
  assert public.get_public_sapa_main_standings('men',array['1'])#>>'{rows,0,points}'='12';
  assert public.get_public_sapa_main_standings('men')#>>'{rows,4,playerId}'='1';
  assert has_function_privilege('authenticated','public.get_public_sapa_profile_position(bigint,text)','execute');
  assert not has_function_privilege('service_role','public.get_public_sapa_profile_position(bigint,text)','execute');
end$$;
-- A 500-point award moves a player from beyond the old 1,000-row cutoff to
-- the gap between 514 and 510. Filtered event requests keep the national rank.
update players set rankings=jsonb_set(rankings,'{0,ranking_date}',to_jsonb(current_date-1)) where id=1;
update player_ranking_points set awards='[]';
select private.refresh_sapa_profile_points();
update rankedin_cache set payload=(
  select jsonb_build_object('Complete',true,'TotalCount',1045,'Edition',current_date-1,
    'Payload',jsonb_agg(jsonb_build_object(
      'RankedinId','R'||n,'Name','Player '||n,'Participant',jsonb_build_object('Id',n),
      'ParticipantPoints',jsonb_build_object('Points',case when n=1 then 12 when n<=129 then 514 else 510 end)
    ))) from generate_series(1,1045) n
);
do $$begin
  assert public.get_public_sapa_main_standings('men')#>>'{rows,1044,playerId}'='1';
  assert public.get_public_sapa_profile_position(1,'men')->>'rank'='1045';
end$$;
update player_ranking_points set awards=jsonb_build_array(jsonb_build_object(
  'eventId','5','divisionId','6','eventName','Cup','division','Open',
  'date',(now() at time zone 'Africa/Johannesburg')::date,'points',500)) where player_id=1;
select private.refresh_sapa_profile_points();
set local role authenticated;
do $$
declare profile jsonb := public.get_public_sapa_profile_position(1,'men');
  listed jsonb := public.get_public_sapa_main_standings('men')#>'{rows,128}';
begin
  assert listed->>'playerId'='1' and listed->>'rank'='129' and listed->>'points'='512';
  assert listed->'points'=profile->'points' and listed->'rank'=profile->'rank';
  assert listed=public.get_public_sapa_main_standings('men',array['1'])#>'{rows,0}';
end$$;
reset role;
update rankedin_cache set payload=jsonb_set(payload,'{TotalCount}','5');
do $$begin
  assert public.get_public_sapa_profile_position(1,'men') is null;
  assert public.get_public_sapa_main_standings('men') is null;
  perform set_config('test.reviewed','{"edition":"2026-12-24","revision":3,"sourceCount":1,"rows":[{"playerId":"3","rank":1,"points":900,"name":"Local 3"}]}',true);
  assert public.get_public_sapa_main_standings('men')#>>'{rows,0,points}'='900';
  assert public.get_public_sapa_main_standings('men')->>'revision'='3';
  assert public.get_public_sapa_main_standings('men',array['1'])->'rows'='[]';
end$$;
rollback;
