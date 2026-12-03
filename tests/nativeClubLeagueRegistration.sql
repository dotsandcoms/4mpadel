\set ON_ERROR_STOP on
do $$begin
  if current_database() not in ('fourm_native_club_league_registration_test','fourm_native_league_cancellation_test',
      'fourm_native_club_league_refunds_test','fourm_native_club_league_checkout_guard_test',
      'fourm_native_league_cancellation_push_test')
    or to_regclass('public.calendar') is not null then
    raise exception 'Use one of the explicitly named empty disposable Club League fixture databases';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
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
create table public.draws(id uuid primary key,event_id bigint,division_id uuid,status text);
create table public.tournament_divisions(id uuid primary key,event_id bigint,is_active boolean,cancelled_at timestamptz);
create table public.draw_entries(draw_id uuid,player_one_id bigint,player_two_id bigint,status text,source_registration_id uuid);
create table public.event_registrations(id uuid primary key,event_id bigint,email text,partner_email text,player_id bigint,status text);
create table public.tournament_participants(event_id bigint,profile_id bigint,email text,is_paid boolean,is_test boolean,metadata jsonb);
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
\ir ../supabase/migrations/20261203020000_native_club_league_player_calendar.sql
\ir ../supabase/migrations/20261203050000_native_club_league_score_submissions.sql
\ir ../supabase/migrations/20261203060000_native_club_score_opponent_confirmation.sql
\ir ../supabase/migrations/20261203070000_native_club_league_time_proposals.sql
\ir ../supabase/migrations/20261203080000_native_club_league_registration.sql
\ir ../supabase/migrations/20261203090000_native_club_league_calendar_signup.sql

insert into public.organisations values
 ('aaaaaaaa-1111-4111-8111-111111111111','approved'),('bbbbbbbb-2222-4222-8222-222222222222','approved');
insert into public.organisation_members values
 ('aaaaaaaa-1111-4111-8111-111111111111','owner@example.invalid','owner'),
 ('aaaaaaaa-1111-4111-8111-111111111111','admin@example.invalid','admin'),
 ('aaaaaaaa-1111-4111-8111-111111111111','staff@example.invalid','staff'),
 ('bbbbbbbb-2222-4222-8222-222222222222','foreign@example.invalid','owner');
insert into public.calendar(id,organisation_id,registration_opens_at,registration_closes_at)
select id,'aaaaaaaa-1111-4111-8111-111111111111',now()-interval '1 day',now()+interval '2 days' from generate_series(901,910) id;
update public.calendar set is_visible=false where id=903;
update public.calendar set registration_access='code' where id=904;
update public.calendar set registration_closes_at=now()-interval '1 second' where id=907;
update public.calendar set registration_opens_at=now()+interval '1 day' where id=908;
insert into public.players
select n,'Fixture Player '||n,'player-'||n||'@example.invalid',n<>16,case n when 15 then 'coach' else 'player' end
from generate_series(1,16) n;
update public.players set email=' PLAYER-2@EXAMPLE.INVALID ' where id=2;
update public.players set email=' PLAYER-13@EXAMPLE.INVALID ' where id=12;
update public.players set email=' ' where id=14;
insert into private.native_team_leagues(event_id,revision,state,teams,rules,fixtures)
values(905,1,'draft','[]','{"gamesPerFixture":4,"winPoints":2,"drawPoints":1,"lossPoints":0}','[]');

create function pg_temp.expect_signup_error(p_sql text,p_state text,p_message text default '%') returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate=p_state and sqlerrm like p_message then return; end if;
    raise;
  end;
  raise exception 'Expected failure % for %',p_state,p_sql;
end $$;
create function pg_temp.club_roster(p_entries jsonb) returns jsonb language sql as $$
  select jsonb_build_object('promoteCount',0,'pools',jsonb_build_array(jsonb_build_object(
    'id','a0000000-0000-4000-8000-000000000001','name','Pool Alpha',
    'entries',(select jsonb_agg(jsonb_build_object(
      'id','b0000000-0000-4000-8000-'||lpad(ordinality::text,12,'0'),'playerIds',players) order by ordinality)
      from jsonb_array_elements(p_entries) with ordinality t(players,ordinality)))))
