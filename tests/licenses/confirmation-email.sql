-- Run with the isolated license database suite after the dashboard bootstrap.
begin;

alter table auth.users
  add column email text, add column email_confirmed_at timestamptz,
  add column deleted_at timestamptz, add column is_anonymous boolean,
  add column banned_until timestamptz;
create table public.federations (slug text, status text, logo_url text);
insert into public.federations values ('sapa', 'published', 'https://example.supabase.co/storage/v1/object/public/profile-pics/federations/logos/sapa.png');

create or replace function public.license_today() returns date
language sql stable set search_path='' as $$ select date '2026-12-03' $$;

\ir ../../supabase/migrations/20261203110148_annual_license_confirmation_email.sql

create function pg_temp.expect(condition boolean, label text) returns void language plpgsql as $$
begin
  if condition is distinct from true then raise exception 'FAIL: %', label; end if;
end
$$;

select pg_temp.expect(not has_function_privilege('authenticated', 'public.annual_license_email_jobs(text,jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.annual_license_email_jobs(text,jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.annual_license_email_jobs(text,jsonb)', 'execute')
  and not has_table_privilege('service_role', 'private.annual_license_email_jobs', 'select'),
  'only the worker RPC can access the queue');

set test.role = 'authenticated';
do $$
begin
  perform public.annual_license_email_jobs('claim');
  raise exception 'FAIL: A client could claim licence emails';
exception when insufficient_privilege then null;
end
$$;
set test.role = 'service_role';

update public.license_seasons set sales_open = true, coverage_starts_on = '2026-10-19' where year = 2027;
update auth.users set email = 'full@test.test', email_confirmed_at = '2026-01-01'
  where id = '00000000-0000-0000-0000-000000000001';
insert into auth.users(id, email, email_confirmed_at) values
 ('00000000-0000-0000-0000-000000000002', 'temp@test.test', '2026-01-01'),
 ('00000000-0000-0000-0000-000000000003', 'new@test.test', '2026-01-01'),
 ('00000000-0000-0000-0000-000000000007', 'unconfirmed@test.test', null),
 ('00000000-0000-0000-0000-000000000008', 'gift@test.test', '2026-01-01'),
 ('00000000-0000-0000-0000-000000000009', 'ambiguous@test.test', '2026-01-01'),
 ('00000000-0000-0000-0000-000000000011', 'reassigned@test.test', '2026-01-01');
insert into public.players(id, name, email) values
 (4, 'Test player', 'test@test.test'), (5, 'Complimentary player', 'complimentary@test.test'),
 (6, 'Temporary player', 'temporary@test.test'), (7, 'Unconfirmed player', 'unconfirmed@test.test'),
 (8, 'Gift recipient', 'gift@test.test'), (9, 'Ambiguous holder', 'ambiguous@test.test'),
 (10, 'Other profile', ' Ambiguous@test.test '), (11, 'Reassigned holder', 'reassigned@test.test');

select pg_temp.expect(not exists(select from private.annual_license_email_jobs), 'migration does not backfill older sales');
insert into public.native_license_checkouts(reference, user_id, player_id, amount, pricing, license_type, license_year)
values ('LIC-renewal', '00000000-0000-0000-0000-000000000001', 1, 500, '{"forAnotherPlayer":false}', 'full', 2027),
       ('LIC-gift', '00000000-0000-0000-0000-000000000001', 8, 650, '{"forAnotherPlayer":true}', 'full', 2027),
       ('LIC-stale-account', '00000000-0000-0000-0000-000000000001', 11, 650, '{"forAnotherPlayer":false}', 'full', 2027);
insert into public.payments(player_id, amount, currency, status, payment_type, payment_method, reference, is_test, metadata, created_at)
values (1, 500, 'ZAR', 'processing', 'membership', 'paystack', 'gateway-renewal', false,
        '{"client_reference":"LIC-renewal","source":"web_license_modal","verified_paid_at":"2026-12-02T22:30:00Z","email":"wrong@test.test"}', '2026-12-02T22:31:00Z');
