\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_public_player_upcoming_fixtures_test' or to_regprocedure('public.get_public_player_upcoming_fixtures(bigint)') is not null then
    raise exception 'Use the empty disposable fourm_public_player_upcoming_fixtures_test database';
  end if;
end $$;
begin;
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
grant usage on schema auth to authenticated;
create function auth.email() returns text language sql stable as $$ select nullif(current_setting('pool_test.email',true),'') $$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and auth.email()<>'expired@example.invalid'
$$;
create function private.admin_module(text) returns boolean language sql stable as $$
  select $1='calendar' and auth.email()='platform@example.invalid'
$$;
create function private.require_broadcast_admin() returns void language plpgsql as $$
begin
  if auth.email() is distinct from 'platform@example.invalid' then raise insufficient_privilege; end if;
end $$;
create table public.organisations (id uuid primary key,status text);
create table public.organisation_members (organisation_id uuid,user_email text,role text);
create table public.calendar (
  id bigint primary key, organisation_id uuid,is_manual boolean,is_league boolean,event_status text,
  is_visible boolean,sanction_status text,registration_access text,start_date date,end_date date,
  is_weekly boolean,is_quick_event boolean,registration_opens_at timestamptz,registration_closes_at timestamptz,
  event_name text, venue text, rankedin_id text
);
create table public.players (id bigint primary key,name text,email text,approved boolean,account_type text,notification_prefs jsonb,listed boolean);
create view public.players_public as select id,name,approved,account_type from public.players where approved and listed;
create table public.event_registrations(event_id bigint,division_id uuid,status text,payment_status text,email text,partner_email text,partner_name text,
  id uuid primary key,player_id bigint,partner_registration_id uuid);
create table public.tournament_participants(event_id bigint,email text);
create table public.player_push_tokens(email text,token_kind text);
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261201160517_include_native_team_league_push_audience.sql
\ir ../supabase/migrations/20261202080000_native_team_league_captain_lineups.sql
\ir ../supabase/migrations/20261202083000_native_team_league_registration.sql
\ir ../supabase/migrations/20261202100000_native_team_league_draft_rosters.sql
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql

\ir ../supabase/migrations/20261202110000_native_team_league_pools.sql
\ir ../supabase/migrations/20261204104311_native_team_league_published_fixture_moves.sql

create table public.tournament_divisions(id uuid primary key,event_id bigint,name text,is_active boolean,cancelled_at timestamptz);
create table public.draws(id uuid primary key,event_id bigint,division_id uuid,format text,status text,draw_kind text,scoring_rules jsonb);
create table public.draw_entries(
  id uuid primary key,draw_id uuid,status text,player_one_id bigint,player_two_id bigint,player_one_name text,player_two_name text
);
create table public.draw_matches(
  id uuid primary key,draw_id uuid,round_label text,status text,entry_one_id uuid,entry_two_id uuid,
  winner_entry_id uuid,result_type text,scheduled_start timestamptz,scheduled_end timestamptz,court_name text,americano_fixture_key text
);
create table public.tournament_schedules(
  event_id bigint primary key,status text,assignments jsonb,published_assignments jsonb,published_revision integer
);
alter table public.tournament_schedules enable row level security;
revoke all on public.tournament_schedules from public,anon,authenticated,service_role;
\ir ../supabase/migrations/20261202160000_public_player_upcoming_fixtures.sql

insert into public.players(id,name,email,approved,account_type,listed) values
  (1,'Equal Label','athlete@example.invalid',true,'player',true),
  (2,'Other Side','opponent@example.invalid',true,'player',true),
  (3,'Equal Label','distinct@example.invalid',true,'player',true),
  (4,'Hidden','hidden@example.invalid',true,'player',false),
  (5,'Unapproved','unapproved@example.invalid',false,'player',true),
  (6,'Coach','coach@example.invalid',true,'coach',true),
  (7,'No fixtures','empty@example.invalid',true,'player',true);
