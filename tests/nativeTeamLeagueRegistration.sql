\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_team_league_signup_test' or to_regclass('private.native_team_league_registration_requests') is not null then
    raise exception 'Use the empty disposable fourm_team_league_signup_test database';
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
create function auth.email() returns text language sql stable as $$ select nullif(current_setting('signup_test.email',true),'') $$;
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
  is_weekly boolean,is_quick_event boolean,registration_opens_at timestamptz,registration_closes_at timestamptz
);
create table public.players (id bigint primary key,name text,email text,approved boolean,account_type text,notification_prefs jsonb);
create view public.players_public as select id,name,approved,account_type from public.players where approved;
create table public.event_registrations(event_id bigint,division_id uuid,status text,payment_status text,email text,partner_email text,partner_name text);
create table public.tournament_participants(event_id bigint,email text);
create table public.player_push_tokens(email text,token_kind text);
create table public.payments(id bigint primary key);
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261201160517_include_native_team_league_push_audience.sql
\ir ../supabase/migrations/20261202083000_native_team_league_registration.sql
\ir ../supabase/migrations/20261202100000_native_team_league_draft_rosters.sql
\ir ../supabase/migrations/20261202100500_native_team_league_time_blocks.sql

insert into public.organisations values
 ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
 ('aaaaaaaa-1111-4111-8111-111111111111',' owner@example.invalid ','owner'),
 ('aaaaaaaa-1111-4111-8111-111111111111','host@example.invalid','admin'),
 ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
 ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar
select n,'aaaaaaaa-1111-4111-8111-111111111111',true,true,'active',true,'approved','public',
  current_date,current_date+10,false,false,null,null from generate_series(101,109) n;
update public.calendar set organisation_id='bbbbbbbb-2222-4222-8222-222222222222' where id=102;
update public.calendar set is_visible=false where id=103;
update public.calendar set registration_opens_at=now()+interval '1 day' where id=104;
update public.calendar set registration_closes_at=now()-interval '1 minute' where id=105;
update public.calendar set registration_access='code' where id=106;
update public.calendar set is_quick_event=true where id=107;
update public.calendar set end_date=current_date-2 where id=108;
insert into public.players select n,'Roster Player '||n,'roster'||n||'@example.invalid',true,'player','{}'
from generate_series(1,6) n;
insert into public.players values
 (10,'Same Display Name',' applicant@example.invalid ',true,'player','{}'),
 (11,'Same Display Name','alternate@example.invalid',true,'player','{}'),
 (12,'Withdrawn Applicant','withdraw@example.invalid',true,'player','{}'),
 (13,'Pending Applicant','pending@example.invalid',true,'player','{}'),
 (14,'Unapproved Applicant','unapproved@example.invalid',false,'player','{}'),
 (15,'Expired Applicant','expired@example.invalid',true,'player','{}'),
 (16,'Other Role','coach@example.invalid',true,'coach','{}');

create function pg_temp.signup_setup() returns jsonb language sql as $$
  select jsonb_build_object('teams',jsonb_agg(jsonb_build_object(
    'id','11111111-1111-4111-8111-00000000000'||n,'name','Team '||n,'captainId',(2*n-1)::text,
    'players',jsonb_build_array(jsonb_build_object('id',(2*n-1)::text),jsonb_build_object('id',(2*n)::text))
  ) order by n),'rules','{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}'::jsonb)
  from generate_series(1,3) n
$$;
create function pg_temp.expect_signup_error(command text,expected_state text,expected_message text default '%')
returns void language plpgsql as $$
begin
  begin
    execute command;
  exception when others then
    if sqlstate=expected_state and sqlerrm like expected_message then return; end if;
    raise;
  end;
  raise exception 'Expected signup rejection for %',command;
end $$;

do $$begin
  if not (select relrowsecurity from pg_class where oid='private.native_team_league_registration_requests'::regclass)
    or has_table_privilege('anon','private.native_team_league_registration_requests','SELECT')
    or has_table_privilege('authenticated','private.native_team_league_registration_requests','UPDATE')
    or has_table_privilege('service_role','private.native_team_league_registration_requests','SELECT')
    or has_function_privilege('anon','public.get_my_native_team_league_registration(bigint)','EXECUTE')
    or has_function_privilege('anon','public.get_native_team_league_registration(bigint)','EXECUTE')
    or has_function_privilege('service_role','public.manage_native_team_league_registration(bigint,integer,text,uuid,integer)','EXECUTE')
    or has_function_privilege('authenticated','private.native_team_league_registration_player(boolean)','EXECUTE') then
    raise exception 'League signup gained a direct private Data API exposure';
  end if;
