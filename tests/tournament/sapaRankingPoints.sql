\set ON_ERROR_STOP on
-- From the repository root: psql -X -d fourm_sapa_points_test -f tests/tournament/sapaRankingPoints.sql
-- Optionally pass -v quick_source=/path/to/20261214092120_reviewed_quick_event_standings.sql
-- to exercise the separately installed Quick Event RPC.
begin;
set local client_min_messages=warning;
do $$ begin
  if current_database()<>'fourm_sapa_points_test' or exists(select from pg_tables where schemaname='public') then
    raise exception 'Use an empty disposable fourm_sapa_points_test database';
  end if;
end $$;
\ir schema.sql
create schema private;
create function auth.email() returns text language sql stable as $$select auth.jwt()->>'email'$$;
create function private.permission_actor_active() returns boolean language sql stable security definer set search_path=''
  as $$select auth.uid() is not null$$;
create function public.account_is_active() returns boolean language sql stable as $$select auth.uid() is not null$$;
create function public.is_super_admin(text) returns boolean language sql stable security definer set search_path=pg_catalog,public,pg_temp
  as $$select public.is_super_admin()$$;
alter table calendar add column event_status text default 'active', add column is_visible boolean default true,
  add column cancelled_at timestamptz,add column sapa_status text default 'Bronze',add column points int default 300,
  add column registration_access text default 'public',add column sanction_status text default 'approved',
  add column is_quick_event boolean default false, add column is_weekly boolean, add column is_league boolean,
  add column partner_requirement text default 'Not required',add column pending_changes jsonb,add column pending_changes_status text,
  add column rankedin_id text,add column rankedin_url text,add column organiser_badge_text text default 'SAPA BRONZE 300';
alter table tournament_divisions add column cancelled_at timestamptz, add column format text default 'Knockout';
alter table event_registrations add column withdrawn_at timestamptz;
alter table players add column approved boolean default true, add column account_type text default 'player';
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
\ir ../../mobile/supabase/migrations/20261116090531_published_event_points_sheet.sql

-- Install the actual award workflow against the three local fixture functions.
\set award_release `cat supabase/migrations/20261208123634_reviewed_native_ranking_awards.sql`
select replace(replace(replace(:'award_release',
  '3d0fe2fa06ecc85a959445087727ac54',(select md5(regexp_replace(prosrc,'[[:space:]]+','','g')) from pg_proc
    where oid='private.permission_actor_active()'::regprocedure)),
  '86b4fb007584946ed1ba15a2c0eb3ecc',(select md5(regexp_replace(prosrc,'[[:space:]]+','','g')) from pg_proc
    where oid='public.is_super_admin(text)'::regprocedure)),
  '8b654a79b98240d9f3896e3e744cc985',(select md5(regexp_replace(prosrc,'[[:space:]]+','','g')) from pg_proc
    where oid='public.tm_result_fingerprint(uuid)'::regprocedure))
\gexec
\if :{?quick_source}
\i :quick_source
\endif

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
insert into auth.users values(auth.uid(),'admin@example.invalid');
insert into players(id,name,email) select i,'Player '||i,i||'@example.invalid' from generate_series(1,4) i;
insert into calendar(id,event_name,start_date,end_date)
select i,'Draw '||i,today+offset_days,today+offset_days+1
from (values (1,-3),(2,0),(3,1),(4,2),(5,-6),(6,1),(7,2)) e(i,offset_days)
cross join (select (now() at time zone 'Africa/Johannesburg')::date today) t;
update calendar set points=123,organiser_badge_text='Custom' where id=4;
update calendar set is_quick_event=true where id in (5,6,7);
insert into tournament_divisions(event_id,name,ranking_tier_id,ranking_category)
select id,'Open',(select id from ranking_tiers where code='bronze'),1 from calendar;
update tournament_divisions set name='Intermediate' where event_id=7;
insert into event_registrations(event_id,division_id,email)
select d.event_id,d.id,p.email from tournament_divisions d cross join players p;
insert into draws(event_id,division_id,format,status,completed_at)
select event_id,id,'knockout','completed',now() from tournament_divisions;
insert into draw_entries(draw_id,source_registration_id,team_name,player_one_id,player_one_name)
select d.id,r.id,p.name,p.id,p.name from draws d join event_registrations r using(event_id) join players p using(email);
insert into draw_matches(draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type)
select a.draw_id,stage,code,code,rn,pos,a.id,b.id,a.id,b.id,'completed','played'
from (values ('knockout','semi',1,1,1,3), ('knockout','semi',1,2,2,4),
  ('knockout','final',2,1,1,2), ('placement','3_4',2,2,3,4)) m(stage,code,rn,pos,winner,loser)
join draw_entries a on a.player_one_id=winner join draw_entries b on b.draw_id=a.draw_id and b.player_one_id=loser;

create function pg_temp.review_draw(ev bigint) returns jsonb language sql as $$
  select public.review_admin_native_ranking_awards(ev,division_id,id) from draws where event_id=ev
