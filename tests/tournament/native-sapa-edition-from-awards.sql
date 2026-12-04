\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_sapa_edition_from_awards_test'
    or exists(select from pg_tables where schemaname in ('public','private','auth')) then
    raise exception 'Use the empty disposable fourm_native_sapa_edition_from_awards_test database';
  end if;
end $$;
set client_min_messages to warning;
\ir schema.sql
\ir ../../supabase/migrations/20260819_native_ranking_foundation.sql
\ir ../../supabase/migrations/20260916120000_tournament_operations.sql
alter table public.calendar add column cancelled_at timestamptz,add column sapa_status text default 'Gold',
  add column registration_access text default 'public',add column sanction_status text default 'approved',
  add column rankedin_id text,add column rankedin_url text,add column is_league boolean default false,
  add column is_quick_event boolean default false,add column is_weekly boolean default false;
alter table public.tournament_divisions add column cancelled_at timestamptz,add column gender text,
  add column format text default 'doubles';
alter table public.players add column approved boolean default true,add column account_type text default 'player',
  add column rankedin_id text,add column visible boolean default true,add column gender text default 'male';
create view public.players_public as select id,name,approved,account_type from public.players where approved and visible;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select public.account_is_active() and current_setting('fixture.sapa_session',true) is distinct from 'expired'
$$;
create function public.is_super_admin(p_email text) returns boolean language sql stable as $$
  select auth.uid() in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')
    and lower(auth.email())=lower(p_email)
$$;
\ir ../../supabase/migrations/20261202130000_sapa_main_ranking_editions.sql
\ir ../../supabase/migrations/20261203072346_native_sapa_main_rankings.sql
\ir ../../supabase/migrations/20261203082646_native_circuit_ranking_editions.sql
\ir ../../supabase/migrations/20261203104104_native_player_ranking_breakdowns.sql
\ir ../../supabase/migrations/20261203110807_admin_native_ranking_award_planner.sql
\ir ../../supabase/migrations/20261203110833_admin_native_ranking_award_confirmation.sql
\ir ../../supabase/migrations/20261203113122_native_sapa_edition_from_awards_calculator.sql
\ir ../../supabase/migrations/20261203113136_publish_native_sapa_edition_from_awards.sql
\ir ../../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../../supabase/migrations/20261201143509_serve_verified_historical_tournament_publications.sql
\ir ../../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../../supabase/migrations/20261203115003_resolve_archived_sapa_award_divisions.sql
create extension dblink;

create function pg_temp.award_id(p_case integer,p_row integer)
returns uuid language sql immutable strict as $$
  select format('83500000-0000-4000-8000-%s',lpad((p_case*1000+p_row)::text,12,'0'))::uuid
$$;
create function pg_temp.award_event(p_case integer) returns bigint language sql immutable strict as $$
  select 9223372036854775000::bigint+p_case
$$;
create function pg_temp.sapa_actor(p_actor integer,p_state text default 'active') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-00000000000'||p_actor,false);
  perform set_config('fixture.sapa_session',p_state,false);
