-- Run from the repository root with the indicated files from the reviewed PRs.
-- psql -X -d fourm_host_schedule_test \
--   -v draw_preparation=/absolute/path/to/pr71.sql \
--   -v schedule_migration=/absolute/path/to/pr73.sql \
--   -v score_grants=/absolute/path/to/organiser_scoring_access.sql \
--   -v finish=/absolute/path/to/reviewed_tournament_finish.sql \
--   -v score_release=/absolute/path/to/activate_reviewed_organiser_scoring.sql \
--   -v direct_organiser_scoring_migration=/absolute/path/to/pr75.sql \
--   -v organiser_linked_plate_migration=/absolute/path/to/linked_plates.sql \
--   -v organiser_linked_plates_fixture=tests/tournament/organiser-linked-plates.sql \
--   -f tests/tournament/host-schedule.sql

do $$ begin
  if current_database()<>'fourm_host_schedule_test' or inet_server_addr() is not null
    or to_regclass('pg_temp.receipts') is null
    or to_regprocedure('test_fixture.claims(integer,integer)') is null
    or to_regprocedure('test_fixture.expect_state(text,text)') is null
    or to_regprocedure('public.tm_host_schedule(uuid,bigint,text,jsonb)') is null
    or to_regprocedure('public.native_manage_organisation_draw_plate(uuid,bigint,uuid,timestamptz,text,jsonb)') is not null then
    raise exception 'Include linked plates inside the disposable host scheduling fixture';
  end if;
end $$;
select :{?score_grants} and :{?finish} and :{?score_release}
    and :{?direct_organiser_scoring_migration} and :{?organiser_linked_plate_migration}
    as linked_plate_fixture_has_migrations \gset
\if :linked_plate_fixture_has_migrations
\else
  do $$ begin
    raise exception 'Supply score_grants, finish, score_release, direct_organiser_scoring_migration and organiser_linked_plate_migration';
  end $$;
\endif
\unset linked_plate_fixture_has_migrations

-- These full reviewed stages use the fixture Auth schema and real ranking and
-- scoring foundations. Award confirmation and the all-native scenario are separate.
savepoint organiser_linked_plates;
alter table auth.users add column email_confirmed_at timestamptz default now();
create function public.is_super_admin(p_email text) returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp as $$
    select exists(select from public.admin_sidebar_permissions p
                  where lower(p.email) = lower(p_email) and p.role = 'super_admin')
$$;
alter table public.players add column if not exists approved boolean not null default true;
alter table public.players add column if not exists account_type text default 'player';
create view public.players_public as select id,name,approved,account_type from public.players where approved;

\i supabase/migrations/20260819_native_ranking_foundation.sql
\i supabase/migrations/20261019101901_native_match_result_scoring.sql
\i mobile/supabase/migrations/20261116090531_published_event_points_sheet.sql
grant execute on function public.tm_record_result(bigint,uuid,timestamptz,jsonb) to service_role;
\i :score_grants
\i :finish
\i :score_release

alter table public.draw_matches add column if not exists is_featured boolean not null default false;
\i :direct_organiser_scoring_migration
\ir organiser-linked-plates-legacy-creator.sql

grant execute on function public.native_create_linked_plate(bigint,uuid,timestamptz,jsonb) to service_role;
create or replace function public.account_is_active() returns boolean language sql stable security definer set search_path='' as $$
  select private.permission_actor_active()
