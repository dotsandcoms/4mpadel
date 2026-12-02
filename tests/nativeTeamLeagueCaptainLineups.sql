\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_team_league_lineups_test' or to_regclass('private.native_team_league_lineups') is not null then
    raise exception 'Use the empty disposable fourm_team_league_lineups_test database';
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
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('lineup.email',true),'')
$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and auth.email()<>'expired@example.invalid'
$$;
create function private.admin_module(text) returns boolean language sql stable as $$
  select $1='calendar' and auth.email()='platform@example.invalid'
$$;
create table public.organisations (id uuid primary key,status text);
create table public.organisation_members (organisation_id uuid,user_email text,role text);
create table public.calendar (
  id bigint primary key, organisation_id uuid,is_manual boolean,is_league boolean,event_status text,
  is_visible boolean,sanction_status text,registration_access text,start_date date,end_date date,
  is_weekly boolean,is_quick_event boolean
);
create table public.players (id bigint primary key,name text,email text,approved boolean,account_type text);
create view public.players_public as select id,name,approved,account_type from public.players where approved;
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202080000_native_team_league_captain_lineups.sql

insert into public.organisations values
 ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
 ('aaaaaaaa-1111-4111-8111-111111111111',' owner@example.invalid ','owner'),
 ('aaaaaaaa-1111-4111-8111-111111111111','host@example.invalid','admin'),
 ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
 ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar
select n,'aaaaaaaa-1111-4111-8111-111111111111',true,true,'active',true,'approved','public',
  current_date-10,current_date+10,false,false from generate_series(101,105) n;
update public.calendar set organisation_id='bbbbbbbb-2222-4222-8222-222222222222' where id=102;
update public.calendar set registration_access='code' where id=104;
update public.calendar set is_visible=false where id=105;
insert into public.players values
  (1,'Same Display Name',' home@example.invalid ',true,'player'),
  (2,'Home Member','member@example.invalid',true,'player'),
  (3,'Same Display Name','away@example.invalid',true,'player'),
  (4,'Away Member','away-member@example.invalid',true,'player'),
  (5,'Another Home Member','other@example.invalid',true,'player'),
  (6,'Third Captain','expired@example.invalid',true,'player'),
  (7,'Third Member','third@example.invalid',true,'player'),
  (8,'New Captain','unapproved@example.invalid',false,'player'),
  (9,'Another Member','outsider@example.invalid',true,'player');
insert into private.native_team_leagues(event_id,revision,state,teams,rules,fixtures)
select n,4,case when n=103 then 'draft' else 'published' end,
  case when n=102 then '[{"id":"44444444-0000-4000-8000-000000000001","name":"Other club","captainId":"8",
    "players":[{"id":"8","name":"New Captain"},{"id":"9","name":"Another Member"}]},
    {"id":"22222222-0000-4000-8000-000000000001","name":"Away","captainId":"3","players":[
      {"id":"3","name":"Same Display Name"},{"id":"4","name":"Away Member"}]}]'::jsonb else
  '[{"id":"11111111-0000-4000-8000-000000000001","name":"Home","captainId":"1","players":[
      {"id":"1","name":"Same Display Name"},{"id":"2","name":"Home Member"},{"id":"5","name":"Another Home Member"}]},
    {"id":"22222222-0000-4000-8000-000000000001","name":"Away","captainId":"3","players":[
      {"id":"3","name":"Same Display Name"},{"id":"4","name":"Away Member"}]},
    {"id":"33333333-0000-4000-8000-000000000001","name":"Third","captainId":"6","players":[
      {"id":"6","name":"Third Captain"},{"id":"7","name":"Third Member"}]}]'::jsonb end,
  '{"gamesPerFixture":2,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb,
  case when n=102 then jsonb_build_array(jsonb_build_object(
    'id','66666666-0000-4000-8000-000000000010','round',1,'startsAt',now()+interval '2 days','court','Court 1',
    'homeTeamId','44444444-0000-4000-8000-000000000001','awayTeamId','22222222-0000-4000-8000-000000000001','games','[]'::jsonb
  )) else jsonb_build_array(
    jsonb_build_object('id','55555555-0000-4000-8000-000000000010','round',1,'startsAt',now()+interval '2 days','court','Court 1',
      'homeTeamId','11111111-0000-4000-8000-000000000001','awayTeamId','22222222-0000-4000-8000-000000000001','games','[]'::jsonb),
    jsonb_build_object('id','55555555-0000-4000-8000-000000000020','round',2,'startsAt',now()-interval '2 days','court','Court 2',
      'homeTeamId','33333333-0000-4000-8000-000000000001','awayTeamId','11111111-0000-4000-8000-000000000001','games','[]'::jsonb),
    jsonb_build_object('id','55555555-0000-4000-8000-000000000030','round',3,'startsAt',now()+interval '3 days','court','Court 1',
      'homeTeamId','22222222-0000-4000-8000-000000000001','awayTeamId','33333333-0000-4000-8000-000000000001',
      'games','[{"homePlayerIds":["3","4"],"awayPlayerIds":["6","7"],"sets":[[6,4],[6,4]]}]'::jsonb)
  ) end from generate_series(101,105) n;

