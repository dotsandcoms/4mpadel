-- Run from the repository root on an empty local Unix-socket PostgreSQL 17
-- database named fourm_prod_finish_fixture. The parent fixture rolls it back.
-- psql -X -v direct_organiser_scoring_fixture=tests/tournament/direct-organiser-scoring.sql \
--   -v direct_organiser_scoring_migration=/path/to/reviewed-migration.sql \
--   -d fourm_prod_finish_fixture -f tests/tournament/reviewed-tournament-finish.sql
\if :{?direct_organiser_scoring_migration}
\else
  \echo Supply direct_organiser_scoring_migration for the disposable scoring fixture.
  \quit 3
\endif
do $$begin
  if current_database() not in ('fourm_prod_finish_fixture','fourm_host_schedule_test') or inet_server_addr() is not null
    or to_regnamespace('test_fixture') is null or to_regprocedure('test_fixture.claims(integer,integer)') is null
    or to_regprocedure('test_fixture.expect_state(text,text)') is null then
    raise exception 'Run direct organiser scoring tests only inside the local production-shaped tournament fixture';
  end if;
end $$;
alter table public.draw_matches add column if not exists is_featured boolean not null default false;
create temporary table direct_existing_gateways as
select oid,prosrc,proacl,proconfig from pg_proc where oid in (
  'public.tm_snapshot(bigint)'::regprocedure,'public.tm_record_result(bigint,uuid,timestamptz,jsonb)'::regprocedure,
  'public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)'::regprocedure,
  'public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)'::regprocedure,
  'private.tm_score_store_fixed_pair(public.draws,public.draw_matches,jsonb)'::regprocedure
);
\i :direct_organiser_scoring_migration

do $$declare signature text;
begin
  assert (select count(*)=5 from direct_existing_gateways);
  assert not exists (select from direct_existing_gateways b left join pg_proc p using (oid)
    where (p.prosrc,p.proacl,p.proconfig) is distinct from (b.prosrc,b.proacl,b.proconfig));
  foreach signature in array array[
    'public.native_manage_organisation_draw(uuid,bigint,uuid,timestamptz,text,uuid,timestamptz,jsonb)',
    'public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)',
    'public.native_record_reviewed_plate_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)'
  ] loop
    assert has_function_privilege('authenticated',signature,'EXECUTE');
    assert not has_function_privilege('anon',signature,'EXECUTE');
    assert not has_function_privilege('service_role',signature,'EXECUTE');
  end loop;
  assert not has_function_privilege('authenticated',
    'private.tm_record_native_fixed_pair_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb,boolean)','EXECUTE');
end $$;

create function test_fixture.direct_object(p_value integer) returns uuid language sql immutable as $$
  select test_fixture.draw_object(10000+p_value)
$$;

insert into public.calendar(id,event_name,start_date,end_date,is_manual,organisation_id)
values (941001,'Fictional direct organiser scores',current_date,current_date,true,test_fixture.draw_object(101));
insert into public.tournament_divisions(id,event_id,name,format)
select test_fixture.direct_object(n),941001,'Fictional division '||n,'doubles' from generate_series(210,212) n;
insert into public.draws(id,event_id,division_id,draw_kind,format,status,scoring_rules) values
  (test_fixture.direct_object(310),941001,test_fixture.direct_object(210),'main','knockout','published','{"sets_to_win":2}'),
  (test_fixture.direct_object(311),941001,test_fixture.direct_object(210),'silver','knockout','published','{"sets_to_win":2}'),
  (test_fixture.direct_object(312),941001,test_fixture.direct_object(210),'bronze','knockout','published','{"sets_to_win":2}'),
  (test_fixture.direct_object(313),941001,test_fixture.direct_object(211),'main','group_knockout','published','{"sets_to_win":2}'),
  (test_fixture.direct_object(314),941001,test_fixture.direct_object(212),'main','americano','published','{}');
