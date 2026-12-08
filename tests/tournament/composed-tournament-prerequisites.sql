-- Match existing host schema dependencies outside this release. Exact private
-- fingerprints, canonical ranking and the installed platform creator run as authored.
alter table public.tournament_divisions
  add column seeding_ranking_source text not null default 'active',
  add column gender text;
alter table public.event_registrations add column pay_token uuid,
  add column created_at timestamptz not null default now(), alter column full_name set not null;
alter table public.players add column rankedin_id text;
alter table public.event_play_days add column updated_at timestamptz not null default now();
alter table public.draw_matches add column if not exists is_featured boolean not null default false;
create table public.annual_licenses(id uuid primary key default gen_random_uuid(),player_id bigint references public.players(id),
  season_year integer not null,revoked_at timestamptz);
create or replace function public.has_full_license(p_player_id bigint,p_year integer) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from public.annual_licenses where player_id=p_player_id and season_year=p_year and revoked_at is null)
$$;
create or replace function public.player_license_eligibility(p_player_id bigint,p_event_id bigint) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('year',extract(year from c.start_date)::integer,
 'full',public.has_full_license(p_player_id,extract(year from c.start_date)::integer),
 'temporary',exists(select 1 from public.temporary_licenses t where t.player_id=p_player_id and t.event_id=c.id and t.revoked_at is null))
 from public.calendar c where c.id=p_event_id
$$;
create or replace function public.account_is_active() returns boolean language sql stable security definer set search_path='' as $$
  select private.permission_actor_active()
$$;
create or replace function public.is_org_admin(p_org_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.organisation_members
    where organisation_id=p_org_id and lower(user_email)=lower(auth.jwt()->>'email') and role in ('owner','admin'))
$$;
create or replace function public.is_4m_admin() returns boolean language sql stable security definer set search_path='' as $$
  select coalesce(auth.jwt()->>'role','')='service_role' or exists (
    select from public.admin_sidebar_permissions p where lower(p.email)=lower(auth.jwt()->>'email')
  )
$$;
create or replace function public.can_manage_native_draw(p_event_id bigint) returns boolean language sql stable security definer set search_path='' as $$
  select public.is_4m_admin() or exists(select from public.calendar c where c.id=p_event_id
    and c.organisation_id is not null and public.is_org_admin(c.organisation_id))
$$;
grant usage on schema auth to anon, service_role;
\ir organiser-linked-plates-legacy-creator.sql
grant execute on function public.native_create_linked_plate(bigint,uuid,timestamptz,jsonb) to service_role;