end $$;
create function pg_temp.expect_error(p_query text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_query;
  exception when others then if sqlstate=p_state then return; end if; raise;
  end;
  raise exception 'Expected % for %',p_state,p_query;
end $$;
create function pg_temp.sapa_review(
  p_cases integer[] default array[1,2],p_reference text default 'Approved fixture policy',p_limit integer default 8
) returns jsonb language sql as $$
  select public.review_admin_native_sapa_ranking_edition('men',current_date-1,
    array(select pg_temp.award_id(n,1) from unnest(p_cases) with ordinality x(n,position) order by position),
    p_reference,p_limit)
$$;
create function pg_temp.sapa_confirm_sql(p_token text,p_complete boolean default true,p_category text default 'men')
returns text language sql as $$
  select format('select public.confirm_admin_native_sapa_ranking_edition(%L,%L,%L,%L)',
    p_category,current_date-1,p_token,p_complete)
$$;
create function pg_temp.sapa_confirm(p_token text) returns jsonb language sql as $$
  select public.confirm_admin_native_sapa_ranking_edition('men',current_date-1,p_token::uuid,true)
$$;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000000001','platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000002','other-platform@fixture.invalid'),
  ('00000000-0000-4000-8000-000000000003','organiser@fixture.invalid');
insert into public.players(id,name,email,rankedin_id,visible) values
  (9223372036854775807,'Exact player one','one@fixture.invalid','R000000001',true),
  (102,'Exact player two','two@fixture.invalid',null,true),
  (103,'Exact player three','three@fixture.invalid',null,true),
  (104,'Exact player four','four@fixture.invalid',null,true),
  (105,'Exact player five','five@fixture.invalid',null,true),
  (106,'Exact player six','six@fixture.invalid',null,true),
  (201,'Verified prior player','prior@fixture.invalid','R000000002',true),
  (202,'Ambiguous prior player one','ambiguity-one@fixture.invalid','R000000003',true),
  (203,'Ambiguous prior player two','ambiguity-two@fixture.invalid','R000000003',false);
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status)
select pg_temp.award_event(n),'Synthetic SAPA tournament '||n,current_date-3*n,current_date-3*n+1,true,'completed'
from generate_series(1,3) n;
select pg_temp.sapa_actor(1);
insert into public.tournament_divisions(id,event_id,name,gender,ranking_tier_id,ranking_category)
select pg_temp.award_id(n,1),pg_temp.award_event(n),'Men Open','men',
  (select id from public.ranking_tiers where code='gold'),1
from generate_series(1,3) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,published_at,completed_at)
select pg_temp.award_id(n,2),pg_temp.award_event(n),pg_temp.award_id(n,1),'main','knockout','completed',
  now()-interval '12 days',now()-interval '1 day'
from generate_series(1,3) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_two_id,player_one_name,player_two_name)
select pg_temp.award_id(n,i),pg_temp.award_id(n,2),
  case when i=4 then 'Final winner' else 'Final runner-up' end,
  case when i=4 then 9223372036854775807 when n=1 then 103 else 105 end,
  case when i=4 then 102 when n=1 then 104 else 106 end,
  case when i=4 then 'Exact player one' when n=1 then 'Exact player three' else 'Exact player five' end,
  case when i=4 then 'Exact player two' when n=1 then 'Exact player four' else 'Exact player six' end
from generate_series(1,3) n cross join generate_series(4,5) i;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type)
select pg_temp.award_id(n,6),pg_temp.award_id(n,2),'knockout','final','Final',1,1,
  pg_temp.award_id(n,4),pg_temp.award_id(n,5),pg_temp.award_id(n,4),pg_temp.award_id(n,5),'completed','played'
from generate_series(1,3) n;
insert into public.draw_match_sets(id,match_id,set_number,entry_one_games,entry_two_games)
select pg_temp.award_id(n,6+i),pg_temp.award_id(n,6),i,6,2
from generate_series(1,3) n cross join generate_series(1,2) i;

set role authenticated;
do $$declare n integer; award_review jsonb;
begin
  for n in 1..3 loop
    award_review:=public.review_admin_native_ranking_awards(pg_temp.award_event(n),pg_temp.award_id(n,1),pg_temp.award_id(n,2));
    assert award_review->>'state'='ready';
    assert public.confirm_admin_native_ranking_awards(pg_temp.award_event(n),pg_temp.award_id(n,1),
      pg_temp.award_id(n,2),(award_review->>'reviewToken')::uuid)->'awardCount'='4';
  end loop;
end $$;
reset role;

create function pg_temp.archive_rows(p_count integer) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('providerId','R'||lpad(n::text,9,'0'),'participantId',n::text,
    'name','Archived participant '||n,'rank',n,'points',50-n,'change',null) order by n)
    from generate_series(1,p_count) n
$$;
set role service_role;
select public.publish_sapa_main_ranking_edition('men',current_date-5,4,pg_temp.archive_rows(4));
reset role;