$$;
create function pg_temp.signup_admin(p_event bigint,p_action text,p_data jsonb) returns jsonb language plpgsql as $$
declare current jsonb:=public.get_native_club_league_registration(p_event);
begin
  return public.manage_native_club_league_registration(p_event,(current->>'round')::integer,
    (current->>'seasonRevision')::integer,(current->>'signupRevision')::integer,p_action,p_data);
end $$;
create function pg_temp.signup_player(p_event bigint,p_action text,p_partner bigint default null) returns jsonb language plpgsql as $$
declare current jsonb:=public.get_my_native_club_league_registration(p_event);
begin
  return public.save_my_native_club_league_registration(p_event,(current->>'round')::integer,(current->>'signupRevision')::integer,
    (current#>>'{request,id}')::uuid,coalesce((current#>>'{request,revision}')::integer,0),p_action,p_partner);
end $$;
create function pg_temp.signup_request_key(p_request jsonb) returns jsonb language sql as $$
  select jsonb_build_object('id',p_request->'id','revision',p_request->'revision')
$$;
create function pg_temp.calendar_participation_entry(p_event bigint) returns jsonb language sql as $$
  select (select entry from jsonb_array_elements(public.get_my_calendar_participation()->'events') entry
    where entry->>'eventId'=p_event::text)
$$;
create function pg_temp.set_signup_email(p_player bigint,p_email text) returns void
language sql security definer set search_path='' as $$
  update public.players set email=p_email where id=p_player
$$;

do $$begin
  assert (select relrowsecurity from pg_class where oid='private.native_club_signup'::regclass);
  assert (select relrowsecurity from pg_class where oid='private.native_club_signup_requests'::regclass);
  assert not has_table_privilege('authenticated','private.native_club_signup_requests','select');
  assert not has_table_privilege('service_role','private.native_club_signup_requests','insert');
  assert has_function_privilege('anon','public.get_public_native_club_league_registration(bigint)','execute');
  assert not has_function_privilege('anon','public.search_native_club_league_partners(bigint,integer,text)','execute');
  assert not has_function_privilege('anon','public.get_my_native_club_league_registration(bigint)','execute');
  assert not has_function_privilege('anon','public.get_my_calendar_participation()','execute');
  assert not has_function_privilege('service_role','public.get_my_calendar_participation()','execute');
  assert has_function_privilege('authenticated','public.get_my_calendar_participation()','execute');
end $$;

begin;
set local role authenticated;
do $$declare
  a jsonb; b jsonb; single_a jsonb; invitation jsonb; unanswered jsonb; seeking_a jsonb; seeking_b jsonb; lone jsonb;
  paired jsonb; app jsonb; season jsonb;
begin
  perform set_config('club_score.email','foreign@example.invalid',true);
  perform pg_temp.expect_signup_error('select public.get_native_club_league_registration(901)','42501');
  perform set_config('club_score.email','staff@example.invalid',true);
  perform pg_temp.expect_signup_error('select public.get_native_club_league_registration(901)','42501');
  perform set_config('club_score.email','owner@example.invalid',true);
  assert public.get_native_club_league_registration(901)=
    '{"eventId":"901","round":1,"seasonRevision":0,"signupRevision":0,"configured":false,"open":false,"editable":true,"entrySize":null,"requests":[]}'::jsonb;
  assert public.get_public_native_club_league_registration(901) is null;
  a:=pg_temp.signup_admin(901,'configure','{"entrySize":2,"open":true}');
  assert a->'seasonRevision'='1'::jsonb and a->'signupRevision'='1'::jsonb and a->'editable'='true'::jsonb;
  assert public.get_native_club_league(901)->'rounds'='[{"number":1,"state":"draft","pools":[]}]'::jsonb;
  assert public.get_public_native_club_league(901) is null;
  assert public.get_public_native_club_league_registration(901)='{"eventId":"901","round":1,"entrySize":2,"open":true}'::jsonb;
  perform pg_temp.expect_signup_error($q$select public.manage_native_club_league_registration(901,1,0,0,'configure','{"entrySize":2,"open":false}')$q$,'40001');
  perform pg_temp.expect_signup_error('select public.get_native_team_league(901)','42501');
  perform pg_temp.expect_signup_error($q$select public.manage_native_club_league_registration(905,1,0,0,'configure','{"entrySize":2,"open":true}')$q$,'42501');
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_admin(903,'configure','{"entrySize":2,"open":true}')$q$,'42501');
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_admin(904,'configure','{"entrySize":2,"open":true}')$q$,'42501');
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_admin(907,'configure','{"entrySize":2,"open":true}')$q$,'42501');
  perform pg_temp.signup_admin(903,'configure','{"entrySize":2,"open":false}');
  perform pg_temp.signup_admin(904,'configure','{"entrySize":2,"open":false}');
  perform pg_temp.signup_admin(908,'configure','{"entrySize":2,"open":true}');
  assert public.get_public_native_club_league_registration(903) is null;
  assert public.get_public_native_club_league_registration(904) is null;
  assert public.get_public_native_club_league_registration(908)->'open'='false'::jsonb;

  perform set_config('club_score.email','player-16@example.invalid',true);
  assert public.get_my_native_club_league_registration(901) is null;
  assert public.search_native_club_league_partners(901,1,'Fixture')='[]'::jsonb;
  perform set_config('club_score.email','player-1@example.invalid',true);
  assert public.get_my_native_club_league_registration(903) is null and public.get_my_native_club_league_registration(904) is null;
  assert public.search_native_club_league_partners(904,1,'Fixture')='[]'::jsonb;
  assert public.search_native_club_league_partners(901,2,'Fixture')='[]'::jsonb;
  assert public.search_native_club_league_partners(901,1,'Player 2')='[{"id":"2","name":"Fixture Player 2"}]'::jsonb;
  assert public.search_native_club_league_partners(901,1,'Player 15')='[]'::jsonb;
  assert public.search_native_club_league_partners(901,1,'Player 16')='[]'::jsonb;
  assert public.search_native_club_league_partners(901,1,'Player 12')='[]'::jsonb;
  assert public.search_native_club_league_partners(901,1,'Player 13')='[]'::jsonb;
  assert public.search_native_club_league_partners(901,1,'Player 14')='[]'::jsonb;
  for invalid_partner in 12..14 loop
    perform pg_temp.expect_signup_error(format('select pg_temp.signup_player(901,%L,%s)','request',invalid_partner),
      '42501','%eligible 4M players%');
  end loop;
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_player(901,'request',1)$q$,'22023');
  invitation:=pg_temp.signup_player(901,'request',2)->'request';
  assert invitation->>'status'='invited' and invitation->'revision'='1'::jsonb and invitation->>'inviterId'='1';
  assert invitation->'players'='[{"id":"1","name":"Fixture Player 1"},{"id":"2","name":"Fixture Player 2"}]'::jsonb;
  assert pg_temp.calendar_participation_entry(901) is not distinct from
    '{"eventId":"901","kind":"league","status":"pending","clubStatus":"invitation_sent"}'::jsonb;
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_player(901,'accept')$q$,'42501');
  perform set_config('club_score.email','player-3@example.invalid',true);
  assert public.get_my_native_club_league_registration(901)->'request'='null'::jsonb;
  assert pg_temp.calendar_participation_entry(901) is null;
  assert public.search_native_club_league_partners(901,1,'Player 2')='[]'::jsonb;
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_player(901,'request',2)$q$,'40001');
  seeking_b:=pg_temp.signup_player(901,'request')->'request';
  perform set_config('club_score.email','player-2@example.invalid',true);
  assert public.get_my_native_club_league_registration(901)->'request'=invitation;
  assert pg_temp.calendar_participation_entry(901) is not distinct from
    '{"eventId":"901","kind":"league","status":"pending","clubStatus":"invitation_received"}'::jsonb;
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_player(901,'withdraw')$q$,'42501');
  a:=pg_temp.signup_player(901,'decline')->'request';
  assert a->'id'=invitation->'id' and a->'revision'='2'::jsonb and a->>'status'='declined';
  assert pg_temp.calendar_participation_entry(901) is null;
  seeking_a:=pg_temp.signup_player(901,'request')->'request';
  assert seeking_a->'id'<>a->'id' and seeking_a->'revision'='1'::jsonb and seeking_a->>'status'='pending';
  perform set_config('club_score.email','player-1@example.invalid',true);
  invitation:=pg_temp.signup_player(901,'request',4)->'request';
  perform set_config('club_score.email','player-5@example.invalid',true);
  unanswered:=pg_temp.signup_player(901,'request',6)->'request';
  perform set_config('club_score.email','player-7@example.invalid',true);
  lone:=pg_temp.signup_player(901,'request')->'request';

  perform set_config('club_score.email','admin@example.invalid',true);
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_admin(901,'configure','{"entrySize":1,"open":true}')$q$,'P0001','%entry format%');
  a:=pg_temp.signup_admin(901,'configure','{"entrySize":2,"open":false}');
  assert a->'seasonRevision'='1'::jsonb and a->'signupRevision'='2'::jsonb and a->'open'='false'::jsonb;
  assert public.get_public_native_club_league_registration(901)='{"eventId":"901","round":1,"entrySize":2,"open":false}'::jsonb;
  assert public.get_public_native_club_league_registration(901)::text not like '%Fixture Player%';
  perform set_config('club_score.email','player-4@example.invalid',true);
  assert public.search_native_club_league_partners(901,1,'Fixture')='[]'::jsonb;
  perform pg_temp.set_signup_email(14,' PLAYER-1@EXAMPLE.INVALID ');
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_player(901,'accept')$q$,'42501','%eligible 4M account%');
  assert public.get_my_native_club_league_registration(901)->'request'=invitation;
  perform pg_temp.set_signup_email(14,' ');
  a:=pg_temp.signup_player(901,'accept')->'request';
  assert a->'id'=invitation->'id' and a->'revision'='2'::jsonb and a->>'status'='pending';
  assert pg_temp.calendar_participation_entry(901) is not distinct from
    '{"eventId":"901","kind":"league","status":"pending","clubStatus":"pending"}'::jsonb;
  a:=pg_temp.signup_player(901,'withdraw')->'request';
  assert a->'revision'='3'::jsonb and a->>'status'='withdrawn';
  assert pg_temp.calendar_participation_entry(901) is null;
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_player(901,'request')$q$,'42501');

  perform set_config('club_score.email','owner@example.invalid',true);
  perform pg_temp.signup_admin(901,'decline',pg_temp.signup_request_key(unanswered));
  perform pg_temp.expect_signup_error(format('select pg_temp.signup_admin(901,%L,%L)','approve',pg_temp.signup_request_key(lone)),
    'P0001','%pending partner%');
  perform pg_temp.signup_admin(901,'decline',pg_temp.signup_request_key(lone));
  a:=pg_temp.signup_admin(901,'pair',pg_temp.signup_request_key(seeking_a)
    ||jsonb_build_object('partnerRequestId',seeking_b->'id','partnerRevision',seeking_b->'revision'));
  assert a->'seasonRevision'='1'::jsonb and a->'signupRevision'='2'::jsonb;
  assert not (a->'requests' @> jsonb_build_array(jsonb_build_object('id',seeking_b->'id')));
  perform set_config('club_score.email','player-3@example.invalid',true);
  paired:=public.get_my_native_club_league_registration(901)->'request';
  assert paired->'id'=seeking_a->'id' and paired->>'status'='pending' and paired->'revision'='2'::jsonb;
  assert pg_temp.calendar_participation_entry(901) is not distinct from
    '{"eventId":"901","kind":"league","status":"pending","clubStatus":"pending"}'::jsonb;
  perform pg_temp.expect_signup_error(format('select public.save_my_native_club_league_registration(901,1,2,%L,1,%L,null)',
    seeking_b->>'id','withdraw'),'40001');

  perform set_config('club_score.email','owner@example.invalid',true);
  perform public.manage_native_club_league(901,1,'save_setup',pg_temp.club_roster('[["2","8"],["3","9"]]'));
  perform pg_temp.expect_signup_error(format('select pg_temp.signup_admin(901,%L,%L)','approve',pg_temp.signup_request_key(paired)),
    'P0001','%exact entry%');
  perform pg_temp.expect_signup_error($q$select public.manage_native_club_league(901,2,'generate')$q$,'P0001','%pending request%');
  perform public.manage_native_club_league(901,2,'save_setup',pg_temp.club_roster('[["8","9"],["10","11"]]'));
  perform pg_temp.set_signup_email(14,' PLAYER-3@EXAMPLE.INVALID ');
  perform pg_temp.expect_signup_error(format('select pg_temp.signup_admin(901,%L,%L)','approve',pg_temp.signup_request_key(paired)),
    'P0001','%eligible, unique 4M player%');
  perform pg_temp.set_signup_email(14,' ');
  a:=pg_temp.signup_admin(901,'approve',pg_temp.signup_request_key(paired));
  assert a->'seasonRevision'='3'::jsonb and a->'signupRevision'='2'::jsonb;
  perform pg_temp.expect_signup_error(format('select pg_temp.signup_admin(901,%L,%L)','approve',pg_temp.signup_request_key(paired)),
    '40001','%request changed%');
  perform pg_temp.expect_signup_error($q$select public.manage_native_club_league(901,3,'generate')$q$,'P0001','%exact roster entry%');
  perform public.manage_native_club_league(901,3,'save_setup',pg_temp.club_roster('[["3","2"],["8","9"]]'));
  perform pg_temp.expect_signup_error(format('select pg_temp.signup_admin(901,%L,%L)','decline',pg_temp.signup_request_key(paired)||'{"revision":3}'),
    'P0001','%draft roster%');
  perform public.manage_native_club_league(901,4,'generate');
  assert public.get_native_club_league_registration(901)->'editable'='false'::jsonb;
  perform set_config('club_score.email','player-3@example.invalid',true);
  assert pg_temp.calendar_participation_entry(901) is not distinct from
    '{"eventId":"901","kind":"league","status":"pending","clubStatus":"approved"}'::jsonb;
  perform set_config('club_score.email','player-8@example.invalid',true);
  assert pg_temp.calendar_participation_entry(901) is null;
  perform set_config('club_score.email','owner@example.invalid',true);
  perform public.manage_native_club_league(901,5,'publish');
  assert public.get_public_native_club_league(901)#>'{rounds,0,pools,0,entries,0,players}' @> '[{"id":"2"},{"id":"3"}]'::jsonb;
  perform set_config('club_score.email','player-3@example.invalid',true);
  app:=public.get_my_native_club_league_registration(901);
  assert app->'rostered'='true'::jsonb and app#>>'{request,status}'='approved';
  assert pg_temp.calendar_participation_entry(901) is not distinct from
    '{"eventId":"901","kind":"league","status":"registered","clubStatus":"rostered","teamName":"Fixture Player 3 / Fixture Player 2"}'::jsonb;
  perform set_config('club_score.email','owner@example.invalid',true);
  perform public.manage_native_club_league(901,6,'complete','{"allowUnplayed":true}');
  perform public.manage_native_club_league(901,7,'next_round');
  assert public.get_public_native_club_league_registration(901) is null;
  perform pg_temp.signup_admin(901,'configure','{"entrySize":2,"open":true}');
  perform set_config('club_score.email','player-3@example.invalid',true);
  app:=public.get_my_native_club_league_registration(901);
  assert app->'round'='2'::jsonb and app->'rostered'='true'::jsonb and app->'request'='null'::jsonb;
  assert pg_temp.calendar_participation_entry(901)->>'clubStatus' is not distinct from 'rostered';
  perform set_config('club_score.email','owner@example.invalid',true);
  perform public.manage_native_club_league(901,8,'save_setup',pg_temp.club_roster('[["4","5"],["8","9"]]'));
  perform set_config('club_score.email','player-3@example.invalid',true);
  perform pg_temp.signup_player(901,'request',10);
  assert pg_temp.calendar_participation_entry(901) is not distinct from
    '{"eventId":"901","kind":"league","status":"pending","clubStatus":"invitation_sent"}'::jsonb;
  perform pg_temp.signup_player(901,'withdraw');
  assert pg_temp.calendar_participation_entry(901)->>'clubStatus' is not distinct from 'rostered';

  perform set_config('club_score.email','owner@example.invalid',true);
  perform pg_temp.signup_admin(902,'configure','{"entrySize":1,"open":true}');
  perform public.manage_native_club_league(902,1,'save_setup',pg_temp.club_roster('[["2"],["3"]]'));
  perform pg_temp.expect_signup_error($q$select public.manage_native_club_league(902,2,'generate')$q$,'P0001','%Close signup%');
  perform set_config('club_score.email','player-1@example.invalid',true);
  perform pg_temp.expect_signup_error($q$select pg_temp.signup_player(902,'request',4)$q$,'22023');
  single_a:=pg_temp.signup_player(902,'request')->'request';
  assert single_a->>'status'='pending' and jsonb_array_length(single_a->'players')=1;
  perform set_config('club_score.email','owner@example.invalid',true);
  perform pg_temp.signup_admin(902,'configure','{"entrySize":1,"open":false}');
  perform pg_temp.signup_admin(902,'approve',pg_temp.signup_request_key(single_a));
  a:=pg_temp.signup_admin(902,'decline',pg_temp.signup_request_key(single_a)||'{"revision":2}');
  assert a#>>'{requests,0,status}'='declined' and a#>'{requests,0,revision}'='3'::jsonb;
  perform public.manage_native_club_league(902,2,'generate');

  -- The manual roster still admits approved directory players who cannot use self-service signup.
  perform public.manage_native_club_league(909,0,'save_setup',pg_temp.club_roster('[["12"],["14"]]'));
  season:=public.manage_native_club_league(909,1,'generate');
  assert season#>>'{rounds,0,pools,0,fixtures,0,status}'='unplayed';
  assert public.get_public_native_club_league_registration(909) is null;