insert into public.calendar(id,is_manual,is_league,event_status,is_visible,sanction_status,registration_access,
  start_date,end_date,is_weekly,is_quick_event,event_name,venue,rankedin_id)
select n,true,n>=521,'active',true,'approved','public',current_date,current_date+20,false,false,
  'Fixture Event '||n,'Public Venue',case when n=501 then '75314' when n=521 then '940' end
from generate_series(501,527) n;
update public.calendar set is_visible=false where id in (504,522);
update public.calendar set registration_access='code' where id in (505,523);
update public.calendar set sanction_status='pending' where id=506;
update public.calendar set event_status='cancelled' where id in (507,526);
update public.calendar set is_quick_event=true where id=527;

create function pg_temp.fixture_id(p_group integer,p_number integer) returns uuid language sql immutable as $$
  select format('%s-0000-4000-8000-%s',lpad(p_group::text,8,'0'),lpad(p_number::text,12,'0'))::uuid
$$;
create function pg_temp.fixture_time(p_offset interval) returns timestamptz language sql stable as $$ select now()+p_offset $$;
create function pg_temp.stamp(p_time timestamptz) returns text language sql immutable as $$
  select to_char(p_time at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;

insert into public.tournament_divisions
select pg_temp.fixture_id(1,n),n,'Men Open',n<>509,case when n=510 then now() end from generate_series(501,512) n;
insert into public.draws
select pg_temp.fixture_id(2,n),n,pg_temp.fixture_id(1,n),case when n=512 then 'group_only' else 'knockout' end,
  case when n=508 then 'draft' when n=511 then 'completed' else 'published' end,'main' from generate_series(501,512) n;
insert into public.draws values(pg_temp.fixture_id(5,501),501,pg_temp.fixture_id(1,501),'knockout','in_progress','silver');

insert into public.draw_entries
select pg_temp.fixture_id(3,n*2),pg_temp.fixture_id(2,n),'active',case when n=502 then 2 when n=512 then 3 else 1 end,
  null,'Equal Label',null from generate_series(501,512) n
union all
select pg_temp.fixture_id(3,n*2+1),pg_temp.fixture_id(2,n),'active',case when n=502 then 3 else 2 end,
  case when n=502 then 1 end,'Other Side',case when n=502 then 'Actual Partner Name' end from generate_series(501,512) n;
insert into public.draw_entries values
  (pg_temp.fixture_id(6,1),pg_temp.fixture_id(5,501),'active',1,null,'Equal Label',null),
  (pg_temp.fixture_id(6,2),pg_temp.fixture_id(5,501),'active',2,null,'Silver Opponent',null),
  (pg_temp.fixture_id(3,9990),pg_temp.fixture_id(2,502),'withdrawn',2,null,'Withdrawn Opponent',null),
  (pg_temp.fixture_id(3,9991),pg_temp.fixture_id(2,502),'active',1,null,'Duplicate Player',null);

insert into public.draw_matches
select pg_temp.fixture_id(4,n),pg_temp.fixture_id(2,n),'Quarter-finals',case when n=501 then 'pending' else 'scheduled' end,
  pg_temp.fixture_id(3,n*2),pg_temp.fixture_id(3,n*2+1),null,null,
  pg_temp.fixture_time(case when n=501 then interval '12 hours' else interval '1 hour' end),
  pg_temp.fixture_time(case when n=501 then interval '13 hours' else interval '2 hours' end),
  case when n=501 then 'Unreleased match-row note' else 'Legacy Court' end
from generate_series(501,512) n;
insert into public.draw_matches values
  (pg_temp.fixture_id(4,513),pg_temp.fixture_id(5,501),'Silver final','in_progress',pg_temp.fixture_id(6,1),pg_temp.fixture_id(6,2),null,null,
    pg_temp.fixture_time('5 hours'),pg_temp.fixture_time('6 hours'),'Unreleased match-row note');

insert into public.draw_matches
select pg_temp.fixture_id(4,n),pg_temp.fixture_id(2,502),'Exclusion',status,one,two,winner,kind,start_at,null,court
from (values
  (601,'completed',pg_temp.fixture_id(3,1004),pg_temp.fixture_id(3,1005),pg_temp.fixture_id(3,1005),'played',pg_temp.fixture_time('1 hour'),'Court 1'),
  (602,'walkover',pg_temp.fixture_id(3,1004),pg_temp.fixture_id(3,1005),pg_temp.fixture_id(3,1005),'walkover',pg_temp.fixture_time('1 hour'),'Court 1'),
  (603,'cancelled',pg_temp.fixture_id(3,1004),pg_temp.fixture_id(3,1005),null,'cancelled',pg_temp.fixture_time('1 hour'),'Court 1'),
  (604,'scheduled',null,pg_temp.fixture_id(3,1005),null,null,pg_temp.fixture_time('1 hour'),'Court 1'),
  (605,'scheduled',pg_temp.fixture_id(3,1005),pg_temp.fixture_id(3,9990),null,null,pg_temp.fixture_time('1 hour'),'Court 1'),
  (606,'scheduled',pg_temp.fixture_id(3,1005),pg_temp.fixture_id(3,9991),null,null,pg_temp.fixture_time('1 hour'),'Court 1'),
  (607,'scheduled',pg_temp.fixture_id(3,1005),pg_temp.fixture_id(3,1024),null,null,pg_temp.fixture_time('1 hour'),'Court 1'),
  (608,'scheduled',pg_temp.fixture_id(3,1004),pg_temp.fixture_id(3,1005),null,null,pg_temp.fixture_time('-3 hours'),'Court 1'),
  (609,'scheduled',pg_temp.fixture_id(3,1004),pg_temp.fixture_id(3,1005),null,null,pg_temp.fixture_time('1 hour'),null),
  (610,'scheduled',pg_temp.fixture_id(3,1004),pg_temp.fixture_id(3,1005),null,null,'infinity'::timestamptz,'Court 1')
) variants(n,status,one,two,winner,kind,start_at,court);

create function pg_temp.upcoming_booking(p_start interval,p_court text) returns jsonb language sql stable as $$
  select jsonb_build_object('scheduled_start',pg_temp.stamp(pg_temp.fixture_time(p_start)),
    'scheduled_end',pg_temp.stamp(pg_temp.fixture_time(p_start+interval '1 hour')),'court_name',p_court)
$$;
insert into public.tournament_schedules values
  (501,'draft',jsonb_build_object(pg_temp.fixture_id(4,501)::text,pg_temp.upcoming_booking('24 hours','Private Draft Court')),
    jsonb_build_object(pg_temp.fixture_id(4,501)::text,pg_temp.upcoming_booking('1 hour','Published Court'),
      pg_temp.fixture_id(4,513)::text,pg_temp.upcoming_booking('-1 hour','Silver Court')),
    4),
  (503,'draft',jsonb_build_object(pg_temp.fixture_id(4,503)::text,pg_temp.upcoming_booking('1 hour','Unreleased Court')),'{}',null);
-- A removed booking still present in the legacy match row cannot become public again.
insert into public.draw_matches values (pg_temp.fixture_id(4,514),pg_temp.fixture_id(2,501),'Removed booking','scheduled',
  pg_temp.fixture_id(3,1002),pg_temp.fixture_id(3,1003),null,null,pg_temp.fixture_time('1 hour'),pg_temp.fixture_time('2 hours'),'Old Court');

create function pg_temp.league_fixture(
  p_id integer,p_round integer,p_start interval,p_court text,p_games jsonb default '[]'
) returns jsonb language sql stable as $$
  select jsonb_build_object('id',pg_temp.fixture_id(8,p_id),'round',p_round,'startsAt',pg_temp.stamp(pg_temp.fixture_time(p_start)),
    'court',p_court,'homeTeamId',pg_temp.fixture_id(7,1),'awayTeamId',pg_temp.fixture_id(7,2),'games',p_games,
    'poolId',pg_temp.fixture_id(9,1),'durationMinutes',60)
$$;
insert into private.native_team_leagues(event_id,state,revision,teams,rules,pools,fixtures)
select n,case when n=524 then 'draft' when n=525 then 'completed' else 'published' end,4,
  jsonb_build_array(
    jsonb_build_object('id',pg_temp.fixture_id(7,1),'name','Home Club','captainId','2','players','[{"id":"2","name":"Other Side"},{"id":"3","name":"Equal Label"}]'::jsonb),
    jsonb_build_object('id',pg_temp.fixture_id(7,2),'name','Away Club','captainId','1','players','[{"id":"1","name":"Equal Label"},{"id":"7","name":"No fixtures"}]'::jsonb)
  ),'{"gamesPerFixture":1,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb,
  jsonb_build_array(jsonb_build_object('id',pg_temp.fixture_id(9,1),'name','Pool A')),
  case when n=521 then jsonb_build_array(
      pg_temp.league_fixture(521,1,'-30 minutes','Court League'),
      pg_temp.league_fixture(531,2,'4 hours',null),
      pg_temp.league_fixture(532,3,null,'Unscheduled Court'),
      pg_temp.league_fixture(533,4,'4 hours','Scored Court','[{"homePlayerIds":["2","3"],"awayPlayerIds":["1","7"],"sets":[[6,3],[6,2]]}]'),
      pg_temp.league_fixture(534,5,'-4 hours','Expired Court'))
    else jsonb_build_array(pg_temp.league_fixture(n,1,'1 hour','Nonpublic Court')) end
from generate_series(521,527) n;
insert into private.native_team_league_lineups(event_id,fixture_id,team_id,pairs)
values(521,pg_temp.fixture_id(8,521),pg_temp.fixture_id(7,2),'[["7","1"]]');

do $$begin
  if has_table_privilege('anon','public.tournament_schedules','SELECT')
    or has_table_privilege('authenticated','private.native_team_league_lineups','SELECT')
    or has_function_privilege('anon','private.public_fixture_timestamp(text)','EXECUTE')
    or has_function_privilege('service_role','public.get_public_player_upcoming_fixtures(bigint)','EXECUTE')
    or not has_function_privilege('anon','public.get_public_player_upcoming_fixtures(bigint)','EXECUTE') then
    raise exception 'Public schedule reader changes private table or helper grants';
  end if;
end $$;

set local role anon;
set local timezone='Africa/Johannesburg';
do $$
declare feed jsonb:=public.get_public_player_upcoming_fixtures(1); ids text[];
begin
  select array_agg(value->>'id' order by ordinality) into ids from jsonb_array_elements(feed->'fixtures') with ordinality;
  if feed->>'playerId' is distinct from '1' or ids is distinct from array[
    pg_temp.fixture_id(4,513)::text,pg_temp.fixture_id(8,521)::text,pg_temp.fixture_id(4,501)::text,pg_temp.fixture_id(4,502)::text
  ] then raise exception 'Player fixture exclusions, cutoffs, sort or event scope are incorrect: %',feed; end if;
  if feed#>'{fixtures,2}' is distinct from jsonb_build_object(
    'id',pg_temp.fixture_id(4,501),'kind','tournament','eventId','501','providerEventId','75314','eventName','Fixture Event 501',
    'divisionName','Men Open','roundLabel','Quarter-finals','startsAt',pg_temp.stamp(pg_temp.fixture_time('1 hour')),
    'status','scheduled','court','Published Court','venue','Public Venue','teamOne',jsonb_build_array('Equal Label'),
    'teamTwo',jsonb_build_array('Other Side'),'playerTeam',1)
    or feed#>>'{fixtures,0,status}' is distinct from 'live'
    or feed#>>'{fixtures,0,roundLabel}' is distinct from 'Silver final'
    or feed#>'{fixtures,3,playerTeam}' is distinct from '2'::jsonb
    or feed#>'{fixtures,3,teamTwo}' is distinct from '["Other Side","Actual Partner Name"]'::jsonb
    or feed#>'{fixtures,3}' ? 'providerEventId' then
    raise exception 'Timetable release, linked plate, frozen partner or provider scope is incorrect';
  end if;
  if feed#>'{fixtures,1}' is distinct from jsonb_build_object(
    'id',pg_temp.fixture_id(8,521),'kind','league','eventId','521','providerEventId','940','eventName','Fixture Event 521',
    'divisionName','Pool A','roundLabel','Team fixture · Round 1','startsAt',pg_temp.stamp(pg_temp.fixture_time('-30 minutes')),
    'status','scheduled','court','Court League','venue','Public Venue','teamOne',jsonb_build_array('Home Club'),
    'teamTwo',jsonb_build_array('Away Club'),'playerTeam',2)
    or feed::text like '%Unreleased%' or feed::text like '%Private Draft%' or feed::text like '%"pairs"%'
    or public.get_public_player_upcoming_fixtures(3)->'fixtures' @> jsonb_build_array(jsonb_build_object('id',pg_temp.fixture_id(4,501))) then
    raise exception 'League side, exact same-name profile or proposal privacy is incorrect';
  end if;
  if public.get_public_player_upcoming_fixtures(4) is not null or public.get_public_player_upcoming_fixtures(5) is not null
    or public.get_public_player_upcoming_fixtures(6) is not null or public.get_public_player_upcoming_fixtures(999) is not null
    or public.get_public_player_upcoming_fixtures(-1) is not null or public.get_public_player_upcoming_fixtures(null) is not null then
    raise exception 'A restricted, unknown or invalid 4M profile received a receipt';
  end if;
