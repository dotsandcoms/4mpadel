\set ON_ERROR_STOP on
\pset pager off

do $$ begin
  if current_database() <> 'fourm_federation_members_test'
    or (inet_server_addr() is not null and current_setting('fourm.disposable_fixture', true) is distinct from 'on')
    or exists (select from pg_namespace where nspname in ('auth','private'))
    or to_regclass('public.federation_members') is not null then
    raise exception 'Use an empty disposable fourm_federation_members_test database.';
  end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

begin;
create schema auth;
create schema private;
create table auth.users(id uuid primary key, email text, deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean);
create table auth.sessions(id uuid primary key, user_id uuid references auth.users(id), not_after timestamptz);
create function auth.jwt() returns jsonb language sql stable
as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.email() returns text language sql stable as $$ select auth.jwt()->>'email' $$;
create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
-- This is the installed helper from 20261110102648_permission_boundaries_for_legacy_admin_and_worker_access.sql.
create function private.permission_actor_active()
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=auth.uid() and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<now())
      and not coalesce(u.is_anonymous,false)
      and lower(u.email)=lower(auth.jwt()->>'email')
      and s.id::text=auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after>now())
  )
$$;
create function public.is_super_admin(email text) returns boolean language sql stable
as $$ select email='platform@example.test' $$;

create function pg_temp.set_fixture_actor(p_email text, p_session text default 'current', p_claim_email text default null)
returns void language plpgsql set search_path='' as $$
begin
  perform set_config('request.jwt.claims', case when p_email is null then '{}' else jsonb_build_object(
    'sub',md5(p_email)::uuid,'email',coalesce(p_claim_email,p_email),'session_id',md5(p_email||p_session)::uuid,
    'role','authenticated')::text end, true);
end $$;
insert into auth.users(id,email) select md5(email)::uuid,email from unnest(array[
  'owner@example.test','administrator@example.test','staff@example.test','foreign@example.test','pattern_@example.test','platform@example.test'
]) as actors(email);
insert into auth.sessions(id,user_id,not_after) select md5(email||'current')::uuid,id,null from auth.users;
insert into auth.sessions(id,user_id,not_after) select md5(email||'expired')::uuid,id,now()-interval '1 day' from auth.users;

create table public.federations(id uuid primary key default gen_random_uuid());
create table public.players(id bigint primary key,email text,name text not null);
create table public.federation_members(
  id uuid primary key default gen_random_uuid(),
  federation_id uuid not null references public.federations(id) on delete cascade,
  player_id bigint references public.players(id) on delete set null,
  user_email text not null,
  role text not null default 'admin' check (role in ('owner','admin','staff')),
  added_by bigint references public.players(id) on delete set null,
  created_at timestamptz not null default timezone('utc',now()),
  unique (federation_id,user_email)
);
alter table public.federation_members enable row level security;

insert into public.federations values ('10000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002');
insert into public.players values (9007199254740995,'exact@example.test','Exact Player'),(12,'duplicate@example.test','Existing Member'),
  (13,'ambiguous@example.test','Player One'),(14,'AMBIGUOUS@example.test','Player Two');
insert into public.federation_members(id,federation_id,player_id,user_email,role) values
  ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001',null,'Owner@example.test','owner'),
  ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002',null,'foreign@example.test','owner'),
  ('30000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001',null,'administrator@example.test','admin'),
  ('30000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001',null,'staff@example.test','staff'),
  ('30000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000001',null,'DUPLICATE@example.test','staff'),
  ('30000000-0000-0000-0000-000000000006','10000000-0000-0000-0000-000000000001',null,'patternx@example.test','owner');

create temp table federation_members_before as table public.federation_members;

\ir ../supabase/migrations/20261208145748_scoped_reviewed_federation_members.sql

do $$ begin
  assert not has_function_privilege('anon','public.admin_federation_member_action(uuid,text,jsonb,text)','execute');
  assert not has_function_privilege('service_role','public.admin_federation_member_action(uuid,text,jsonb,text)','execute');
  assert has_function_privilege('authenticated','public.admin_federation_member_action(uuid,text,jsonb,text)','execute');
  assert not has_function_privilege('anon','public.find_admin_federation_member_player(uuid,text)','execute');
  assert not has_function_privilege('service_role','public.find_admin_federation_member_player(uuid,text)','execute');
  assert has_function_privilege('authenticated','public.find_admin_federation_member_player(uuid,text)','execute');
  assert (select md5(prosrc)='b6df9e6f7599b881165331b0cadba96e' from pg_proc
    where oid='private.permission_actor_active()'::regprocedure);
