-- Controlled staging release on an independently verified isolated connection.
-- In the release transaction, set fourm.rehearsal_target to 'isolated-staging'.
-- This file installs prerequisites only. An existing target object aborts the
-- entire statement so a partial or differently installed foundation is preserved.
do $foundation$
declare
  missing text;
begin
  if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
    raise exception 'The account foundation requires an explicit isolated staging target' using errcode = '55000';
  end if;

  if (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) <> 3
    or not exists (select from pg_roles where rolname = 'service_role' and rolbypassrls)
    or not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('auth') is null or to_regnamespace('private') is null then
    raise exception 'The account foundation requires the Supabase roles, an elevated database owner, and the Auth and private schemas'
      using errcode = '55000';
  end if;

  if not has_schema_privilege('authenticated', 'private', 'USAGE')
    or not has_schema_privilege('service_role', 'private', 'USAGE')
    or not has_schema_privilege(current_user, 'public', 'CREATE')
    or not has_schema_privilege(current_user, 'private', 'CREATE') then
    raise exception 'The account foundation requires the installed schema grants' using errcode = '55000';
  end if;

  select string_agg(v.relation, ', ' order by v.relation) into missing
  from (values ('auth.users'), ('auth.sessions'), ('public.admin_sidebar_permissions'),
    ('public.calendar'), ('public.tournament_divisions')) v(relation)
  left join pg_class c on c.oid = to_regclass(v.relation)
  where c.relkind is null or c.relkind not in ('r', 'p')
    or not has_table_privilege(current_user, c.oid, 'SELECT');
  if missing is not null then
    raise exception 'Required readable tables for the account foundation: %', missing using errcode = '55000';
  end if;

  select string_agg(v.relation || '.' || v.field, ', ' order by v.relation, v.field) into missing
  from (values
    ('auth.users', 'id', 'uuid', true), ('auth.users', 'deleted_at', 'timestamptz', false),
    ('auth.users', 'banned_until', 'timestamptz', false), ('auth.users', 'is_anonymous', 'boolean', false),
    ('auth.sessions', 'id', 'uuid', true), ('auth.sessions', 'user_id', 'uuid', true),
    ('auth.sessions', 'not_after', 'timestamptz', false),
    ('public.admin_sidebar_permissions', 'email', 'text', false),
    ('public.admin_sidebar_permissions', 'role', 'text', false),
    ('public.admin_sidebar_permissions', 'allowed_tabs', 'text[]', false),
    ('public.calendar', 'id', 'bigint', true), ('public.tournament_divisions', 'id', 'uuid', true)
  ) v(relation, field, typ, required)
  left join pg_attribute a on a.attrelid = to_regclass(v.relation) and a.attname = v.field
    and a.attnum > 0 and not a.attisdropped
  where a.atttypid is distinct from to_regtype(v.typ) or (v.required and not a.attnotnull);
  if missing is not null then
    raise exception 'Missing or incompatible account foundation columns: %', missing using errcode = '55000';
  end if;

  if not exists (
    select from pg_attribute a where a.attrelid = 'auth.users'::regclass and a.attname = 'email'
      and not a.attisdropped and a.atttypid in ('text'::regtype, 'varchar'::regtype)
  ) then
    raise exception 'The account foundation requires a text-compatible auth.users.email' using errcode = '55000';
  end if;

  select string_agg(v.relation, ', ' order by v.relation) into missing
  from (values ('auth.users'), ('auth.sessions'), ('public.calendar'), ('public.tournament_divisions')) v(relation)
  where not exists (
    select from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and k.conkey = array[a.attnum]
    where k.conrelid = to_regclass(v.relation) and k.contype = 'p' and not k.condeferrable
      and k.convalidated and a.attname = 'id' and not a.attisdropped
  );
  if missing is not null then
    raise exception 'The account foundation requires non-deferrable id primary keys on: %', missing using errcode = '55000';
  end if;

  if not has_column_privilege(current_user, 'auth.users', 'id', 'REFERENCES')
    or not has_column_privilege(current_user, 'public.calendar', 'id', 'REFERENCES')
    or not has_column_privilege(current_user, 'public.tournament_divisions', 'id', 'REFERENCES') then
    raise exception 'The account foundation requires REFERENCES on the Auth, Calendar and division IDs' using errcode = '55000';
  end if;

  select string_agg(v.signature, ', ' order by v.signature) into missing
  from (values ('auth.uid()', 'uuid'), ('auth.email()', 'text'), ('auth.jwt()', 'jsonb'),
    ('public.is_super_admin(text)', 'boolean')) v(signature, result_type)
  left join pg_proc p on p.oid = to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.result_type) or p.proretset
    or p.prokind <> 'f' or p.provolatile not in ('s', 'i')
    or not has_function_privilege(current_user, p.oid, 'EXECUTE');
  if missing is not null then
    raise exception 'Missing or incompatible account foundation routines: %', missing using errcode = '55000';
  end if;

  select string_agg(name, ', ' order by name) into missing
  from (
    select signature as name
    from (values ('public.account_is_active()'), ('private.permission_actor_active()'), ('private.admin_module(text)')) v(signature)
    where to_regprocedure(signature) is not null
    union all
    select relation
    from (values ('public.tournament_access'), ('public.tournament_workspace'), ('public.tournament_confirmations'),
      ('public.tournament_schedules'), ('public.tournament_finalisations'), ('public.tournament_audit'),
      ('public.tournament_audit_id_seq')) v(relation)
    where to_regclass(relation) is not null
    union all
    select p.oid::regprocedure::text
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and left(p.proname, 3) = 'tm_'
  ) collisions;
  if missing is not null then
    raise exception 'The account and tournament foundation already has target objects: %', missing using errcode = '55000';
  end if;

  -- Canonical account and session checks from mobile 20261009080423 and 20261110102648.
  create function public.account_is_active()
  returns boolean language sql stable security definer set search_path = ''
  as $definition$
    select exists (select 1 from auth.users u where u.id = (select auth.uid()) and u.deleted_at is null)
  $definition$;

  create function private.permission_actor_active()
  returns boolean language sql stable security definer set search_path = '' as $definition$
    select exists (
      select 1 from auth.users u join auth.sessions s on s.user_id = u.id
      where u.id = auth.uid() and u.deleted_at is null
        and (u.banned_until is null or u.banned_until < now())
        and not coalesce(u.is_anonymous, false)
        and lower(u.email) = lower(auth.jwt()->>'email')
        and s.id::text = auth.jwt()->>'session_id'
        and (s.not_after is null or s.not_after > now())
    )
  $definition$;

  create function private.admin_module(p_tab text)
  returns boolean language sql stable security definer set search_path = '' as $definition$
    select private.permission_actor_active() and (
      public.is_super_admin(auth.email()) or exists (
        select 1 from public.admin_sidebar_permissions a
        where lower(a.email) = lower(auth.email())
          and (a.role = 'super_admin' or p_tab = any(a.allowed_tabs))
      )
    )
  $definition$;

  revoke all on function public.account_is_active(), private.permission_actor_active(), private.admin_module(text)
    from public, anon, authenticated, service_role;
  grant execute on function public.account_is_active(), private.permission_actor_active(), private.admin_module(text)
    to authenticated, service_role;

  -- Canonical Tournament Manager relations from root 20260916100000.
  create table public.tournament_access (
    event_id bigint references public.calendar(id) on delete cascade,
    user_id uuid references auth.users(id) on delete cascade,
    capabilities text[] not null default '{}',
    updated_at timestamptz not null default now(),
    updated_by uuid references auth.users(id),
    primary key (event_id, user_id),
    check (capabilities <@ array['settings','players','seeds','draws','schedule','results','corrections','finance','access']::text[])
  );

  create table public.tournament_workspace (
    event_id bigint primary key references public.calendar(id) on delete cascade,
    settings jsonb not null default '{}',
    revision integer not null default 0,
    updated_at timestamptz not null default now()
  );

  create table public.tournament_confirmations (
    division_id uuid primary key references public.tournament_divisions(id) on delete cascade,
    event_id bigint not null references public.calendar(id) on delete cascade,
    configuration jsonb not null default '{"format":"knockout","groups":1,"advancers":2,"points":24,"sets_to_win":2}',
    review jsonb not null default '{"excluded":[],"exceptions":{},"seeds":[]}',
    players_fingerprint text,
    players_confirmed_at timestamptz,
    seeds_confirmed_at timestamptz,
    format_confirmed_at timestamptz,
    revision integer not null default 0,
    updated_by uuid references auth.users(id)
  );

  create table public.tournament_schedules (
    event_id bigint primary key references public.calendar(id) on delete cascade,
    revision integer not null default 1,
    source_fingerprint text not null,
    assignments jsonb not null default '{}',
    fixtures jsonb not null default '[]',
    settings jsonb not null default '{}',
    status text not null default 'draft' check (status in ('draft', 'published')),
    published_assignments jsonb,
    published_revision integer,
    updated_at timestamptz not null default now(),
    updated_by uuid references auth.users(id)
  );

  create table public.tournament_finalisations (
    division_id uuid primary key references public.tournament_divisions(id) on delete cascade,
    event_id bigint not null references public.calendar(id) on delete cascade,
    fingerprint text not null,
    finalised_at timestamptz not null default now(),
    finalised_by uuid not null references auth.users(id)
  );

  create table public.tournament_audit (
    id bigint generated always as identity primary key,
    event_id bigint not null references public.calendar(id) on delete cascade,
    action text not null,
    details jsonb not null default '{}',
    actor uuid references auth.users(id),
    created_at timestamptz not null default now()
  );

  alter table public.tournament_access enable row level security;
  alter table public.tournament_workspace enable row level security;
  alter table public.tournament_confirmations enable row level security;
  alter table public.tournament_schedules enable row level security;
  alter table public.tournament_finalisations enable row level security;
  alter table public.tournament_audit enable row level security;

  revoke all on table public.tournament_access, public.tournament_workspace, public.tournament_confirmations,
    public.tournament_schedules, public.tournament_finalisations, public.tournament_audit
    from public, anon, authenticated, service_role;
  grant select, insert, update, delete on table public.tournament_access, public.tournament_workspace,
    public.tournament_confirmations, public.tournament_schedules, public.tournament_finalisations, public.tournament_audit
    to service_role;
  revoke all on sequence public.tournament_audit_id_seq from public, anon, authenticated, service_role;
  grant usage on sequence public.tournament_audit_id_seq to service_role;
  notify pgrst, 'reload schema';
end
$foundation$;