$$;
grant select on public.draws,public.draw_entries to anon;
create temporary table existing_plate_creator as
select oid,prosrc,proacl,proconfig,prosecdef from pg_proc where oid='public.native_create_linked_plate(bigint,uuid,timestamptz,jsonb)'::regprocedure;
create temporary table existing_plate_finalisation as
select oid,proacl,proconfig,prosecdef,proowner from pg_proc
where oid='private.tm_review_or_finalise_division(bigint,uuid,uuid,text)'::regprocedure;
\i :organiser_linked_plate_migration
do $$begin
  assert not exists(select from existing_plate_finalisation before_join join pg_proc using (oid)
    where (pg_proc.proacl,pg_proc.proconfig,pg_proc.prosecdef,pg_proc.proowner)
      is distinct from (before_join.proacl,before_join.proconfig,before_join.prosecdef,before_join.proowner));
  assert not exists(select from existing_plate_creator before_join join pg_proc using (oid)
    where (pg_proc.prosrc,pg_proc.proacl,pg_proc.proconfig,pg_proc.prosecdef)
      is distinct from (before_join.prosrc,before_join.proacl,before_join.proconfig,before_join.prosecdef));
  assert has_function_privilege('authenticated','public.native_manage_organisation_draw_plate(uuid,bigint,uuid,timestamptz,text,jsonb)','EXECUTE');
  assert not has_function_privilege('anon','public.native_manage_organisation_draw_plate(uuid,bigint,uuid,timestamptz,text,jsonb)','EXECUTE');
  assert not has_function_privilege('service_role','public.native_manage_organisation_draw_plate(uuid,bigint,uuid,timestamptz,text,jsonb)','EXECUTE');
  assert not has_function_privilege('authenticated','private.tm_create_reviewed_host_plate(public.draws,timestamptz,jsonb)','EXECUTE');
end $$;

create function test_fixture.plate_object(n integer) returns uuid language sql immutable as $$
  select test_fixture.draw_object(15000+n)
$$;
create function test_fixture.plate_versions(p_draw uuid) returns jsonb language sql stable as $$
  select coalesce(jsonb_object_agg(m.id,m.updated_at),'{}'::jsonb) from public.draw_matches m
  where m.draw_id=p_draw and m.stage='knockout' and m.round_number=(
    select min(first.round_number) from public.draw_matches first where first.draw_id=p_draw and first.stage='knockout'
  )
$$;
create function test_fixture.scoped_plate(p_action text,p_event bigint,p_draw uuid,p_matches jsonb default null,
  p_stale boolean default false) returns jsonb language sql as $$
  select public.native_manage_organisation_draw_plate(test_fixture.draw_object(101),p_event,p_draw,
    (select d.updated_at-case when p_stale then interval '1 second' else interval '0' end from public.draws d where d.id=p_draw),
    p_action,p_matches)
$$;

create function test_fixture.finalise_plate_division(p_num integer,p_expected text default null)
returns jsonb language sql as $$
  select public.tm_host_division_finalisation(test_fixture.draw_object(101),942000+p_num,
    test_fixture.plate_object(10+p_num),p_expected)
$$;
create function test_fixture.expect_missing_plate(p_num integer,p_kind text,p_token text default null)
returns void language plpgsql as $$
begin
  perform test_fixture.finalise_plate_division(p_num,p_token);
  raise exception 'Missing % plate did not prevent finalisation',p_kind;
exception when serialization_failure then
  assert sqlerrm='Publish and complete the '||p_kind||' plate before finalising this division';
end $$;
create function test_fixture.play_plate(p_event bigint,p_plate uuid) returns void language plpgsql as $$
declare round_index integer; match public.draw_matches; receipt jsonb;
begin
  for round_index in select distinct round_number from public.draw_matches where draw_id=p_plate order by round_number loop
    for match in select m.* from public.draw_matches m where m.draw_id=p_plate and m.round_number=round_index
      and m.status='pending' loop
      receipt:=public.native_record_reviewed_plate_result(test_fixture.draw_object(101),p_event,p_plate,
        (select updated_at from public.draws where id=p_plate),match.id,match.updated_at,
        jsonb_build_object('kind','played','winner',match.entry_one_id,'sets','[]'::jsonb,'summary','[2,0]'::jsonb));
      assert receipt->>'status'='completed';
    end loop;
  end loop;
end $$;

insert into public.calendar(id,event_name,start_date,end_date,is_manual,organisation_id,is_visible)
select 942000+n,'Fictional plate fixture '||n,current_date,current_date,true,test_fixture.draw_object(101),true
from generate_series(1,3) n;
insert into public.tournament_divisions(id,event_id,name,format)
select test_fixture.plate_object(10+n),942000+n,'Fictional Open','doubles' from generate_series(1,3) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules)
select test_fixture.plate_object(20+n),942000+n,test_fixture.plate_object(10+n),'main','knockout','published',
  jsonb_build_object('plate_mode',case when n=2 then 'none' else 'triple' end,'sets_to_win',2,'golden_point',true,
    'match_tiebreak',false,'private_sentinel','fictional source-only rule')
