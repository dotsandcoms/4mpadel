\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_ranking_award_confirmation_test'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_native_ranking_award_confirmation_test database';
  end if;
end $$;
\ir schema.sql
create schema private;
create function auth.email() returns text language sql stable as $$select auth.jwt()->>'email'$$;
alter table public.calendar add column event_status text,add column is_visible boolean not null default true;
alter table public.draw_matches add column if not exists result_summary smallint[];
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
\ir ../../supabase/migrations/20260916120000_tournament_operations.sql
alter table public.calendar add column cancelled_at timestamptz,add column sapa_status text default 'Gold',
  add column registration_access text default 'public',add column sanction_status text default 'approved';
alter table public.tournament_divisions add column cancelled_at timestamptz;
alter table public.players add column approved boolean default true,add column account_type text default 'player';
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create function private.permission_actor_active() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from auth.users where id=auth.uid())
    and current_setting('fixture.awards_session',true) is distinct from 'expired'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql stable security definer
set search_path=pg_catalog,public,pg_temp as $$
  select auth.uid() in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')
    and lower(auth.email())=lower(p_email)
$$;
\ir ../../mobile/supabase/migrations/20261116090531_published_event_points_sheet.sql
-- The installed reviewed result fingerprint comes from the organiser
-- scoring migration. The fixture uses fictional actors and synthetic scores.
create or replace function public.tm_result_fingerprint(p_division uuid) returns text
language sql stable security definer set search_path = public as $fingerprint$
  with history as (
    select jsonb_build_array(
      (select jsonb_agg(jsonb_build_array(m.id,m.status,m.winner_entry_id,m.loser_entry_id) order by m.id)
        from public.draw_matches m join public.draws d on d.id=m.draw_id where d.division_id=p_division),
      (select jsonb_agg(to_jsonb(s) order by s.id)
        from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id
        join public.draws d on d.id=m.draw_id where d.division_id=p_division),
      (select jsonb_agg(d.scoring_rules->'americano' order by d.id)
        from public.draws d where d.division_id=p_division)
    ) evidence
  ), summaries as (
    select jsonb_agg(jsonb_build_array(m.id,m.result_summary) order by m.id) evidence
    from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.division_id=p_division and m.result_summary is not null
      and m.status in ('completed','walkover','retired')
      and not exists (select from public.draw_match_sets s where s.match_id=m.id)
      and exists (
        select from public.tournament_audit a where a.event_id=d.event_id
          and a.action in ('result.recorded','result.corrected')
          and a.details @> jsonb_build_object('match_id',m.id,'reviewed_summary_score',true)
      )
  )
  select md5((case when summaries.evidence is null then history.evidence
    else history.evidence || jsonb_build_array(summaries.evidence) end)::text)
  from history cross join summaries
$fingerprint$;

create temp table existing_ranking_rules as
select md5(jsonb_agg(to_jsonb(r) order by id)::text) as digest from public.ranking_points_table r;
insert into public.players(id,name,email) values (104,'Existing award holder','existing-award@fixture.invalid');
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status)
values (8200,'Existing award fixture',current_date-3,current_date-1,true,'completed');
insert into public.tournament_divisions(id,event_id,name)
values ('82000000-0000-4000-8000-000000000001',8200,'Existing ranking division');
insert into public.player_ranking_points(player_id,event_id,division_id,points_table_id,round_code,points,event_date)
select 104,8200,'82000000-0000-4000-8000-000000000001',r.id,r.round_code,r.points,current_date-3
from public.ranking_points_table r join public.ranking_tiers t on t.id=r.tier_id
where t.code='gold' and r.category=1 and r.round_code='winner';
create temp table existing_award_rows as
select md5(jsonb_agg(to_jsonb(r) order by id)::text) as digest from public.player_ranking_points r;