select pg_temp.expect(not exists(select from private.annual_license_email_jobs), 'pending payment cannot queue');
update public.payments set status = 'success' where reference = 'gateway-renewal';
update public.payments set status = 'success' where reference = 'gateway-renewal';
select pg_temp.expect((select count(*) = 1 from private.annual_license_email_jobs), 'verified issuance queues once across callbacks');

insert into public.payments(player_id, event_id, amount, currency, status, payment_type, payment_method, reference, is_test, metadata, created_at)
values (1, 11, 1400, 'ZAR', 'processing', 'event_entry_fee', 'paystack', 'MOBILE-bundled', false,
        '{"source":"manual_event","license_year":2027,"covers":[{"type":"license","license":"full","email":"temp@test.test"},{"type":"license","license":"full","email":"new@test.test"}]}', '2026-12-03');
update public.payments set status = 'success',
  metadata = metadata || '{"registrations_persisted":true}' where reference = 'MOBILE-bundled';
-- Event finalization splits the licence amounts into separate ledger rows.
-- Authoritative beneficiary and date were captured at issuance.
update public.payments set amount = 100,
  metadata = (metadata - 'covers') || '{"split_recorded":true}' where reference = 'MOBILE-bundled';

insert into public.payments(player_id, amount, currency, status, payment_type, payment_method, reference, is_test, metadata, created_at)
values
 (4, 650, 'ZAR', 'success', 'full_license', 'eft', 'test-payment', true, '{"license_year":2027}', '2026-12-03'),
 (4, 650, 'ZAR', 'failed', 'full_license', 'eft', 'failed-payment', false, '{"license_year":2027}', '2026-12-03'),
 (4, 5, 'ZAR', 'success', 'full_license', 'eft', 'insufficient-payment', false, '{"license_year":2027}', '2026-12-03'),
 (7, 650, 'ZAR', 'success', 'full_license', 'eft', 'unconfirmed-payment', false, '{"license_year":2027}', '2026-12-03'),
 (8, 650, 'ZAR', 'success', 'membership', 'paystack', 'gift-payment', false, '{"client_reference":"LIC-gift"}', '2026-12-03'),
 (9, 650, 'ZAR', 'success', 'full_license', 'eft', 'ambiguous-payment', false, '{"license_year":2027}', '2026-12-03'),
 (11, 650, 'ZAR', 'success', 'membership', 'paystack', 'stale-account-payment', false, '{"client_reference":"LIC-stale-account"}', '2026-12-03');
insert into public.payments(player_id, event_id, amount, currency, status, payment_type, payment_method, reference, is_test, metadata, created_at)
values (6, 11, 120, 'ZAR', 'success', 'temp_license', 'eft', 'temporary-payment', false, '{}', '2026-12-03');
set test.role = 'authenticated';
insert into public.annual_licenses(player_id, season_year, source) values (5, 2027, 'complimentary');
set test.role = 'service_role';

select pg_temp.expect(not exists(select from private.annual_license_email_jobs where player_id in (4, 5, 6)),
  'test, failed, insufficient, complimentary and temporary transactions do not qualify');
select pg_temp.expect((select count(*) = 3 from private.annual_license_email_jobs
  where player_id in (7, 9, 11) and state = 'needs_review'),
  'unconfirmed, ambiguous and mismatched checkout accounts are held');

create temporary table claimed_emails as
select value as job from jsonb_array_elements(public.annual_license_email_jobs('claim'));
select pg_temp.expect((select count(*) = 4 from claimed_emails), 'one renewal, two event beneficiaries and one gift');
select pg_temp.expect((select array_agg(job->'details'->>'email' order by job->'details'->>'email') =
  array['full@test.test','gift@test.test','new@test.test','temp@test.test'] from claimed_emails),
  'each paid licence is addressed to its holder, regardless of who paid');