end $$;
reset role;

savepoint team_move_agenda;
update public.calendar set is_quick_event=false where id=527;
set local role authenticated;
select set_config('pool_test.email','platform@example.invalid',true);
do $$ begin
  perform public.manage_native_team_league(527,4,'move_fixture',jsonb_build_object(
    'fixtureId',pg_temp.fixture_id(8,527),'startsAt',pg_temp.stamp(pg_temp.fixture_time('18 hours')),
    'court','Rescheduled League Court','durationMinutes',90));
end $$;
reset role;
set local role anon;
do $$
declare fixtures jsonb:=public.get_public_player_upcoming_fixtures(1)->'fixtures'; received jsonb;
begin
  select value into strict received from jsonb_array_elements(fixtures)
  where value->>'id'=pg_temp.fixture_id(8,527)::text;
  assert received @> jsonb_build_object('eventId','527','kind','league','court','Rescheduled League Court',
    'startsAt',pg_temp.stamp(pg_temp.fixture_time('18 hours')),'playerTeam',2);
  assert public.get_public_player_upcoming_fixtures(4) is null;
end $$;
reset role;
rollback to team_move_agenda;

savepoint rotation_scope;
insert into public.tournament_divisions
select pg_temp.fixture_id(1,n),n,'Rotation Division',true,null from generate_series(515,517) n;
insert into public.event_registrations(id,event_id,division_id,status,player_id,partner_registration_id)
select pg_temp.fixture_id(10,n*10+offset_id),n,
  case when offset_id=5 and n=515 then pg_temp.fixture_id(1,501) else pg_temp.fixture_id(1,n) end,
  'confirmed',case offset_id when 1 then 1 when 2 then 2 when 3 then 3 when 4 then 7 when 5 then 1 end,
  case when n=516 and offset_id=2 then pg_temp.fixture_id(10,n*10+1) end