from generate_series(1,3) n;
insert into public.draw_entries(id,draw_id,team_name,player_one_name,player_two_name,seed_number,snapshot)
select test_fixture.plate_object(100*n+s),test_fixture.plate_object(20+n),
  'Fictional team '||n||'-'||s,'Fictional first '||n||'-'||s,'Fictional second '||n||'-'||s,s,
  case when n=1 then '{"registration_email":"fictional-private@example.invalid","private_sentinel":"discard"}'::jsonb else '{}'::jsonb end
from generate_series(1,3) n cross join lateral generate_series(1,case when n=1 then 15 else 4 end) s;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,status,result_type,
  entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,court_name,scheduled_start,scheduled_end)
select test_fixture.plate_object(400+10*n+s),test_fixture.plate_object(20+n),'knockout','r1','Opening',1,s,
  'completed',case when n=1 and s=8 then 'walkover' else 'played' end,
  test_fixture.plate_object(100*n+2*s-1),case when n=1 and s=8 then null else test_fixture.plate_object(100*n+2*s) end,
  test_fixture.plate_object(100*n+2*s-1),case when n=1 and s=8 then null else test_fixture.plate_object(100*n+2*s) end,
  'Court '||s,now()+interval '1 hour',now()+interval '2 hours'
from generate_series(1,3) n cross join lateral generate_series(1,case when n=1 then 8 else 2 end) s;
insert into public.tournament_schedules(event_id,status,source_fingerprint,published_revision,
  published_assignments,revision)
values(942001,'published',public.tm_source_fingerprint(942001),1,
  jsonb_build_object(test_fixture.plate_object(411)::text,jsonb_build_object('court_name','Court 1')),1);
create temporary table existing_plate_schedule as select to_jsonb(s) schedule
from public.tournament_schedules s where s.event_id=942001;
create temporary table existing_plate_opening as select to_jsonb(m) opening
from public.draw_matches m where m.draw_id=test_fixture.plate_object(21);
create temporary table created_host_plates(kind text primary key,id uuid);
grant select,insert on created_host_plates to authenticated;

set role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state($$select test_fixture.scoped_plate('create-plate',942001,test_fixture.plate_object(21),'{}')$$,'42501');
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state($$select test_fixture.scoped_plate('enable-silver',942002,test_fixture.plate_object(22))$$,'42501');
select test_fixture.claims(1,999) as claims \gset
select test_fixture.expect_state($$select test_fixture.scoped_plate('enable-silver',942002,test_fixture.plate_object(22))$$,'42501');
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.scoped_plate('create-plate',942002,test_fixture.plate_object(21),'{}')$$,'42501');
select test_fixture.expect_state($$select test_fixture.scoped_plate('enable-silver',942002,test_fixture.plate_object(22),null,true)$$,'40001');
do $$declare receipt jsonb; reviewed_before_enable text;
begin
  reviewed_before_enable:=test_fixture.finalise_plate_division(2)->>'fingerprint';
  assert reviewed_before_enable ~ '^[a-f0-9]{32}$';
  receipt:=test_fixture.scoped_plate('enable-silver',942002,test_fixture.plate_object(22));
  assert receipt->>'organisation_id'=test_fixture.draw_object(101)::text and receipt->>'event_id'='942002';
  assert receipt->>'plate_mode'='double' and receipt->>'source_draw_id'=test_fixture.plate_object(22)::text;
  assert not exists(select from public.draws where event_id=942002 and draw_kind='silver');
  perform test_fixture.expect_missing_plate(2,'Silver');
  perform test_fixture.expect_missing_plate(2,'Silver',reviewed_before_enable);
end $$;
select test_fixture.expect_state($$select test_fixture.scoped_plate('create-plate',942001,test_fixture.plate_object(21),'{}')$$,'40001');
select test_fixture.expect_state($$select test_fixture.scoped_plate('create-plate',942001,test_fixture.plate_object(21),
  test_fixture.plate_versions(test_fixture.plate_object(21))||jsonb_build_object(test_fixture.plate_object(411)::text,'bad-time'))$$,'40001');