do $$declare role_name text;
begin
  assert (select relrowsecurity from pg_class where oid='private.native_sapa_award_edition_reviews'::regclass);
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(role_name,'private.native_sapa_award_edition_reviews','SELECT, INSERT, UPDATE, DELETE, TRUNCATE');
    assert has_function_privilege(role_name,'public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer)','EXECUTE')
      =(role_name='authenticated');
    assert has_function_privilege(role_name,'public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)','EXECUTE')
      =(role_name='authenticated');
    assert not has_function_privilege(role_name,'private.native_sapa_award_edition_plan(text,date,uuid[],text,integer,uuid)','EXECUTE');
  end loop;
end $$;

set role authenticated;
select pg_temp.sapa_actor(3);
select pg_temp.expect_error('select pg_temp.sapa_review()','42501');
select pg_temp.sapa_actor(1,'expired');
select pg_temp.expect_error('select pg_temp.sapa_review()','42501');
select pg_temp.sapa_actor(1);
select pg_temp.expect_error('select pg_temp.sapa_review(array[1,2],''Policy'',7)','22023');
select pg_temp.expect_error('select pg_temp.sapa_review(array[1,1])','22023');
select pg_temp.expect_error('select pg_temp.sapa_review(array[1,99])','22023');
do $$declare review jsonb:=pg_temp.sapa_review();
begin
  assert review->>'category'='men' and review->'version'='1' and review->'countedLimit'='8';
  assert review->'baseRevision'='0' and review->'nextRevision'='1';
  assert review->'standingCount'='6' and review->'resultCount'='8';
  assert review#>>'{baseline,source}'='archive' and review#>'{baseline,playerCount}'='4';
  assert review#>'{baseline,unmappedPlayerCount}'='2' and review->'addedPlayerCount'='null';
  assert review->'removedPlayerCount'='1';
  assert review#>>'{standings,0,name}' is not null and review#>'{standings,0,points}'='2000';
  assert not (review ? 'results' or review ? 'sourceEvidence' or review ? 'baselineEvidence');
end $$;
select pg_temp.sapa_review()->>'reviewToken' archive_stale \gset
reset role;

set role service_role;
select public.publish_sapa_main_ranking_edition('men',current_date-5,5,pg_temp.archive_rows(5));
reset role;
set role authenticated;
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'archive_stale'),'40001');
select pg_temp.sapa_review()->>'reviewToken' first_token \gset
select pg_temp.sapa_review()->>'reviewToken' expiry_token \gset
select pg_temp.sapa_actor(2);
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'first_token'),'40001');
select pg_temp.sapa_actor(1);
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'first_token',false),'22023');
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'first_token',true,'women'),'40001');
reset role;
-- Reviews opened before the new archive-aware RPCs must keep their native v1
-- token and remain confirmable on the upgraded schema.
\ir ../../supabase/migrations/20261203115108_publish_mixed_sapa_rankings_from_verified_archives.sql
update private.native_sapa_award_edition_reviews set expires_at=now()-interval '1 minute' where token=:'expiry_token'::uuid;
set role authenticated;
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'expiry_token'),'40001');
reset role;

-- Failure in the second publication must roll back the first publication and
-- the confirm receipt, allowing the exact reviewed operation to retry.
create function pg_temp.fail_breakdown() returns trigger language plpgsql as $$
begin raise exception 'Fixture breakdown write failed' using errcode='P0001'; end $$;
create trigger fixture_fail_breakdown before insert on private.native_ranking_breakdown_rows
  for each row execute function pg_temp.fail_breakdown();
set role authenticated;
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'first_token'),'P0001');
reset role;
do $$begin
  assert not exists(select from private.native_sapa_main_ranking_editions where category='men');
  assert not exists(select from private.native_ranking_breakdown_publications where category='men');
  assert not exists(select from private.native_sapa_award_edition_reviews where receipt is not null);
  assert (select count(*) from public.player_ranking_points)=12;