end $$;
rollback;

-- Match the existing Calendar audience and date rules, while retaining legacy receipts.
begin;
insert into public.calendar(id,organisation_id) select id,'aaaaaaaa-1111-4111-8111-111111111111'
  from generate_series(911,920) id;
update public.calendar set is_league=false where id in (919,920);
insert into private.native_team_leagues(event_id,revision,state,teams,signup_configured) values
  (918,1,'draft','[{"id":"a0000000-0000-4000-8000-000000000010","name":"Home Team","players":[]}]',true);
insert into private.native_team_league_registration_requests(event_id,player_id,player_name,team_id,team_name)
values(918,1,'Private request name','a0000000-0000-4000-8000-000000000010','Old Team Name');
insert into public.tournament_participants values
  (919,1,null,true,false,null),(920,1,null,true,false,null);
insert into public.event_registrations values
  (gen_random_uuid(),920,'payer@example.invalid',' PLAYER-1@EXAMPLE.INVALID ',null,'registered');
set local role authenticated;
do $$begin
  for event in 911..917 loop
    perform set_config('club_score.email','owner@example.invalid',true);
    perform pg_temp.signup_admin(event,'configure','{"entrySize":1,"open":true}');
    perform set_config('club_score.email','player-1@example.invalid',true);
    perform pg_temp.signup_player(event,'request');
  end loop;