from generate_series(515,517) n cross join generate_series(1,5) offset_id;
insert into public.draws
select pg_temp.fixture_id(2,n),n,pg_temp.fixture_id(1,n),'americano','published','main',jsonb_build_object('americano',jsonb_build_object(
  'variant',case when n=515 then 'individual' else 'team' end,
  'players',jsonb_build_array(
    jsonb_build_object('id',pg_temp.fixture_id(10,n*10+1),'name','Frozen Player','email','private-roster@example.invalid'),
    jsonb_build_object('id',pg_temp.fixture_id(10,n*10+2),'name','Frozen Teammate'),
    jsonb_build_object('id',pg_temp.fixture_id(10,n*10+3),'name','Frozen Opponent One'),
    jsonb_build_object('id',pg_temp.fixture_id(10,n*10+4),'name','Frozen Opponent Two'),
    jsonb_build_object('id',pg_temp.fixture_id(10,n*10+5),'name','Misleading Owner'),
    jsonb_build_object('id',pg_temp.fixture_id(10,n*10+2)::text||':partner','name','Frozen Partner')
  ),
  'fixtures',jsonb_build_array(
    jsonb_build_object('id','r1-m1','one',jsonb_build_array(pg_temp.fixture_id(10,n*10+1),pg_temp.fixture_id(10,n*10+2)),
      'two',jsonb_build_array(pg_temp.fixture_id(10,n*10+3),pg_temp.fixture_id(10,n*10+4)),'score',null),
    jsonb_build_object('id','r2-m1','one',jsonb_build_array(pg_temp.fixture_id(10,n*10+3),pg_temp.fixture_id(10,n*10+4)),
      'two',jsonb_build_array(pg_temp.fixture_id(10,n*10+2),case when n=515 then pg_temp.fixture_id(10,n*10+5)::text
        else pg_temp.fixture_id(10,n*10+2)::text||':partner' end),'score',null),
    jsonb_build_object('id','r3-m1','one',jsonb_build_array(pg_temp.fixture_id(10,n*10+1),pg_temp.fixture_id(10,n*10+2)),
      'two',jsonb_build_array(pg_temp.fixture_id(10,n*10+3),pg_temp.fixture_id(10,n*10+4)),'score','[17,7]'::jsonb)
  )
)) from generate_series(515,517) n;
insert into public.draw_matches
select pg_temp.fixture_id(4,n*10+slot),pg_temp.fixture_id(2,n),'Americano · Round '||slot,'scheduled',null,null,null,null,
  pg_temp.fixture_time('15 hours'),pg_temp.fixture_time('16 hours'),'Unreleased rotation row','r'||slot||'-m1'
