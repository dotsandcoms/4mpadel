\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_native_ranking_award_planner_test' or current_user<>'postgres'
    or exists(select 1 from pg_namespace where nspname in ('auth','private')) then
    raise exception 'Use the empty disposable native ranking award planner database.';
  end if;
end $$;
set client_min_messages to warning;
begin;
\ir schema.sql
alter table public.calendar add column cancelled_at timestamptz;
alter table public.tournament_divisions add column cancelled_at timestamptz;
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
\ir ../../supabase/migrations/20261203110807_admin_native_ranking_award_planner.sql
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);

insert into public.calendar(id,event_name,start_date,end_date) values
  (9007199254741993,'Fixture Major','2031-10-30','2031-11-01'),
  (9007199254741994,'Fixture groups','2031-10-30','2031-11-01');
insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category)
select md5(v.name)::uuid,v.event_id,'Fixture',t.id,1
  from (values ('ko',9007199254741993::bigint),('groups',9007199254741994::bigint)) v(name,event_id)
  cross join public.ranking_tiers t where t.code='major';
insert into public.draws(id,event_id,division_id,format,status,scoring_rules)
select md5('draw-'||v.name)::uuid,v.event_id,md5(v.name)::uuid,v.format,'completed',v.scoring
from (values ('ko',9007199254741993::bigint,'knockout','{"ranking_points":{"placements":{"3rd":0},"source_url":"https://example.invalid/fixture","basis":"Fixture document"}}'::jsonb),
  ('groups',9007199254741994::bigint,'group_knockout','{}'::jsonb)) v(name,event_id,format,scoring);

insert into public.players(id,name) select 9007199254740993+n,'Fixture player '||n from generate_series(1,14) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_one_name,player_two_id,player_two_name)
select md5('ko-entry-'||n)::uuid,md5('draw-ko')::uuid,'Fixture team '||n,9007199254740993+n,'Fixture player '||n,
  case when n=1 then 9007199254740999 end,case when n=1 then 'Fixture player 6' end
from generate_series(1,5) n
union all
select md5('groups-entry-'||n)::uuid,md5('draw-groups')::uuid,'Fixture team '||n,9007199254740993+n,'Fixture player '||n,null::bigint,null::text
from generate_series(7,9) n;

insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id,winner_entry_id,
  loser_entry_id,status,result_type,winner_to_match_id,winner_to_slot)
select md5('ko-match-'||id)::uuid,md5('draw-ko')::uuid,stage,code,'Fixture round',rn,pos,
  md5('ko-entry-'||a)::uuid,md5('ko-entry-'||b)::uuid,md5('ko-entry-'||winner)::uuid,md5('ko-entry-'||loser)::uuid,
  status,result_type,md5('ko-match-'||next)::uuid,slot
from (values
  (1,'knockout','r3',1,1,1,2,1,2,'completed','played',5,1),
  (2,'knockout','r3',1,2,3,null,3,null,'completed','walkover',5,2),
  (3,'knockout','r3',1,3,4,5,4,5,'retired','retirement',6,1),
  (4,'knockout','r3',1,4,null,null,null,null,'cancelled','cancelled',6,2),
  (5,'knockout','r2',2,1,1,3,1,3,'completed','played',7,1),
  (6,'knockout','r2',2,2,4,null,4,null,'walkover','walkover',7,2),
  (7,'knockout','r1',3,1,1,4,1,4,'completed','played',null,null),
  (8,'placement','3_4',3,2,3,null,3,null,'walkover','walkover',null,null)
) a(id,stage,code,rn,pos,a,b,winner,loser,status,result_type,next,slot);
update public.draw_matches set loser_to_match_id=md5('ko-match-8')::uuid,loser_to_slot=case when bracket_position=1 then 1 else 2 end
where draw_id=md5('draw-ko')::uuid and stage='knockout' and round_number=2;

insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id,winner_entry_id,
  loser_entry_id,status,result_type)
