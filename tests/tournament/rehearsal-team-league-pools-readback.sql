-- Run from the repository root so the previous exact Nationals packages can load their fixture.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_rehearsal_team_league_pools_readback_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture',true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or exists (select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_team_league_pools_readback_test database';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';
\ir rehearsal-nationals-seeded-draws.sql

-- The same pre-existing notice store and Data API grants used by the Stage 10 contract.
create table public.native_draw_announcements (
  id uuid primary key,event_id bigint not null references public.calendar(id),
  division_id uuid references public.tournament_divisions(id),draw_id uuid references public.draws(id),
  is_active boolean not null default true,check (draw_id is null or division_id is not null)
);
alter table public.native_draw_announcements enable row level security;
create policy "Managers manage native draw announcements" on public.native_draw_announcements for all
using (public.can_manage_native_draw(event_id)) with check (public.can_manage_native_draw(event_id));
create policy "Public read native draw announcements" on public.native_draw_announcements for select
using (is_active and exists(select from public.draws d where d.event_id=native_draw_announcements.event_id
  and d.status in ('published','in_progress','completed')));
grant select on public.native_draw_announcements to anon,authenticated;
grant select (id,event_name,start_date,is_visible,event_status,cancelled_at,registration_access,sanction_status)
  on public.calendar to anon,authenticated;
grant select on public.tournament_divisions to anon,authenticated;
\ir ../../scripts/tournament-rehearsal/10-public-tournament-readback.sql

insert into public.calendar(id,event_name,start_date,end_date,is_manual,is_league,is_visible,event_status,organisation_id)
select id,name,date '2035-02-01',date '2035-02-09',true,true,id<>99104,'active',pg_temp.actor_id(case when id=99103 then 102 else 101 end)
from (values (99101,'Fictional pooled season'),(99102,'Fictional single-pool season'),
  (99103,'Fictional other organiser season'),(99104,'Fictional hidden season')) fixture(id,name);
insert into public.players(id,name,email,approved,account_type)
select id,'Fictional League Player '||id,'league-'||id||'@example.test',true,'player' from generate_series(99101,99112) id;

create function pg_temp.league_pool_id(pool integer) returns text language sql immutable as $$
  select ('99100000-0000-4000-8000-'||lpad(pool::text,12,'0'))
