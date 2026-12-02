\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
create table public.players (
  id bigint primary key,
  email text unique,
  name text,
  created_at timestamptz default now(),
  id_number text,
  contact_number text,
  bio text,
  court_side text,
  playing_hand text,
  last_app_at timestamptz,
  last_app_device jsonb,
  rankedin_id text,
  rankedin_profile_url text,
  rankings jsonb default '[]',
  points integer default 0,
  rank_label text,
  active_ranking_label text,
  preferred_ranking text,
  skill_rating numeric,
  match_form text,
  age integer,
  approved boolean not null default true,
  account_type text not null default 'player'
);
insert into public.players(id,email,rankedin_id,id_number,contact_number) values
  (1,'first@example.test','R000000001','9010101001084','+27 82 000 0101'),
  (2,'second@example.test',' r000000001 ',null,null),
  (3,'third@example.test','R000000003',null,null);
insert into public.players(id,email,name,rankedin_id,created_at) values
  (8,'owner@example.test','Test Player','R000000008','2026-01-01'),
  (9,'fixture@privaterelay.appleid.com','Test Player','R000000008','2026-02-01');

\ir ../supabase/migrations/20261202075501_enforce_rankedin_player_identity.sql
\ir ../scripts/repair-rankedin-player-link.sql

create function pg_temp.expect_error(statement text, expected_state text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate = expected_state then return; end if;
    raise;
  end;
  raise exception 'Expected % for %', expected_state, statement;
end;
$$;

select pg_temp.expect_error($q$insert into public.players (id,rankedin_id) values(4,'R000000001')$q$,'23505');
select pg_temp.expect_error($q$insert into public.players (id,rankedin_id) values(4,'F000000004')$q$,'23514');
select pg_temp.expect_error($q$insert into public.players (id,rankedin_id,rankedin_profile_url)
  values(4,'R000000004','https://www.rankedin.com/en/player/R000000001')$q$,'23514');
insert into public.players (id,rankedin_id,rankedin_profile_url)
  values(4,'R000000004','https://www.rankedin.com/en/player/R000000004/profile-name');
update public.players set rankings='[{"org":"Other player"}]', points=85,
  rank_label='503', skill_rating=12.27, preferred_ranking='SAPA ranking' where id=3;
do $$
declare receipt jsonb;
begin
  receipt := pg_temp.repair_rankedin_player_link(3,'R000000003','R000000005',
    'https://www.rankedin.com/en/player/R000000005');
  if not exists (
    select from private.rankedin_reconciliation_receipts where id=(receipt->>'receipt_id')::bigint
      and (before_state->>'points')::int=85
  ) or not exists (
    select from public.players where id=3 and rankedin_id='R000000005'
      and points=0 and rankings='[]' and skill_rating is null and preferred_ranking='SAPA ranking'
  ) then
    raise exception 'A reviewed link repair must reset imported fields and save the before-state';
  end if;
end;
$$;
select pg_temp.expect_error($q$select pg_temp.repair_rankedin_player_link(3,'R000000003')$q$,'P0001');
select pg_temp.expect_error($q$select pg_temp.repair_rankedin_player_link(3,'R000000005','R000000004',
 'https://www.rankedin.com/en/player/R000000004')$q$,'23505');
update public.players set rankedin_id=null where id=2;
select pg_temp.expect_error($q$update public.players set rankedin_id='R000000001' where id=2$q$,'23505');
delete from public.players where id=1;
update public.players set rankedin_id='r000000001' where id=2;
do $$
begin
  if (select player_ids from private.rankedin_player_claims where rankedin_id='R000000001') <> array[2::bigint] then
    raise exception 'The sole owner must retain the claim';
  end if;
  if has_table_privilege('authenticated','private.rankedin_player_claims','select')
      or has_table_privilege('service_role','private.rankedin_player_claims','insert')
      or has_table_privilege('service_role','private.rankedin_reconciliation_receipts','select') then
    raise exception 'Claims and recovery data must remain private';
  end if;
end;
$$;

insert into public.players(id,email,id_number,contact_number)
  values(1,'first@example.test','9010101001084','+27 82 000 0101');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select pg_temp.expect_error($q$insert into public.players(id,email,id_number,contact_number)
  values(5,'other@example.test','901010-1001084','082 000 0101')$q$,'23505');
select pg_temp.expect_error($q$update public.players set rankedin_id='R000000006' where id=3$q$,'42501');
insert into public.players(id,email,id_number,contact_number)
  values(5,'first@example.test','9010101001084','0820000101') on conflict(email) do nothing;
insert into public.players(id,email,id_number,contact_number)
  values(5,'same-phone@example.test','9202101001084','0820000101');

select set_config('request.jwt.claim.sub','',true);
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
  deleted_at timestamptz, banned_until timestamptz, raw_app_meta_data jsonb);
create table auth.identities (id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users, provider text, email text, updated_at timestamptz);
create table auth.refresh_tokens (user_id uuid references auth.users, revoked boolean);
create table auth.sessions (user_id uuid references auth.users);
create table public.player_profile_details (player_id bigint references public.players, playtomic_proof_path text);
create table public.playtomic_profile_extractions (player_id bigint references public.players);
create table public.event_registrations (email text, partner_email text, registered_by text);
create table public.payments (metadata jsonb);
create table public.player_devices (player_id bigint references public.players, email text,
  fingerprint text, first_seen_at timestamptz, last_seen_at timestamptz, device jsonb, unique (email, fingerprint));
create table public.player_push_tokens (player_id bigint references public.players, email text, token text unique);
create table public.native_welcome_emails (user_id uuid, status text, last_error text);
create table public.push_outbox (email text, type text, obsolete boolean);
create schema messaging;
create table messaging.accounts (user_id uuid primary key, player_id bigint references public.players, rules_version text, suspended boolean);
insert into auth.users(id,email,email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000008','owner@example.test',now()),
  ('00000000-0000-0000-0000-000000000009','fixture@privaterelay.appleid.com',now());
insert into auth.identities(user_id, provider, email) values
  ('00000000-0000-0000-0000-000000000008','email','owner@example.test'),
  ('00000000-0000-0000-0000-000000000009','apple','fixture@privaterelay.appleid.com');
insert into public.player_push_tokens values (9,'someone-else@example.test','test-device-token');

\ir ../scripts/merge-apple-relay-player.sql

select pg_temp.expect_error($q$select pg_temp.merge_apple_relay_player(8,9)$q$,'P0001');
update public.player_push_tokens set email='fixture@privaterelay.appleid.com';
select pg_temp.merge_apple_relay_player(8,9);
do $$
begin
  if exists(select from public.players where id=9)
      or (select player_ids from private.rankedin_player_claims where rankedin_id='R000000008') <> array[8::bigint]
      or not exists (select from private.rankedin_reconciliation_receipts
        where player_id=9 and keeper_id=8 and before_state #>> '{duplicate_player,id}'='9')
      or not exists (select from auth.identities where user_id='00000000-0000-0000-0000-000000000008' and provider='apple')
      or not exists (select from public.player_push_tokens where player_id=8 and email='owner@example.test' and token='test-device-token') then
    raise exception 'The surviving profile must own the Rankedin claim, Apple login and push token';
  end if;
end;
$$;
rollback;