select md5('groups-match-'||id)::uuid,md5('draw-groups')::uuid,stage,code,'Fixture round',rn,pos,
  md5('groups-entry-'||a)::uuid,md5('groups-entry-'||b)::uuid,md5('groups-entry-'||a)::uuid,md5('groups-entry-'||b)::uuid,'completed','played'
from (values (1,'group','g1',1,1,7,9),(2,'knockout','r1',1,1,7,8)) a(id,stage,code,rn,pos,a,b);

do $$
declare plan jsonb; receipts jsonb;
begin
  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid);
  assert plan->>'state'='ready',plan::text;
  assert plan->>'eventId'='9007199254741993';
  assert jsonb_array_length(plan->'rows')=5 and jsonb_array_length(plan->'awards')=6;
  assert (select count(*) from jsonb_array_elements(plan->'awards') a
    where a->>'player_id' in ('9007199254740994','9007199254740999') and a->>'round_code'='winner' and a->>'points'='2600')=2;
  assert exists(select 1 from jsonb_array_elements(plan->'awards') a where a->>'player_id'='9007199254740996'
    and a @> '{"points":0,"round_code":"placement_3","event_date":"2031-10-30","points_table_id":null,
      "config_snapshot":{"final_placement":"3rd","draw_kind":"main","source":"native_draw","points_rule":{"basis":"Fixture document","source":"https://example.invalid/fixture"}}}');
  assert not ((plan->'awards'->0) ? 'date_awarded');

  insert into public.player_ranking_points(player_id,event_id,division_id,round_code,points,config_snapshot)
    values(9007199254740994,9007199254741993,md5('ko')::uuid,'winner',2500,
      '{"player_name":"Earlier winner name","final_placement":"1st","points_rule":{"round_label":"Previous rule"}}');
  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid);
  receipts:=plan->'existing';
  assert receipts @> '[{"playerId":"9007199254740994","points":2500,"name":"Earlier winner name","rule":"Previous rule"}]';
  assert jsonb_array_length(plan->'awards')=5;

  plan:=private.plan_admin_native_ranking_awards(md5('draw-groups')::uuid);
  assert plan->>'state'='ready',plan::text;
  assert jsonb_array_length(plan->'awards')=2;
  assert not exists(select 1 from jsonb_array_elements(plan->'awards') a where a->>'player_id'='9007199254741002');

  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid,jsonb_build_object(md5('ko-entry-3')::uuid,'winner'));
  assert plan->>'state'='blocked' and plan->>'issue' like '%does not apply%';
  update public.draw_entries set player_two_id=9007199254740994 where id=md5('ko-entry-2')::uuid;
  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid);
  assert plan->>'state'='blocked' and plan->>'issue' like '%multiple placements%';
  update public.draw_entries set player_two_id=null,player_two_name='Unlinked fixture' where id=md5('ko-entry-2')::uuid;
  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid);
  assert plan->>'state'='blocked' and plan->>'issue' like '%Unlinked fixture%';
  update public.draw_entries set player_two_name=null where id=md5('ko-entry-2')::uuid;
  insert into public.draw_entries(draw_id,team_name,player_one_name,player_one_id)
    values(md5('draw-ko')::uuid,'Outside knockout','Fixture player 10',9007199254741003);
  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid);
  assert plan->>'state'='blocked' and plan->>'issue' like '%incomplete%';
  update public.draw_entries set status='withdrawn' where team_name='Outside knockout';
  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid);
  assert plan->>'state'='ready',plan::text;
  update public.draw_matches set loser_entry_id=md5('ko-entry-5')::uuid where id=md5('ko-match-7')::uuid;
  plan:=private.plan_admin_native_ranking_awards(md5('draw-ko')::uuid);
  assert plan->>'state'='blocked' and plan->>'issue' like '%inconsistent results%';
end $$;

insert into public.calendar(id,event_name,start_date,end_date) values
  (9101,'Fixture large Major','2031-11-08','2031-11-09'),(9102,'Fixture large Gold','2031-11-08','2031-11-09');
insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category)
select md5('large-division-'||v.id)::uuid,v.id,'Fixture',t.id,1
from (values(9101,'major'),(9102,'gold')) v(id,code) join public.ranking_tiers t on t.code=v.code;
insert into public.draws(id,event_id,division_id,format,status)
select md5('large-draw-'||n)::uuid,n,md5('large-division-'||n)::uuid,'knockout','completed'
from generate_series(9101,9102) n;
insert into public.players(id,name) select n,'Large fixture player '||n from generate_series(1,64) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_one_name)
select md5('large-entry-'||e||'-'||p)::uuid,md5('large-draw-'||e)::uuid,'Team '||p,p,'Large fixture player '||p
from generate_series(9101,9102) e cross join generate_series(1,64) p;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id,
  winner_entry_id,loser_entry_id,status,result_type,winner_to_match_id,winner_to_slot)
select md5('large-match-'||e||'-'||r||'-'||p)::uuid,md5('large-draw-'||e)::uuid,'knockout','r'||(7-r),'Fixture round',r,p,
  md5('large-entry-'||e||'-'||team.left_id)::uuid,md5('large-entry-'||e||'-'||team.right_id)::uuid,
  md5('large-entry-'||e||'-'||team.left_id)::uuid,md5('large-entry-'||e||'-'||team.right_id)::uuid,'completed','played',
  case when r<6 then md5('large-match-'||e||'-'||(r+1)||'-'||((p+1)/2))::uuid end,
  case when r<6 then case when p%2=1 then 1 else 2 end end
from generate_series(9101,9102) e cross join generate_series(1,6) r
  cross join lateral generate_series(1,1<<(6-r)) p
  cross join lateral (values (1+(p-1)*(1<<r),1+(p-1)*(1<<r)+(1<<(r-1)))) team(left_id,right_id);

do $$
declare plan jsonb; choices jsonb; r16 jsonb;
begin
  plan:=private.plan_admin_native_ranking_awards(md5('large-draw-9101')::uuid);
  assert plan->>'state'='blocked' and plan->>'issue' like '%points rule for every placement%',plan::text;
  assert (select count(*) from jsonb_array_elements(plan->'rows') r where r->'placementBand'='{"low":33,"high":64}'
    and jsonb_array_length(r->'overrideRules')=1 and r#>>'{overrideRules,0,round_code}'='r32_17')=32;
  r16:=(select r from jsonb_array_elements(plan->'rows') r where r->'placementBand'='{"low":9,"high":16}' limit 1);
  assert jsonb_array_length(r16->'overrideRules')=4;
  plan:=private.plan_admin_native_ranking_awards(md5('large-draw-9101')::uuid,jsonb_build_object(md5('large-entry-9101-2')::uuid,'winner'));
  assert plan->>'state'='blocked' and plan->>'issue' like '%does not apply%';
  select jsonb_object_agg(r->>'entry_id',r#>>'{overrideRules,0,round_code}') into choices
    from jsonb_array_elements(plan->'rows') r where (r->>'requiresManualPlacement')::boolean;
  plan:=private.plan_admin_native_ranking_awards(md5('large-draw-9101')::uuid,choices);
  assert plan->>'state'='ready' and jsonb_array_length(plan->'awards')=64,plan::text;
  assert exists(select 1 from jsonb_array_elements(plan->'awards') a where a->>'player_id'='2'
    and a @> '{"round_code":"r32_17","config_snapshot":{"final_placement":"Placement not configured","points_rule":{"selection":"manual"}}}');

  plan:=private.plan_admin_native_ranking_awards(md5('large-draw-9102')::uuid);
  assert plan->>'state'='blocked' and plan->>'issue' like '%Configure a verified points rule%',plan::text;
  assert (select count(*) from jsonb_array_elements(plan->'rows') r where r->'placementBand'='{"low":33,"high":64}'
    and jsonb_array_length(r->'overrideRules')=0)=32;
end $$;
\echo Native knockout placement planner, score routes, byes, exact bigint and frozen ledger passed.
rollback;