from generate_series(515,517) n cross join generate_series(1,4) slot;
insert into public.tournament_schedules
select n,'draft',jsonb_build_object(pg_temp.fixture_id(4,n*10+1)::text,pg_temp.upcoming_booking('10 hours','Private Rotation')),
  jsonb_build_object(
    pg_temp.fixture_id(4,n*10+1)::text,pg_temp.upcoming_booking('2 hours','Released Rotation'),
    pg_temp.fixture_id(4,n*10+2)::text,pg_temp.upcoming_booking('3 hours','Released Rotation'),
    pg_temp.fixture_id(4,n*10+3)::text,pg_temp.upcoming_booking('4 hours','Released Rotation')),
  case when n=517 then null else 2 end
from generate_series(515,517) n;
set local role anon;
do $$
declare feed jsonb:=public.get_public_player_upcoming_fixtures(1)->'fixtures'; matches jsonb;
begin
  select jsonb_agg(value order by ordinality) into matches from jsonb_array_elements(feed) with ordinality
    where value->>'eventId' in ('515','516','517');
  if jsonb_array_length(matches) is distinct from 3
    or matches#>>'{0,id}' is distinct from pg_temp.fixture_id(4,5151)::text
    or matches#>>'{1,id}' is distinct from pg_temp.fixture_id(4,5161)::text
    or matches#>>'{2,id}' is distinct from pg_temp.fixture_id(4,5162)::text
    or matches#>'{0,teamOne}' is distinct from '["Frozen Player","Frozen Teammate"]'::jsonb
    or matches#>'{2,teamTwo}' is distinct from '["Frozen Teammate","Frozen Partner"]'::jsonb
    or matches#>'{2,playerTeam}' is distinct from '2'::jsonb
    or matches#>>'{2,court}' is distinct from 'Released Rotation'
    or matches::text like '%private-roster@example.invalid%' then
    raise exception 'Americano booking publication, reciprocal ID or rotation scope is incorrect: %',matches;
  end if;