-- Run from the repository root. Substitute only the two hashes for the
-- local authority mocks. The actual result fingerprint guard stays in place.
\set award_release `cat supabase/migrations/20261208123634_reviewed_native_ranking_awards.sql`
select replace(replace(:'award_release',
  '3d0fe2fa06ecc85a959445087727ac54',
  (select md5(regexp_replace(prosrc,'[[:space:]]+','','g')) from pg_proc
    where oid='private.permission_actor_active()'::regprocedure)),
  '86b4fb007584946ed1ba15a2c0eb3ecc',
  (select md5(regexp_replace(prosrc,'[[:space:]]+','','g')) from pg_proc
    where oid='public.is_super_admin(text)'::regprocedure))
\gexec
\unset award_release
do $$begin
  assert (select digest from existing_ranking_rules)=(select md5(jsonb_agg(to_jsonb(r) order by id)::text)
    from public.ranking_points_table r);
  assert (select digest from existing_award_rows)=(select md5(jsonb_agg(to_jsonb(r) order by id)::text)
    from public.player_ranking_points r);
end $$;
create extension dblink;

create function pg_temp.award_id(p_case integer,p_row integer)
returns uuid language sql immutable strict as $$
  select format('82100000-0000-4000-8000-%s',lpad((p_case*1000+p_row)::text,12,'0'))::uuid
$$;
create function pg_temp.award_event(p_case integer) returns bigint language sql immutable strict as $$
  select 9223372036854775000::bigint+p_case
$$;
create function pg_temp.award_actor(p_actor integer,p_state text default 'active')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-00000000000'||p_actor,false);
  perform set_config('fixture.awards_session',p_state,false);
end $$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % for %',p_state,p_query;
end $$;
create function pg_temp.award_review(p_case integer,p_overrides jsonb default '{}')
returns jsonb language sql as $$
  select public.review_admin_native_ranking_awards(pg_temp.award_event(p_case),
    pg_temp.award_id(p_case,1),pg_temp.award_id(p_case,2),p_overrides)
$$;
create function pg_temp.award_confirm_sql(p_case integer,p_review text)
returns text language sql as $$
  select format('select public.confirm_admin_native_ranking_awards(%L,%L,%L,%L)',
    pg_temp.award_event(p_case),pg_temp.award_id(p_case,1),pg_temp.award_id(p_case,2),p_review)
$$;
create function pg_temp.award_confirm(p_case integer,p_review text)
returns jsonb language sql as $$
  select public.confirm_admin_native_ranking_awards(pg_temp.award_event(p_case),
    pg_temp.award_id(p_case,1),pg_temp.award_id(p_case,2),p_review::uuid)
$$;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000000001','platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000002','other-platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000003','scorer@fixture.invalid');
insert into public.players(id,name,email) values
  (9223372036854775807,'Exact player one','one@fixture.invalid'),
  (101,'Exact player two','two@fixture.invalid'),
  (102,'Exact player three','three@fixture.invalid'),
  (103,'Exact player four','four@fixture.invalid');
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status)
select pg_temp.award_event(n),'Native award fixture '||n,current_date-3,current_date-1,n<>7,'completed'
from generate_series(1,12) n;
insert into public.tournament_access(event_id,user_id,capabilities)
values(pg_temp.award_event(1),'00000000-0000-4000-8000-000000000003',array['results']);
select pg_temp.award_actor(1);
insert into public.tournament_divisions(id,event_id,name,ranking_tier_id,ranking_category)
select pg_temp.award_id(n,1),pg_temp.award_event(n),'Open',(select id from public.ranking_tiers where code='gold'),1
from generate_series(1,12) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,published_at,completed_at)
select pg_temp.award_id(n,2),pg_temp.award_event(n),pg_temp.award_id(n,1),'main',
  case when n=8 then 'group_knockout' else 'knockout' end,'completed',now()-interval '4 days',now()-interval '1 day'
from generate_series(1,12) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
select pg_temp.award_id(n,i),pg_temp.award_id(n,2),
  case when i=4 then 'Final winner' else 'Final runner-up' end,
  case when i=4 then 9223372036854775807 else 102 end,case when i=4 then 101 else 103 end,
  case when i=4 then 'Exact player one' else 'Exact player three' end,
  case when i=4 then 'Exact player two' else 'Exact player four' end