select test_fixture.expect_state($$select public.native_create_linked_plate(942001,test_fixture.plate_object(21),null,'{}')$$,'42501');
reset role;

savepoint published_silver_finish;
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$declare receipt jsonb; silver uuid; token text;
begin
  receipt:=test_fixture.scoped_plate('create-plate',942002,test_fixture.plate_object(22),
    test_fixture.plate_versions(test_fixture.plate_object(22)));
  silver:=(receipt->>'id')::uuid;
  perform test_fixture.play_plate(942002,silver);
  token:=test_fixture.finalise_plate_division(2)->>'fingerprint';
  assert token ~ '^[a-f0-9]{32}$';
  assert test_fixture.finalise_plate_division(2,token)->>'fingerprint'=token;
  assert test_fixture.finalise_plate_division(2,token)->>'fingerprint'=token;
end $$;
rollback to published_silver_finish;

savepoint insufficient_silver_losers;
update public.draw_matches
set entry_two_id=null,loser_entry_id=null,result_type='walkover'
where id=test_fixture.plate_object(422);
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$declare token text;
begin
  token:=test_fixture.finalise_plate_division(2)->>'fingerprint';
  assert token ~ '^[a-f0-9]{32}$';
  assert test_fixture.finalise_plate_division(2,token)->>'fingerprint'=token;
end $$;
rollback to insufficient_silver_losers;

savepoint inline_plate;
insert into public.draw_matches(draw_id,stage,round_code,round_label,round_number,bracket_position,status)
values(test_fixture.plate_object(22),'placement','places_3_4_r1','Existing plate',2,1,'cancelled');
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$declare token text;
begin
  token:=test_fixture.finalise_plate_division(2)->>'fingerprint';
  assert token ~ '^[a-f0-9]{32}$';
  assert test_fixture.finalise_plate_division(2,token)->>'fingerprint'=token;
end $$;
rollback to inline_plate;

-- Model a fully finalised event left by the earlier reviewed release, where
-- standalone Silver was enabled and no corresponding draw was created.
savepoint historical_division_receipt;
update public.draws set status='completed',completed_at=clock_timestamp() where id=test_fixture.plate_object(22);
insert into public.tournament_finalisations(event_id,division_id,fingerprint,finalised_by)
values(942002,test_fixture.plate_object(12),public.tm_result_fingerprint(test_fixture.plate_object(12)),test_fixture.actor(1));
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$declare token text;
begin
  token:=test_fixture.finalise_plate_division(2)->>'fingerprint';
  assert token ~ '^[a-f0-9]{32}$';
  assert test_fixture.finalise_plate_division(2,token)->>'fingerprint'=token;
end $$;
rollback to historical_division_receipt;

savepoint unresolved_opening;
update public.draw_matches set status='scheduled',winner_entry_id=null,loser_entry_id=null,result_type=null
where id=test_fixture.plate_object(411);
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.scoped_plate('create-plate',942001,test_fixture.plate_object(21),
  test_fixture.plate_versions(test_fixture.plate_object(21)))$$,'40001');
rollback to unresolved_opening;

set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$declare receipt jsonb; silver uuid;
begin
  receipt:=test_fixture.scoped_plate('create-plate',942001,test_fixture.plate_object(21),test_fixture.plate_versions(test_fixture.plate_object(21)));
  assert receipt->'created'='true'::jsonb and receipt->>'kind'='silver' and receipt->>'entry_count'='7';
  silver:=(receipt->>'id')::uuid;
  insert into created_host_plates values('silver',silver);
  receipt:=test_fixture.scoped_plate('create-plate',942001,test_fixture.plate_object(21),test_fixture.plate_versions(test_fixture.plate_object(21)));
  assert receipt->'created'='false'::jsonb and receipt->>'id'=silver::text;
  assert (select count(*)=1 from public.draw_matches m where m.draw_id=silver and m.round_number=1 and m.result_type='walkover');
  assert (select count(*)=1 from public.draw_matches m where m.draw_id=silver and m.round_number=2 and m.entry_one_id is not null);
  perform test_fixture.play_plate(942001,silver);
  perform test_fixture.expect_missing_plate(1,'Bronze');
  perform test_fixture.expect_missing_plate(1,'Bronze',repeat('a',32));
  receipt:=test_fixture.scoped_plate('create-plate',942001,silver,test_fixture.plate_versions(silver));
  assert receipt->'created'='true'::jsonb and receipt->>'kind'='bronze' and receipt->>'entry_count'='3';
  insert into created_host_plates values('bronze',(receipt->>'id')::uuid);
