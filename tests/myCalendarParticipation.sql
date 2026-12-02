\set ON_ERROR_STOP on
do $$begin
  if current_database()<>'fourm_my_calendar_participation_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_my_calendar_participation_test database';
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
create function auth.email() returns text language sql stable as $$
  select nullif(current_setting('calendar_participation_test.email',true),'')
$$;
create function private.permission_actor_active() returns boolean language sql stable as $$
  select auth.email() is not null and auth.email()<>'expired@example.invalid'
$$;
create function private.admin_module(text) returns boolean language sql stable as $$ select false $$;
create table public.players (id bigint primary key,name text,email text,approved boolean,account_type text);
create view public.players_public as select id,name,approved,account_type from public.players where false;
create table public.organisations (id uuid,status text);
create table public.organisation_members (organisation_id uuid,user_email text,role text);
create table public.calendar (
  id bigint primary key,organisation_id uuid,is_manual boolean default true,is_league boolean default false,
  is_visible boolean default true,sanction_status text default 'approved',registration_access text default 'public',
  event_status text default 'active',start_date date default current_date,end_date date default current_date+7,
  is_weekly boolean default false,is_quick_event boolean default false,
  registration_opens_at timestamptz,registration_closes_at timestamptz
);
create table public.event_registrations(id uuid primary key default gen_random_uuid(),event_id bigint,email text,partner_email text,
  player_id bigint,status text,payment_status text);
create table public.tournament_participants(event_id bigint,profile_id bigint,email text,is_paid boolean,is_test boolean,metadata jsonb);
create table public.tournament_divisions(id uuid primary key,event_id bigint,is_active boolean default true,cancelled_at timestamptz);
create table public.draws(id uuid primary key,event_id bigint,division_id uuid,status text);
create table public.draw_entries(draw_id uuid,player_one_id bigint,player_two_id bigint,status text,source_registration_id uuid);
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261202083000_native_team_league_registration.sql
\ir ../supabase/migrations/20261202200000_my_calendar_participation.sql

insert into public.players values
  (10,'Same name',' Player_%@example.invalid ',true,'player'),(11,'Same name','other@example.invalid',true,'player'),
  (12,'Unapproved player','unapproved@example.invalid',false,'player'),(13,'Staff role','staff@example.invalid',true,'coach'),
  (14,'Expired player','expired@example.invalid',true,'player');
insert into public.calendar(id,is_league) select id,true from generate_series(101,111) id;
insert into public.calendar(id,is_manual) select id,false from generate_series(201,213) id;
insert into public.calendar(id) select id from generate_series(221,228) id;
insert into public.calendar(id) values (9007199254741001);
update public.calendar set is_visible=false where id in (105,206);
update public.calendar set sanction_status='pending' where id in (106,209);
update public.calendar set registration_access='code' where id in (108,207);
update public.calendar set event_status='cancelled' where id in (107,208);
update public.calendar set is_manual=true where id=212;
update public.calendar set registration_closes_at=now()-interval '1 day' where id=102;
update public.calendar set end_date=current_date-1,start_date=current_date-2 where id=109;
update public.calendar set is_quick_event=true where id=110;

insert into private.native_team_leagues(event_id,state,teams,signup_configured)
select c.id,case when c.id=111 then 'completed' else 'draft' end,jsonb_build_array(
  jsonb_build_object('id','8fc577a8-8915-4df9-8e1e-31f85427c1a2','name','Home Club',
    'players',case when c.id in (102,103,104,109) then '[]'::jsonb else '[{"id":"10","name":"Own full name"}]'::jsonb end),
  jsonb_build_object('id','56e361fc-9d50-480a-874c-207366762bea','name','Another Club',
    'players','[{"id":"11","name":"Private opposing name"}]'::jsonb)),true
from public.calendar c where c.is_league;
insert into private.native_team_league_registration_requests(event_id,player_id,player_name,team_id,team_name,status)
select n,10,'Private request name','8fc577a8-8915-4df9-8e1e-31f85427c1a2','Former Home Team Name',state from (values
  (102,'pending'),(103,'withdrawn'),(104,'declined'),(109,'pending'),(111,'approved')) x(n,state);

