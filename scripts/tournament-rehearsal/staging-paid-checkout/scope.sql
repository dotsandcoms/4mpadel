-- Enrolment is populated separately by the synthetic paid fixture.
create function private.is_staging_paid_checkout_event(p_event bigint) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select from private.staging_fixed_pair_forward_events f
      join public.calendar c on c.id=f.event_id and c.organisation_id=f.organisation_id
    where c.id=p_event
      and c.slug ~ '^paid-rehearsal-[a-z0-9]+(-[a-z0-9]+)*-[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and c.id=800000000+((hashtextextended(c.slug,0)&9223372036854775807)%300000000)
  )
$$;

create function private.require_staging_paid_checkout(p_event bigint,p_player bigint,p_test boolean,p_metadata jsonb)
returns void language plpgsql stable security definer set search_path='' as $$
declare
  fixture_slug text;
  fixture_prefix text;
  payer_email text;
  payer_user uuid;
  lines jsonb := p_metadata->'registration_rows';
  covers jsonb := p_metadata->'covers';
  payer text := p_metadata->>'registrant_email';
begin
  if not private.is_staging_paid_checkout_event(p_event) or p_test is distinct from true
    or p_metadata->>'event_id' is distinct from p_event::text
    or p_metadata->>'source' is distinct from 'manual_event'
    or p_metadata->'is_test' is distinct from 'true'::jsonb
    or p_metadata->'solo_link_updates' is distinct from '[]'::jsonb
    or jsonb_typeof(lines) is distinct from 'array' or jsonb_typeof(covers) is distinct from 'array' then
    raise exception 'Use the exact enrolled fictional test checkout.' using errcode='42501';
  end if;

  select c.slug into strict fixture_slug from public.calendar c where c.id=p_event;
  fixture_prefix := 'rehearsal-' || substr(fixture_slug,length('paid-rehearsal-')+1) || '-';
  payer_email := fixture_prefix || '001@example.test';
  select u.id into payer_user from auth.users u join public.players p on p.id=p_player and p.email=u.email
    where u.email=payer_email and u.email_confirmed_at is not null and u.deleted_at is null
      and u.is_anonymous is not true and (u.banned_until is null or u.banned_until<=now());
  if payer is distinct from payer_email or payer_user is null
    or p_metadata->>'staging_payer_auth_id' is distinct from payer_user::text
    or jsonb_array_length(lines) not between 1 and 8
    or jsonb_array_length(covers) <> jsonb_array_length(lines)
    or not exists(select from jsonb_array_elements(lines) item where item->>'email'=payer)
    or exists (
      select 1 from jsonb_array_elements(lines) item
      where item->>'event_id' is distinct from p_event::text or item->>'registered_by' is distinct from payer
        or item->>'email' is null or not starts_with(item->>'email',fixture_prefix)
        or substr(item->>'email',length(fixture_prefix)+1) !~ '^00[1-8]@example\.test$'
        or (item->>'partner_email' is not null and (not starts_with(item->>'partner_email',fixture_prefix)
          or substr(item->>'partner_email',length(fixture_prefix)+1) !~ '^00[1-8]@example\.test$'))
    )
    or exists (
      select 1 from jsonb_array_elements(covers) cover
      where cover->>'type' is distinct from 'entry' or cover->>'event_id' is distinct from p_event::text
        or cover ? 'payer_registration_id'
        or not exists (select from jsonb_array_elements(lines) item
          where item->>'email'=cover->>'email' and item->>'division'=cover->>'division')
    ) then
    raise exception 'Use the designated payer and registered fictional contacts for this entry-only cart.' using errcode='42501';
  end if;
end
$$;

-- The reservation worker runs with service credentials. Bind its cart to
-- the payer's ordinary authenticated code grant before making a ledger row.
create function private.require_staging_paid_checkout_open(p_event bigint,p_metadata jsonb) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists (
    select from public.calendar c where c.id=p_event and c.is_manual is true and c.is_visible is true
      and c.sanction_status='approved' and c.event_status='active' and c.registration_access='code'
      and c.payment_method='platform' and c.allow_payments is true and c.paystack_subaccount_checkout is false
      and c.weekly_payment_policy='pay_now' and not c.is_quick_event and not c.is_weekly and c.series_id is null
      and c.registration_opens_at<=now() and c.registration_closes_at>now()
  ) or exists (
    select from jsonb_array_elements(p_metadata->'registration_rows') item
    where not exists (select from public.event_access_grants grant_row
      where grant_row.id::text=item->>'access_grant_id' and grant_row.event_id=p_event
        and grant_row.user_id::text=p_metadata->>'staging_payer_auth_id' and grant_row.expires_at>now())
  ) then
    raise exception 'Unlock the exact open Staging tournament with the designated payer.' using errcode='42501';
  end if;
end
$$;

revoke all on function private.is_staging_paid_checkout_event(bigint),
  private.require_staging_paid_checkout(bigint,bigint,boolean,jsonb),
  private.require_staging_paid_checkout_open(bigint,jsonb) from public,anon,authenticated,service_role;
