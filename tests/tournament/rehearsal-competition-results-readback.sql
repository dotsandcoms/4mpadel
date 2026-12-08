\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_rehearsal_competition_results_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture',true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or exists (select from pg_class where relnamespace='public'::regnamespace) then
    raise exception 'Use the empty disposable fourm_rehearsal_competition_results_test database';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';
\ir rehearsal-nationals-seeded-draws.sql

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
\ir ../../scripts/tournament-rehearsal/11-americano-roster-privacy.sql
\ir ../../scripts/tournament-rehearsal/12-team-league-pools-readback.sql

create function pg_temp.competition_id(slot integer) returns uuid language sql immutable strict as $$
  select ('41300000-0000-4000-8000-'||lpad(slot::text,12,'0'))::uuid
$$;

-- Keep full bigint player identity, including two players with the same public name.
insert into public.players(id,name,email,visible) values
  (9007199254740995,'Fictional Alex','league-alex@example.test',true),
  (9007199254740996,'Fictional Partner','league-partner@example.test',true),
  (9007199254740997,'Fictional Alex','league-other-alex@example.test',true),
  (9007199254740998,'Fictional Opponent','league-opponent@example.test',true),
  (9007199254740999,'Fictional Opponent Partner','league-opponent-two@example.test',true),
  (9007199254741000,'Fictional Hidden Profile','league-hidden@example.test',false);

insert into public.calendar(id,event_name,start_date,end_date,is_manual,is_visible,is_league,event_status,cancelled_at,rankedin_id)
values
  (99100,'Fictional archived tournament','2035-09-01','2035-09-02',true,true,false,'archived',null,null),
  (99101,'Fictional Team League','2035-09-07','2035-09-11',true,true,true,'active',null,null),
  (99102,'Fictional soft-cancelled Team League','2035-09-07','2035-09-11',true,true,true,'active','2035-09-11T18:00Z',null),
  (99103,'Fictional draft Team League','2035-09-07','2035-09-11',true,true,true,'active',null,null),
  (99104,'Fictional Club League','2035-09-07','2035-09-11',true,true,true,'active',null,null),
  (99105,'Fictional cancelled Club League','2035-09-07','2035-09-11',true,true,true,'cancelled','2035-09-10T18:00Z',null),
  (99106,'Fictional unverified cancellation','2035-09-07','2035-09-11',true,true,true,'cancelled','2035-09-10T18:00Z',null),
  (99107,'Fictional provider-linked Club League','2035-09-07','2035-09-11',true,true,true,'active',null,'104577'),
  (99108,'Fictional soft-cancelled Club League','2035-09-07','2035-09-11',true,true,true,'active','2035-09-10T18:00Z',null);

insert into public.tournament_divisions(id,event_id,name,is_active)
values(pg_temp.competition_id(1),99100,'Fictional Open',false);
insert into public.draws(id,event_id,division_id,draw_kind,format,status,completed_at)
values(pg_temp.competition_id(2),99100,pg_temp.competition_id(1),'main','knockout','completed','2035-09-02T18:00Z');
insert into public.draw_entries(id,draw_id,team_name,player_one_id,player_one_name,player_two_id,player_two_name)
values
  (pg_temp.competition_id(3),pg_temp.competition_id(2),'Fictional tournament home',9007199254740995,'Fictional Alex',9007199254740996,'Fictional Partner'),
  (pg_temp.competition_id(4),pg_temp.competition_id(2),'Fictional tournament away',9007199254740998,'Fictional Opponent',9007199254740999,'Fictional Opponent Partner');
insert into public.draw_matches(id,draw_id,stage,round_number,round_code,round_label,entry_one_id,entry_two_id,
  winner_entry_id,loser_entry_id,status,result_type,result_summary,scheduled_start)
select pg_temp.competition_id(10+n),pg_temp.competition_id(2),'knockout',1,'F','Fictional final',
  pg_temp.competition_id(3),pg_temp.competition_id(4),pg_temp.competition_id(3),pg_temp.competition_id(4),
  'completed','played',array[2,0]::smallint[],timestamptz '2035-09-01T16:00Z'+n*interval '1 minute'
from generate_series(1,22) n;

-- Exercise Stage 12 through its signed-in organiser entry point.
set local role authenticated;
select pg_temp.claims(6,'platform@example.test',7) as fixture_claims \gset
do $team_result$
declare
  season jsonb;
  first_team uuid:=pg_temp.competition_id(41);
  second_team uuid:=pg_temp.competition_id(42);
  pool uuid:=pg_temp.competition_id(43);
  fixture text;
  home jsonb;
  away jsonb;
