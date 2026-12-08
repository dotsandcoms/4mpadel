-- Shared disposable Nationals roster with staged account, licence and draw packages.
\ir rehearsal-stage-schema.sql
alter table public.calendar add column cancelled_at timestamptz, add column registration_access text default 'public',
  add column sanction_status text default 'approved';
alter table public.tournament_divisions add column seeding_ranking_source text not null default 'active',
  alter column id set default gen_random_uuid();
alter table public.event_registrations add column is_test boolean, alter column id set default gen_random_uuid();
create table public.payment_refunds (id uuid primary key, reason text);
\ir ../../supabase/migrations/20260914160000_division_cancellation.sql
\ir ../../supabase/migrations/20260910180000_match_timing_constraints.sql
\ir ../../supabase/migrations/20260916090000_tournament_compatibility.sql
\ir ../../scripts/tournament-rehearsal/03-staff-tournament-readback.sql
\ir ../../scripts/tournament-rehearsal/04-draw-preparation.sql
\ir ../../scripts/tournament-rehearsal/05-draw-publication.sql

\if :{?rehearsal_awards}
\set synthetic_nationals `node --input-type=module -e 'import { nationalsAwardsFixture } from "./tests/tournament/nationals-scale.mjs"; const start = new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Johannesburg"}).format(new Date(Date.now()-9*86400000)); console.log(JSON.stringify(nationalsAwardsFixture(start)));'`
\else
\set synthetic_nationals `node --input-type=module -e 'import { nationalsSchedulingFixture } from "./tests/tournament/nationals-scale.mjs"; console.log(JSON.stringify(nationalsSchedulingFixture()));'`
\endif
create temporary table nationals_scheduling_fixture as select :'synthetic_nationals'::jsonb as fixture;
create temporary table schedule_reviews (label text primary key, payload jsonb);
grant select on nationals_scheduling_fixture to authenticated;
grant select, insert, update on schedule_reviews to authenticated;

create function pg_temp.schedule_error(statement text, expected_state text, expected_text text default null)
returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlstate = expected_state and (expected_text is null or sqlerrm ilike '%' || expected_text || '%') then return; end if;
    raise;
  end;
  raise exception 'Expected % % when executing %', expected_state, expected_text, statement;
end $$;

insert into auth.users (id, email) values
  (pg_temp.actor_id(1), 'organiser@example.test'), (pg_temp.actor_id(2), 'foreign-owner@example.test'),
  (pg_temp.actor_id(3), 'scheduler@example.test'), (pg_temp.actor_id(4), 'scorer@example.test');
insert into auth.sessions values
  (pg_temp.session_id(1), pg_temp.actor_id(1), null), (pg_temp.session_id(2), pg_temp.actor_id(2), null),
  (pg_temp.session_id(3), pg_temp.actor_id(3), null), (pg_temp.session_id(4), pg_temp.actor_id(1), now() - interval '1 minute'),
  (pg_temp.session_id(5), pg_temp.actor_id(4), null);
insert into public.organisations values (pg_temp.actor_id(101), 'approved'), (pg_temp.actor_id(102), 'approved');
insert into public.organisation_members values
  (pg_temp.actor_id(101), 'organiser@example.test', 'owner'), (pg_temp.actor_id(102), 'foreign-owner@example.test', 'owner');

insert into public.calendar (id, event_name, start_date, end_date, venue, slug, is_manual, is_visible, event_status, organisation_id)
select e.id, e.event_name, e.start_date, e.end_date, e.venue, e.slug, e.is_manual, e.is_visible, e.event_status, pg_temp.actor_id(101)
from nationals_scheduling_fixture
cross join lateral jsonb_to_record(fixture->'event') e(id bigint,event_name text,start_date date,end_date date,
  venue text,slug text,is_manual boolean,is_visible boolean,event_status text);
insert into public.calendar (id, event_name, start_date, end_date, slug, is_manual, is_visible, event_status, organisation_id) values
  (9982, 'Foreign fictional event', '2035-09-07', '2035-09-08', 'foreign-fictional-courts', true, true, 'active', pg_temp.actor_id(102));
insert into public.tournament_access (event_id, user_id, capabilities) values
  (9981, pg_temp.actor_id(3), array['schedule']), (9981, pg_temp.actor_id(4), array['results']);
insert into public.tournament_divisions (id, event_id, name, sort_order, is_active, entry_fee)
select (d.value->>'id')::uuid, (d.value->>'event_id')::bigint, d.value->>'name', d.ord, true, 0
from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') with ordinality d(value, ord);
insert into public.players (id, name, email, paid_registration, license_type, points)
select p.id, p.name, p.email, false, 'none', p.points from nationals_scheduling_fixture,
  jsonb_to_recordset(fixture->'players') p(id bigint, name text, email text, points numeric);
insert into public.license_seasons (year, price, renewal_price, coverage_starts_on)
select extract(year from start_date)::integer,100,50,date_trunc('year',start_date)::date from public.calendar where id=9981;
insert into public.annual_licenses (player_id, season_year, source, valid_from)
select p.id,s.year,'complimentary',s.coverage_starts_on from public.players p cross join public.license_seasons s;
insert into public.event_registrations (id, event_id, division_id, full_name, email, partner_name, partner_email, payment_status, status, is_test)
select r.id, r.event_id, r.division_id, r.full_name, r.email, r.partner_name, r.partner_email, r.payment_status, r.status, r.is_test
from nationals_scheduling_fixture, jsonb_to_recordset(fixture->'registrations') r(id uuid, event_id bigint, division_id uuid,
  full_name text, email text, partner_name text, partner_email text, payment_status text, status text, is_test boolean);
