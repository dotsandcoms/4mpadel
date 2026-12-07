-- Included inside the disposable completed-match transaction.
alter table public.calendar add column is_league boolean default false,
  add column is_weekly boolean default false,add column is_quick_event boolean default false;
alter table public.players add column approved boolean default true,add column account_type text default 'player';
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202080000_native_team_league_captain_lineups.sql
\ir ../supabase/migrations/20261202110000_native_team_league_pools.sql
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql
\ir ../supabase/migrations/20261203000000_native_club_league.sql
\ir ../supabase/migrations/20261203020000_native_club_league_player_calendar.sql
-- The cancellation reader uses only these ledger columns. Its co-deployed fee
-- function keeps a typed fee variable, and is outside this readback fixture.
create table private.native_league_cancellations(event_id bigint,league_kind text,round_number integer);
create table private.native_club_league_fees(id uuid);
\ir ../supabase/migrations/20261203100300_native_club_league_cancellation_readback.sql
\ir ../supabase/migrations/20261207070625_public_player_native_league_results.sql

insert into public.calendar(id,event_name,start_date,end_date,is_league,event_status,is_visible,registration_access,sanction_status)
values (2001,'Fixture Team League',date '2026-12-01',date '2026-12-08',true,'active',true,'public','approved'),
       (2002,'Private Team League',date '2026-12-03',date '2026-12-08',true,'active',true,'code','approved'),
       (2003,'Fixture Club League',date '2026-12-01',date '2026-12-08',true,'active',true,'public','approved'),
       (2004,'Closed Club League',date '2026-12-01',date '2026-12-08',true,'cancelled',true,'public','approved'),
       (2005,'Unreleased Team League',date '2026-12-03',date '2026-12-08',true,'active',true,'public','approved');

with saved as (
  select '[{"id":"70000000-0000-4000-8000-000000000001","name":"East","poolId":"80000000-0000-4000-8000-000000000001",
      "players":[{"id":"9007199254740995","name":"A same-name player"},{"id":"3","name":"First partner"},
        {"id":"4","name":"A same-name player"},{"id":"5","name":"Extra player"}]},
    {"id":"70000000-0000-4000-8000-000000000002","name":"West","poolId":"80000000-0000-4000-8000-000000000001",
      "players":[{"id":"2","name":"First opponent"},{"id":"6","name":"Second opponent"}]}]'::jsonb teams,
    '[{"id":"80000000-0000-4000-8000-000000000001","name":"Premiership"}]'::jsonb pools,
    '[{"id":"90000000-0000-4000-8000-000000000001","round":1,"startsAt":"2026-12-03T19:00:00Z",
      "poolId":"80000000-0000-4000-8000-000000000001","homeTeamId":"70000000-0000-4000-8000-000000000001",
      "awayTeamId":"70000000-0000-4000-8000-000000000002","games":[]}]'::jsonb fixtures,
    '{"fixtureId":"90000000-0000-4000-8000-000000000001","games":[
      {"homePlayerIds":["3","9007199254740995"],"awayPlayerIds":["2","6"],"sets":[[6,2],[6,4]]},
      {"homePlayerIds":["4","5"],"awayPlayerIds":["2","6"],"sets":[[2,6],[4,6]]},
      {"homePlayerIds":["9007199254740995","3"],"awayPlayerIds":["2","6"],"sets":[[0,6],[4,6]]}]}'::jsonb score
)
insert into private.native_team_leagues(event_id,state,teams,pools,rules,fixtures)
select id,case when id=2005 then 'draft' else 'published' end,teams,pools,
  '{"gamesPerFixture":3,"winPoints":2,"drawPoints":1,"lossPoints":0}',
  private.native_team_league_result(fixtures,teams,3,score)
from saved cross join unnest(array[2001,2002,2005]) id;

create function pg_temp.league_result_round(p_number integer,p_state text,p_date text)
returns jsonb language sql stable as $$
  select jsonb_build_object('number',p_number,'state',p_state,'pools',private.native_club_league_result(
    jsonb_build_array(jsonb_build_object('id',pg_temp.completed_id(41,p_number),'name','Club pool',
      'entries','[{"id":"first","name":"Past player","players":[{"id":"9007199254740995","name":"Exact player"}]},
        {"id":"second","name":"Opponent","players":[{"id":"2","name":"First opponent"}]}]'::jsonb,
      'fixtures',jsonb_build_array(jsonb_build_object('id',pg_temp.completed_id(42,p_number),
        'homeId','first','awayId','second','status','unplayed','startsAt',p_date)))),
    pg_temp.completed_id(42,p_number)::text,'[[4,6],[6,1],[6,10]]'))
$$;
insert into private.native_club_leagues(event_id,revision,promote_count,rounds,published_revision,published_promote_count)
values (2003,1,0,jsonb_build_array(pg_temp.league_result_round(1,'published',null),
    pg_temp.league_result_round(2,'draft','2026-12-02T09:00:00Z')),1,0),
  (2004,2,0,jsonb_build_array(pg_temp.league_result_round(3,'completed','2026-12-01T19:00:00Z'),
    pg_temp.league_result_round(4,'completed','2026-12-02T19:00:00Z')),2,0);
insert into private.native_league_cancellations values (2004,'club',4);

do $$begin
  assert not (select prosecdef from pg_proc where oid='public.get_public_player_competition_results(bigint)'::regprocedure);
  assert not has_function_privilege('service_role','public.get_public_player_competition_results(bigint)','execute');
  assert not has_function_privilege('anon','private.public_league_result_names(jsonb,jsonb)','execute');
  assert not has_table_privilege('anon','private.native_team_leagues','select');
end $$;

set local role anon;
do $$declare league jsonb:=public.get_public_player_league_results(9007199254740995);
  all_results jsonb:=public.get_public_player_competition_results(9007199254740995);
begin
  assert jsonb_array_length(league)=4,league::text;
  assert league->0 @> '{"id":"90000000-0000-4000-8000-000000000001:1","fixtureId":"90000000-0000-4000-8000-000000000001",
    "kind":"team-league","eventId":"2001","divisionName":"Premiership","teamOne":["First partner","A same-name player"],
    "playerTeam":1,"winnerTeam":1,"sets":[[6,2],[6,4]]}'::jsonb,league::text;
  assert league->1 @> '{"roundLabel":"Round 1 · Game 3","playerTeam":1,"winnerTeam":2}'::jsonb;
  assert league->2 @> '{"kind":"club-league","eventId":"2004","roundLabel":"Round 3","winnerTeam":2}'::jsonb;
  assert league->3 @> '{"kind":"club-league","eventId":"2003","roundLabel":"Round 1","playedAt":null,"winnerTeam":2}'::jsonb;
  assert league::text !~ 'email|homePlayerIds|awayPlayerIds|example\.invalid';
  assert public.get_public_player_league_results(5)='[]'::jsonb and public.get_public_player_competition_results(5) is null;
  assert jsonb_array_length(all_results->'matches')=20;
  assert all_results#>>'{matches,0,kind}'='team-league';
  assert all_results#>>'{matches,3,kind}' is null;
  assert public.get_public_player_completed_matches(9007199254740995)#>>'{matches,0,kind}' is null;
  assert jsonb_array_length(public.get_public_player_league_results(4))=1;
end $$;
reset role;

update public.calendar set event_status='draft' where id=2001;
update public.calendar set is_visible=false where id=2004;
set local role authenticated;
do $$begin
  assert jsonb_array_length(public.get_public_player_league_results(9007199254740995))=1;
  assert public.get_public_player_league_results(9007199254740995)#>>'{0,eventId}'='2003';
end $$;
reset role;