end $$;
reset role;
-- Legacy rotation links need both the same released roster contact and the
-- exact registration in the same division, without disclosing either email.
update public.event_registrations set player_id=null,email='Athlete@example.invalid'
  where id=pg_temp.fixture_id(10,5151);
update public.draws set scoring_rules=jsonb_set(scoring_rules,'{americano,players,0,email}','"athlete@example.invalid"')
  where id=pg_temp.fixture_id(2,515);
set local role anon;
do $$begin
  if not exists(select 1 from jsonb_array_elements(public.get_public_player_upcoming_fixtures(1)->'fixtures') f
    where f->>'id'=pg_temp.fixture_id(4,5151)::text and f::text not like '%@example.invalid%')
    then raise exception 'The exact legacy rotation owner was missing'; end if;
end $$;
reset role;
update public.players set email='athlete@example.invalid' where id=3;
set local role anon;
do $$begin
  if exists(select 1 from jsonb_array_elements(public.get_public_player_upcoming_fixtures(1)->'fixtures') f
    where f->>'id'=pg_temp.fixture_id(4,5151)::text)
    then raise exception 'An ambiguous legacy registration contact resolved to a public account'; end if;
end $$;
reset role;
update public.players set email='distinct@example.invalid' where id=3;
update public.event_registrations set player_id=3 where id=pg_temp.fixture_id(10,5151);
set local role anon;
do $$begin
  if exists(select 1 from jsonb_array_elements(public.get_public_player_upcoming_fixtures(1)->'fixtures') f
    where f->>'id'=pg_temp.fixture_id(4,5151)::text)
    then raise exception 'The legacy contact overrode an exact registration player ID'; end if;