do $$begin
  if not (select relrowsecurity from pg_class where oid='private.native_team_league_lineups'::regclass)
    or has_table_privilege('anon','private.native_team_league_lineups','SELECT')
    or has_table_privilege('authenticated','private.native_team_league_lineups','INSERT')
    or has_table_privilege('service_role','private.native_team_league_lineups','SELECT')
    or has_function_privilege('anon','public.get_my_native_team_league_lineups(bigint)','EXECUTE')
    or has_function_privilege('anon','public.get_native_team_league_fixture_lineups(bigint,uuid)','EXECUTE')
    or has_function_privilege('service_role','public.save_my_native_team_league_lineup(bigint,uuid,integer,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.native_team_league_captain(jsonb,boolean)','EXECUTE') then
    raise exception 'Private fixture proposals were directly exposed';
  end if;
end $$;

set local role authenticated;
do $$
declare
  fixture uuid:='55555555-0000-4000-8000-000000000010';
  late_fixture uuid:='55555555-0000-4000-8000-000000000020';
  scored_fixture uuid:='55555555-0000-4000-8000-000000000030';
  foreign_fixture uuid:='66666666-0000-4000-8000-000000000010';
  home_pairs jsonb:='[["1","2"],["2","5"]]'; updated_home jsonb:='[["1","5"],["2","5"]]';
  away_pairs jsonb:='[["4","3"],["4","3"]]'; invalid jsonb;
  public_before jsonb; mine jsonb; receipt jsonb; reviewed jsonb; actor text; event_id bigint;
