-- Capture the holder at issuance, in the same transaction as the licence.
-- A payment can issue several licences. The outbox key is the licence, not the payment.
create table private.annual_license_email_jobs (
  license_id uuid primary key references public.annual_licenses(id) on delete cascade,
  player_id bigint not null,
  payment_id uuid not null,
  recipient jsonb,
  payment_confirmed_on date not null,
  state text not null check (state in ('pending', 'leased', 'sent', 'needs_review')),
  available_at timestamptz not null default now(),
  lease_id uuid,
  attempts integer not null default 0,
  first_attempt_at timestamptz,
  delivery_details jsonb,
  delivery_payload jsonb,
  provider_id text,
  sent_at timestamptz,
  last_error text
);
alter table private.annual_license_email_jobs enable row level security;
revoke all on private.annual_license_email_jobs from public, anon, authenticated, service_role;
create index annual_license_email_jobs_ready on private.annual_license_email_jobs(available_at, license_id)
  where state in ('pending', 'leased');

-- The app resolves ownership through the verified Auth address and the matching
-- player profile. Require both sides to be unambiguous.
create function private.annual_license_email_recipient(p_player_id bigint) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('userId', u.id, 'email', lower(btrim(u.email)))
  from public.players p
  join auth.users u on lower(btrim(u.email)) = lower(btrim(p.email))
  where p.id = p_player_id
    and u.email_confirmed_at is not null
    and u.deleted_at is null and not coalesce(u.is_anonymous, false)
    and (u.banned_until is null or u.banned_until <= now())
    and char_length(btrim(u.email)) <= 254
    and btrim(u.email) ~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
    and not exists (
      select from public.players duplicate
      where duplicate.id <> p.id and lower(btrim(duplicate.email)) = lower(btrim(p.email))
    )
    and not exists (
      select from auth.users duplicate
      where duplicate.id <> u.id and duplicate.deleted_at is null
        and lower(btrim(duplicate.email)) = lower(btrim(u.email))
    )
$$;

create function private.queue_annual_license_email() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  purchase public.payments;
  holder jsonb;
  covers jsonb;
  confirmed_at timestamptz;
  beneficiary_matches boolean;
begin
  select * into purchase from public.payments
    where id = new.payment_id and status = 'success' and currency = 'ZAR'
      and amount > 0 and not coalesce(is_test, false)
      and coalesce(lower(metadata->>'is_test'), 'false') <> 'true'
      and not coalesce(metadata ?| array['parent_reference', 'parent_payment_id'], false);
  if not found then return new; end if;

  holder := private.annual_license_email_recipient(new.player_id);
  covers := private.license_covers(purchase.metadata);
  if jsonb_array_length(covers) > 0 then
    -- Both identifiers must agree when a paid cover contains both.
    select exists (
      select from jsonb_array_elements(covers) cover
      join public.players p on p.id = new.player_id
      where cover->>'license' = 'full'
        and (cover->>'player_id' is not null or cover->>'email' is not null)
        and (cover->>'player_id' is null or cover->>'player_id' = new.player_id::text)
        and (cover->>'email' is null or lower(btrim(cover->>'email')) = lower(btrim(p.email)))
        and (cover->>'license_year' is null or cover->>'license_year' = new.season_year::text)
    ) into beneficiary_matches;
  elsif purchase.payment_method = 'paystack' then
    select exists (
      select from public.native_license_checkouts c
      where c.reference = coalesce(purchase.metadata->>'client_reference', purchase.reference)
        and c.player_id = new.player_id and c.license_type = 'full'
        and c.license_year = new.season_year and c.amount = purchase.amount
        and (c.user_id::text = holder->>'userId' or c.pricing->>'forAnotherPlayer' = 'true')
    ) and purchase.player_id = new.player_id into beneficiary_matches;
  else
    beneficiary_matches := purchase.player_id = new.player_id
      and purchase.payment_method in ('cash', 'eft');
  end if;

  -- A verified gateway timestamp is preferred. Issuance records the confirmation
  -- time when the payment path does not supply a gateway timestamp.
  begin
    if purchase.payment_method = 'paystack' and purchase.metadata->>'source' = 'web_license_modal'
      and purchase.metadata->>'verified_paid_at' ~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$' then
      confirmed_at := (purchase.metadata->>'verified_paid_at')::timestamptz;
    end if;
  exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then
    confirmed_at := null;
  end;

  insert into private.annual_license_email_jobs(license_id, player_id, payment_id, recipient,
    payment_confirmed_on, state, last_error)
  values (new.id, new.player_id, new.payment_id, case when beneficiary_matches is true then holder end,
    (coalesce(confirmed_at, new.created_at) at time zone 'Africa/Johannesburg')::date,
    case when beneficiary_matches is true and holder is not null then 'pending' else 'needs_review' end,
    case when holder is null then 'Licence holder has no unique verified account email'
         when beneficiary_matches is not true then 'Payment beneficiary could not be verified' end)
  on conflict (license_id) do nothing;
  return new;
