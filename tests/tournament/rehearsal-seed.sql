-- Supply hosted-only fixture columns to the disposable Tournament Manager schema.
alter table public.calendar add column city text not null default 'Johannesburg',
  add column event_dates text not null default 'Fixture dates',
  add column start_time time,add column end_time time,add column courts_count integer,
  add column licences_required boolean,add column license_required_default boolean,
  add column entry_fee numeric,add column payment_method text;
alter table public.players add column if not exists gender text;
alter table public.annual_licenses add column source text default 'manual';
create table public.license_seasons(year integer primary key,coverage_starts_on date not null);
insert into public.license_seasons values(2035,'2035-01-01');
\ir ../../scripts/seed-tournament-rehearsal.sql