end $$;

set local role authenticated;
do $$
declare event_id bigint; actor text; saved jsonb; second_result jsonb; previous jsonb; league jsonb;
  team_one uuid:='11111111-1111-4111-8111-000000000001'; team_two uuid:='11111111-1111-4111-8111-000000000002';
  setup jsonb:=pg_temp.signup_setup(); applicant uuid; alternate uuid;
begin
  perform set_config('signup_test.email','owner@example.invalid',true);
  if public.get_native_team_league_registration(101) is not null then raise exception 'Missing league did not return null'; end if;
  foreach event_id in array array[101,103,104,105,106,108] loop
    perform public.manage_native_team_league(event_id,0,'save_setup',setup);
  end loop;
  if public.get_native_team_league_registration(101)->'configured' is distinct from 'false'::jsonb
    or public.get_public_native_team_league_registration(101) is not null then raise exception 'Signup was enabled implicitly'; end if;
  foreach event_id in array array[103,105,106,108] loop
    perform pg_temp.expect_signup_error(format('select public.manage_native_team_league_registration(%s,1,%L,null,null)',event_id,'open'),'P0001');
  end loop;
  perform public.manage_native_team_league_registration(104,1,'open',null,null);
  if public.get_public_native_team_league_registration(104)->'open' is distinct from 'false'::jsonb
    or public.get_native_team_league_registration(104)->'open' is distinct from 'true'::jsonb then
    raise exception 'Future opening missed the calendar gate or manual switch';
  end if;
  perform pg_temp.expect_signup_error('select public.get_native_team_league_registration(107)','42501');
  perform pg_temp.expect_signup_error('select public.get_native_team_league_registration(102)','42501');
  saved:=public.manage_native_team_league_registration(101,1,'open',null,null);
  if saved->'seasonRevision' is distinct from '2'::jsonb or saved->'requests' is distinct from '[]'::jsonb
    or saved is distinct from public.manage_native_team_league_registration(101,2,'open',null,null) then
    raise exception 'Opening or replaying the operator action changed the wrong revision';
  end if;
  saved:=public.get_public_native_team_league_registration(101);
  if saved->'open' is distinct from 'true'::jsonb or jsonb_array_length(saved->'teams')<>3
    or saved::text ~ '"(players|requests|revision|captainId|email)"' then raise exception 'Public receipt exposed private roster or requests'; end if;
  perform pg_temp.expect_signup_error('select public.manage_native_team_league(101,2,''generate'')','P0001','Close league signup%');
  foreach actor in array array['staff@example.invalid','foreign@example.invalid','applicant@example.invalid'] loop
    perform set_config('signup_test.email',actor,true);
    perform pg_temp.expect_signup_error('select public.get_native_team_league_registration(101)','42501');
  end loop;
  perform set_config('signup_test.email','roster1@example.invalid',true);
  saved:=public.get_my_native_team_league_registration(101);
  if saved->>'status'<>'rostered' or saved->>'teamId'<>team_one::text or saved->'revision'<>'0'::jsonb then
    raise exception 'Manual roster was not recognised from the exact player profile';
  end if;
  perform pg_temp.expect_signup_error(format('select public.save_my_native_team_league_registration(101,%L,0,%L)',team_two,'request'),'P0001','You are already%');
  foreach actor in array array['','unapproved@example.invalid','expired@example.invalid','coach@example.invalid'] loop
    perform set_config('signup_test.email',actor,true);
    if public.get_my_native_team_league_registration(101) is not null then raise exception 'Ineligible player received a receipt'; end if;
    perform pg_temp.expect_signup_error(format('select public.save_my_native_team_league_registration(101,%L,0,%L)',team_one,'request'),'42501');
  end loop;
  perform set_config('signup_test.email','APPLICANT@example.invalid',true);
  saved:=public.get_my_native_team_league_registration(101);
  if saved->>'status'<>'none' or saved->'teamId' is distinct from 'null'::jsonb or saved->'revision'<>'0'::jsonb then
    raise exception 'Initial player receipt is wrong';
  end if;
  saved:=public.save_my_native_team_league_registration(101,team_one,0,'request');
  if saved->>'status'<>'pending' or saved->'revision'<>'1'::jsonb
    or saved is distinct from public.save_my_native_team_league_registration(101,team_one,1,'request') then
    raise exception 'A pending same-team retry changed the request';
  end if;
  perform pg_temp.expect_signup_error(format('select public.save_my_native_team_league_registration(101,%L,0,%L)',team_one,'request'),'40001');
  perform pg_temp.expect_signup_error(format('select public.save_my_native_team_league_registration(101,%L,1,%L)',team_two,'request'),'P0001','Withdraw your pending%');
  perform set_config('signup_test.email','alternate@example.invalid',true);
  if public.get_my_native_team_league_registration(101)->>'status'<>'none' then raise exception 'Matching name resolved another player'; end if;
  perform public.save_my_native_team_league_registration(101,team_one,0,'request');
  saved:=public.save_my_native_team_league_registration(101,null,1,'withdraw');
  if saved->>'status'<>'withdrawn' or saved->'revision'<>'2'::jsonb
    or saved is distinct from public.save_my_native_team_league_registration(101,null,2,'withdraw') then
    raise exception 'Withdraw receipt or idempotence is wrong';
  end if;
  saved:=public.save_my_native_team_league_registration(101,team_two,2,'request');
  if saved->>'status'<>'pending' or saved->'revision'<>'3'::jsonb or saved->>'teamId'<>team_two::text then
    raise exception 'Withdrawal did not permit an exact re-request while open';
  end if;
  perform set_config('signup_test.email','withdraw@example.invalid',true);
  perform public.save_my_native_team_league_registration(101,team_one,0,'request');
  perform set_config('signup_test.email','host@example.invalid',true);
  saved:=public.get_native_team_league_registration(101);
  select (r->>'id')::uuid into applicant from jsonb_array_elements(saved->'requests') r where r->>'playerId'='10';
  select (r->>'id')::uuid into alternate from jsonb_array_elements(saved->'requests') r where r->>'playerId'='11';
  if saved->'seasonRevision'<>'2'::jsonb or saved::text like '%@%'
    or applicant is null or alternate is null then raise exception 'Requests changed the wrong revision or exposed private contact data'; end if;
  previous:=jsonb_set(setup,'{teams}',(setup->'teams')-0);
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league(101,2,%L,%L)', 'save_setup',previous),'P0001','Resolve the affected league signup%');
  previous:=jsonb_insert(setup,'{teams,1,players,2}','{"id":"10"}',true);
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league(101,2,%L,%L)', 'save_setup',previous),'P0001','Resolve the affected league signup%');
  saved:=public.manage_native_team_league_registration(101,2,'close',null,null);
  if saved->'seasonRevision'<>'3'::jsonb or public.get_public_native_team_league_registration(101)->'open'<>'false'::jsonb then
    raise exception 'Closing did not preserve the configured team list';
  end if;
  perform pg_temp.expect_signup_error('select public.manage_native_team_league(101,3,''generate'')','P0001','Close league signup%');
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league_registration(101,2,%L,%L,1)','approve',applicant),'40001');
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league_registration(101,3,%L,%L,2)','approve',applicant),'40001');
  saved:=public.manage_native_team_league_registration(101,3,'approve',applicant,1);
  if saved->'seasonRevision'<>'4'::jsonb or not (saved->'requests') @> '[{"playerId":"10","status":"approved","revision":2}]'::jsonb
    then raise exception 'Staff could not approve the exact player after closing'; end if;
  league:=public.get_native_team_league(101);
  if not (league#>'{teams,0,players}') @> '[{"id":"10","name":"Same Display Name"}]'::jsonb
    or (league#>'{teams,1,players}') @> '[{"id":"10"}]'::jsonb then raise exception 'Approval changed the wrong roster'; end if;
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league(101,4,%L,%L)', 'save_setup',setup),'P0001','Resolve the affected league signup%');
  saved:=public.manage_native_team_league_registration(101,4,'decline',alternate,3);
  if not (saved->'requests') @> '[{"playerId":"11","status":"declined","revision":4}]'::jsonb then
    raise exception 'Decline did not update the exact request'; end if;
  perform set_config('signup_test.email','withdraw@example.invalid',true);
  if public.save_my_native_team_league_registration(101,null,1,'withdraw')->>'status'<>'withdrawn' then
    raise exception 'Pending request could not be withdrawn after closing';
  end if;
  perform set_config('signup_test.email','alternate@example.invalid',true);
  perform pg_temp.expect_signup_error(format('select public.save_my_native_team_league_registration(101,%L,4,%L)',team_two,'request'),'P0001','League signup is closed');
  perform set_config('signup_test.email','platform@example.invalid',true);
  perform public.manage_native_team_league(102,0,'save_setup',setup);
  perform public.manage_native_team_league_registration(102,1,'open',null,null);
  perform set_config('signup_test.email','pending@example.invalid',true);
  perform public.save_my_native_team_league_registration(102,team_two,0,'request');
  perform set_config('signup_test.email','platform@example.invalid',true);
  select (r->>'id')::uuid into alternate from jsonb_array_elements(public.get_native_team_league_registration(102)->'requests') r;
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league_registration(101,5,%L,%L,1)','approve',alternate),'42501');
end $$;
reset role;

do $$declare result jsonb; begin
  perform set_config('signup_test.email','platform@example.invalid',true);
  result:=private.push_broadcast_audience(array[101,102]::bigint[],array[]::bigint[],'all','all',array[]::text[]);
  if result->'total' is distinct from '0'::jsonb then raise exception 'Draft or pending signup entered broadcast audience'; end if;
end $$;

set local role authenticated;
do $$declare league jsonb; schedule jsonb; applicant uuid; team_one uuid:='11111111-1111-4111-8111-000000000001'; begin
  perform set_config('signup_test.email','host@example.invalid',true);
  select (r->>'id')::uuid into applicant from jsonb_array_elements(public.get_native_team_league_registration(101)->'requests') r
    where r->>'playerId'='10';
  perform public.manage_native_team_league_registration(101,5,'decline',applicant,2);
  if (public.get_native_team_league(101)#>'{teams,0,players}') @> '[{"id":"10"}]'::jsonb then
    raise exception 'Explicit reversal failed to remove the chosen approved roster member'; end if;
  perform public.manage_native_team_league_registration(101,6,'open',null,null);
  perform set_config('signup_test.email','applicant@example.invalid',true);
  if public.save_my_native_team_league_registration(101,team_one,3,'request')->>'status'<>'pending' then
    raise exception 'Declined applicant could not re-request while signup was open'; end if;
  perform set_config('signup_test.email','host@example.invalid',true);
  perform public.manage_native_team_league_registration(101,7,'close',null,null);
  perform public.manage_native_team_league_registration(101,8,'approve',applicant,4);
  league:=public.manage_native_team_league(101,9,'generate');
  perform pg_temp.expect_signup_error('select public.manage_native_team_league_registration(101,10,''open'',null,null)','P0001','Review league signup%');
  select jsonb_agg(jsonb_build_object('id',f.value->'id','startsAt',now()+f.ordinality*interval '1 hour','court','Court A') order by f.ordinality)
    into schedule from jsonb_array_elements(league->'fixtures') with ordinality f(value,ordinality);
  perform public.manage_native_team_league(101,10,'save_schedule',jsonb_build_object('fixtures',schedule));
  perform public.manage_native_team_league(101,11,'publish');
  perform set_config('signup_test.email','applicant@example.invalid',true);
  if public.get_my_native_team_league_registration(101)->>'status'<>'approved' then raise exception 'Published league lost approved private receipt'; end if;
  perform pg_temp.expect_signup_error(format('select public.save_my_native_team_league_registration(101,%L,5,%L)',team_one,'withdraw'),'42501');
end $$;
reset role;

do $$declare result jsonb; begin
  perform set_config('signup_test.email','platform@example.invalid',true);
  result:=private.push_broadcast_audience(array[101,102]::bigint[],array[]::bigint[],'all','all',array[]::text[]);
  if result->'total' is distinct from '7'::jsonb or not result->'recipients' @> '[{"email":"applicant@example.invalid"}]'::jsonb
    or result::text ~ '(pending|alternate|withdraw)@example.invalid'
    or (select count(*) from public.event_registrations)<>0 or (select count(*) from public.payments)<>0 then
    raise exception 'Signup approval did not enter the native roster audience or wrote to a legacy workflow';
  end if;
end $$;

set local role anon;
do $$declare summary jsonb; begin
  summary:=public.get_public_native_team_league_registration(101);
  if summary->'open' is distinct from 'false'::jsonb or jsonb_array_length(summary->'teams')<>3
    or summary::text ~ '(Same Display Name|players|requests|revision|email|captainId)' then
    raise exception 'Published signup lost minimal team options or exposed applications';
  end if;
end $$;
reset role;

savepoint duplicate_profile;
insert into public.players values (17,'Unapproved duplicate','PENDING@example.invalid',false,'player','{}');
set local role authenticated;
do $$begin
  perform set_config('signup_test.email','pending@example.invalid',true);
  if public.get_my_native_team_league_registration(102) is not null then raise exception 'Non-unique email leaked an existing request'; end if;
end $$;
rollback to savepoint duplicate_profile;

-- Recruit from a named, empty draft and fill the authorised roster before play.
set local role authenticated;
do $$
declare draft jsonb; setup jsonb; requests jsonb; applicant uuid; row jsonb;
  team_a uuid:='11111111-1111-4111-8111-000000000001'; team_b uuid:='11111111-1111-4111-8111-000000000002';
  season_revision integer; i integer;
  actors text[]:=array['applicant@example.invalid','alternate@example.invalid','withdraw@example.invalid','pending@example.invalid'];
begin
  perform set_config('signup_test.email','owner@example.invalid',true);
  setup:=jsonb_build_object('rules',pg_temp.signup_setup()->'rules','teams',jsonb_build_array(
    jsonb_build_object('id',team_a,'name','Recruit A','players','[]'::jsonb),
    jsonb_build_object('id',team_b,'name','Recruit B','players','[]'::jsonb,'captainId',null)
  ));
  draft:=public.manage_native_team_league(109,0,'save_setup',setup);
  if draft#>'{teams,0,captainId}' is distinct from 'null'::jsonb
    or draft#>'{teams,1,captainId}' is distinct from 'null'::jsonb
    or draft#>'{teams,0,players}' is distinct from '[]'::jsonb
    or public.get_public_native_team_league(109) is not null then
    raise exception 'Empty draft did not retain its named teams and canonical nullable captain';
  end if;
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league(109,1,%L,%L)',
    'save_setup',jsonb_set(setup,'{teams,0,captainId}','true')),'P0001');
  perform pg_temp.expect_signup_error('select public.manage_native_team_league(109,1,''generate'')',
    'P0001','Every team needs at least two approved players%');
  perform public.manage_native_team_league_registration(109,1,'open',null,null);
  if public.get_public_native_team_league_registration(109)->'teams' is distinct from jsonb_build_array(
    jsonb_build_object('id',team_a,'name','Recruit A'),jsonb_build_object('id',team_b,'name','Recruit B')) then
    raise exception 'Public signup did not serve just the available team names';
  end if;
  for i in 1..4 loop
    perform set_config('signup_test.email',actors[i],true);
    perform public.save_my_native_team_league_registration(109,case when i<=2 then team_a else team_b end,0,'request');
  end loop;
  perform set_config('signup_test.email','host@example.invalid',true);
  requests:=public.manage_native_team_league_registration(109,2,'close',null,null)->'requests';
  select (r->>'id')::uuid into applicant from jsonb_array_elements(requests) r where r->>'playerId'='10';
  perform public.manage_native_team_league_registration(109,3,'approve',applicant,1);
  draft:=public.get_native_team_league(109);
  if draft#>'{teams,0,captainId}' is distinct from 'null'::jsonb
    or draft#>'{teams,0,players}' is distinct from '[{"id":"10","name":"Same Display Name"}]'::jsonb then
    raise exception 'First approval failed to preserve the empty captain and exact real player';
  end if;
  perform public.manage_native_team_league_registration(109,4,'decline',applicant,2);
  draft:=public.get_native_team_league(109);
  if draft#>'{teams,0,players}' is distinct from '[]'::jsonb or draft#>'{teams,0,captainId}' is distinct from 'null'::jsonb then
    raise exception 'Last approval reversal did not leave a canonical empty team';
  end if;
  perform public.manage_native_team_league_registration(109,5,'open',null,null);
  perform set_config('signup_test.email',actors[1],true);
  perform public.save_my_native_team_league_registration(109,team_a,3,'request');
  perform set_config('signup_test.email','host@example.invalid',true);
  requests:=public.manage_native_team_league_registration(109,6,'close',null,null)->'requests';
  season_revision:=7;
  for row in select value from jsonb_array_elements(requests) loop
    perform public.manage_native_team_league_registration(109,season_revision,'approve',(row->>'id')::uuid,(row->>'revision')::integer);
    season_revision:=season_revision+1;
  end loop;
  draft:=public.get_native_team_league(109);
  if season_revision<>11 or draft#>'{teams,0,captainId}' is distinct from 'null'::jsonb
    or draft#>'{teams,1,captainId}' is distinct from 'null'::jsonb then raise exception 'Approvals silently chose captains'; end if;
  perform pg_temp.expect_signup_error('select public.manage_native_team_league(109,11,''generate'')',
    'P0001','Every team needs at least two approved players%');
  setup:=jsonb_build_object('rules',draft->'rules','teams',draft->'teams');
  setup:=jsonb_set(jsonb_set(setup,'{teams,0,captainId}','"10"'),'{teams,1,captainId}','"12"');
  draft:=public.manage_native_team_league(109,11,'save_setup',setup);
  perform pg_temp.expect_signup_error(format('select public.manage_native_team_league_registration(109,12,%L,%L,5)',
    'decline',applicant),'P0001','Change or unset the captain%');
  setup:=jsonb_set(setup,'{teams,0,captainId}','null');
  draft:=public.manage_native_team_league(109,12,'save_setup',setup);
  if draft#>'{teams,0,captainId}' is distinct from 'null'::jsonb then raise exception 'Draft captain could not be unset'; end if;
  setup:=jsonb_set(setup,'{teams,0,captainId}','"11"');
  draft:=public.manage_native_team_league(109,13,'save_setup',setup);
  if draft#>>'{teams,0,captainId}'<>'11' or draft#>>'{teams,1,captainId}'<>'12'
    then raise exception 'Exact roster captain selection was not saved'; end if;
end $$;
reset role;

savepoint before_generation_revocation;
update public.players set approved=false where id=13;
set local role authenticated;
do $$begin
  perform set_config('signup_test.email','owner@example.invalid',true);
  perform pg_temp.expect_signup_error('select public.manage_native_team_league(109,14,''generate'')',
    'P0001','Choose approved 4M players%');
end $$;
rollback to savepoint before_generation_revocation;

set local role authenticated;
do $$declare league jsonb; assignments jsonb; begin
  perform set_config('signup_test.email','owner@example.invalid',true);
  league:=public.manage_native_team_league(109,14,'generate');
  if league->'revision' is distinct from '15'::jsonb or jsonb_array_length(league->'fixtures')<>1
    or public.get_public_native_team_league(109) is not null
    then raise exception 'Verified recruitment did not generate the exact private fixture'; end if;
  assignments:=jsonb_build_array(jsonb_build_object('id',league#>'{fixtures,0,id}','startsAt',now()+interval '1 hour','court','Court 1'));
  perform public.manage_native_team_league(109,15,'save_schedule',jsonb_build_object('fixtures',assignments));
end $$;
reset role;

savepoint before_publish_revocation;
update public.players set approved=false where id=13;
set local role authenticated;
do $$begin
  perform set_config('signup_test.email','owner@example.invalid',true);
  perform pg_temp.expect_signup_error('select public.manage_native_team_league(109,16,''publish'')',
    'P0001','Choose approved 4M players%');
end $$;
rollback to savepoint before_publish_revocation;

set local role authenticated;
do $$begin
  perform set_config('signup_test.email','owner@example.invalid',true);
  perform public.manage_native_team_league(109,16,'publish');
end $$;
reset role;
update public.players set approved=false where id=13;
set local role anon;
do $$declare league jsonb; begin
  league:=public.get_public_native_team_league(109);
  if league->>'state' is distinct from 'published' or league->'revision' is distinct from '17'::jsonb
    or league#>>'{teams,0,captainId}' is distinct from '11' or league#>>'{teams,1,captainId}' is distinct from '12'
    or jsonb_array_length(league#>'{teams,0,players}')<>2 or jsonb_array_length(league#>'{teams,1,players}')<>2
    then raise exception 'Published roster lost its frozen valid receipt after a profile changed'; end if;
end $$;
rollback;
