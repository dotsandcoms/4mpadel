-- Apply as one statement in the reviewed staging transaction after account setup.
-- Sources: 20261015093222 (licence records), 20261015105729 (event-year
-- eligibility and renewal), 20261020055919 (archived season reads).
do $rehearsal_licensing$
begin
    if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
        raise exception using errcode = '55000', message = 'Confirm the isolated staging transaction before installing rehearsal licensing.';
    end if;

    if exists (
        select from (values
            ('public.calendar', 'id', 'bigint'::regtype),
            ('public.calendar', 'start_date', 'date'::regtype),
            ('public.players', 'id', 'bigint'::regtype),
            ('public.payments', 'id', 'uuid'::regtype),
            ('public.payments', 'created_at', 'timestamptz'::regtype),
            ('public.temporary_licenses', 'player_id', 'bigint'::regtype),
            ('public.temporary_licenses', 'event_id', 'bigint'::regtype)
        ) prerequisite(relation_name, column_name, type_id)
        where not exists (
            select from pg_catalog.pg_attribute a
            where a.attrelid = to_regclass(prerequisite.relation_name)
                and a.attname = prerequisite.column_name and a.atttypid = prerequisite.type_id
                and a.attnum > 0 and not a.attisdropped
        )
    ) or to_regprocedure('private.admin_module(text)') is null
      or to_regrole('anon') is null
      or to_regrole('authenticated') is null
      or to_regrole('service_role') is null then
        raise exception using errcode = '55000', message = 'Rehearsal licensing needs the reviewed account routines and existing Calendar, player, payment and temporary licence schemas.';
    end if;

    if to_regclass('public.license_seasons') is not null
      or to_regclass('public.annual_licenses') is not null
      or to_regclass('public.temporary_licenses_one_active_event') is not null
      or exists (
        select from pg_catalog.pg_attribute
        where attrelid = 'public.temporary_licenses'::regclass and attname = 'revoked_at' and not attisdropped
      ) or exists (
        select from unnest(array[
            'public.license_today()',
            'public.can_manage_licenses()',
            'public.has_full_license(bigint,integer)',
            'public.player_license_eligibility(bigint,bigint)',
            'public.full_license_quote(bigint,integer)',
            'private.full_license_renewal(bigint,integer)',
            'private.full_license_price(bigint,integer)',
            'private.annual_license_start()'
        ]) existing(signature) where to_regprocedure(existing.signature) is not null
      ) then
        raise exception using errcode = '55000', message = 'Rehearsal licensing overlaps an installed contract. Review the schema before continuing.';
    end if;

    lock table public.temporary_licenses in share row exclusive mode;
    if exists (
        select from public.temporary_licenses where player_id is not null and event_id is not null
        group by player_id, event_id having count(*) > 1
    ) then
        raise exception using errcode = '55000', message = 'Review duplicate temporary licence records before installing the active-entry index.';
    end if;

    create table public.license_seasons (
        year integer primary key check (year between 2026 and 2200),
        price numeric(10,2) not null check (price > 0),
        sales_open boolean not null default false,
        updated_at timestamptz not null default now(),
        renewal_price numeric not null check (renewal_price > 0),
        coverage_starts_on date not null check (coverage_starts_on between make_date(year - 1,1,1) and make_date(year,12,31)),
        archived_at timestamptz,
        constraint archived_license_sales_closed check (archived_at is null or not sales_open)
    );
    create table public.annual_licenses (
        id uuid primary key default gen_random_uuid(),
        player_id bigint not null references public.players(id) on delete cascade,
        season_year integer not null references public.license_seasons(year),
        source text not null check (source in ('payment','manual','complimentary','legacy')),
        payment_id uuid references public.payments(id) on delete set null,
        revoked_at timestamptz,
        created_at timestamptz not null default now(),
        valid_from date not null check (valid_from <= make_date(season_year,12,31)),
        unique (player_id,season_year)
    );
    alter table public.temporary_licenses add column revoked_at timestamptz;
    create unique index temporary_licenses_one_active_event on public.temporary_licenses(player_id,event_id) where revoked_at is null;
    create index on public.annual_licenses(season_year,player_id);

    create function public.license_today() returns date language sql stable set search_path = '' as $body$
        select (now() at time zone 'Africa/Johannesburg')::date
    $body$;

    create function public.can_manage_licenses() returns boolean
    language sql stable security definer set search_path = '' as $body$
        select private.admin_module('licenses')
    $body$;

    create function private.full_license_renewal(p_player bigint,p_year integer) returns boolean
    language sql stable security definer set search_path = '' as $body$
        select exists(select from public.annual_licenses where player_id = p_player and season_year < p_year and revoked_at is null)
    $body$;

    create function private.full_license_price(p_player bigint,p_year integer) returns numeric
    language sql stable security definer set search_path = '' as $body$
        select case when private.full_license_renewal(p_player,p_year) then renewal_price else price end
        from public.license_seasons where year = p_year
    $body$;

    create function public.full_license_quote(p_player_id bigint,p_year integer) returns jsonb
    language sql stable security definer set search_path = '' as $body$
        select jsonb_build_object('year',year,'price',private.full_license_price(p_player_id,year),
            'renewal_eligible',private.full_license_renewal(p_player_id,year),
            'sales_open',sales_open and year >= extract(year from public.license_today())::integer,
            'starts_on',greatest(coverage_starts_on,public.license_today()),'ends_on',make_date(year,12,31))
        from public.license_seasons where year = p_year
    $body$;

    create function private.annual_license_start() returns trigger
    language plpgsql security definer set search_path = '' as $body$
    declare
        v_paid_on date;
    begin
        if new.valid_from is null then
            select (created_at at time zone 'Africa/Johannesburg')::date into v_paid_on from public.payments where id = new.payment_id;
            select greatest(coverage_starts_on,coalesce(v_paid_on,public.license_today())) into new.valid_from
                from public.license_seasons where year = new.season_year;
        end if;
        return new;
    end;
    $body$;
    create trigger annual_license_start before insert on public.annual_licenses
        for each row execute function private.annual_license_start();

    create function public.has_full_license(p_player_id bigint,p_year integer) returns boolean
    language sql stable security definer set search_path = '' as $body$
        select exists(select from public.annual_licenses where player_id = p_player_id and revoked_at is null
            and valid_from <= make_date(p_year,12,31) and season_year >= p_year)
    $body$;

    create function public.player_license_eligibility(p_player_id bigint,p_event_id bigint) returns jsonb
    language sql stable security definer set search_path = '' as $body$
        select jsonb_build_object('year',extract(year from c.start_date)::integer,
            'full',public.has_full_license(p_player_id,extract(year from c.start_date)::integer),
            'temporary',exists(select from public.temporary_licenses t
                where t.player_id = p_player_id and t.event_id = c.id and t.revoked_at is null),
            'purchase_year',s.year,'full_price',private.full_license_price(p_player_id,s.year),
            'renewal_eligible',private.full_license_renewal(p_player_id,s.year),'full_sales_open',coalesce(s.sales_open,false))
        from public.calendar c left join lateral (
            select * from public.license_seasons s where s.year >= extract(year from c.start_date)::integer
                and s.coverage_starts_on <= c.start_date::date and s.sales_open
                and s.year >= extract(year from public.license_today())::integer order by s.year limit 1
        ) s on true where c.id = p_event_id
    $body$;

    alter table public.license_seasons enable row level security;
    alter table public.annual_licenses enable row level security;
    revoke all on table public.license_seasons,public.annual_licenses from public,anon,authenticated,service_role;
    grant select on public.license_seasons to anon,authenticated;
    grant select, insert, update, delete on public.license_seasons,public.annual_licenses to service_role;
    create policy "Published license seasons" on public.license_seasons for select to anon,authenticated using (archived_at is null);
    create policy "License managers read removed seasons" on public.license_seasons
        for select to authenticated using ((select public.can_manage_licenses()));

    revoke all on function public.license_today(),public.can_manage_licenses(),public.full_license_quote(bigint,integer),
        public.has_full_license(bigint,integer),public.player_license_eligibility(bigint,bigint),
        private.full_license_renewal(bigint,integer),private.full_license_price(bigint,integer),private.annual_license_start()
        from public,anon,authenticated,service_role;
    grant execute on function public.license_today(),public.full_license_quote(bigint,integer),public.has_full_license(bigint,integer),
        public.player_license_eligibility(bigint,bigint) to anon,authenticated,service_role;
    grant execute on function public.can_manage_licenses() to authenticated,service_role;
end;
$rehearsal_licensing$;
