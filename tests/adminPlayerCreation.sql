-- Run only against the empty local test database.
\set ON_ERROR_STOP on
begin;
do $$ begin
    if current_database() <> 'fourm_data_api_grant_test' or exists(select from pg_tables where schemaname='public') then
        raise exception 'Use the empty disposable fourm_data_api_grant_test database.';
    end if;
    if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
    if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql as $$ select 'eeeeeeee-0000-0000-0000-000000000000'::uuid $$;
create function auth.email() returns text language sql as $$ select current_setting('test.actor') $$;
create function public.is_super_admin(text) returns boolean language sql as $$ select $1='admin' $$;
create function private.permission_actor_active() returns boolean language sql as $$ select true $$;
create table public.players (
    id bigint generated always as identity primary key, name text, rank_label text, points integer, win_rate text,
    image_url text, home_club text, club_id uuid, age_group text, category text, level text, nationality text, bio text,
    sponsors text, contact_number text, email text, gender text, approved boolean, region text, racket_brand text,
    playing_hand text, court_side text, instagram_link text, player_team text, id_number text, age integer,
    paid_registration boolean default false
);
create table public.player_profile_details(player_id bigint primary key references public.players, date_of_birth date not null);
\ir ../supabase/migrations/20261218053548_admin_player_identity.sql
grant usage on schema private to authenticated;
set local role authenticated;
set local test.actor='host';
do $$ begin
    begin
        perform public.admin_create_player('{"name":"Test"}','example','2000-01-01');
        raise exception 'unauthorised creation';
    exception when insufficient_privilege then null; end;
end $$;
set local test.actor='admin';
do $$
declare
    profile jsonb := '{"name":"Test","category":"Beginner","paid_registration":true,"id":42}';
begin
    begin
        perform public.admin_create_player(profile,'   ','2000-01-01');
        raise exception 'blank identity saved';
    exception when invalid_parameter_value then null; end;
    begin
        perform public.admin_create_player(profile,'example',current_date + 10);
        raise exception 'future date saved';
    exception when invalid_parameter_value then null; end;
    perform public.admin_create_player(profile,' example ','2000-01-01');
end $$;
reset role;
do $$ begin
    assert (select count(*)=1 from public.players);
    assert (select p.id<>42 and not p.paid_registration and p.id_number='example' and d.date_of_birth='2000-01-01'
        and p.age=extract(year from age((now() at time zone 'Africa/Johannesburg')::date,d.date_of_birth))
        from public.players p join public.player_profile_details d on d.player_id=p.id);
    assert not has_function_privilege('anon','public.admin_create_player(jsonb,text,date)','EXECUTE');
    assert not has_table_privilege('authenticated','public.player_profile_details','SELECT');
end $$;
rollback;