end
$$;

create trigger queue_annual_license_email after insert on public.annual_licenses
for each row when (new.source = 'payment' and new.payment_id is not null and new.revoked_at is null)
execute function private.queue_annual_license_email();

create function private.annual_license_email_details(job private.annual_license_email_jobs) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'email', job.recipient->>'email', 'name', p.name,
    'licenseNumber', '4M-' || lpad(account.serial::text, greatest(6, length(account.serial::text)), '0'),
    'season', a.season_year, 'startsOn', a.valid_from, 'expiresOn', make_date(a.season_year, 12, 31),
    'paymentConfirmedOn', job.payment_confirmed_on
  )
  from public.annual_licenses a
  join public.players p on p.id = a.player_id
  join public.license_accounts account on account.player_id = a.player_id
  join public.payments payment on payment.id = job.payment_id
  where a.id = job.license_id and a.player_id = job.player_id and a.payment_id = job.payment_id
    and a.source in ('payment', 'manual') and a.revoked_at is null
    and a.valid_from <= make_date(a.season_year, 12, 31) and make_date(a.season_year, 12, 31) >= public.license_today()
    and nullif(btrim(p.name), '') is not null
    and payment.status = 'success' and payment.currency = 'ZAR' and not coalesce(payment.is_test, false)
    and coalesce(lower(payment.metadata->>'is_test'), 'false') <> 'true'
    and not exists (
      select from public.payment_refunds refund where refund.payment_id = payment.id
        and refund.status = 'processed' and coalesce(refund.metadata->>'cover_type', 'license') = 'license'
    )
    and job.recipient = private.annual_license_email_recipient(a.player_id)
$$;

