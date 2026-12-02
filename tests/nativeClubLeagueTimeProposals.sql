\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_native_club_time_proposals_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_native_club_time_proposals_test database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$ select nullif(current_setting('club_score.email',true),'') $$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and auth.email()<>'expired@example.invalid'
$$;
create function private.admin_module(text) returns boolean language sql stable as $$ select $1='calendar' and auth.email()='platform@example.invalid' $$;
create table public.organisations(id uuid primary key,status text);
create table public.organisation_members(organisation_id uuid,user_email text,role text);
create table public.calendar(
  id bigint primary key,organisation_id uuid,is_manual boolean default true,is_league boolean default true,
  is_weekly boolean default false,is_quick_event boolean default false,rankedin_id text,rankedin_url text,
  event_status text default 'active',is_visible boolean default true,sanction_status text default 'approved',
  registration_access text default 'public',start_date date default current_date,end_date date default current_date+10,
  registration_opens_at timestamptz,registration_closes_at timestamptz
);
create table public.players(id bigint primary key,name text,email text,approved boolean,account_type text);
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create table public.draws(event_id bigint,status text);
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202083000_native_team_league_registration.sql
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql
create function public.get_public_native_team_league_with_pools(p_event bigint) returns jsonb language sql stable as $$
  select public.get_public_native_team_league(p_event)
$$;
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql
\ir ../supabase/migrations/20261203000000_native_club_league.sql
\ir ../supabase/migrations/20261203050000_native_club_league_score_submissions.sql
\ir ../supabase/migrations/20261203060000_native_club_score_opponent_confirmation.sql
\ir ../supabase/migrations/20261203070000_native_club_league_time_proposals.sql

insert into public.organisations values
  ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
  ('aaaaaaaa-1111-4111-8111-111111111111','owner@example.invalid','owner'),
  ('aaaaaaaa-1111-4111-8111-111111111111','admin@example.invalid','admin'),
  ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
  ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar(id,organisation_id) select id,
  case when id=802 then 'bbbbbbbb-2222-4222-8222-222222222222'::uuid
    else 'aaaaaaaa-1111-4111-8111-111111111111'::uuid end from generate_series(801,808) id;
update public.calendar set registration_access='code' where id=803;
insert into public.players
  select n,'Fixture player '||n,'player-'||n||'@example.invalid',n<>11,'player' from generate_series(1,12) n;
create function public.fixture_club_score_setup() returns jsonb language sql as $$
  select jsonb_build_object('promoteCount',1,'pools',jsonb_agg(jsonb_build_object(
    'id',format('a0000000-0000-4000-8000-%s',lpad(i::text,12,'0')),'name','Pool '||i,
    'entries',(select jsonb_agg(jsonb_build_object(
      'id',format('b0000000-0000-4000-8000-%s',lpad(n::text,12,'0')),'playerIds',
      jsonb_build_array((2*n-1)::text,(2*n)::text)) order by n) from generate_series(case i when 1 then 1 else 4 end,case i when 1 then 3 else 5 end) n)) order by i))
  from generate_series(1,2) i