insert into public.tournament_participants values
  (201,10,null,true,false,null),(202,10,null,true,false,null),(202,10,'old-address@example.invalid',true,false,'{}'),
  (203,10,null,true,false,null),(204,11,'player_%@example.invalid',true,false,null),
  (205,null,' PLAYER_%@example.invalid ',true,false,null),(206,10,null,true,false,null),(207,10,null,true,false,null),
  (208,10,null,true,false,null),(209,10,null,true,false,null),
  (210,10,null,true,false,'{"registration_id":"removed","source":"event_registration"}'),
  (211,10,null,true,true,null),(212,null,'player_%@example.invalid',true,false,null),
  (213,null,'playerZZ@example.invalid',true,false,null),(213,10,null,true,false,'{"manual_unpaid":true}'),
  (9007199254741001,10,null,true,false,null);
insert into public.event_registrations(event_id,email,partner_email,player_id,status,payment_status) values
  (201,'payer@example.invalid',' PLAYER_%@example.invalid ',null,'registered','pending'),
  (203,'player_%@example.invalid',null,10,'withdrawn','paid'),
  (226,'previous-partner-address@example.invalid',null,null,'withdrawn','paid'),
  (227,'old-player-address@example.invalid',null,10,'registered','unpaid');

insert into public.tournament_divisions(id,event_id,is_active,cancelled_at)
select gen_random_uuid(),n,n<>228,case when n=224 then now() end from unnest(array[202,221,222,223,224,225,226,227,228]) n;
insert into public.draws
select gen_random_uuid(),case when v.event_id=223 then 213 else v.event_id end,v.id,
  case when v.event_id=222 then 'draft' when v.event_id=221 then 'completed' else 'published' end
from public.tournament_divisions v;
insert into public.draw_entries
select d.id,11,10,case when d.event_id=225 then 'withdrawn' else 'active' end,
  case when d.event_id=226 then (select r.id from public.event_registrations r where r.event_id=226) end
from public.draws d;

do $$begin
  if has_function_privilege('anon','public.get_my_calendar_participation()','EXECUTE')
    or has_function_privilege('service_role','public.get_my_calendar_participation()','EXECUTE')
    or not has_function_privilege('authenticated','public.get_my_calendar_participation()','EXECUTE')
    or has_table_privilege('authenticated','private.native_team_league_registration_requests','SELECT') then
    raise exception 'Calendar participation is exposed outside of the authenticated self reader';
  end if;
end $$;

set local role authenticated;
do $$declare actual jsonb; actor text;
begin
  perform set_config('calendar_participation_test.email','PLAYER_%@example.invalid',true);
  actual:=public.get_my_calendar_participation();
  if actual is distinct from '{"events":[
    {"eventId":"101","kind":"league","status":"registered","teamName":"Home Club"},
    {"eventId":"102","kind":"league","status":"pending","teamName":"Home Club"},
    {"eventId":"111","kind":"league","status":"registered","teamName":"Home Club"},
    {"eventId":"202","kind":"tournament","status":"registered","paid":true},
    {"eventId":"205","kind":"tournament","status":"registered","paid":true},
    {"eventId":"221","kind":"tournament","status":"registered"},
    {"eventId":"9007199254741001","kind":"tournament","status":"registered","paid":true}
  ]}'::jsonb then raise exception 'Unexpected owned participation: %',actual; end if;
  foreach actor in array array['','unknown@example.invalid','unapproved@example.invalid','staff@example.invalid','expired@example.invalid'] loop
    perform set_config('calendar_participation_test.email',actor,true);
    if public.get_my_calendar_participation() is distinct from '{"events":[]}'::jsonb then
      raise exception 'An ineligible identity received participation';
    end if;
  end loop;
  perform set_config('calendar_participation_test.email','other@example.invalid',true);
  actual:=public.get_my_calendar_participation();
  if actual::text like '%Home Club%' or actual::text like '%9007199254741001%'
    or not actual->'events' @> '[{"eventId":"204","status":"registered","paid":true}]'::jsonb then
    raise exception 'Participation followed another player name or email instead of their exact profile ID';
  end if;
end $$;
reset role;

update private.native_team_league_registration_requests set status='withdrawn' where event_id=102;
set local role authenticated;
do $$begin
  perform set_config('calendar_participation_test.email','player_%@example.invalid',true);
  if public.get_my_calendar_participation()->'events' @> '[{"eventId":"102"}]'::jsonb then
    raise exception 'A withdrawn request remained in participation';
  end if;
end $$;
reset role;

insert into public.players values (15,'Duplicate Contact','player_%@example.invalid',true,'player');
set local role authenticated;
do $$begin
  if public.get_my_calendar_participation() is distinct from '{"events":[]}'::jsonb then
    raise exception 'An ambiguous account received participation';
  end if;
end $$;
rollback;