from generate_series(1,12) n cross join generate_series(4,5) i;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type)
select pg_temp.award_id(n,6),pg_temp.award_id(n,2),'knockout','final','Final',1,1,
  pg_temp.award_id(n,4),pg_temp.award_id(n,5),pg_temp.award_id(n,4),pg_temp.award_id(n,5),'completed','played'
from generate_series(1,12) n;
insert into public.draw_match_sets(id,match_id,set_number,entry_one_games,entry_two_games)
select pg_temp.award_id(n,6+i),pg_temp.award_id(n,6),i,6,2
from generate_series(1,12) n cross join generate_series(1,2) i where n<>11;
update public.draw_matches set result_summary=array[2,0]::smallint[] where id=pg_temp.award_id(11,6);
select public.tm_log(pg_temp.award_event(11),'result.recorded',jsonb_build_object(
  'match_id',pg_temp.award_id(11,6),'reviewed_summary_score',true));
update public.draws set scoring_rules='{"ranking_points":{"basis":"Fictional reviewed rule","placements":{"1st":777}}}'::jsonb
where id=pg_temp.award_id(12,2);
insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by)
values (pg_temp.award_id(2,1),pg_temp.award_event(2),public.tm_result_fingerprint(pg_temp.award_id(2,1)),auth.uid()),
  (pg_temp.award_id(5,1),pg_temp.award_event(5),'stale fingerprint',auth.uid());
insert into public.draws(id,event_id,division_id,draw_kind,format,status)
values(pg_temp.award_id(6,3),pg_temp.award_event(6),pg_temp.award_id(6,1),'silver','knockout','published'),
      (pg_temp.award_id(1,3),pg_temp.award_event(1),pg_temp.award_id(1,1),'silver','knockout','archived');
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,status)
values (pg_temp.award_id(1,11),pg_temp.award_id(1,3),'knockout','final','Old draft',1,1,'pending');
update public.calendar set registration_access='private' where id=pg_temp.award_event(10);
insert into public.draw_groups(id,draw_id,name) values (pg_temp.award_id(8,9),pg_temp.award_id(8,2),'Unresolved group');
insert into public.draw_standings(draw_id,group_id,entry_id,requires_manual_resolution)
values(pg_temp.award_id(8,2),pg_temp.award_id(8,9),pg_temp.award_id(8,4),true);

-- A valid legacy winner was awarded before this workflow. Keep the saved row.
insert into public.player_ranking_points(player_id,event_id,division_id,points_table_id,round_code,points,event_date)
select 9223372036854775807,pg_temp.award_event(1),pg_temp.award_id(1,1),r.id,r.round_code,r.points,current_date-3
from public.ranking_points_table r join public.ranking_tiers t on t.id=r.tier_id
where t.code='gold' and r.category=1 and r.round_code='winner';

do $$declare role_name text;
begin
  assert (select relrowsecurity from pg_class where oid='private.admin_native_ranking_award_reviews'::regclass);
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(role_name,'private.admin_native_ranking_award_reviews','SELECT, INSERT, UPDATE, DELETE, TRUNCATE');
    assert has_function_privilege(role_name,'public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb)','EXECUTE')=(role_name='authenticated');
    assert has_function_privilege(role_name,'public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)','EXECUTE')=(role_name='authenticated');
    assert not has_function_privilege(role_name,'private.admin_native_ranking_award_snapshot(bigint,uuid,uuid,jsonb)','EXECUTE');
  end loop;
  assert has_table_privilege('authenticated','public.player_ranking_points','SELECT, INSERT');
