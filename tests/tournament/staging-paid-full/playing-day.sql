\set ON_ERROR_STOP on
begin;
-- Simulate elapsed time after the future registration window. Only this
-- fictional event advances to the current SAST playing day in the local replay.
update public.calendar set start_date=(now() at time zone 'Africa/Johannesburg')::date,
  end_date=(now() at time zone 'Africa/Johannesburg')::date
where id=:'fixture_event_id'::bigint and private.is_staging_paid_checkout_event(id)
  and registration_access='public' and registration_closes_at<now();
update public.event_play_days set play_date=(now() at time zone 'Africa/Johannesburg')::date
where event_id=:'fixture_event_id'::bigint and private.is_staging_paid_checkout_event(event_id);
insert into public.annual_licenses(player_id,season_year,source,valid_from)
select p.id,extract(year from c.start_date)::integer,'complimentary',make_date(extract(year from c.start_date)::integer,1,1)
from public.calendar c join public.event_registrations r on r.event_id=c.id and r.is_test
join public.players p on p.email=r.email
where c.id=:'fixture_event_id'::bigint and private.is_staging_paid_checkout_event(c.id)
on conflict (player_id,season_year) do nothing;
commit;