begin
  season:=public.manage_native_team_league(99101,0,'save_setup',jsonb_build_object(
    'pools',jsonb_build_array(jsonb_build_object('id',pool,'name','Fictional Premiership')),
    'rules','{"gamesPerFixture":2,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb,
    'teams',jsonb_build_array(
      jsonb_build_object('id',first_team,'name','Fictional east','poolId',pool,'captainId','9007199254740995',
        'players','[{"id":"9007199254740995"},{"id":"9007199254740996"},{"id":"9007199254740997"}]'::jsonb),
      jsonb_build_object('id',second_team,'name','Fictional west','poolId',pool,'captainId','9007199254740998',
        'players','[{"id":"9007199254740998"},{"id":"9007199254740999"}]'::jsonb))));
  season:=public.manage_native_team_league(99101,(season->>'revision')::integer,'generate');
  fixture:=season#>>'{fixtures,0,id}';
  assert fixture is not null;
  season:=public.manage_native_team_league(99101,(season->>'revision')::integer,'save_schedule',jsonb_build_object(
    'fixtures',jsonb_build_array(jsonb_build_object('id',fixture,'startsAt','2035-09-11T15:00:00Z','court','Fictional court 1'))));
  season:=public.manage_native_team_league(99101,(season->>'revision')::integer,'publish');
  home:='["9007199254740996","9007199254740995"]';
  away:='["9007199254740998","9007199254740999"]';
  assert season#>>'{fixtures,0,homeTeamId}'=first_team::text;
  season:=public.manage_native_team_league(99101,(season->>'revision')::integer,'save_result',jsonb_build_object(
    'fixtureId',fixture,'games',jsonb_build_array(
      jsonb_build_object('homePlayerIds',home,'awayPlayerIds',away,'sets','[[6,2],[6,4]]'::jsonb),
      jsonb_build_object('homePlayerIds',jsonb_build_array('9007199254740996','9007199254740997'),
        'awayPlayerIds',away,'sets','[[2,6],[4,6]]'::jsonb))));
  assert season#>'{fixtures,0,games,0,homePlayerIds}'=home;
end $team_result$;
reset role;

insert into private.native_team_leagues(event_id,state,revision,teams,rules,fixtures,pools)
select target.event_id,target.state,revision,teams,rules,fixtures,pools
from private.native_team_leagues cross join (values(99102,'published'),(99103,'draft')) target(event_id,state)
where native_team_leagues.event_id=99101;

create function pg_temp.competition_baseline() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'tournaments',(select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d),
    'scores',(select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m),
    'calendar',(select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c),
    'teamLeagues',(select jsonb_agg(to_jsonb(l) order by l.event_id) from private.native_team_leagues l),
    'upcoming',pg_get_functiondef('public.get_public_player_upcoming_fixtures(bigint)'::regprocedure))
$$;
create temporary table competition_before as select pg_temp.competition_baseline() payload;

savepoint competition_without_attestation;
set local fourm.rehearsal_target='';
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/13-competition-results-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to competition_without_attestation;
select pg_temp.expect_state(:'expected_failure','55000','Competition results without staging attestation');

savepoint incompatible_team_reader;
create or replace function public.get_public_native_team_league_with_pools(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$ select '{}'::jsonb $$;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/13-competition-results-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to incompatible_team_reader;
select pg_temp.expect_state(:'expected_failure','55000','Competition results on an incompatible Team reader');

\ir ../../scripts/tournament-rehearsal/13-competition-results-readback.sql
do $$ begin
  assert (select payload from competition_before)=pg_temp.competition_baseline();
  assert to_regclass('private.native_club_league_fees') is null
    and to_regclass('private.native_club_league_cancel_refunds') is null
    and to_regclass('private.paystack_split_refund_claims') is null;
  assert not exists (select from private.native_club_leagues) and not exists (select from private.native_league_cancellations);
end $$;

savepoint competition_overlap;
\set ON_ERROR_STOP off
\ir ../../scripts/tournament-rehearsal/13-competition-results-readback.sql
\set expected_failure :SQLSTATE
\set ON_ERROR_STOP on
rollback to competition_overlap;
select pg_temp.expect_state(:'expected_failure','55000','Overlapping public competition results');

-- The approved Club round and cancellation formats can be read without installing Club writers.
create function pg_temp.competition_club_round(p_number integer,p_state text,p_start text,p_fixture integer) returns jsonb language sql as $$
  select jsonb_build_object('number',p_number,'state',p_state,
    'pools',jsonb_build_array(jsonb_build_object('id',pg_temp.competition_id(61),'name','Fictional Club pool',
      'entries','[{"id":"home","name":"Fictional home","players":[{"id":"9007199254740995","name":"Fictional Alex"}]},
        {"id":"away","name":"Fictional away","players":[{"id":"9007199254740998","name":"Fictional Opponent"}]}]'::jsonb,
      'fixtures',jsonb_build_array(jsonb_build_object('id',pg_temp.competition_id(p_fixture),'status','played',
        'homeId','home','awayId','away','startsAt',p_start,
        'sets','[{"home":4,"away":6},{"home":6,"away":1},{"home":6,"away":10}]'::jsonb)))))