end $$;
set role authenticated;
select pg_temp.award_actor(3);
select pg_temp.expect_error('select pg_temp.award_review(1)','42501');
select pg_temp.award_actor(1,'expired');
select pg_temp.expect_error('select pg_temp.award_review(1)','42501');
select pg_temp.award_actor(1);
do $$declare first_review jsonb;
begin
  perform pg_temp.expect_error('select pg_temp.award_review(7)','22023');
  perform pg_temp.expect_error('select pg_temp.award_review(10)','22023');
  perform pg_temp.expect_error(format('select public.review_admin_native_ranking_awards(%L,%L,%L)',
    pg_temp.award_event(1),pg_temp.award_id(2,1),pg_temp.award_id(1,2)),'22023');
  perform pg_temp.expect_error('select pg_temp.award_review(1,''[]'')','22023');
  assert pg_temp.award_review(5)->>'state'='blocked';
  assert pg_temp.award_review(6)->>'state'='blocked';
  assert pg_temp.award_review(8)->>'state'='blocked';
  assert pg_temp.award_review(1,jsonb_build_object(pg_temp.award_id(1,4)::text,'finalist'))->>'state'='blocked';
  first_review:=pg_temp.award_review(1);
  assert first_review->>'state'='ready' and first_review->'version'='1';
  assert first_review->>'eventId'=pg_temp.award_event(1)::text;
  assert first_review->>'drawId'=pg_temp.award_id(1,2)::text;
  assert first_review->>'divisionId'=pg_temp.award_id(1,1)::text;
  assert first_review#>>'{existing,0,playerId}'='9223372036854775807';
  assert jsonb_array_length(first_review->'rows')=2 and first_review#>>'{rows,0,players,0,id}'='101';
  assert not (first_review ? 'awards' or first_review ? 'evidence' or first_review ? 'completionEvidence');
end $$;
select pg_temp.award_review(12)->>'reviewToken' named_placement_token \gset
select pg_temp.award_confirm(12,:'named_placement_token')->>'awardCount' as named_placement_awarded;
select pg_temp.award_review(1)->>'reviewToken' primary_token \gset
select pg_temp.award_review(3)->>'reviewToken' rules_token \gset
select pg_temp.award_review(4)->>'reviewToken' expires_token \gset
select pg_temp.award_review(9)->>'reviewToken' changed_score_token \gset
select pg_temp.award_review(11)->>'reviewToken' changed_summary_token \gset
select pg_temp.award_actor(2);
select pg_temp.expect_error(pg_temp.award_confirm_sql(1,:'primary_token'),'40001');
select pg_temp.award_actor(3);
select pg_temp.expect_error(pg_temp.award_confirm_sql(1,:'primary_token'),'42501');
select pg_temp.award_actor(1);
select pg_temp.expect_error(pg_temp.award_confirm_sql(2,:'primary_token'),'40001');
reset role;

update private.admin_native_ranking_award_reviews set expires_at=now()-interval '1 minute' where token=:'expires_token'::uuid;
update public.ranking_points_table set points=points+1
  where tier_id=(select id from public.ranking_tiers where code='gold') and category=1 and round_code='winner';
set role authenticated;
select pg_temp.expect_error(pg_temp.award_confirm_sql(3,:'rules_token'),'40001');
select pg_temp.expect_error(pg_temp.award_confirm_sql(4,:'expires_token'),'40001');
reset role;
update public.ranking_points_table set points=points-1
  where tier_id=(select id from public.ranking_tiers where code='gold') and category=1 and round_code='winner';