end $$;
reset role;
update public.calendar set is_visible=false where id=911;
update public.calendar set registration_access='code' where id=912;
update public.calendar set sanction_status='pending' where id=913;
update public.calendar set event_status='cancelled' where id=914;
update public.calendar set rankedin_url='https://www.rankedin.com/en/clubleague/100' where id=915;
update public.calendar set end_date=(now() at time zone 'Africa/Johannesburg')::date-1 where id=916;
update public.calendar set registration_closes_at=now()-interval '1 hour' where id=917;
set local role authenticated;
do $$declare actor text;
begin
  perform set_config('club_score.email',' PLAYER-1@EXAMPLE.INVALID ',true);
  assert public.get_my_calendar_participation() is not distinct from '{"events":[
    {"eventId":"917","kind":"league","status":"pending","clubStatus":"pending"},
    {"eventId":"918","kind":"league","status":"pending","teamName":"Home Team"},
    {"eventId":"919","kind":"tournament","status":"registered","paid":true}
  ]}'::jsonb;
  foreach actor in array array['','unknown@example.invalid','player-13@example.invalid','player-16@example.invalid','expired@example.invalid'] loop
    perform set_config('club_score.email',actor,true);
    assert public.get_my_calendar_participation() is not distinct from '{"events":[]}'::jsonb;
  end loop;