create function private.annual_license_email_jobs(p_action text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  job private.annual_license_email_jobs;
  details jsonb;
  jobs jsonb := '[]';
  payload jsonb;
  v_logo_url text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Worker access required' using errcode='42501';
  end if;

  if p_action = 'claim' then
    update private.annual_license_email_jobs set state = 'needs_review', lease_id = null,
      recipient = null, delivery_details = null, delivery_payload = null, last_error = 'Safe delivery retry window exhausted'
    where state in ('pending', 'leased') and available_at <= clock_timestamp()
      and (attempts >= 8 or first_attempt_at <= clock_timestamp() - interval '23 hours');

    select logo_url into v_logo_url from public.federations
      where slug = 'sapa' and status = 'published';

    for job in
      select * from private.annual_license_email_jobs
      where state in ('pending', 'leased') and available_at <= clock_timestamp()
      order by available_at, license_id limit 10 for update skip locked
    loop
      details := private.annual_license_email_details(job);
      if details is null or (job.delivery_details is not null and job.delivery_details is distinct from details) then
        update private.annual_license_email_jobs set state = 'needs_review', lease_id = null,
          recipient = null, delivery_details = null, delivery_payload = null, last_error = 'Licence, payment or verified holder changed'
        where license_id = job.license_id;
        continue;
      end if;

      update private.annual_license_email_jobs set state = 'leased', lease_id = gen_random_uuid(),
        attempts = attempts + 1, available_at = clock_timestamp() + interval '5 minutes'
      where license_id = job.license_id returning * into job;
      jobs := jobs || jsonb_build_array(jsonb_build_object(
        'licenseId', job.license_id, 'leaseId', job.lease_id, 'details', details,
        'logoUrl', v_logo_url, 'payload', job.delivery_payload
      ));
    end loop;
    return jobs;
  end if;

  select * into job from private.annual_license_email_jobs
    where license_id = (p_data->>'licenseId')::uuid and lease_id = (p_data->>'leaseId')::uuid
      and state = 'leased' and available_at > clock_timestamp() for update;
  if not found then return null; end if;

  if p_action = 'prepare' then
    if job.available_at <= clock_timestamp() + interval '30 seconds' then return null; end if;
    details := private.annual_license_email_details(job);
    if details is null or details is distinct from p_data->'details'
      or (job.delivery_details is not null and job.delivery_details is distinct from details) then
      update private.annual_license_email_jobs set state = 'needs_review', lease_id = null,
        recipient = null, delivery_details = null, delivery_payload = null, last_error = 'Licence, payment or verified holder changed'
      where license_id = job.license_id;
      return null;
    end if;

    payload := coalesce(job.delivery_payload, p_data->'payload');
    if payload->'to' is distinct from jsonb_build_array(job.recipient->>'email')
      or payload ?| array['cc', 'bcc'] then
      raise exception 'Invalid licence email recipient' using errcode='22023';
    end if;
    update private.annual_license_email_jobs set delivery_details = details, delivery_payload = payload,
      first_attempt_at = coalesce(first_attempt_at, clock_timestamp())
    where license_id = job.license_id;
    return payload;
  end if;

  if p_action = 'sent' and job.delivery_payload is not null and nullif(p_data->>'providerId', '') is not null then
    update private.annual_license_email_jobs set state = 'sent', sent_at = clock_timestamp(),
      provider_id = left(p_data->>'providerId', 160), last_error = null,
      lease_id = null, recipient = null, delivery_details = null, delivery_payload = null
    where license_id = job.license_id;
  elsif p_action = 'retry' then
    update private.annual_license_email_jobs set state = 'pending', lease_id = null,
      last_error = case when p_data->>'reason' = 'provider' then 'Email provider did not confirm acceptance'
                   else 'Email delivery could not be completed' end,
      available_at = clock_timestamp() + make_interval(secs => least(3600, 30 * power(2, least(job.attempts, 7)))::integer)
    where license_id = job.license_id;
  else
    raise exception 'Invalid licence email worker action' using errcode='22023';
  end if;
  return jsonb_build_object('saved', true);
end
$$;

create function public.annual_license_email_jobs(p_action text, p_data jsonb default '{}') returns jsonb
language sql security invoker set search_path='' as $$
  select private.annual_license_email_jobs(p_action, p_data)
$$;

-- Reuse the project worker URL and credential already provisioned for push.
-- Invoke only after the issuance transaction commits, with no customer data in the request.
create function private.dispatch_annual_license_email() returns bigint
language plpgsql security definer set search_path='' as $$
declare
  push_url text;
  credential text;
  request_id bigint;
begin
  if not exists (
    select from private.annual_license_email_jobs where state in ('pending', 'leased')
      and available_at <= clock_timestamp()
  ) then return null; end if;

  select decrypted_secret into push_url from vault.decrypted_secrets where name = 'push_worker_url' limit 1;
  select decrypted_secret into credential from vault.decrypted_secrets where name = 'push_worker_secret' limit 1;
  if coalesce(push_url, '') !~ '^https://[^/]+/functions/v1/deliver-push$'
    or nullif(credential, '') is null then
    return null;
  end if;
  select net.http_post(
    url := regexp_replace(push_url, '/deliver-push$', '/deliver-annual-license-emails'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || credential),
    body := '{}'::jsonb, timeout_milliseconds := 120000
  ) into request_id;
  return request_id;
end
$$;

revoke all on function private.annual_license_email_recipient(bigint), private.queue_annual_license_email(),
  private.annual_license_email_details(private.annual_license_email_jobs),
  private.annual_license_email_jobs(text, jsonb), public.annual_license_email_jobs(text, jsonb),
  private.dispatch_annual_license_email() from public, anon, authenticated, service_role;
grant usage on schema private to service_role;
grant execute on function private.annual_license_email_jobs(text, jsonb),
  public.annual_license_email_jobs(text, jsonb) to service_role;

do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron')
    and exists (select from pg_extension where extname = 'pg_net')
    and to_regclass('vault.decrypted_secrets') is not null then
    perform cron.schedule('annual-license-email-delivery', '* * * * *',
      'select private.dispatch_annual_license_email()');
  end if;
end
$$;

notify pgrst, 'reload schema';