end $$;

set local role authenticated;

do $$ declare
  federation constant uuid := '10000000-0000-0000-0000-000000000001';
  foreign_federation constant uuid := '10000000-0000-0000-0000-000000000002';
  add_review constant jsonb := '{"playerId":"9007199254740995","email":"exact@example.test"}';
  foreign_review constant jsonb := '{"memberId":"30000000-0000-0000-0000-000000000002","playerId":null,"email":"foreign@example.test","role":"owner"}';
  caller text;
  added jsonb;
  current_review jsonb;
begin
  foreach caller in array array['administrator@example.test','staff@example.test','foreign@example.test','pattern_@example.test',null] loop
    perform pg_temp.set_fixture_actor(caller);
    begin
      perform public.admin_federation_member_action(federation,'add_member',add_review,'staff');
      raise exception 'Unrelated actor used federation access.';
    exception when insufficient_privilege then null; end;
    begin
      perform public.find_admin_federation_member_player(federation,'exact@example.test');
      raise exception 'Unrelated actor accessed a player.';
    exception when insufficient_privilege then null; end;
  end loop;

  perform pg_temp.set_fixture_actor('owner@example.test','expired');
  begin
    perform public.admin_federation_member_action(federation,'add_member',add_review,'staff');
    raise exception 'An expired owner session used federation access.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.set_fixture_actor('owner@example.test','current','foreign@example.test');
  begin
    perform public.find_admin_federation_member_player(foreign_federation,'exact@example.test');
    raise exception 'A changed session email was accepted.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.set_fixture_actor('owner@example.test');
  assert public.find_admin_federation_member_player(federation,'EXACT@example.test')=
    '{"federationId":"10000000-0000-0000-0000-000000000001","player":{"id":"9007199254740995","email":"exact@example.test","name":"Exact Player"}}'::jsonb;
  assert public.find_admin_federation_member_player(federation,'exact@') is null;
  assert public.find_admin_federation_member_player(federation,'exa%t@example.test') is null;
  assert public.find_admin_federation_member_player(federation,'ambiguous@example.test') is null;
  assert public.find_admin_federation_member_player(federation,'duplicate@example.test') is null;
  begin
    perform public.admin_federation_member_action(foreign_federation,'remove_member',foreign_review,null);
    raise exception 'Foreign federation owner was accepted.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.admin_federation_member_action(federation,'remove_member',foreign_review,null);
    raise exception 'Foreign member was removed from the wrong federation.';
  exception when serialization_failure then null; end;
  begin
    perform public.admin_federation_member_action(federation,'add_member',add_review||'{"email":"renamed@example.test"}','staff');
    raise exception 'Changed player receipt was accepted.';
  exception when serialization_failure then null; end;
  begin
    perform public.admin_federation_member_action(federation,'add_member','{"playerId":"12","email":"duplicate@example.test"}','staff');
    raise exception 'Case-only duplicate membership created.';
  exception when unique_violation then null; end;

  added := public.admin_federation_member_action(federation,'add_member',add_review,'staff');
  assert added->>'federationId'=federation::text and added->>'playerId'='9007199254740995';
  current_review := add_review||jsonb_build_object('memberId',added->>'memberId','role','staff');
  assert public.admin_federation_member_action(federation,'change_role',current_review,'admin')->>'role'='admin';
  begin
    perform public.admin_federation_member_action(federation,'remove_member',current_review,null);
    raise exception 'Removal accepted a stale role.';
  exception when serialization_failure then null; end;

  perform pg_temp.set_fixture_actor('platform@example.test');
  assert public.admin_federation_member_action(federation,'remove_member',current_review||'{"role":"admin"}',null)->>'memberId'=added->>'memberId';
end $$;

reset role;
do $$ begin
  assert not exists(select from public.federation_members where player_id=9007199254740995);
  assert (select count(*) from public.federation_members)=6;
  assert exists(select from public.federation_members where user_email='foreign@example.test' and role='owner');
  assert (select jsonb_agg(to_jsonb(member) order by id) from public.federation_members member)
    = (select jsonb_agg(to_jsonb(member) order by id) from federation_members_before member);
end $$;
rollback;