$$;
create function pg_temp.award_draw(ev bigint,review jsonb) returns jsonb language sql as $$
  select public.confirm_admin_native_ranking_awards(ev,division_id,id,(review->>'reviewToken')::uuid)
    from draws where event_id=ev
$$;
do $$begin perform pg_temp.award_draw(1,pg_temp.review_draw(1)); end $$;
create temp table old_awards as select * from player_ranking_points;
create temp table old_sheet as select public.get_event_points_sheet(1) sheet;
create temp table old_rules as select * from ranking_points_table;
create temp table old_reviews as select pg_temp.review_draw(2) ongoing,pg_temp.review_draw(3) upcoming;

\if :{?quick_source}
create temp table previous_quick as select public.admin_quick_event_standings(5) review;
\endif

\ir ../../supabase/migrations/20261217191511_revised_sapa_ranking_points.sql
\ir ../../supabase/migrations/20261219112200_skip_unlinked_native_ranking_awards.sql
\ir ../../supabase/migrations/20261229161301_respect_saved_knockout_winner_slots.sql
\ir ranking-advancement.sql

do $$
declare original record; upcoming jsonb;
begin
  assert (select count(*) from ranking_points_table where schedule_version=2)=300;
  assert not exists(select * from old_rules except select id,tier_id,category,round_code,round_label,points,display_order,created_at,updated_at
    from ranking_points_table where schedule_version=1);
  assert not exists(select * from old_awards except select * from player_ranking_points);
  assert (select sheet is not null and sheet=public.get_event_points_sheet(1) from old_sheet);
  assert (select count(*) from player_ranking_points)=4;
  assert (select count(*) from ranking_points_table where schedule_version=1)=(select count(*) from old_rules);
  assert (select array_agg(points order by id) from calendar)=array[300,300,200,123,300,200,300];
  assert (select organiser_badge_text from calendar where id=3)='SAPA BRONZE 200';
  assert (select organiser_badge_text from calendar where id=4)='Custom';
  select * into original from old_reviews;
  perform pg_temp.award_draw(2,original.ongoing);
  assert (select array_agg(points order by player_id) from player_ranking_points where event_id=2)=array[300,180,90,90];
  begin
    perform pg_temp.award_draw(3,original.upcoming);
    raise exception 'A stale future event review was accepted';
  exception when serialization_failure then null;
  end;
  upcoming:=pg_temp.review_draw(3);
  assert upcoming->>'state'='ready', upcoming::text;
  perform pg_temp.award_draw(3,upcoming);
  assert (select array_agg(points order by player_id) from player_ranking_points where event_id=3)=array[200,120,96,72];
  assert not exists (
    select from generate_series(3,16) n cross join ranking_tiers t
    cross join lateral private.native_award_placement(n,n,false,t.code,true) p
    where p.round_code is distinct from 'playoff_'||n
  );
  assert (select round_code from private.native_award_placement(9,16,true,'major',true))='r16';
  assert (select round_code from private.native_award_placement(9,16,true,'major',false)) is null;
  assert (select round_code from private.native_award_placement(11,12,false,'major',true))='r16';
  assert (select round_code from private.native_award_placement(11,12,false,'major',false))='r16_11_12';
  assert (select round_code from private.native_award_placement(17,32,true,'major',true))='r32';
  assert not has_function_privilege('authenticated','private.native_award_placement(integer,integer,boolean,text,boolean)','execute');
end $$;

-- A missing player is skipped only for a reviewed opt-in. Preserve awards for
-- linked partners, and require a fresh review when the recipient list changes.
do $$
declare
  event constant bigint:=4;
  division uuid;
  draw uuid;
  mixed_pair uuid;
  unlinked_team uuid;
  plan jsonb;
  receipt jsonb;
