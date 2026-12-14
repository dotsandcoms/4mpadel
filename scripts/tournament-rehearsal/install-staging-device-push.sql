\set ON_ERROR_STOP on
\if :{?push_token_sha256}
\else
\getenv push_token_sha256 FOURM_STAGING_PUSH_TOKEN_SHA256
\endif
-- Apply deliberately through the verified Staging CLI. This is not a shared migration.
begin isolation level read committed;
set local search_path = pg_catalog;
set local lock_timeout = '5s';
set local statement_timeout = '25s';

select coalesce((
    current_database() = 'postgres' and :'DBNAME' = 'postgres'
      and ((:'HOST' = 'db.cefmzkwabdqqoagxhekc.supabase.co' and :'USER' = 'postgres')
        or (:'HOST' ~ '^[a-z0-9-]+\.pooler\.supabase\.com$' and :'USER' = 'postgres.cefmzkwabdqqoagxhekc'))
  ) or (
    current_database() = 'fourm_staging_device_push_test'
      and inet_server_addr() is null and current_setting('fourm.disposable_fixture', true) = 'on'
  ), false) as verified_staging_target \gset
\if :verified_staging_target
\else
do $$ begin raise exception 'Use the verified isolated 4M Staging database.' using errcode = '55000'; end $$;
\endif

do $guard$
begin
  if not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or not exists (
      select from pg_class c where c.oid = to_regclass('private.staging_fixed_pair_forward_events')
        and c.relkind = 'r' and c.relrowsecurity
        and not exists (select from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role')
          and (has_any_column_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
            or has_table_privilege(r.oid, c.oid, 'DELETE,TRUNCATE,TRIGGER')))
    ) or not exists (
      select from pg_proc p where p.oid = to_regprocedure('private.is_staging_paid_checkout_event(bigint)')
        and p.prosecdef and p.proconfig = array['search_path=""']
        and md5(p.prosrc) = '1a094242abff5b603a11fbdeeeb494c1'
        and not exists (select from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role')
          and has_function_privilege(r.oid, p.oid, 'EXECUTE'))
    ) or to_regclass('private.staging_device_push_rehearsal') is not null then
    raise exception 'Check the installed isolated paid rehearsal and device push state before applying.' using errcode = '55000';
  end if;
end
$guard$;

create table private.staging_device_push_rehearsal (
  singleton boolean primary key default true check (singleton),
  event_id bigint not null,
  recipient_auth_id uuid not null,
  expo_project_id uuid not null check (expo_project_id not in (
    '00000000-0000-0000-0000-000000000000', '3ed962c3-654a-4a9c-8586-3ee01cd6cb10')),
  token_sha256 text not null check (token_sha256 ~ '^[0-9a-f]{64}$'),
  device_token text,
  state text not null default 'unregistered' check (
    state in ('unregistered', 'registered', 'claimed', 'accepted', 'receipt_ok', 'failed', 'uncertain')),
  claim_id uuid,
  ticket_id text check (ticket_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  check ((state = 'registered') = (device_token is not null)),
  check ((state in ('unregistered', 'registered')) = (claim_id is null)),
  check (state not in ('accepted', 'receipt_ok') or ticket_id is not null),
  check (state not in ('unregistered', 'registered', 'claimed') or ticket_id is null)
);
alter table private.staging_device_push_rehearsal enable row level security;
revoke all on table private.staging_device_push_rehearsal from public, anon, authenticated, service_role;

create function private.staging_device_push_eligible(p_event_id bigint, p_recipient_id uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from private.staging_fixed_pair_forward_events f
    join public.calendar c on c.id = f.event_id and c.organisation_id = f.organisation_id
    join auth.users u on u.id = p_recipient_id
    join public.players p on p.email = u.email
      and p.id = 1200000001 + ((hashtextextended(c.slug, 1) & 9223372036854775807) % 150000000)
    where c.id = p_event_id and c.is_manual is true and p.approved is true
      and private.is_staging_paid_checkout_event(c.id)
      and u.email = 'rehearsal-' || substr(c.slug, length('paid-rehearsal-') + 1) || '-001@example.test'
      and u.email_confirmed_at is not null and u.deleted_at is null and u.is_anonymous is not true
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
    for share of f, c, u, p;
  return found;
end
$$;

create function private.lock_staging_device_push(p_event_id bigint, p_recipient_id uuid, p_expo_project_id uuid)
returns private.staging_device_push_rehearsal language plpgsql set search_path = '' as $$
declare
  device private.staging_device_push_rehearsal;
begin
  if auth.jwt()->>'role' is distinct from 'service_role' then
    raise exception 'Use the isolated Staging push worker.' using errcode = '42501';
  end if;
  select * into device from private.staging_device_push_rehearsal
  where singleton and event_id = p_event_id and recipient_auth_id = p_recipient_id and expo_project_id = p_expo_project_id
  for update;
  if not found or not private.staging_device_push_eligible(p_event_id, p_recipient_id) then
    raise exception 'Use the configured fictional Staging event, payer and Expo project.' using errcode = '42501';
  end if;
  return device;
end
$$;

create function private.staging_device_push_receipt(device private.staging_device_push_rehearsal)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('state', device.state, 'claimId', device.claim_id, 'ticketId', device.ticket_id))
$$;
revoke all on function private.staging_device_push_eligible(bigint, uuid),
  private.lock_staging_device_push(bigint, uuid, uuid),
  private.staging_device_push_receipt(private.staging_device_push_rehearsal)
  from public, anon, authenticated, service_role;

create function public.register_staging_device_push(p_event_id bigint, p_recipient_id uuid, p_expo_project_id uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  device private.staging_device_push_rehearsal;
begin
  device := private.lock_staging_device_push(p_event_id, p_recipient_id, p_expo_project_id);
  if p_token is null or octet_length(p_token) > 147
    or p_token !~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,128}\]$'
    or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') is distinct from device.token_sha256 then
    raise exception 'The device does not match the approved Staging token.' using errcode = '42501';
  end if;
  if device.state = 'unregistered' then
    update private.staging_device_push_rehearsal set state = 'registered', device_token = p_token
    where singleton returning * into strict device;
  end if;
  return private.staging_device_push_receipt(device);