$$;
insert into private.native_club_leagues(event_id,revision,promote_count,rounds,published_revision,published_promote_count)
values
  (99104,2,0,jsonb_build_array(pg_temp.competition_club_round(1,'published','2035-09-09T17:00:00Z',62),
    pg_temp.competition_club_round(2,'draft','2035-09-10T17:00:00Z',63)),1,0),
  (99105,2,0,jsonb_build_array(pg_temp.competition_club_round(3,'completed','2035-09-08T17:00:00Z',64),
    pg_temp.competition_club_round(4,'completed','2035-09-10T17:00:00Z',65)),2,0);
insert into private.native_club_leagues(event_id,revision,promote_count,rounds,published_revision,published_promote_count)
select target.event_id,l.revision,l.promote_count,l.rounds,l.published_revision,l.published_promote_count
from private.native_club_leagues l cross join (values(99106),(99107),(99108)) target(event_id)
where l.event_id=99104;
insert into private.native_league_cancellations(event_id,league_kind,round_number,cancelled_at,cancelled_by,actor_id,review_token,receipt)
values (99105,'club',4,'2035-09-10T18:00Z','organiser@example.test',pg_temp.actor_id(6),repeat('a',64),
  '{"state":"cancelled","reason":"Private fictional cancellation evidence"}');

do $acl$
declare signature text; checked_role text;
begin
  assert not (select prosecdef from pg_proc where oid='public.get_public_player_competition_results(bigint)'::regprocedure);
  foreach signature in array array['public.get_public_native_club_league(bigint)','public.get_public_cancelled_native_club_league(bigint)',
    'public.get_public_player_league_results(bigint)','public.get_public_player_competition_results(bigint)'] loop
    assert has_function_privilege('anon',signature,'execute') and has_function_privilege('authenticated',signature,'execute');
    assert not has_function_privilege('service_role',signature,'execute'),signature;
  end loop;
  foreach checked_role in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(checked_role,'private.native_club_leagues','select, insert, update, delete');
    assert not has_table_privilege(checked_role,'private.native_league_cancellations','select, insert, update, delete');
    assert not has_function_privilege(checked_role,'private.native_club_league_player_rounds(bigint)','execute');
  end loop;
end $acl$;

set local role anon;
do $public_results$
declare
  receipt jsonb:=public.get_public_player_competition_results(9007199254740995);
  league jsonb:=public.get_public_player_league_results(9007199254740995);
  historic jsonb:=public.get_public_player_completed_matches(9007199254740995);
begin
  assert receipt->>'playerId'='9007199254740995';
  assert jsonb_array_length(receipt->'matches')=20 and jsonb_array_length(historic->'matches')=20;
  assert jsonb_array_length(league)=3,league::text;
  assert league->0 @> '{"kind":"team-league","eventId":"99101","divisionName":"Fictional Premiership",
    "teamOne":["Fictional Partner","Fictional Alex"],"playerTeam":1,"winnerTeam":1,"sets":[[6,2],[6,4]]}'::jsonb;
  assert league->1 @> '{"kind":"club-league","eventId":"99104","roundLabel":"Round 1","playerTeam":1,"winnerTeam":2}'::jsonb;
  assert league->2 @> '{"kind":"club-league","eventId":"99105","roundLabel":"Round 3","playerTeam":1,"winnerTeam":2}'::jsonb;
  assert receipt->'matches'->0=league->0 and receipt->'matches'->3=historic->'matches'->0;
  assert (select count(*) from public.get_public_player_native_matches(9007199254740995))=20;
  assert public.get_public_native_club_league(99105) is null;
  assert public.get_public_cancelled_native_club_league(99105)#>'{rounds,0,number}'='3'::jsonb;
  assert public.get_public_cancelled_native_club_league(99106) is null;
  assert public.get_public_native_club_league(99107) is null and public.get_public_native_club_league(99108) is null;
  assert public.get_public_player_competition_results(9007199254741000) is null;
  assert jsonb_array_length(public.get_public_player_league_results(9007199254740997))=1;
  assert receipt::text !~ 'email|example\.test|homePlayerIds|awayPlayerIds|cancellation evidence';
end $public_results$;
reset role;

savepoint visibility_drift;
update public.calendar set event_status='private' where id=99101;
update public.calendar set is_visible=false where id=99105;
set local role authenticated;
do $$ begin
  assert public.get_public_player_league_results(9007199254740995) @> '[{"eventId":"99104"}]';
  assert jsonb_array_length(public.get_public_player_league_results(9007199254740995))=1;
  assert public.get_public_cancelled_native_club_league(99105) is null;
end $$;
rollback to visibility_drift;

rollback;
\echo Competition results rehearsal passed with tournament, Team League and ledger-backed Club League results.