end $$;
rollback to rotation_scope;

-- Stress the public cap and tie order with source rows that share the same booking time.
savepoint upcoming_cap_scope;
insert into public.draw_matches
select pg_temp.fixture_id(4,n),pg_temp.fixture_id(2,502),'Cap rows','scheduled',pg_temp.fixture_id(3,1004),pg_temp.fixture_id(3,1005),
  null,null,pg_temp.fixture_time('3 hours'),pg_temp.fixture_time('4 hours'),'Cap Court' from generate_series(1001,1250) n;
set local role authenticated;
do $$
declare fixtures jsonb:=public.get_public_player_upcoming_fixtures(1)->'fixtures';
begin
  if jsonb_array_length(fixtures)<>200 or fixtures#>>'{199,id}' is distinct from pg_temp.fixture_id(4,1196)::text then
    raise exception 'Fixture cap or stable ID order is wrong';
  end if;
end $$;
reset role;
update public.players set listed=false where id=1;
set local role authenticated;
do $$begin
  if public.get_public_player_upcoming_fixtures(1) is not null then raise exception 'Removed profile still served public schedules'; end if;
end $$;
rollback to upcoming_cap_scope;

-- Use the real Club League organiser, publication and player RPCs together.
ALTER TABLE public.calendar ADD COLUMN rankedin_url text;
ALTER TABLE public.draw_entries ADD COLUMN source_registration_id uuid;
ALTER TABLE public.tournament_participants ADD COLUMN profile_id bigint, ADD COLUMN is_paid boolean,
  ADD COLUMN is_test boolean, ADD COLUMN metadata jsonb;