$$;
create table public.fixture_club_scores(event_id bigint,pool_index integer,fixture_id uuid,primary key(event_id,pool_index));
grant select on public.fixture_club_scores to authenticated;
create function public.fixture_club_score_match(p_event bigint,p_pool integer)
returns uuid language sql stable as $$ select fixture_id from public.fixture_club_scores where event_id=p_event and pool_index=p_pool $$;
create function pg_temp.expect_club_score_error(p_sql text,p_state text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state then return; end if;
    raise;
  end;
  raise exception 'Expected failure % for %',p_state,p_sql;
end $$;

-- Build the fixtures through the actual organiser rounds and publication lifecycle.
do $$declare event_id bigint; reviewed jsonb;
begin
  for event_id in 801..808 loop
    perform set_config('club_score.email','platform@example.invalid',true);
    perform public.manage_native_club_league(event_id,0,'save_setup',public.fixture_club_score_setup());
    reviewed:=public.manage_native_club_league(event_id,1,'generate');
    insert into public.fixture_club_scores
      select event_id,i,(reviewed->'rounds'->0->'pools'->i->'fixtures'->0->>'id')::uuid from generate_series(0,1) i;
    if event_id=801 then
      perform public.manage_native_club_league(event_id,2,'save_schedule',jsonb_build_object('fixtures',jsonb_build_array(
        jsonb_build_object('id',public.fixture_club_score_match(event_id,0),
          'startsAt',to_char(current_date,'YYYY-MM-DD')||'T10:00:00Z','court','Centre Court','durationMinutes',75))));
      perform public.manage_native_club_league(event_id,3,'publish');
    elsif event_id not in (803,804) then
      perform public.manage_native_club_league(event_id,2,'publish');
    end if;
  end loop;
end $$;

create function public.fixture_time(p_clock time,p_days integer default 0)
returns timestamptz language sql stable as $$
  select ((current_date+p_days)+p_clock) at time zone 'Africa/Johannesburg'
$$;
create function public.fixture_other_club_match(p_event bigint)
returns uuid language sql stable as $$
  select (public.get_public_native_club_league(p_event)#>>'{rounds,0,pools,0,fixtures,1,id}')::uuid
$$;

do $$begin
  assert (select relrowsecurity from pg_class where oid='private.native_club_time_proposals'::regclass);
  assert not has_table_privilege('authenticated','private.native_club_time_proposals','select');
  assert not has_table_privilege('service_role','private.native_club_time_proposals','update');
  assert not has_function_privilege('anon','public.get_my_native_club_time_proposals(bigint)','execute');
  assert not has_function_privilege('anon','public.save_my_native_club_time_proposal(bigint,uuid,integer,integer,text,timestamptz)','execute');
  assert not has_function_privilege('authenticated','private.native_club_time_player_fixtures(jsonb,bigint)','execute');
end $$;

begin;
set local role authenticated;
do $$declare
  match uuid:=public.fixture_club_score_match(801,0);
  other_pool uuid:=public.fixture_club_score_match(801,1);
  shared_player uuid:=public.fixture_other_club_match(801);
  official jsonb:=public.get_public_native_club_league(801);
  booked_fixture jsonb:=official#>'{rounds,0,pools,0,fixtures,0}';
  original_stamp timestamptz:=(booked_fixture->>'startsAt')::timestamptz;
  proposed timestamptz:=public.fixture_time('15:00'); counter_time timestamptz:=public.fixture_time('16:00');
  receipt jsonb; proposal jsonb; ours jsonb;
begin
  perform set_config('club_score.email','expired@example.invalid',true);
  perform pg_temp.expect_club_score_error('select public.get_my_native_club_time_proposals(801)','42501');
  perform set_config('club_score.email','player-11@example.invalid',true);
  assert public.get_my_native_club_time_proposals(801)='{"eventId":"801","round":null,"seasonRevision":0,"fixtures":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,0,4,%L,%L)',
    match,'propose',proposed),'42501');
  perform set_config('club_score.email','player-1@example.invalid',true);
  ours:=public.get_my_native_club_time_proposals(801);
  assert ours->'round'='1'::jsonb and ours->'seasonRevision'='4'::jsonb and jsonb_array_length(ours->'fixtures')=2;
  assert ours->'fixtures' @> jsonb_build_array(jsonb_build_object('fixtureId',match,'revision',0,'proposal',null));
  assert public.get_my_native_club_time_proposals(803)='{"eventId":"803","round":null,"seasonRevision":0,"fixtures":[]}'::jsonb;
  assert public.get_my_native_club_time_proposals(804)='{"eventId":"804","round":null,"seasonRevision":0,"fixtures":[]}'::jsonb;
  begin
    perform public.save_my_native_club_time_proposal(801,match,0,4,'propose',public.fixture_time('23:59',-1));
    raise exception 'Expected the before-event date to be rejected';
  exception when invalid_parameter_value then
    assert sqlerrm='Choose a date within this Club League event.';
  end;
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,0,4,%L,%L)',
    match,'propose',public.fixture_time('00:00',11)),'22023');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,0,4,%L,%L)',
    match,'propose','infinity'),'22023');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,0,3,%L,%L)',
    match,'propose',proposed),'40001');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(802,%L,0,3,%L,%L)',
    match,'propose',proposed),'42501');
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,0,4,%L,%L)',
    other_pool,'propose',proposed),'42501');
  receipt:=public.save_my_native_club_time_proposal(801,match,0,4,'propose',proposed);
  assert receipt->'seasonRevision'='4'::jsonb and receipt->'eventId'='"801"'::jsonb
    and receipt#>'{proposal,revision}'='1'::jsonb and receipt#>'{proposal,fromMySide}'='true'::jsonb
    and (receipt#>>'{proposal,startsAt}')::timestamptz=proposed;
  assert public.get_public_native_club_league(801)=official;

  perform set_config('club_score.email','player-2@example.invalid',true);
  assert public.get_my_native_club_time_proposals(801)#>'{fixtures,0,proposal,fromMySide}'='true'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,1,4,%L,null)',
    match,'agree'),'42501');
  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_time_proposals(801)#>'{fixtures,0,proposal,fromMySide}'='false'::jsonb;
  receipt:=public.save_my_native_club_time_proposal(801,match,1,4,'propose',counter_time);
  assert receipt#>>'{proposal,status}'='pending' and receipt#>'{proposal,revision}'='2'::jsonb;
  perform set_config('club_score.email','player-1@example.invalid',true);
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,1,4,%L,null)',
    match,'agree'),'40001');
  receipt:=public.save_my_native_club_time_proposal(801,match,2,4,'agree',null);
  assert receipt#>>'{proposal,status}'='agreed' and receipt#>'{proposal,revision}'='3'::jsonb
    and receipt#>'{proposal,fromMySide}'='false'::jsonb and (receipt#>>'{proposal,startsAt}')::timestamptz=counter_time;

  -- Party-specific details never enter confirmed bookings or the public view.
  assert public.get_public_native_club_league(801)=official;
  perform pg_temp.expect_club_score_error('select public.get_native_club_time_proposals(801)','42501');
  perform pg_temp.expect_club_score_error(format('select public.book_native_club_time_proposal(801,%L,3,4,%L,%L,60)',
    match,counter_time,'Centre Court'),'42501');
  perform set_config('club_score.email','player-7@example.invalid',true);
  assert public.get_my_native_club_time_proposals(801)#>'{fixtures,0,proposal}'='null'::jsonb;
  perform public.save_my_native_club_time_proposal(801,other_pool,0,4,'propose',public.fixture_time('12:30'));
  perform set_config('club_score.email','player-1@example.invalid',true);
  perform public.save_my_native_club_time_proposal(801,shared_player,0,4,'propose',public.fixture_time('12:30'));
  perform set_config('club_score.email','foreign@example.invalid',true);
  perform pg_temp.expect_club_score_error('select public.get_native_club_time_proposals(801)','42501');
  perform set_config('club_score.email','owner@example.invalid',true);
  proposal:=public.get_native_club_time_proposals(801);
  assert proposal->'seasonRevision'='4'::jsonb and jsonb_array_length(proposal->'proposals')=3;
  assert proposal->'proposals' @> jsonb_build_array(jsonb_build_object('fixtureId',match,'revision',3,'status','agreed','side','away'));
  assert proposal::text not like '%Fixture player%' and proposal::text not like '%@example%';
  perform pg_temp.expect_club_score_error(format('select public.book_native_club_time_proposal(801,%L,1,4,%L,%L,60)',
    other_pool,public.fixture_time('12:30'),'centre  court'),'P0001');
  perform pg_temp.expect_club_score_error(format('select public.book_native_club_time_proposal(801,%L,1,4,%L,%L,60)',
    shared_player,public.fixture_time('12:30'),'Court 2'),'P0001');
  perform pg_temp.expect_club_score_error(format('select public.book_native_club_time_proposal(801,%L,1,4,%L,%L,60)',
    other_pool,public.fixture_time('23:30',10),'Court 2'),'P0001');
  assert public.get_native_club_time_proposals(801)=proposal and public.get_public_native_club_league(801)=official;

  -- Organiser can close the agreed proposal with the identical existing booking.
  receipt:=public.book_native_club_time_proposal(801,match,3,4,original_stamp,'Centre Court',75);
  assert receipt->'seasonRevision'='4'::jsonb and receipt->'proposalRevision'='4'::jsonb
    and receipt->'durationMinutes'='75'::jsonb and receipt->>'court'='Centre Court';
  assert public.get_public_native_club_league(801)=official;
  -- Organiser can also adjust and book a pending proposal.
  receipt:=public.book_native_club_time_proposal(801,other_pool,1,4,proposed,'Centre Court',60);
  assert receipt->'seasonRevision'='5'::jsonb and receipt->'proposalRevision'='2'::jsonb
    and (receipt->>'startsAt')::timestamptz=proposed;
  assert public.get_public_native_club_league(801)#>'{rounds,0,pools,1,fixtures,0}' @> (receipt-array['eventId','round','seasonRevision','fixtureId','proposalRevision']);
  assert public.get_public_native_club_league(801)#>'{rounds,0,pools,0,fixtures,0}'=booked_fixture;
  -- Other fixtures keep their proposals across an unrelated booking.
  assert public.get_native_club_time_proposals(801)->'proposals' @> jsonb_build_array(jsonb_build_object('fixtureId',shared_player,'revision',1));
  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_time_proposals(801)->'fixtures'
    @> jsonb_build_array(jsonb_build_object('fixtureId',match,'revision',4,'proposal',null));
  perform public.save_my_native_club_time_proposal(801,match,4,5,'propose',counter_time);
  perform set_config('club_score.email','owner@example.invalid',true);
  perform public.manage_native_club_league(801,5,'save_schedule',jsonb_build_object('fixtures',jsonb_build_array(
    jsonb_build_object('id',match,'startsAt','null'::jsonb,'court','null'::jsonb,'durationMinutes','null'::jsonb))));
  perform public.manage_native_club_league(801,6,'save_schedule',jsonb_build_object('fixtures',jsonb_build_array(
    jsonb_build_object('id',match,'startsAt',booked_fixture->'startsAt','court','Centre Court','durationMinutes',75))));
  assert public.get_public_native_club_league(801)#>'{rounds,0,pools,0,fixtures,0}'=booked_fixture;
  assert not (public.get_native_club_time_proposals(801)->'proposals' @> jsonb_build_array(jsonb_build_object('fixtureId',match)));
  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_time_proposals(801)->'fixtures'
    @> jsonb_build_array(jsonb_build_object('fixtureId',match,'revision',5,'proposal',null));
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(801,%L,5,7,%L,null)',
    match,'agree'),'40001');
  receipt:=public.save_my_native_club_time_proposal(801,match,5,7,'propose',counter_time);
  assert receipt#>'{proposal,revision}'='6'::jsonb;
  perform set_config('club_score.email','owner@example.invalid',true);
  perform public.manage_native_club_league(801,7,'save_result',jsonb_build_object('fixtureId',match,'sets','[[6,1],[6,2]]'::jsonb));
  perform pg_temp.expect_club_score_error(format('select public.book_native_club_time_proposal(801,%L,6,8,%L,%L,60)',
    match,counter_time,'Court 2'),'40001');
  perform public.manage_native_club_league(801,8,'complete','{"allowUnplayed":true}');
  perform public.manage_native_club_league(801,9,'next_round');
  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_time_proposals(801)='{"eventId":"801","round":null,"seasonRevision":0,"fixtures":[]}'::jsonb;