end $$;
reset role;

do $$begin
  assert (select schedule from existing_plate_schedule)=(select to_jsonb(s) from public.tournament_schedules s where s.event_id=942001);
  assert not exists(select opening from existing_plate_opening except select to_jsonb(m) from public.draw_matches m where m.draw_id=test_fixture.plate_object(21));
  assert (select source_fingerprint from public.tournament_schedules where event_id=942001)<>public.tm_source_fingerprint(942001);
  assert (select count(*)=7 from public.draw_entries e where e.draw_id=(select id from created_host_plates where kind='silver'));
  assert (select array_agg(e.team_name order by e.seed_number)=array['Fictional team 1-2','Fictional team 1-4',
    'Fictional team 1-6','Fictional team 1-8','Fictional team 1-10','Fictional team 1-12','Fictional team 1-14']
    from public.draw_entries e where e.draw_id=(select id from created_host_plates where kind='silver'));
end $$;
set role anon;
do $$begin
  assert (select count(*)=10 from public.draw_entries e join public.draws d on d.id=e.draw_id
    where d.event_id=942001 and d.draw_kind in ('silver','bronze') and e.snapshot='{}'::jsonb);
  assert not exists(select from public.draws d where d.event_id=942001 and d.draw_kind in ('silver','bronze')
    and (d.scoring_rules ? 'private_sentinel' or d.created_by is not null));
end $$;
reset role;

-- Legacy Bronze could retain the Main ID. Safe replay must use the existing
-- result without rewriting its stored metadata or duplicating its rows.
update public.draws set scoring_rules=jsonb_set(scoring_rules,'{parent_draw_id}',to_jsonb(test_fixture.plate_object(21)))
where id=(select id from created_host_plates where kind='bronze');
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$declare silver uuid; bronze uuid; receipt jsonb;
begin
  select id into silver from created_host_plates where kind='silver';
  select id into bronze from created_host_plates where kind='bronze';
  receipt:=test_fixture.scoped_plate('create-plate',942001,silver,test_fixture.plate_versions(silver));
  assert receipt->'created'='false'::jsonb and receipt->>'id'=bronze::text;
  assert (select scoring_rules->>'parent_draw_id' from public.draws where id=bronze)=test_fixture.plate_object(21)::text;
end $$;
reset role;

savepoint published_bronze_finish;
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
do $$declare bronze uuid; token text;
begin
  select id into bronze from created_host_plates where kind='bronze';
  perform test_fixture.play_plate(942001,bronze);
  token:=test_fixture.finalise_plate_division(1)->>'fingerprint';
  assert token ~ '^[a-f0-9]{32}$';
  assert test_fixture.finalise_plate_division(1,token)->>'fingerprint'=token;
end $$;
rollback to published_bronze_finish;

insert into private.tournament_finishes(event_id,organisation_id,actor_id,session_id,review_token)
values(942002,test_fixture.draw_object(101),test_fixture.actor(1),test_fixture.session(1),repeat('a',64));
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.scoped_plate('create-plate',942002,test_fixture.plate_object(22),
  test_fixture.plate_versions(test_fixture.plate_object(22)))$$,'40001');
select test_fixture.claims(6,6) as claims \gset
do $$declare receipt jsonb;
begin
  receipt:=public.native_create_linked_plate(942003,test_fixture.plate_object(23),
    (select updated_at from public.draws where id=test_fixture.plate_object(23)),test_fixture.plate_versions(test_fixture.plate_object(23)));
  assert receipt->>'kind'='silver' and receipt->'created'='true'::jsonb and not receipt ? 'organisation_id';
end $$;
reset role;

rollback to savepoint organiser_linked_plates;
release savepoint organiser_linked_plates;
\echo PASS: organiser Main–Silver–Bronze lifecycle, finalisation safeguards, scheduling, privacy, and legacy platform creator