end $$;
drop trigger fixture_fail_breakdown on private.native_ranking_breakdown_rows;
set role authenticated;
select pg_temp.sapa_confirm(:'first_token') first_receipt \gset
select pg_temp.sapa_confirm(:'first_token') retry_receipt \gset
select set_config('fixture.first_receipt',:'first_receipt',false);
select set_config('fixture.retry_receipt',:'retry_receipt',false);
reset role;
do $$declare receipt jsonb:=current_setting('fixture.first_receipt')::jsonb;
begin
  assert receipt=current_setting('fixture.retry_receipt')::jsonb;
  assert receipt->'editionRevision'='1' and receipt->'breakdownRevision'='1';
  assert receipt->'standingCount'='6' and receipt->'resultCount'='8' and receipt->'divisionCount'='2';
  assert (select count(*) from private.native_sapa_main_ranking_rows where category='men')=6;
  assert (select count(*) from private.native_ranking_breakdown_rows where category='men')=8;
  assert (select count(*) from public.player_ranking_points)=12;
end $$;
set role anon;
do $$declare breakdown jsonb:=public.get_public_native_ranking_breakdown('men','9223372036854775807',1);
begin
  assert public.get_public_native_sapa_main_ranking_edition('men',10)->'revision'='1';
  assert breakdown->'points'='2000' and jsonb_array_length(breakdown->'rows')=2;
  assert breakdown#>>'{rows,0,eventId}'=pg_temp.award_event(1)::text;
end $$;
reset role;
set role authenticated;
do $$declare review jsonb:=pg_temp.sapa_review(array[1]);
begin
  assert review#>>'{baseline,source}'='fourm' and review#>'{baseline,playerCount}'='6';
  assert review#>'{baseline,unmappedPlayerCount}'='0' and review->'addedPlayerCount'='0';
  assert review->'removedPlayerCount'='2' and review->'standingCount'='4';
end $$;
select pg_temp.sapa_review()->>'reviewToken' stale_source \gset
reset role;
update public.player_ranking_points set points=points+1
  where event_id=pg_temp.award_event(2) and player_id=9223372036854775807;
set role authenticated;
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'stale_source'),'40001');
reset role;
update public.player_ranking_points set points=points-1
  where event_id=pg_temp.award_event(2) and player_id=9223372036854775807;

select dblink_connect('native_sapa_edition_race',format('dbname=%L user=%L port=%L host=%L',current_database(),
  current_user,current_setting('port'),trim(split_part(current_setting('unix_socket_directories'),',',1))));
select dblink_exec('native_sapa_edition_race','set statement_timeout=''15s''');
select dblink_exec('native_sapa_edition_race','set role authenticated');
select dblink_exec('native_sapa_edition_race','set request.jwt.claim.sub=''00000000-0000-4000-8000-000000000001''');
select set_config('fixture.race_pid',pid::text,false)
  from dblink('native_sapa_edition_race','select pg_backend_pid()') remote(pid integer);
set role authenticated;
select pg_temp.sapa_review(array[1])->>'reviewToken' winning_token \gset
select pg_temp.sapa_review(array[2])->>'reviewToken' competing_token \gset
begin;
select pg_temp.sapa_confirm(:'winning_token');
select dblink_send_query('native_sapa_edition_race',pg_temp.sapa_confirm_sql(:'competing_token'));
reset role;
do $$declare deadline timestamptz:=clock_timestamp()+interval '5 seconds';
begin
  loop
    exit when exists(select from pg_locks where pid=current_setting('fixture.race_pid')::integer and not granted);
    if clock_timestamp()>=deadline or dblink_is_busy('native_sapa_edition_race')=0 then
      raise exception 'The competing SAPA edition publication did not wait for the category lock';
    end if;
    perform pg_sleep(0.01);
  end loop;
end $$;
commit;
select * from dblink_get_result('native_sapa_edition_race',false) as rejected(receipt jsonb);
do $$begin
  assert dblink_error_message('native_sapa_edition_race') like '%Review the SAPA edition again%';
  assert (select count(*) from private.native_sapa_main_ranking_editions where category='men')=2;
  assert (select count(*) from private.native_ranking_breakdown_publications where category='men')=2;
  assert (select count(*) from private.native_sapa_award_edition_reviews where receipt is not null)=2;
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',2)->'points'='1000';
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',1) is null;
end $$;
select dblink_disconnect('native_sapa_edition_race');