begin
  assert has_function_privilege('authenticated','public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb,boolean)','execute');
  assert not has_function_privilege('anon','public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb,boolean)','execute');
  assert not has_function_privilege('authenticated','private.confirmed_native_award_skips(bigint,uuid,uuid)','execute');
  select id,division_id into strict draw,division from draws where event_id=event;
  update draw_entries set player_two_name='Unlinked partner' where draw_id=draw and player_one_id=1
    returning id into strict mixed_pair;
  update draw_entries set player_one_id=null where draw_id=draw and player_one_id=4
    returning id into strict unlinked_team;

  plan:=pg_temp.review_draw(event);
  assert plan->>'state'='blocked' and plan->>'reviewToken' is null,plan::text;
  assert plan=public.review_admin_native_ranking_awards(event,division,draw,'{}',false);

  plan:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
  assert plan->>'state'='ready' and plan->>'reviewToken' is not null,plan::text;
  assert jsonb_array_length(plan->'skippedProfiles')=2
    and plan->'skippedProfiles' @> jsonb_build_array(
      jsonb_build_object('entryId',mixed_pair,'slot',2,'name','Unlinked partner'),
      jsonb_build_object('entryId',unlinked_team,'slot',1,'name','Player 4'));
  assert (select array_agg(p->>'id' order by p->>'id')=array['1','2','3']
    from jsonb_array_elements(plan->'rows') r cross join lateral jsonb_array_elements(r->'players') p);

  update draw_entries set player_one_id=4 where id=unlinked_team;
  begin
    perform pg_temp.award_draw(event,plan);
    raise exception 'A review predating a new profile link was accepted';
  exception when serialization_failure then null;
  end;
  assert not exists(select from player_ranking_points where event_id=event);
  update draw_entries set player_one_id=null where id=unlinked_team;

  plan:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
  receipt:=pg_temp.award_draw(event,plan);
  assert receipt->>'awardCount'='3';
  assert receipt->'skippedProfiles'=plan->'skippedProfiles';
  assert receipt=pg_temp.award_draw(event,plan);
  assert (select array_agg(player_id order by player_id)=array[1,2,3]::bigint[]
    from player_ranking_points where event_id=event);

  plan:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
  assert plan->>'state'='recorded' and plan->>'reviewToken' is null,plan::text;
  assert jsonb_array_length(plan->'rows')=0 and jsonb_array_length(plan->'existing')=3;
  update draw_entries set player_two_name='Another unlinked partner' where id=mixed_pair;
  plan:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
  assert plan->>'state'='blocked' and plan->>'reviewToken' is null,plan::text;
  update draw_entries set player_two_name='Unlinked partner' where id=mixed_pair;

  update draw_entries set player_one_id=4 where id=unlinked_team;
  plan:=public.review_admin_native_ranking_awards(event,division,draw,'{}',true);
  receipt:=pg_temp.award_draw(event,plan);
  assert receipt->>'awardCount'='1' and receipt#>>'{awards,0,playerId}'='4';
  assert (select array_agg(player_id order by player_id)=array[1,2,3,4]::bigint[]
    from player_ranking_points where event_id=event);
end $$;

-- Compare every database award with the same schedule that drives the website and app.
\set tiers `node --input-type=module -e "import {rankingTiers} from './mobile/src/lib/website/ranking-tiers.ts';console.log(JSON.stringify(rankingTiers))"`
create temp table expected as
select t->>'name' tier,category,code,points::int from jsonb_array_elements(:'tiers'::jsonb) t
cross join lateral (
  select (array['winner','finalist','semifinal','quarterfinal','r16','r32'])[i] code,r
    from jsonb_array_elements(t->'rounds') with ordinality a(r,i)
  union all
  select 'playoff_'||i,r from jsonb_array_elements(t->'playoffs') with ordinality a(r,i) where i>=3
) finishes cross join lateral jsonb_array_elements_text(r->'points') with ordinality p(points,category);
do $$begin
  assert (select count(*) from expected)=300;
  assert not exists(select * from expected except select t.name,r.category,r.round_code,r.points
    from ranking_points_table r join ranking_tiers t on t.id=r.tier_id where r.schedule_version=2);
end $$;

\if :{?quick_source}
do $$declare result jsonb;
begin
  result:=public.admin_quick_event_standings(5);
  assert result=(select review from previous_quick);
  assert (select array_agg((a->>'points')::int order by (a->>'place')::int)
    from jsonb_array_elements(result->'awards') a)=array[300,180,90,90];
  -- Simulate a later review day without waiting for the clock.
  update ranking_tiers set revised_from=current_date-2;
  update calendar set start_date=current_date-1,end_date=current_date where id=6;
  result:=public.admin_quick_event_standings(6);
  assert result->>'scheduleVersion'='2';
  assert (select array_agg((a->>'points')::int order by (a->>'place')::int)
    from jsonb_array_elements(result->'awards') a)=array[200,120,96,72];
  delete from draw_matches where draw_id=(select id from draws where event_id=6) and stage='placement';
  result:=public.admin_quick_event_standings(6);
  assert (select array_agg((a->>'points')::int order by (a->>'place')::int)
    from jsonb_array_elements(result->'awards') a)=array[200,120,72,72];
  -- A lone losing semifinalist in a three-entry draw still needs a
  -- deciding playoff to qualify for the third-place allocation.
  update draw_matches set loser_entry_id=null,entry_two_id=null,status='walkover',result_type='walkover'
    where draw_id=(select id from draws where event_id=6) and round_code='semi' and bracket_position=2;
  update event_registrations set withdrawn_at=now() where event_id=6 and email='4@example.invalid';
  result:=public.admin_quick_event_standings(6);
  assert (select array_agg((a->>'points')::int order by (a->>'place')::int)
    from jsonb_array_elements(result->'awards') a)=array[200,120,72];
  -- The future event with conflicting division tags needs explicit review.
  update calendar set start_date=current_date-1,end_date=current_date where id=7;
  begin
    perform public.admin_quick_event_standings(7);
    raise exception 'Mismatched category awarded without review';
  exception when raise_exception then
    if sqlerrm not like 'Review the SAPA status and category%' then raise; end if;
  end;
end $$;
\endif
rollback;