begin
  public_before:=public.get_public_native_team_league(101);
  foreach actor in array array['member@example.invalid','expired@example.invalid','outsider@example.invalid',''] loop
    perform set_config('lineup.email',actor,true);
    if public.get_my_native_team_league_lineups(101) is not null then raise exception 'A non-captain read a lineup'; end if;
    begin
      perform public.save_my_native_team_league_lineup(101,fixture,0,home_pairs);
      raise exception 'A non-captain submitted a lineup';
    exception when insufficient_privilege then null;
    end;
  end loop;
  perform set_config('lineup.email','unapproved@example.invalid',true);
  if public.get_my_native_team_league_lineups(102) is not null then raise exception 'Unapproved captain was admitted'; end if;
  perform set_config('lineup.email','HOME@example.invalid',true);
  foreach event_id in array array[102,103,104,105,999] loop
    if public.get_my_native_team_league_lineups(event_id) is not null then
      raise exception 'Incorrect event returned captain scope';
    end if;
  end loop;
  mine:=public.get_my_native_team_league_lineups(101);
  if mine->>'teamId' is distinct from '11111111-0000-4000-8000-000000000001'
    or mine->>'teamName' is distinct from 'Home' or mine->'gamesPerFixture' is distinct from '2'::jsonb
    or jsonb_array_length(mine->'fixtures')<>2 or jsonb_array_length(mine->'players')<>3
    or mine#>>'{fixtures,0,opponentName}' is distinct from 'Away'
    or mine#>'{fixtures,0,pairs}' is distinct from 'null'::jsonb
    or mine#>'{fixtures,0,revision}' is distinct from '0'::jsonb
    or mine#>'{fixtures,0,editable}' is distinct from 'true'::jsonb
    or mine#>'{fixtures,1,editable}' is distinct from 'false'::jsonb
    or mine::text like '%@%' then raise exception 'Captain scope or read shape is incorrect'; end if;
  begin
    perform public.get_native_team_league_fixture_lineups(101,fixture);
    raise exception 'Captain accessed staff fixture proposals';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.save_my_native_team_league_lineup(101,foreign_fixture,0,home_pairs);
    raise exception 'Fixture crossed exact event boundary';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.save_my_native_team_league_lineup(101,late_fixture,0,home_pairs);
    raise exception using errcode='XX000',message='A late lineup was saved';
  exception when raise_exception then null;
  end;
  foreach invalid in array array[
    'null'::jsonb,'[["1","2"]]'::jsonb,'[["1","1"],["2","5"]]'::jsonb,
    '[["1","3"],["2","5"]]'::jsonb,'[[1,2],["2","5"]]'::jsonb
  ] loop
    begin
      perform public.save_my_native_team_league_lineup(101,fixture,0,invalid);
      raise exception using errcode='XX000',message='An invalid lineup was saved';
    exception when raise_exception then null;
    end;
  end loop;
  receipt:=public.save_my_native_team_league_lineup(101,fixture,0,home_pairs);
  if receipt->'revision' is distinct from '1'::jsonb or receipt->>'fixtureId' is distinct from fixture::text
    or receipt->'eventId' is distinct from '101'::jsonb or receipt->'pairs' is distinct from home_pairs
    or public.save_my_native_team_league_lineup(101,fixture,1,home_pairs) is distinct from receipt then
    raise exception 'First and unchanged captain writes did not return the same receipt';
  end if;
  receipt:=public.save_my_native_team_league_lineup(101,fixture,1,updated_home);
  if receipt->'revision' is distinct from '2'::jsonb then raise exception 'Changed lineup did not advance its revision'; end if;
  begin
    perform public.save_my_native_team_league_lineup(101,fixture,1,home_pairs);
    raise exception 'A stale revision updated the fixture';
  exception when serialization_failure then null;
  end;

  perform set_config('lineup.email','away@example.invalid',true);
  mine:=public.get_my_native_team_league_lineups(101);
  if mine->>'teamId' is distinct from '22222222-0000-4000-8000-000000000001'
    or mine#>'{fixtures,0,pairs}' is distinct from 'null'::jsonb
    or mine#>'{fixtures,0,revision}' is distinct from '0'::jsonb then
    raise exception 'The opponent’s lineup or revision leaked to the other captain';
  end if;
  begin
    perform public.save_my_native_team_league_lineup(101,scored_fixture,0,away_pairs);
    raise exception using errcode='XX000',message='A future but already scored fixture accepted a lineup';
  exception when raise_exception then null;
  end;
  receipt:=public.save_my_native_team_league_lineup(101,fixture,0,away_pairs);
  if receipt->>'teamId' is distinct from mine->>'teamId' or receipt->'revision' is distinct from '1'::jsonb
    or public.save_my_native_team_league_lineup(101,fixture,1,away_pairs) is distinct from receipt then
    raise exception 'The second side did not get an independent idempotent receipt';
  end if;
  mine:=public.get_my_native_team_league_lineups(102);
  if mine#>>'{fixtures,0,id}' is distinct from foreign_fixture::text
    or mine#>'{fixtures,0,pairs}' is distinct from 'null'::jsonb
    or mine#>'{fixtures,0,revision}' is distinct from '0'::jsonb then
    raise exception 'A captain with the same team ID in two leagues received the wrong event scope';
  end if;
  receipt:=public.save_my_native_team_league_lineup(102,foreign_fixture,0,'[["3","4"],["3","4"]]');
  if receipt->'eventId' is distinct from '102'::jsonb or receipt->'revision' is distinct from '1'::jsonb
    or public.get_my_native_team_league_lineups(101)#>'{fixtures,0,pairs}' is distinct from away_pairs then
    raise exception 'A submission in the second league affected the first league';
  end if;
  perform set_config('lineup.email','home@example.invalid',true);
  mine:=public.get_my_native_team_league_lineups(101);
  if mine#>'{fixtures,0,pairs}' is distinct from updated_home
    or mine#>'{fixtures,0,revision}' is distinct from '2'::jsonb
    or mine::text like '%[["4", "3"], ["4", "3"]]%'
    then raise exception 'The other saved proposal leaked into the captain receipt'; end if;
  if public.get_public_native_team_league(101) is distinct from public_before then
    raise exception 'Private submissions altered the official public season';
  end if;
  foreach actor in array array['owner@example.invalid','host@example.invalid','platform@example.invalid'] loop
    perform set_config('lineup.email',actor,true);
    reviewed:=public.get_native_team_league_fixture_lineups(101,fixture);
    if reviewed->'home' is distinct from jsonb_build_object('revision',2,'pairs',updated_home)
      or reviewed->'away' is distinct from jsonb_build_object('revision',1,'pairs',away_pairs)
      or public.get_native_team_league_fixture_lineups(101,foreign_fixture) is not null then
      raise exception 'Exact staff review returned the wrong side or fixture';
    end if;
  end loop;
  foreach actor in array array['staff@example.invalid','foreign@example.invalid','expired@example.invalid'] loop
    perform set_config('lineup.email',actor,true);
    begin
      perform public.get_native_team_league_fixture_lineups(101,fixture);
      raise exception 'An unscoped staff account accessed proposals';
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;
reset role;

