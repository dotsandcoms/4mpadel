\set ON_ERROR_STOP on
begin;

do $$
begin
  if current_database() <> 'fourm_following_provider_cutover_test' or to_regclass('public.players') is not null then
    raise exception 'Use an empty fourm_following_provider_cutover_test database';
  end if;
  if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;

create table public.players (id bigint primary key,rankedin_id text,name text,image_url text,approved boolean);
create table public.local_player_follows (player_id bigint);
create table public.pro_player_follows (player_id integer,player_name text);
create table public.pro_match_bookmarks (match_id integer,bookmarked boolean,expires_at timestamptz);
create table public.following_sync_state (
  source_key text primary key,snapshot jsonb not null default '{}',checked_at timestamptz,lease_id uuid,lease_until timestamptz
);

\ir ../supabase/migrations/20261007190000_padel_api_backoff.sql
\ir ../supabase/migrations/20261210053830_following_rankedin_cutover.sql

insert into public.players (id,rankedin_id,name,approved)
select id,'R00000000'||id,'Synthetic local player',true from generate_series(1,8) as id;
insert into public.local_player_follows select id from public.players;
insert into public.pro_player_follows values (12,'Synthetic pro player');
insert into public.pro_match_bookmarks values (13,true,now()+interval '1 hour'),(14,true,now()-interval '1 hour');

do $$
begin
  if exists (
    select from (values ('anon'), ('authenticated')) r(name)
    cross join (values ('public.claim_following_sources(integer)'),('public.claim_pro_following_sources(integer)')) f(signature)
    where has_function_privilege(r.name,f.signature,'execute')
  ) or has_function_privilege('service_role','private.claim_following_sources(integer,boolean)','execute') then
    raise exception 'Following claims bypass service-only wrappers';
  end if;
end $$;

set local role service_role;
do $$
declare claims jsonb;
begin
  claims:=public.claim_pro_following_sources(2);
  if jsonb_array_length(claims)<>2 or claims->0->>'source_key' is distinct from 'pro_match:13'
    or claims->1->>'source_key' is distinct from 'pro_player:12'
    or nullif(claims->0->>'lease_id','') is null or nullif(claims->1->>'lease_id','') is null then
    raise exception 'Pro sources were starved by the local backlog or did not receive leases';
  end if;
  if public.claim_pro_following_sources() <> '[]'::jsonb then
    raise exception 'An active pro lease was claimed twice';
  end if;
end $$;
reset role;

do $$
begin
  if exists (select from public.following_sync_state where source_key like 'local:%') then
    raise exception 'The filtered claim leased a RankedIn source';
  end if;
  update public.following_sync_state set lease_until=now()-interval '1 minute';
  perform public.pause_padel_api(now()+interval '1 hour');
end $$;

set local role service_role;
do $$
declare legacy_claims jsonb;
begin
  if public.claim_pro_following_sources(12) <> '[]'::jsonb then
    raise exception 'The filtered claim ignored Pro provider backoff';
  end if;
  legacy_claims:=public.claim_following_sources();
  if jsonb_array_length(legacy_claims)<>6 or exists (
    select from jsonb_array_elements(legacy_claims) r
    where r->>'source' is distinct from 'local' or nullif(r->>'rankedin_id','') is null
  ) then raise exception 'The legacy claim no longer returns its default RankedIn batch'; end if;
end $$;
reset role;

update public.padel_api_backoff set retry_until=now()-interval '1 minute';
update public.following_sync_state set checked_at=now() where source_key='pro_player:12';
set local role service_role;
do $$
declare claims jsonb;
begin
  claims:=public.claim_pro_following_sources(null);
  if jsonb_array_length(claims)<>1 or claims->0->>'source_key' is distinct from 'pro_match:13' then
    raise exception 'Expired pro leases did not retry or the refresh interval was ignored';
  end if;
end $$;
rollback;