end $$;

reset role;
update public.calendar set is_visible=false where id=806;
set local role authenticated;
do $$begin
  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_time_proposals(806)='{"eventId":"806","round":null,"seasonRevision":0,"fixtures":[]}'::jsonb;
  perform pg_temp.expect_club_score_error(format('select public.save_my_native_club_time_proposal(806,%L,0,3,%L,%L)',
    public.fixture_club_score_match(806,0),'propose',public.fixture_time('13:00')),'42501');
end $$;
rollback;

-- Two sides race to propose the first time. Both review revision 0.
create extension if not exists dblink;
create function public.fixture_propose_club_time() returns text language plpgsql as $$
begin
  return public.save_my_native_club_time_proposal(805,public.fixture_club_score_match(805,0),0,3,
    'propose',public.fixture_time('13:00'))#>>'{proposal,revision}';
exception when serialization_failure then return sqlstate;
end $$;
create function public.fixture_agree_club_time() returns text language plpgsql as $$
begin
  return public.save_my_native_club_time_proposal(805,public.fixture_club_score_match(805,0),1,3,'agree',null)#>>'{proposal,revision}';
exception when serialization_failure then return sqlstate;
end $$;
do $$declare conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
  split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  leader text:='time_proposer'; follower text:='time_counter'; follower_pid integer; blocked boolean:=false;