insert into public.draw_groups(id,draw_id,name) values (test_fixture.direct_object(531),test_fixture.direct_object(313),'Fixture group');
insert into public.draw_entries(id,draw_id,group_id,team_name,player_one_name,player_two_name)
select test_fixture.direct_object(424+(d-310)*2+side),test_fixture.direct_object(d),
  case when d=313 then test_fixture.direct_object(531) end,
  'Fictional pair '||d||'-'||side,'Fictional A '||d||'-'||side,'Fictional B '||d||'-'||side
from generate_series(310,314) d cross join generate_series(1,2) side;
insert into public.draw_matches(id,draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,
  entry_one_id,entry_two_id,status,scheduled_start,scheduled_end,court_name)
select test_fixture.direct_object(541+d-310),test_fixture.direct_object(d),case when d=313 then test_fixture.direct_object(531) end,
  case when d=313 then 'group' else 'knockout' end,'final','Fixture match',1,1,
  test_fixture.direct_object(425+(d-310)*2),test_fixture.direct_object(426+(d-310)*2),
  'scheduled',now()+interval '1 hour',now()+interval '2 hours',case when d in (310,311) then 'Court 1' else 'Court '||d end
from generate_series(310,314) d;

create function test_fixture.direct_manage(p_draw integer,p_match integer,p_action text,p_size text default null) returns jsonb
language sql as $$
  select public.native_manage_organisation_draw(test_fixture.draw_object(101),941001,d.id,d.updated_at,p_action,
    case when p_action<>'complete' then m.id end,
    case when p_action<>'complete' then m.updated_at end,
    case when p_action='complete' then jsonb_build_object(m.id,jsonb_build_array(m.status,case when p_size is null
      then to_jsonb(m.updated_at) else to_jsonb(p_size) end)) end)
  from public.draws d cross join public.draw_matches m
  where d.id=test_fixture.direct_object(p_draw) and m.id=test_fixture.direct_object(p_match)
$$;
create function test_fixture.direct_score(p_draw integer,p_match integer,p_result jsonb,p_plate boolean default false,
  p_org integer default 101,p_stale boolean default false) returns jsonb language plpgsql as $$
declare d public.draws; m public.draw_matches; org uuid;
begin
  org:=test_fixture.draw_object(p_org);
  select * into strict d from public.draws where id=test_fixture.direct_object(p_draw);
  select * into strict m from public.draw_matches where id=test_fixture.direct_object(p_match);
  if p_stale then m.updated_at:=m.updated_at-interval '1 second'; end if;
  if p_plate then return public.native_record_reviewed_plate_result(org,941001,d.id,d.updated_at,m.id,m.updated_at,p_result); end if;
  return public.native_record_reviewed_main_result(org,941001,d.id,d.updated_at,m.id,m.updated_at,p_result);
end $$;
create function test_fixture.direct_outcome(p_winner integer,p_reason text default null) returns jsonb
language sql as $$
  select jsonb_build_object('kind','played','winner',test_fixture.direct_object(p_winner),'sets','[]'::jsonb,
    'summary',jsonb_build_array(2,0),'reason',p_reason)
$$;

set role authenticated;
select test_fixture.claims(2,2) as claims \gset
select test_fixture.expect_state($$select test_fixture.direct_manage(310,541,'live')$$,'42501');
select test_fixture.claims(3,3) as claims \gset
select test_fixture.expect_state($$select test_fixture.direct_score(310,541,test_fixture.direct_outcome(425))$$,'42501');
select test_fixture.claims(1,9) as claims \gset
select test_fixture.expect_state($$select test_fixture.direct_manage(310,541,'live')$$,'42501');
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.direct_score(310,541,test_fixture.direct_outcome(425),false,null)$$,'42501');
select test_fixture.expect_state($$select test_fixture.direct_score(311,542,test_fixture.direct_outcome(427))$$,'42501');
select test_fixture.expect_state($$select test_fixture.direct_score(310,542,test_fixture.direct_outcome(425))$$,'40001');
select test_fixture.expect_state($$select test_fixture.direct_score(310,541,test_fixture.direct_outcome(425),false,101,true)$$,'40001');
select test_fixture.expect_state($$select test_fixture.direct_manage(314,545,'live')$$,'42501');
select test_fixture.expect_state($$select test_fixture.direct_manage(310,541,'complete','not-a-date')$$,'40001');