set local role anon;
do $$begin
  if public.get_public_native_team_league(101) is null or public.get_public_native_team_league(101)::text like '%"pairs"%'
    or public.get_public_native_team_league(101)->'revision' is distinct from '4'::jsonb then
    raise exception 'Public league exposed proposals or an incorrect season revision';
  end if;
end $$;
reset role;

savepoint official_score;
set local role authenticated;
do $$
declare
  fixture uuid:='55555555-0000-4000-8000-000000000010';
  official_games jsonb:='[
    {"homePlayerIds":["1","2"],"awayPlayerIds":["3","4"],"sets":[[6,4],[6,2]]},
    {"homePlayerIds":["1","2"],"awayPlayerIds":["3","4"],"sets":[[4,6],[2,6]]}
  ]';
  actor text; proposal jsonb; mine jsonb; published jsonb;
begin
  perform set_config('lineup.email','host@example.invalid',true);
  proposal:=public.get_native_team_league_fixture_lineups(101,fixture);
  perform public.manage_native_team_league(101,4,'save_result',jsonb_build_object('fixtureId',fixture,'games',official_games));
  published:=public.get_public_native_team_league(101);
  if published->'revision' is distinct from '5'::jsonb
    or published#>'{fixtures,0,games}' is distinct from official_games or published::text like '%"pairs"%'
    or public.get_native_team_league_fixture_lineups(101,fixture) is distinct from proposal then
    raise exception 'Official scores and captain proposals were not kept independent';
  end if;
  foreach actor in array array['home','away'] loop
    perform set_config('lineup.email',actor||'@example.invalid',true);
    mine:=public.get_my_native_team_league_lineups(101)#>'{fixtures,0}';
    if mine->>'id' is distinct from fixture::text or mine->'editable' is distinct from 'false'::jsonb
      or mine->'pairs' is distinct from proposal->actor->'pairs'
      or mine->'revision' is distinct from proposal->actor->'revision' then
      raise exception 'Scoring did not lock the captain’s unchanged proposal';
    end if;
    begin
      perform public.save_my_native_team_league_lineup(101,fixture,(mine->>'revision')::integer,mine->'pairs');
      raise exception using errcode='XX000',message='An unchanged submission was accepted after official scoring';
    exception when raise_exception then
      if sqlerrm is distinct from 'Lineups close when the fixture starts or its result is recorded' then raise; end if;
    end;
  end loop;
end $$;
rollback to official_score;

savepoint duplicate_identity;
insert into public.players values (22,'Duplicate profile','HOME@example.invalid',false,'player');
set local role authenticated;
do $$begin
  perform set_config('lineup.email','home@example.invalid',true);
  if public.get_my_native_team_league_lineups(101) is not null then raise exception 'Duplicate email was treated as exact'; end if;
  begin
    perform public.save_my_native_team_league_lineup(101,'55555555-0000-4000-8000-000000000010',2,'[["1","2"],["2","5"]]');
    raise exception 'Duplicate email successfully changed a lineup';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback to duplicate_identity;
savepoint revoked_approval;
update public.players set approved=false where id=1;
set local role authenticated;
do $$begin
  perform set_config('lineup.email','home@example.invalid',true);
  if public.get_my_native_team_league_lineups(101) is not null then raise exception 'A previously approved captain still has read access'; end if;
  begin
    perform public.save_my_native_team_league_lineup(101,'55555555-0000-4000-8000-000000000010',2,'[["1","2"],["2","5"]]');
    raise exception 'A previously approved captain still has write access';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback to revoked_approval;
update private.native_team_leagues set state='completed' where event_id=101;
set local role authenticated;
do $$begin
  perform set_config('lineup.email','home@example.invalid',true);
  if public.get_my_native_team_league_lineups(101) is not null then raise exception 'Completed league remains editable by captain'; end if;
  perform set_config('lineup.email','owner@example.invalid',true);
  if public.get_native_team_league_fixture_lineups(101,'55555555-0000-4000-8000-000000000010')#>'{home,revision}' is distinct from '2'::jsonb then
    raise exception 'Completed fixture no longer retains private staff review';
  end if;
end $$;
rollback;