select pg_temp.expect(not exists (
  select from claimed_emails c join private.license_register r on r.id = (c.job->>'licenseId')::uuid and r.license_type = 'full'
  where c.job->'details'->>'licenseNumber' is distinct from r.license_number
    or c.job->'details'->>'startsOn' is distinct from r.starts_on::text
    or c.job->'details'->>'expiresOn' is distinct from r.ends_on::text
    or c.job->'details'->>'email' is distinct from r.email
), 'the mail and player register agree on the beneficiary, number and coverage');
select pg_temp.expect((select job->'details'->>'paymentConfirmedOn' = '2026-12-03'
  from claimed_emails where job->'details'->>'email' = 'full@test.test'), 'gateway payment date is South African');
select pg_temp.expect(public.annual_license_email_jobs('claim') = '[]'::jsonb, 'a second worker cannot claim active leases');

do $$
declare
  renewal jsonb := (select job from claimed_emails where job->'details'->>'email' = 'full@test.test');
  partner jsonb := (select job from claimed_emails where job->'details'->>'email' = 'new@test.test');
  gift jsonb := (select job from claimed_emails where job->'details'->>'email' = 'gift@test.test');
  payload jsonb := '{"to":["full@test.test"],"subject":"Stable first attempt"}';
  replay jsonb;
begin
  begin
    perform public.annual_license_email_jobs('prepare', renewal || '{"payload":{"to":["wrong@test.test"]}}');
    raise exception 'FAIL: Worker could prepare a different recipient';
  exception when invalid_parameter_value then null;
  end;
  perform pg_temp.expect(public.annual_license_email_jobs('prepare', renewal || jsonb_build_object('payload', payload)) = payload,
    'the leased purchaser receives only their own canonical record');

  update public.players set email = 'changed@test.test' where id = 3;
  update auth.users set email = 'changed@test.test' where id = '00000000-0000-0000-0000-000000000003';
  perform pg_temp.expect(public.annual_license_email_jobs('prepare', partner || '{"payload":{"to":["new@test.test"]}}') is null,
    'a verified address change between claim and prepare is held');
  update public.annual_licenses set revoked_at = now() where id = (gift->>'licenseId')::uuid;
  perform pg_temp.expect(public.annual_license_email_jobs('prepare', gift || '{"payload":{"to":["gift@test.test"]}}') is null,
    'revoked coverage cannot send');
  perform public.annual_license_email_jobs('retry', renewal || '{"reason":"provider"}');
  update private.annual_license_email_jobs set available_at = now() - interval '1 minute'
    where license_id = (renewal->>'licenseId')::uuid;
  select value into replay from jsonb_array_elements(public.annual_license_email_jobs('claim'));
  perform pg_temp.expect(replay->>'leaseId' <> renewal->>'leaseId' and replay->'payload' = payload,
    'a retry leases the same licence and exact provider payload');
  perform pg_temp.expect(public.annual_license_email_jobs('prepare', renewal) is null, 'a stale lease cannot send');
  perform pg_temp.expect(public.annual_license_email_jobs('prepare', replay || '{"payload":{"to":["full@test.test"],"subject":"New deployment"}}') = payload,
    'a changed template cannot change an uncertain delivery');
  perform public.annual_license_email_jobs('sent', replay || '{"providerId":"test-accepted"}');
  perform pg_temp.expect((select state = 'sent' and provider_id = 'test-accepted' and recipient is null and delivery_payload is null
    from private.annual_license_email_jobs where license_id = (renewal->>'licenseId')::uuid),
    'acceptance is recorded once and the stored email payload is cleared');
end
$$;

update private.annual_license_email_jobs set available_at = now() - interval '1 minute', first_attempt_at = now() - interval '24 hours'
  where player_id = 2;
select pg_temp.expect(public.annual_license_email_jobs('claim') = '[]'::jsonb, 'expired idempotency window cannot resend');
select pg_temp.expect((select state = 'needs_review' from private.annual_license_email_jobs where player_id = 2),
  'uncertain old delivery is available for review');
rollback;
