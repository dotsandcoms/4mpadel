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
create function auth.email() returns text language sql stable
as $$ select nullif(current_setting('fixture.email',true),'') $$;
create function auth.uid() returns uuid language sql stable
as $$ select md5(auth.email())::uuid $$;
create function private.permission_actor_active() returns boolean language sql stable
as $$ select coalesce(current_setting('fixture.active',true),'true')='true' $$;
create function public.is_super_admin(email text) returns boolean language sql stable
as $$ select email='platform@example.test' $$;

create table public.federations(id uuid primary key);
create table public.players(id bigint primary key,email text,name text);
create table public.federation_members(
  id uuid primary key default gen_random_uuid(),
  federation_id uuid not null references public.federations(id),
  player_id bigint references public.players(id),
  user_email text not null,
  role text not null check (role in ('owner','admin','staff')),
  unique (federation_id,user_email)
);
alter table public.federation_members enable row level security;

insert into public.federations values ('10000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002');
insert into public.players values (9007199254740995,'exact@example.test','Exact Player'),(12,'duplicate@example.test','Existing Member'),
  (13,'ambiguous@example.test','Player One'),(14,'AMBIGUOUS@example.test','Player Two');
insert into public.federation_members values
  ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001',null,'Owner@example.test','owner'),
  ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002',null,'foreign@example.test','owner'),
  ('30000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001',null,'administrator@example.test','admin'),
  ('30000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001',null,'staff@example.test','staff'),
  ('30000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000001',null,'DUPLICATE@example.test','staff'),
  ('30000000-0000-0000-0000-000000000006','10000000-0000-0000-0000-000000000001',null,'patternx@example.test','owner');

\ir ../supabase/migrations/20261207070708_admin_reviewed_federation_members.sql

do $$ begin
  assert not has_function_privilege('anon','public.admin_federation_member_action(uuid,text,jsonb,text)','execute');
  assert not has_function_privilege('service_role','public.admin_federation_member_action(uuid,text,jsonb,text)','execute');
  assert has_function_privilege('authenticated','public.admin_federation_member_action(uuid,text,jsonb,text)','execute');
  assert not has_function_privilege('anon','public.find_admin_federation_member_player(uuid,text)','execute');
  assert not has_function_privilege('service_role','public.find_admin_federation_member_player(uuid,text)','execute');
  assert has_function_privilege('authenticated','public.find_admin_federation_member_player(uuid,text)','execute');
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
  foreach caller in array array['administrator@example.test','staff@example.test','foreign@example.test','pattern_@example.test',''] loop
    perform set_config('fixture.email',caller,true);
    begin
      perform public.admin_federation_member_action(federation,'add_member',add_review,'staff');
      raise exception 'Unrelated actor used federation access.';
    exception when insufficient_privilege then null; end;
    begin
      perform public.find_admin_federation_member_player(federation,'exact@example.test');
      raise exception 'Unrelated actor accessed a player.';
    exception when insufficient_privilege then null; end;
  end loop;

  perform set_config('fixture.email','owner@example.test',true);
  perform set_config('fixture.active','false',true);
  begin
    perform public.admin_federation_member_action(federation,'add_member',add_review,'staff');
    raise exception 'Inactive owner used federation access.';
  exception when insufficient_privilege then null; end;
  perform set_config('fixture.active','true',true);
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

  perform set_config('fixture.email','platform@example.test',true);
  assert public.admin_federation_member_action(federation,'remove_member',current_review||'{"role":"admin"}',null)->>'memberId'=added->>'memberId';
end $$;

reset role;
do $$ begin
  assert not exists(select from public.federation_members where player_id=9007199254740995);
  assert (select count(*) from public.federation_members)=6;
  assert exists(select from public.federation_members where user_email='foreign@example.test' and role='owner');
end $$;
rollback;