update public.draw_match_sets set entry_two_games=4 where id=pg_temp.award_id(9,7);
update public.draw_matches set result_summary=array[2,1]::smallint[] where id=pg_temp.award_id(11,6);
set role authenticated;
select pg_temp.expect_error(pg_temp.award_confirm_sql(9,:'changed_score_token'),'40001');
select pg_temp.expect_error(pg_temp.award_confirm_sql(11,:'changed_summary_token'),'40001');
select pg_temp.award_confirm(1,:'primary_token') primary_receipt \gset
select pg_temp.award_confirm(1,:'primary_token') repeated_receipt \gset
select set_config('fixture.first_award_receipt',:'primary_receipt',false);
select set_config('fixture.retried_award_receipt',:'repeated_receipt',false);
reset role;
do $$declare first_receipt jsonb:=current_setting('fixture.first_award_receipt')::jsonb;
begin
  assert first_receipt=current_setting('fixture.retried_award_receipt')::jsonb;
  assert first_receipt->'awardCount'='3' and jsonb_array_length(first_receipt->'awards')=3;
  assert (select count(*) from public.player_ranking_points where event_id=pg_temp.award_event(1))=4;
  assert (select count(*) from public.player_ranking_points where event_id=pg_temp.award_event(12)
    and points=777 and points_table_id is null and config_snapshot#>>'{points_rule,basis}'='Fictional reviewed rule')=2;
  assert exists(select from public.tournament_finalisations f where f.division_id=pg_temp.award_id(1,1)
    and f.event_id=pg_temp.award_event(1) and f.fingerprint=public.tm_result_fingerprint(f.division_id));
  assert (select count(*) from public.player_ranking_points where event_id=pg_temp.award_event(1)
    and config_snapshot->>'source'='native_draw' and config_snapshot->>'awarded_at' is not null)=3;
  assert (select count(*) from public.player_ranking_points where event_id in
    (pg_temp.award_event(3),pg_temp.award_event(4),pg_temp.award_event(9),pg_temp.award_event(11)))=0;
  assert (select status from public.draws where id=pg_temp.award_id(6,3))='published';
  assert not exists(select from public.tournament_finalisations where division_id=pg_temp.award_id(6,1));
  assert pg_temp.award_review(1)->>'state'='recorded';
  assert pg_temp.award_review(1)->'reviewToken'='null';
end $$;
set role anon;
do $$declare sheet jsonb:=public.get_event_points_sheet(pg_temp.award_event(1));
begin
  assert jsonb_array_length(sheet#>'{divisions,0,rows}')=4;
end $$;
reset role;

create function pg_temp.await_award_lock(p_connection text,p_pid integer) returns void language plpgsql as $$
declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=p_pid and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy(p_connection)=0 then
      raise exception 'The competing award action did not wait for the scoped transaction.';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
select dblink_connect('award_race',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('award_race','set statement_timeout=''12s''');
select dblink_exec('award_race','set role authenticated');
select dblink_exec('award_race','set request.jwt.claim.sub=''00000000-0000-4000-8000-000000000001''');
select pid as concurrent_pid from dblink('award_race','select pg_backend_pid()') remote(pid integer) \gset
set role authenticated;
select pg_temp.award_review(2)->>'reviewToken' same_token \gset
select pg_temp.award_review(2)->>'reviewToken' stale_token \gset
begin;
select pg_temp.award_confirm(2,:'same_token') concurrent_receipt \gset
select dblink_send_query('award_race',pg_temp.award_confirm_sql(2,:'same_token'));
reset role;
select pg_temp.await_award_lock('award_race',:'concurrent_pid'::integer);
commit;
select receipt competing_receipt from dblink_get_result('award_race') as confirmed(receipt jsonb) \gset
select set_config('fixture.concurrent_same_receipt',:'concurrent_receipt',false);
select set_config('fixture.competing_same_receipt',:'competing_receipt',false);
set role authenticated;
select pg_temp.expect_error(pg_temp.award_confirm_sql(2,:'stale_token'),'40001');
reset role;
do $$begin
  assert current_setting('fixture.concurrent_same_receipt')::jsonb=current_setting('fixture.competing_same_receipt')::jsonb;
  assert (select count(*) from public.player_ranking_points where event_id=pg_temp.award_event(2))=4;
  assert (select count(*) from private.admin_native_ranking_award_reviews where event_id=pg_temp.award_event(2)
    and receipt is not null)=1;
end $$;
select * from dblink_get_result('award_race') as drained(receipt jsonb);

-- The installed direct writer takes its usual foreign-key locks. A newer
-- confirmation waits and rejects the changed ledger without a partial batch.
set role authenticated;
select pg_temp.award_review(3)->>'reviewToken' legacy_race_token \gset
begin;
insert into public.player_ranking_points(player_id,event_id,division_id,points_table_id,round_code,points,event_date)
select 9223372036854775807,pg_temp.award_event(3),pg_temp.award_id(3,1),r.id,r.round_code,r.points,current_date-3
from public.ranking_points_table r join public.ranking_tiers t on t.id=r.tier_id
where t.code='gold' and r.category=1 and r.round_code='winner';
select dblink_send_query('award_race',pg_temp.award_confirm_sql(3,:'legacy_race_token'));
reset role;
select pg_temp.await_award_lock('award_race',:'concurrent_pid'::integer);
commit;
select * from dblink_get_result('award_race',false) as rejected(receipt jsonb);
do $$begin
  assert dblink_error_message('award_race') like '%award ledger changed%';
  assert (select count(*) from public.player_ranking_points where event_id=pg_temp.award_event(3))=1;
  assert not exists(select from public.tournament_finalisations where division_id=pg_temp.award_id(3,1));
end $$;
select dblink_disconnect('award_race');

-- The reviewed plate scorer takes its draw lock before sharing the division
-- lock. Reproduce that ordering while awards holds the division, then verify
-- confirmation yields to scoring rather than deadlocking with it.
update public.draws set status='completed',completed_at=now() where id=pg_temp.award_id(6,3);
insert into public.players(id,name,email) values (105,'Plate one','plate-one@fixture.invalid'),
  (106,'Plate two','plate-two@fixture.invalid'),(107,'Plate three','plate-three@fixture.invalid'),
  (108,'Plate four','plate-four@fixture.invalid');
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name) values
  (pg_temp.award_id(6,10),pg_temp.award_id(6,3),'Plate winner',105,106,'Plate one','Plate two'),
  (pg_temp.award_id(6,11),pg_temp.award_id(6,3),'Plate runner-up',107,108,'Plate three','Plate four');
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type)
values(pg_temp.award_id(6,12),pg_temp.award_id(6,3),'knockout','final','Final',1,1,
  pg_temp.award_id(6,10),pg_temp.award_id(6,11),pg_temp.award_id(6,10),pg_temp.award_id(6,11),'completed','played');
select dblink_connect('award_plate_race',format('dbname=%L user=%L port=%L host=%L',current_database(),current_user,
  current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select pid as plate_pid from dblink('award_plate_race','select pg_backend_pid()') remote(pid integer) \gset
set role authenticated;
select pg_temp.award_review(6)->>'reviewToken' plate_token \gset
reset role;
begin;
select id from public.tournament_divisions where id=pg_temp.award_id(6,1) for update;
select dblink_send_query('award_plate_race',format($scorer$
  select d.id from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
  where d.id=%L and d.event_id=%L and v.is_active is distinct from false
    and d.draw_kind in ('silver','bronze') and d.format='knockout'
    and d.status in ('published','in_progress','completed')
    and exists(select from public.draws parent where parent.event_id=d.event_id and parent.division_id=d.division_id
      and parent.draw_kind=case d.draw_kind when 'silver' then 'main' else 'silver' end)
  for update of d for share of v
$scorer$,pg_temp.award_id(6,3),pg_temp.award_event(6)));
select pg_temp.await_award_lock('award_plate_race',:'plate_pid'::integer);
set role authenticated;
select pg_temp.expect_error(pg_temp.award_confirm_sql(6,:'plate_token'),'40001');
reset role;
commit;
select * from dblink_get_result('award_plate_race') as plate_scored(id uuid);
select dblink_disconnect('award_plate_race');
do $$begin
  assert not exists(select from public.player_ranking_points where event_id=pg_temp.award_event(6));
  assert not exists(select from public.tournament_finalisations where division_id=pg_temp.award_id(6,1));
end $$;
set role authenticated;
select pg_temp.award_review(6)->>'reviewToken' refreshed_plate_token \gset
select pg_temp.award_confirm(6,:'refreshed_plate_token')->'awardCount' as awarded_after_plate_unlock;
reset role;
\if :{?native_sapa_edition_fixture}
\i :native_sapa_edition_fixture
\endif