$$;
create function pg_temp.league_setup(team_count integer,grouped boolean) returns jsonb language sql as $$
  select jsonb_build_object('teams',jsonb_agg(jsonb_build_object('id',pg_temp.actor_id(200+n)::text,'name','Fictional Team '||n,
    'captainId',(99099+2*n)::text,'players',jsonb_build_array(
      jsonb_build_object('id',(99099+2*n)::text,'email','forged-contact@example.test','name','Untrusted submitted name'),
      jsonb_build_object('id',(99100+2*n)::text)))
    ||case when grouped then jsonb_build_object('poolId',pg_temp.league_pool_id(case when n<=3 then 1 else 2 end)) else '{}'::jsonb end order by n),
    'rules','{"gamesPerFixture":1,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb)
    ||case when grouped then jsonb_build_object('pools',jsonb_build_array(
      jsonb_build_object('id',pg_temp.league_pool_id(1),'name',' Pool A '),jsonb_build_object('id',pg_temp.league_pool_id(2),'name','Pool B')))
       else '{}'::jsonb end
  from generate_series(1,team_count) n
$$;
create function pg_temp.league_schedule(season jsonb,conflict boolean default false) returns jsonb language sql as $$
  select jsonb_build_object('fixtures',jsonb_agg(jsonb_build_object('id',f.value->'id','durationMinutes',75,
    'court',case when conflict or f.value->>'poolId'=pg_temp.league_pool_id(1) then 'Court A' else 'Court B' end,
    'startsAt',to_char(timestamp '2035-02-02 09:00:00'+make_interval(hours=>2*(f.value->>'round')::integer,
      mins=>case when conflict and f.value->>'poolId'=pg_temp.league_pool_id(2) then 15 else 0 end),'YYYY-MM-DD"T"HH24:MI:SS"Z"')) order by f.n))
  from jsonb_array_elements(season->'fixtures') with ordinality f(value,n)
$$;
create function pg_temp.league_games(season jsonb,fixture jsonb) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('homePlayerIds',jsonb_build_array(h#>'{players,0,id}',h#>'{players,1,id}'),
    'awayPlayerIds',jsonb_build_array(a#>'{players,0,id}',a#>'{players,1,id}'),'sets','[[6,4],[7,6]]'::jsonb))
  from jsonb_array_elements(season->'teams') h,jsonb_array_elements(season->'teams') a
  where h->>'id'=fixture->>'homeTeamId' and a->>'id'=fixture->>'awayTeamId'
$$;
create function pg_temp.rehearsal_league_dependencies() returns jsonb language sql stable as $$
  select jsonb_build_array(
    (select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c),
    (select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d),
    (select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r),
    (select jsonb_agg(to_jsonb(a) order by a.id) from public.player_ranking_points a),
    pg_get_functiondef('public.get_public_player_upcoming_fixtures(bigint)'::regprocedure),
    pg_get_functiondef('public.get_public_player_completed_matches(bigint)'::regprocedure),
    pg_get_functiondef('public.tm_snapshot(bigint)'::regprocedure))
$$;
create temporary table league_before as select pg_temp.rehearsal_league_dependencies() as payload;

savepoint league_without_attestation;
set local fourm.rehearsal_target='';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/12-team-league-pools-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to league_without_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Team League install without staging attestation');

savepoint league_unreviewed_authority;
create or replace function private.admin_module(p_tab text) returns boolean language sql stable security definer set search_path='' as $$
  select true
$$;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/12-team-league-pools-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to league_unreviewed_authority;
select pg_temp.expect_state(:'expected_failure','55000','Team League install with noncanonical authority');

-- The reviewed package never overwrites an installed organiser or legacy reader contract.
savepoint league_preexisting_canonical_release;
\ir ../../supabase/migrations/20261201160000_native_team_league.sql
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select public.manage_native_team_league(99102,0,'save_setup',pg_temp.league_setup(2,false))->>'revision' as old_draft_revision \gset
reset role;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/12-team-league-pools-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to league_preexisting_canonical_release;
select pg_temp.expect_state(:'expected_failure','55000','Team League install overlapping the canonical predecessor');

\ir ../../scripts/tournament-rehearsal/12-team-league-pools-readback.sql
do $$
declare client_role text; routine text;
begin
  assert (select payload from league_before)=pg_temp.rehearsal_league_dependencies();
  assert not exists(select from private.native_team_leagues);
  assert (select relrowsecurity from pg_class where oid='private.native_team_leagues'::regclass);
  assert (select count(*) from pg_trigger where tgrelid='private.native_team_leagues'::regclass and tgenabled='O'
    and tgname in ('guard_native_team_league_booking_publication','guard_native_team_league_roster_ready'))=2;
  foreach client_role in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(client_role,'private.native_team_leagues','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER');
    assert has_function_privilege(client_role,'public.get_native_team_league(bigint)','execute')=(client_role='authenticated');
    assert has_function_privilege(client_role,'public.manage_native_team_league(bigint,integer,text,jsonb)','execute')=(client_role='authenticated');
    foreach routine in array array['public.get_public_native_team_league(bigint)','public.get_public_native_team_league_with_pools(bigint)'] loop
      assert has_function_privilege(client_role,routine,'execute')=(client_role<>'service_role');
    end loop;
    assert not exists(select from pg_proc p where p.pronamespace='private'::regnamespace
      and p.proname ~ '(^|_)native_team_league($|_)' and has_function_privilege(client_role,p.oid,'execute'));
  end loop;
  assert to_regprocedure('public.get_my_native_team_league_lineups(bigint)') is null;
  assert to_regprocedure('private.push_broadcast_audience(bigint[],bigint[],text,text,text[])') is null;
end $$;

set local role anon;
select pg_temp.schedule_error($$select public.manage_native_team_league(99101,0,'generate')$$,'42501');
do $$ begin
  assert public.get_public_native_team_league_with_pools(99101) is null;
  assert public.get_public_native_team_league(9981) is null;
end $$;
reset role;

set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',4) as fixture_claims \gset
select pg_temp.schedule_error($$select public.get_native_team_league(99101)$$,'42501','active organiser session');
select pg_temp.claims(1,'organiser@example.test',2) as fixture_claims \gset
select pg_temp.schedule_error($$select public.get_native_team_league(99101)$$,'42501','active organiser session');
select pg_temp.claims(2,'foreign-owner@example.test',2) as fixture_claims \gset
select pg_temp.schedule_error($$select public.get_native_team_league(99101)$$,'42501','owner or admin');
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select public.manage_native_team_league(99103,0,'save_setup',pg_temp.league_setup(6,true))$$,'42501','owner or admin');

do $$
declare league jsonb; other jsonb; fixture jsonb; start_revision integer;
begin
  assert public.get_native_team_league(99101)->>'revision'='0';
  league:=public.manage_native_team_league(99101,0,'save_setup',
    jsonb_set(jsonb_set(pg_temp.league_setup(6,true),'{teams,0,players}','[]'),'{teams,0,captainId}','null'));
  assert league->>'state'='draft' and league->>'revision'='1';
  perform pg_temp.schedule_error($call$select public.manage_native_team_league(99101,1,'generate')$call$,'P0001','approved players and a captain');
  league:=public.manage_native_team_league(99101,1,'save_setup',pg_temp.league_setup(6,true));
  assert league->>'revision'='2' and league#>>'{pools,0,name}'='Pool A';
  assert league#>>'{teams,0,players,0,name}'='Fictional League Player 99101';
  assert not (league#>'{teams,0,players,0}')?'email';
  perform pg_temp.schedule_error($call$select public.manage_native_team_league(99101,1,'generate')$call$,'40001','The league changed');
  league:=public.manage_native_team_league(99101,2,'generate');
  assert jsonb_array_length(league->'fixtures')=6 and league->>'revision'='3';
  assert not exists(select from jsonb_array_elements(league->'fixtures') f,jsonb_array_elements(league->'teams') h,
    jsonb_array_elements(league->'teams') a where h->>'id'=f->>'homeTeamId' and a->>'id'=f->>'awayTeamId'
    and (h->>'poolId' is distinct from f->>'poolId' or a->>'poolId' is distinct from f->>'poolId'));
  perform pg_temp.schedule_error($call$select public.manage_native_team_league(99101,3,'save_schedule',
    pg_temp.league_schedule(public.get_native_team_league(99101),true))$call$,'P0001','court has overlapping');
  perform pg_temp.schedule_error($call$select public.manage_native_team_league(99101,3,'publish')$call$,'P0001','Schedule every league fixture');
  league:=public.manage_native_team_league(99101,3,'save_schedule',pg_temp.league_schedule(league));
  assert league->>'revision'='4' and league->>'state'='draft';
  assert public.get_public_native_team_league_with_pools(99101) is null;
  league:=public.manage_native_team_league(99101,4,'publish');
  assert league->>'revision'='5' and league->>'state'='published';
  perform pg_temp.schedule_error($call$select public.manage_native_team_league(99101,5,'complete')$call$,'P0001','Record the results');
  for fixture in select value from jsonb_array_elements(league->'fixtures') loop
    start_revision:=(league->>'revision')::integer;
    league:=public.manage_native_team_league(99101,start_revision,'save_result',
      jsonb_build_object('fixtureId',fixture->>'id','games',pg_temp.league_games(league,fixture)));
    assert (league->>'revision')::integer=start_revision+1;
  end loop;
  league:=public.manage_native_team_league(99101,11,'complete');
  assert league->>'revision'='12' and league->>'state'='completed';

  other:=public.manage_native_team_league(99102,0,'save_setup',pg_temp.league_setup(2,false));
  other:=public.manage_native_team_league(99102,1,'generate');
  other:=public.manage_native_team_league(99102,2,'save_schedule',pg_temp.league_schedule(other));
  other:=public.manage_native_team_league(99102,3,'publish');
  assert other->>'state'='published' and other->'pools'='[]'::jsonb and jsonb_array_length(other->'fixtures')=1;

  other:=public.manage_native_team_league(99104,0,'save_setup',pg_temp.league_setup(2,false));
  other:=public.manage_native_team_league(99104,1,'generate');
  other:=public.manage_native_team_league(99104,2,'save_schedule',pg_temp.league_schedule(other));
  perform pg_temp.schedule_error($call$select public.manage_native_team_league(99104,3,'publish')$call$,'P0001','needs public visibility');
end $$;
reset role;

set local role anon;
do $$
declare season jsonb:=public.get_public_native_team_league_with_pools(99101); legacy jsonb:=public.get_public_native_team_league(99102);
begin
  assert season @> '{"eventId":99101,"state":"completed","revision":12,"pools":[{"name":"Pool A"},{"name":"Pool B"}]}'::jsonb;
  assert jsonb_array_length(season->'teams')=6 and jsonb_array_length(season->'fixtures')=6;
  assert (select count(*) from jsonb_array_elements(season->'fixtures') f
    where f->>'court' in ('Court A','Court B') and f->>'startsAt' is not null and f->>'durationMinutes'='75'
    and f#>'{games,0,sets}'='[[6,4],[7,6]]'::jsonb)=6;
  assert (select array_agg(k order by k) from jsonb_object_keys(season) k)=array['eventId','fixtures','pools','revision','rules','state','teams'];
  assert season::text not like '%example.test%' and season::text not like '%submitted name%';
  assert public.get_public_native_team_league(99101) is null;
  assert legacy @> '{"eventId":99102,"state":"published","revision":4}'::jsonb;
  assert not legacy?'pools' and legacy=public.get_public_native_team_league_with_pools(99102)-'pools';
  assert public.get_public_native_team_league_with_pools(99103) is null;
  assert public.get_public_native_team_league_with_pools(99104) is null;
end $$;
reset role;

savepoint league_cancelled_stamp;
update public.calendar set cancelled_at=now() where id=99101;
set local role anon;
do $$ begin
  assert public.get_public_native_team_league_with_pools(99101) is null;
  assert public.get_public_native_team_league(99102) is not null;
end $$;
reset role;
set local role authenticated;
select pg_temp.claims(1,'organiser@example.test',1) as fixture_claims \gset
select pg_temp.schedule_error($$select public.get_native_team_league(99101)$$,'42501','active native team league');
reset role;
rollback to league_cancelled_stamp;

savepoint league_private_status;
update public.calendar set event_status=' Private ' where id=99101;
set local role anon;
do $$ begin
  assert public.get_public_native_team_league_with_pools(99101) is null;
end $$;
reset role;
rollback to league_private_status;

savepoint league_replay;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/12-team-league-pools-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to league_replay;
select pg_temp.expect_state(:'expected_failure','55000','Team League install replay against scored seasons');
do $$ begin
  assert (select payload from league_before)=pg_temp.rehearsal_league_dependencies();
  assert (select revision from private.native_team_leagues where event_id=99101)=12;
  assert (select count(*) from private.native_team_leagues)=3;
end $$;
rollback;
\echo 'Staging Team League pools, scheduling, results and public readback fixture passed'