\ir ../supabase/migrations/20261123114507_rankedin_history_archive.sql
\ir ../supabase/migrations/20261202170000_admin_event_migration_sources.sql
\ir ../supabase/migrations/20261202200000_my_calendar_participation.sql
\ir ../supabase/migrations/20261202210000_serve_verified_club_league_round.sql
\ir ../supabase/migrations/20261202230000_native_club_league_rules.sql
\ir ../supabase/migrations/20261203000000_native_club_league.sql
\ir ../supabase/migrations/20261203020000_native_club_league_player_calendar.sql
INSERT INTO public.calendar(id,is_manual,is_league,event_status,is_visible,sanction_status,registration_access,start_date,end_date,event_name,venue)
SELECT id,true,true,'active',true,'approved','public',current_date-1,current_date+7,'4M Club League '||id,'Club Venue'
FROM generate_series(601,603) id;
SELECT set_config('pool_test.email','platform@example.invalid',true);
DO $$ DECLARE args jsonb; round jsonb; fixture_id text; selected bigint;
BEGIN
  args:=jsonb_build_object('promoteCount',1,'pools',jsonb_build_array(jsonb_build_object(
    'id',pg_temp.fixture_id(7,1),'name','First pool','entries',jsonb_build_array(
      jsonb_build_object('id',pg_temp.fixture_id(8,1),'playerIds',jsonb_build_array('1','2')),
      jsonb_build_object('id',pg_temp.fixture_id(8,2),'playerIds',jsonb_build_array('3','4'))
    ))));
  FOR selected IN 601..603 LOOP
    PERFORM public.manage_native_club_league(selected,0,'save_setup',args);
    round:=public.manage_native_club_league(selected,1,'generate');
    fixture_id:=round#>>'{rounds,0,pools,0,fixtures,0,id}';
    PERFORM public.manage_native_club_league(selected,2,'save_schedule',jsonb_build_object('fixtures',jsonb_build_array(
      jsonb_build_object('id',fixture_id,'startsAt',pg_temp.stamp(pg_temp.fixture_time('11 hours')),'court','Club Court','durationMinutes',90))));
    IF selected<>602 THEN PERFORM public.manage_native_club_league(selected,3,'publish'); END IF;
  END LOOP;
END $$;
UPDATE public.calendar SET is_visible=false WHERE id=603;
SET LOCAL ROLE anon;
DO $$ DECLARE fixtures jsonb;
BEGIN
  fixtures:=public.get_public_player_upcoming_fixtures(1)->'fixtures';
  ASSERT fixtures @> '[{"eventId":"601","kind":"league","divisionName":"First pool","roundLabel":"Club League · Round 1",
    "court":"Club Court","venue":"Club Venue","teamOne":["Equal Label / Other Side"],"playerTeam":1}]'::jsonb;
  ASSERT NOT fixtures @> '[{"eventId":"602"}]'::jsonb AND NOT fixtures @> '[{"eventId":"603"}]'::jsonb;
  ASSERT public.get_public_player_upcoming_fixtures(3)->'fixtures' @> '[{"eventId":"601","playerTeam":2}]'::jsonb;
  ASSERT NOT public.get_public_player_upcoming_fixtures(7)->'fixtures' @> '[{"eventId":"601"}]'::jsonb;
END $$;
RESET ROLE;
SELECT set_config('pool_test.email','athlete@example.invalid',true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE entries jsonb;
BEGIN
  entries:=public.get_my_calendar_participation()->'events';
  ASSERT entries @> '[{"eventId":"601","kind":"league","status":"registered","teamName":"Equal Label / Other Side"}]'::jsonb;
  ASSERT NOT entries @> '[{"eventId":"602"}]'::jsonb AND NOT entries @> '[{"eventId":"603"}]'::jsonb;
END $$;
RESET ROLE;
SELECT set_config('pool_test.email','platform@example.invalid',true);
SELECT public.manage_native_club_league(601,4,'complete','{"allowUnplayed":true}') IS NOT NULL AS completed;
SET LOCAL ROLE anon;
DO $$ BEGIN
  ASSERT NOT public.get_public_player_upcoming_fixtures(1)->'fixtures' @> '[{"eventId":"601"}]'::jsonb;
END $$;
RESET ROLE;
rollback;