-- Reuse actual reviewed 4M awards above and an exact historical publication
-- with one known missing identity. No player names are used for matching.
update public.players set rankedin_id='R000000005' where id=104;
insert into public.calendar(id,event_name,start_date,end_date,is_manual,event_status,rankedin_id,sapa_status)
values(pg_temp.award_event(10),'Archived SAPA fixture',current_date-60,current_date-59,false,'completed','75314','Gold');
insert into private.rankedin_history_records(kind,record_key,event_key,data)
values('event','published-tournament:75314','tournament:75314',$archive${
  "version":1,"providerId":"75314",
  "classes":[{"Id":"21","Name":"Archived Men Open","IsPublished":true}],
  "matches":[],"draws":[{"classId":"21"}],"winners":[{"classId":"21"}],
  "pointsStatus":"verified","points":{"rankingId":15809,"divisions":[{"name":"Archived Men Open","rows":[
    {"position":"1","points":25.5,"players":["Unrelated display name","Other display name"]},
    {"position":"2","points":0,"players":["Previous player name","Unknown player"]}
  ]}]},
  "rankingAwardEvidenceStatus":"verified","rankingAwardEvidence":{"version":1,"providerId":"75314","rankingId":15809,
    "divisions":[{"classId":"21","entryType":"doubles","category":"men","rows":[
      {"entryId":"901","position":"1","points":25.5,"providerIds":["R000000001","R000000005"]},
      {"entryId":"902","position":"2","points":0,"providerIds":["R000000002",null]}
    ]}]}
}$archive$);

create function pg_temp.mixed_sapa_review(p_approve boolean default true,p_duplicate boolean default false)
returns jsonb language sql as $$
  with source as (select jsonb_build_object('eventId',pg_temp.award_event(10)::text,'divisionId','archive:21') archive)
  select public.review_admin_native_sapa_mixed_ranking_edition('men',current_date-1,array[pg_temp.award_id(1,1)],
    case when p_duplicate then jsonb_build_array(archive,archive) else jsonb_build_array(archive) end,
    'Approved 4M and archive fixture scope',8,p_approve) from source
$$;
set role authenticated;
select pg_temp.sapa_actor(3);
select pg_temp.expect_error('select pg_temp.mixed_sapa_review()','42501');
select pg_temp.sapa_actor(1);
select pg_temp.expect_error('select pg_temp.mixed_sapa_review(false)','22023');
select pg_temp.expect_error('select pg_temp.mixed_sapa_review(true,true)','22023');
do $$declare archived_only jsonb;
begin
  archived_only:=public.review_admin_native_sapa_mixed_ranking_edition('men',current_date-1,'{}'::uuid[],
    jsonb_build_array(jsonb_build_object('eventId',pg_temp.award_event(10)::text,'divisionId','archive:21')),
    'Approved archived results only',8,true);
  assert archived_only->'divisionIds'='[]'::jsonb and archived_only->'standingCount'='3';
  assert archived_only->'resultCount'='3' and archived_only->'unmatchedAwardCount'='1';
  perform pg_temp.expect_error(format('select public.review_admin_native_sapa_mixed_ranking_edition(%L,%L,%L,%L,%L,8,true)',
    'women',current_date-1,'{}',archived_only->'archiveSources','Wrong fixture category'),'22023');
end $$;
do $$declare review jsonb:=pg_temp.mixed_sapa_review();
begin
  assert review->'version'='2' and review->'archivedDivisionCount'='1' and review->'unmatchedAwardCount'='1';
  assert jsonb_array_length(review->'divisions')=2 and review->'standingCount'='5' and review->'resultCount'='7';
  assert review#>'{standings,0,points}'='1025.5' and review#>>'{archiveSources,0,eventId}'=pg_temp.award_event(10)::text;
  assert review#>>'{archiveSources,0,divisionId}'='archive:21';
  assert not (review ? 'sourceEvidence') and review::text not like '%R000000%';