end $$;
rollback;

-- Concurrent invitations target one exact player. The Calendar lock keeps a
-- local identity unique across the inviter and partner columns.
set role authenticated;
select set_config('club_score.email','owner@example.invalid',false);
select pg_temp.signup_admin(906,'configure','{"entrySize":2,"open":true}');
reset role;
create extension if not exists dblink;
create function public.fixture_club_invite(p_partner bigint) returns text language plpgsql as $$
begin
  return public.save_my_native_club_league_registration(906,1,1,null,0,'request',p_partner)#>>'{request,status}';
exception when serialization_failure then return sqlstate;
end $$;
do $$declare conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
  split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  leader text:='invite_first'; follower text:='invite_second'; follower_pid integer; blocked boolean:=false;
begin
  perform dblink_connect(leader,conn);
  perform dblink_connect(follower,conn);
  select pid into follower_pid from dblink(follower,'select pg_backend_pid()') t(pid integer);
  perform dblink_exec(leader,'begin');
  perform dblink_exec(leader,'set local role authenticated');
  perform dblink_exec(leader,'set local club_score.email=''player-1@example.invalid''');
  assert (select result from dblink(leader,'select public.fixture_club_invite(2)') t(result text))='invited';
  perform dblink_exec(follower,'set role authenticated');
  perform dblink_exec(follower,'set club_score.email=''player-2@example.invalid''');
  assert dblink_send_query(follower,'select public.fixture_club_invite(3)')=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit;end if;
    perform pg_sleep(.01);
  end loop;
  assert blocked,'Concurrent signup did not reach the event lock';
  perform dblink_exec(leader,'commit');
  assert (select result from dblink_get_result(follower) t(result text))='40001';
  assert (select count(*)=1 and min(player_id)=1 and min(partner_id)=2 from private.native_club_signup_requests where event_id=906);
  perform dblink_disconnect(leader);
  perform dblink_disconnect(follower);