do $$declare receipt jsonb; result jsonb;
begin
  receipt:=test_fixture.direct_manage(310,541,'live');
  assert receipt=jsonb_build_object('organisation_id',test_fixture.draw_object(101),'event_id',941001,
    'draw_id',test_fixture.direct_object(310),'match_id',test_fixture.direct_object(541),'action','live','status','in_progress','featured',null);
  assert test_fixture.direct_manage(310,541,'feature')->'featured'='true'::jsonb;
  assert test_fixture.direct_manage(310,541,'live')->>'status'='scheduled';
  assert test_fixture.direct_manage(310,541,'live')->>'status'='in_progress';
  perform test_fixture.expect_state($f$select test_fixture.direct_manage(311,542,'live')$f$,'40001');
  assert test_fixture.direct_score(310,541,'{"kind":"live","winner":null,"sets":[{"games":[3,2]}]}')->>'status'='in_progress';
  result:=test_fixture.direct_score(310,541,test_fixture.direct_outcome(425));
  assert result ?& array['organisation_id','event_id','draw_id','match_id','status','winner_entry_id','updated_at'];
  assert result->>'status'='completed' and result->>'winner_entry_id'=test_fixture.direct_object(425)::text;
  assert test_fixture.direct_manage(311,542,'live')->>'status'='in_progress';
  assert test_fixture.direct_score(311,542,test_fixture.direct_outcome(427),true)->>'status'='completed';
  assert test_fixture.direct_score(312,543,test_fixture.direct_outcome(429),true)->>'status'='completed';
  assert test_fixture.direct_manage(310,541,'complete')->>'status'='completed';
  perform test_fixture.expect_state($f$select test_fixture.direct_score(310,541,test_fixture.direct_outcome(426,'Win changed'))$f$,'40001');
  result:=test_fixture.direct_score(310,541,test_fixture.direct_outcome(425,'Score corrected')||'{"summary":[2,1]}'::jsonb);
  assert result->>'winner_entry_id'=test_fixture.direct_object(425)::text;
end $$;

-- Once the exact group standings have been used by a knockout draw, a
-- host's correction follows the same qualified-group lock as #70.
select test_fixture.direct_score(313,544,test_fixture.direct_outcome(431)) as group_result \gset
reset role;
do $$begin
  assert (select won=1 from public.draw_standings where entry_id=test_fixture.direct_object(431));
  assert (select actual_start is not null and actual_finish is not null and is_featured
    and court_name='Court 1' and scheduled_start is not null from public.draw_matches where id=test_fixture.direct_object(541));
  assert exists(select from public.tournament_audit where event_id=941001 and action='result.corrected'
    and details @> jsonb_build_object('match_id',test_fixture.direct_object(541),'reviewed_summary_score',true));
end $$;
insert into public.draw_matches(id,draw_id,stage,round_code,round_label,round_number,bracket_position,status)
values (test_fixture.direct_object(546),test_fixture.direct_object(313),'knockout','final','Final',1,1,'pending');
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.direct_score(313,544,test_fixture.direct_outcome(431,'Late group correction'))$$,'P0001');
select test_fixture.claims(6,6) as claims \gset
select test_fixture.direct_score(310,541,test_fixture.direct_outcome(425,'Reviewed by platform'),false,null) as platform_result \gset
reset role;

update public.calendar set registration_access='code' where id=941001;
set role authenticated;
select test_fixture.claims(1,1) as claims \gset
select test_fixture.expect_state($$select test_fixture.direct_score(310,541,test_fixture.direct_outcome(425,'Private scope'))$$,'42501');
reset role;
\echo Direct native organiser scoring and compatibility passed.