begin
  perform dblink_connect(leader,conn);
  perform dblink_connect(follower,conn);
  select pid into follower_pid from dblink(follower,'select pg_backend_pid()') t(pid integer);
  perform dblink_exec(leader,'begin');
  perform dblink_exec(leader,'set local role authenticated');
  perform dblink_exec(leader,'set local club_score.email=''player-1@example.invalid''');
  assert (select revision from dblink(leader,'select public.fixture_propose_club_time()') t(revision text))='1';
  perform dblink_exec(follower,'set role authenticated');
  perform dblink_exec(follower,'set club_score.email=''player-3@example.invalid''');
  assert dblink_send_query(follower,'select public.fixture_propose_club_time()')=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit; end if;
    perform pg_sleep(0.01);
  end loop;
  assert blocked,'Concurrent counterproposal did not wait for the Calendar lock';
  perform dblink_exec(leader,'commit');
  assert (select revision from dblink_get_result(follower) t(revision text))='40001';
  assert (select count(*)=1 and min(revision)=1 and min(side)='home' from private.native_club_time_proposals where event_id=805);
  assert public.get_public_native_club_league(805)->'revision'='3'::jsonb;

  -- An organiser's validated booking wins over an opposing agreement in flight.
  perform revision from dblink_get_result(follower) t(revision text);
  perform dblink_exec(leader,'begin');
  perform dblink_exec(leader,'set local role authenticated');
  perform dblink_exec(leader,'set local club_score.email=''owner@example.invalid''');
  assert (select revision from dblink(leader,$q$
    select public.book_native_club_time_proposal(805,public.fixture_club_score_match(805,0),1,3,
      public.fixture_time('14:00'),'Court 2',60)->>'seasonRevision'
  $q$) t(revision text))='4';
  assert dblink_send_query(follower,'select public.fixture_agree_club_time()')=1;
  blocked:=false;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit; end if;
    perform pg_sleep(0.01);
  end loop;
  assert blocked,'Concurrent agreement did not wait for the Calendar lock';
  perform dblink_exec(leader,'commit');
  assert (select revision from dblink_get_result(follower) t(revision text))='40001';
  assert (select count(*)=1 and min(revision)=2 and min(status)='closed' from private.native_club_time_proposals where event_id=805);
  assert public.get_public_native_club_league(805)->'revision'='4'::jsonb;
  assert (public.get_public_native_club_league(805)#>>'{rounds,0,pools,0,fixtures,0,startsAt}')::timestamptz=public.fixture_time('14:00');
  perform dblink_disconnect(leader);
  perform dblink_disconnect(follower);
end $$;
select 'Native Club League time proposals passed';