end $$;

-- A concurrent organiser closing signup invalidates the other organiser's
-- in-flight approval review, even though it inspected the same pending entry.
set role authenticated;
select set_config('club_score.email','owner@example.invalid',false);
select pg_temp.signup_admin(910,'configure','{"entrySize":1,"open":true}');
select set_config('club_score.email','player-4@example.invalid',false);
select pg_temp.signup_player(910,'request');
reset role;
create function public.fixture_club_approve_signup(p_request uuid) returns text language plpgsql as $$
begin
  return public.manage_native_club_league_registration(910,1,1,1,'approve',jsonb_build_object('id',p_request,'revision',1))
    #>>'{requests,0,status}';
exception when serialization_failure then return sqlstate;
end $$;
do $$declare conn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),session_user,
  split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  request_id uuid; leader text:='signup_closer'; follower text:='signup_reviewer'; follower_pid integer; blocked boolean:=false;
begin
  select id into strict request_id from private.native_club_signup_requests where event_id=910;
  perform dblink_connect(leader,conn);
  perform dblink_connect(follower,conn);
  select pid into follower_pid from dblink(follower,'select pg_backend_pid()') t(pid integer);
  perform dblink_exec(leader,'begin');
  perform dblink_exec(leader,'set local role authenticated');
  perform dblink_exec(leader,'set local club_score.email=''owner@example.invalid''');
  assert (select revision from dblink(leader,$query$
    select public.manage_native_club_league_registration(910,1,1,1,'configure','{"entrySize":1,"open":false}')->>'signupRevision'
    $query$) t(revision text))='2';
  perform dblink_exec(follower,'set role authenticated');
  perform dblink_exec(follower,'set club_score.email=''admin@example.invalid''');
  assert dblink_send_query(follower,format('select public.fixture_club_approve_signup(%L)',request_id))=1;
  for attempt in 1..500 loop
    if cardinality(pg_blocking_pids(follower_pid))>0 then blocked:=true;exit;end if;
    perform pg_sleep(.01);
  end loop;
  assert blocked,'Concurrent approval did not wait for the signup settings';
  perform dblink_exec(leader,'commit');
  assert (select result from dblink_get_result(follower) t(result text))='40001';
  assert (select not is_open and revision=2 from private.native_club_signup where event_id=910);
  assert (select status='pending' and revision=1 from private.native_club_signup_requests where id=request_id);
  perform dblink_disconnect(leader);
  perform dblink_disconnect(follower);
end $$;
select 'Native Club League signup passed';