end
$$;

create function public.claim_staging_device_push(p_event_id bigint, p_recipient_id uuid, p_expo_project_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  device private.staging_device_push_rehearsal;
  token text;
begin
  device := private.lock_staging_device_push(p_event_id, p_recipient_id, p_expo_project_id);
  if device.state <> 'registered' then
    return private.staging_device_push_receipt(device);
  end if;
  token := device.device_token;
  update private.staging_device_push_rehearsal set state = 'claimed', claim_id = gen_random_uuid(), device_token = null
  where singleton returning * into strict device;
  return private.staging_device_push_receipt(device) || jsonb_build_object('token', token);
end
$$;

create function public.finish_staging_device_push(p_event_id bigint, p_recipient_id uuid, p_expo_project_id uuid,
  p_claim_id uuid, p_state text, p_ticket_id text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  device private.staging_device_push_rehearsal;
begin
  device := private.lock_staging_device_push(p_event_id, p_recipient_id, p_expo_project_id);
  if p_claim_id is null or p_claim_id is distinct from device.claim_id
    or p_state is null or p_state not in ('accepted', 'receipt_ok', 'failed', 'uncertain')
    or (p_ticket_id is not null and p_ticket_id !~ '^[A-Za-z0-9_-]{1,128}$') then
    raise exception 'Use the exact claimed Staging push and a valid outcome.' using errcode = '22023';
  end if;

  if (p_state, p_ticket_id) is not distinct from (device.state, device.ticket_id) then
    return private.staging_device_push_receipt(device);
  end if;
  if not (
    (device.state = 'claimed' and (
      (p_state = 'accepted' and p_ticket_id is not null)
      or (p_state in ('failed', 'uncertain') and p_ticket_id is null)
    )) or (
      device.state = 'accepted' and p_state in ('receipt_ok', 'failed', 'uncertain')
      and p_ticket_id is not distinct from device.ticket_id
    )
  ) then
    raise exception 'The Staging push outcome cannot be changed to that state.' using errcode = '55000';
  end if;
  update private.staging_device_push_rehearsal set state = p_state, ticket_id = p_ticket_id
  where singleton returning * into strict device;
  return private.staging_device_push_receipt(device);
end
$$;

create function public.get_staging_device_push(p_event_id bigint, p_recipient_id uuid, p_expo_project_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select private.staging_device_push_receipt(private.lock_staging_device_push(p_event_id, p_recipient_id, p_expo_project_id))
$$;

revoke all on function public.register_staging_device_push(bigint, uuid, uuid, text),
  public.claim_staging_device_push(bigint, uuid, uuid),
  public.finish_staging_device_push(bigint, uuid, uuid, uuid, text, text),
  public.get_staging_device_push(bigint, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.register_staging_device_push(bigint, uuid, uuid, text),
  public.claim_staging_device_push(bigint, uuid, uuid),
  public.finish_staging_device_push(bigint, uuid, uuid, uuid, text, text),
  public.get_staging_device_push(bigint, uuid, uuid) to service_role;

-- Lock the approved scope before writing the one immutable configuration.
select private.staging_device_push_eligible(:'push_event_id'::bigint, :'push_recipient_id'::uuid) as eligible_recipient \gset
\if :eligible_recipient
\else
do $$ begin raise exception 'Configure the enrolled fictional paid event and its active payer.' using errcode = '42501'; end $$;
\endif

insert into private.staging_device_push_rehearsal (event_id, recipient_auth_id, expo_project_id, token_sha256)
values (:'push_event_id'::bigint, :'push_recipient_id'::uuid, :'push_expo_project_id'::uuid, :'push_token_sha256');

select jsonb_build_object('eventId', event_id, 'recipientAuthId', recipient_auth_id,
  'expoProjectId', expo_project_id, 'state', state) as receipt
from private.staging_device_push_rehearsal where singleton \gset
notify pgrst, 'reload schema';
commit;
select :'receipt'::jsonb;