end $$;
select pg_temp.mixed_sapa_review()->>'reviewToken' mixed_stale_token \gset
reset role;
update private.rankedin_history_records set data=jsonb_set(data,'{rankingAwardEvidence,divisions,0,rows,0,points}','30.5')
  where kind='event' and record_key='published-tournament:75314';
set role authenticated;
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'mixed_stale_token'),'40001');
reset role;
update private.rankedin_history_records set data=jsonb_set(data,'{rankingAwardEvidence,divisions,0,rows,0,points}','25.5')
  where kind='event' and record_key='published-tournament:75314';

set role authenticated;
select pg_temp.mixed_sapa_review()->>'reviewToken' mixed_token \gset
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'mixed_token',false),'22023');
select pg_temp.sapa_confirm(:'mixed_token') mixed_receipt \gset
select pg_temp.sapa_confirm(:'mixed_token') mixed_retry \gset
select set_config('fixture.mixed_receipt',:'mixed_receipt',false);
select set_config('fixture.mixed_retry',:'mixed_retry',false);
reset role;
do $$declare saved jsonb:=current_setting('fixture.mixed_receipt')::jsonb;
begin
  assert saved=current_setting('fixture.mixed_retry')::jsonb;
  assert saved->'version'='2' and saved->'editionRevision'='3' and saved->'breakdownRevision'='1';
  assert saved->'divisionCount'='2' and saved->'archivedDivisionCount'='1' and saved->'unmatchedAwardCount'='1';
  assert (select count(*) from public.player_ranking_points)=12;
  assert (select count(*) from private.native_ranking_breakdown_rows where edition_revision=3 and division_id='archive:21'
    and reviewed_event ? 'archivedAwardEvidenceKey')=3;
end $$;
set role anon;
do $$declare breakdown jsonb:=public.get_public_native_ranking_breakdown('men','9223372036854775807',3);
begin
  assert breakdown->'points'='1025.5' and jsonb_array_length(breakdown->'rows')=2;
  assert breakdown->'rows' @> '[{"source":"archive","divisionId":"archive:21","points":25.5,"counted":true}]';
  assert not (breakdown#>'{rows,1}' ? 'archivedAwardEvidenceKey');
end $$;
reset role;

\ir ../../supabase/migrations/20261203121022_reviewable_archived_sapa_award_identity_sources.sql
set role anon;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',3)->'points'='1025.5',
    'Existing editions must remain readable after the first migration in the staged rollout.';
end $$;
reset role;
\ir ../../supabase/migrations/20261203121118_review_archived_sapa_award_identity_decisions.sql
set role anon;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',3)->'points'='1025.5',
    'Installing reconciliation must preserve existing approved evidence when no decisions exist.';
end $$;
reset role;

-- A withdrawn source stays out of the public breakdown even when the
-- historical class names and score summary are still available.
update private.rankedin_history_records set data=jsonb_set(data,'{rankingAwardEvidenceStatus}','"unavailable"')
  where kind='event' and record_key='published-tournament:75314';
set role anon;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','9223372036854775807',3) is null;
end $$;
reset role;
select 'Mixed historical and native points publication passed' as result;

update private.rankedin_history_records set data=jsonb_set(data,'{rankingAwardEvidenceStatus}','"verified"')
  where kind='event' and record_key='published-tournament:75314';

create function pg_temp.award_identity_slot() returns jsonb language sql as $$
  select slot.value from jsonb_array_elements(public.list_admin_archived_sapa_award_identity_slots('men',current_date-1,
    pg_temp.award_event(10)::text,'archive:21',25,0)->'rows') slot(value)
  where slot.value->>'entryId'='902' and slot.value->'slot'='2'::jsonb
$$;
create function pg_temp.award_identity_review(p_action text,p_player text,p_reference text) returns jsonb language sql as $$
  with selected as (select pg_temp.award_identity_slot() info)
  select public.review_admin_archived_sapa_award_identity('men',current_date-1,pg_temp.award_event(10),'21','902',2,
    p_action,p_player,p_reference,info->>'sourceKey',(info->>'latestRevision')::integer) from selected
$$;
create function pg_temp.award_identity_confirm(p_token uuid) returns jsonb language sql as $$
  select public.confirm_admin_archived_sapa_award_identity('men',current_date-1,pg_temp.award_event(10),'21','902',2,p_token)
$$;

set role authenticated;
do $$declare slot jsonb:=pg_temp.award_identity_slot();
begin
  assert slot->>'reason'='missing_provider_id' and slot->'latestRevision'='0';
  assert slot->'providerId'='null' and slot->'assignment'='null';
end $$;
select pg_temp.mixed_sapa_review()->>'reviewToken' before_assign_token \gset
select pg_temp.award_identity_review('assign','106','Synthetic original registration receipt #106')->>'reviewToken' identity_token \gset
do $$begin
  assert pg_temp.mixed_sapa_review()->'unmatchedAwardCount'='1', 'Review alone must leave the missing award untouched.';
end $$;
select pg_temp.award_identity_confirm(:'identity_token') identity_receipt \gset
select pg_temp.award_identity_confirm(:'identity_token') identity_retry \gset
select set_config('fixture.identity_receipt',:'identity_receipt',false);
select set_config('fixture.identity_retry',:'identity_retry',false);
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'before_assign_token'),'40001');
do $$declare slot jsonb:=pg_temp.award_identity_slot(); review jsonb:=pg_temp.mixed_sapa_review();
begin
  assert current_setting('fixture.identity_receipt')::jsonb=current_setting('fixture.identity_retry')::jsonb;
  assert slot#>>'{assignment,playerId}'='106' and slot->'latestRevision'='1' and slot->'canRevoke'='true';
  assert review->'standingCount'='6' and review->'resultCount'='8' and review->'unmatchedAwardCount'='0';
  assert review->'standings' @> '[{"playerId":"106","points":0}]';
  assert pg_temp.sapa_confirm(review->>'reviewToken')->'editionRevision'='4';
end $$;
reset role;
set role anon;
do $$declare imported jsonb:=public.get_public_native_ranking_breakdown('men','106',4);
begin
  assert imported->'points'='0' and imported->'rows' @> '[{"divisionId":"archive:21","points":0,"counted":true}]';
  assert imported::text not like '%registration receipt%' and not (imported#>'{rows,0}' ? 'entryId');
end $$;
reset role;

set role authenticated;
select pg_temp.mixed_sapa_review()->>'reviewToken' before_revoke_token \gset
select pg_temp.award_identity_review('revoke',null,'Synthetic federation identity correction #106')->>'reviewToken' revoke_token \gset
select pg_temp.award_identity_confirm(:'revoke_token');
select pg_temp.expect_error(pg_temp.sapa_confirm_sql(:'before_revoke_token'),'40001');
do $$declare slot jsonb:=pg_temp.award_identity_slot(); review jsonb:=pg_temp.mixed_sapa_review();
begin
  assert slot->'latestRevision'='2' and slot->'assignment'='null';
  assert review->'unmatchedAwardCount'='1' and review->'standingCount'='5';
end $$;
reset role;
set role anon;
do $$begin
  assert public.get_public_native_ranking_breakdown('men','106',4) is null;
  assert public.get_public_native_sapa_main_ranking_edition('men',10)->'revision'='4';
end $$;
reset role;
do $$begin
  assert (select rankedin_id from public.players where id=106) is null;
  assert (select count(*) from public.player_ranking_points)=12;
  assert (select data#>'{rankingAwardEvidence,divisions,0,rows,1,providerIds,1}'
    from private.rankedin_history_records where kind='event' and record_key='published-tournament:75314')='null';
end $$;
select 'Archived award assignment, ranking publication and revocation passed' as result;
