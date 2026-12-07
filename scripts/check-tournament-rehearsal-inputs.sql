-- Check the exact isolated Calendar event against the generated Nationals JSON.
-- Supply rehearsal_event_id and rehearsal_fixture as psql variables. The output
-- contains counts only and does not generate draws, bookings, or points.
with packet as materialized (
  select fixture, fixture->'event' as event
  from (select :'rehearsal_fixture'::jsonb as fixture) source
  where fixture @> '{"schemaVersion":1,"synthetic":true,"event":{"is_manual":true,"is_visible":false,"allow_payments":false}}'
    and fixture->>'run' ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(fixture->>'run') <= 24
    and fixture#>>'{event,start_date}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and fixture#>>'{event,slug}' = 'nationals-rehearsal-' || (fixture->>'run') || '-' || (fixture#>>'{event,start_date}')
    and jsonb_typeof(fixture->'divisions') = 'array' and jsonb_typeof(fixture->'players') = 'array'
    and jsonb_typeof(fixture->'registrations') = 'array' and jsonb_typeof(fixture->'playDays') = 'array'
), exact_event as materialized (
  select e.id,e.slug,e.start_date,e.end_date,e.is_visible,e.is_league,e.event_status,e.allow_payments,e.rankedin_id,e.rankedin_url,
    e.organisation_id
  from packet input join public.calendar e on e.id = :'rehearsal_event_id'::bigint and e.slug = input.event->>'slug'
  where e.is_manual is true and e.venue = 'Fictional rehearsal courts'
    and e.event_name = 'Fictional Nationals rehearsal (' || (input.fixture->>'run') || ')'
    and e.start_date::date = (input.event->>'start_date')::date and e.end_date::date = (input.event->>'end_date')::date
), expected_host as materialized (
  select fixture ? 'organiser' as host_requested,fixture->'organiser' as organiser,
    jsonb_build_object('slug',(event->>'slug') || '-host','name','Fictional rehearsal organiser (' || (fixture->>'run') || ')',
      'email','rehearsal-' || (fixture->>'run') || '-' || (event->>'start_date') || '-organiser@example.test') as expected
  from packet
), verified_host as (
  select e.id from exact_event e cross join expected_host host
  where (not host.host_requested and e.organisation_id is null) or (
    host.organiser = host.expected and exists (
      select from public.organisations o
      where o.id = e.organisation_id and o.status = 'approved' and o.slug = host.organiser->>'slug'
        and o.name = host.organiser->>'name' and o.contact_email = host.organiser->>'email'
        and (select count(*) = 1 and bool_and(m.role = 'owner' and lower(btrim(m.user_email)) = host.organiser->>'email')
          from public.organisation_members m where m.organisation_id = o.id)
        and (select count(*) = 1 from auth.users a where lower(btrim(a.email)) = host.organiser->>'email'
          and a.email_confirmed_at is not null and a.deleted_at is null
          and (a.banned_until is null or a.banned_until < now()) and a.is_anonymous is not true)
    )
  )
), expected_divisions as materialized (
  select d.key,d.name,d.configuration->>'format' as format
  from packet input cross join lateral jsonb_to_recordset(input.fixture->'divisions') d(key text,name text,configuration jsonb)
), stored_divisions as materialized (
  select d.id,d.name,d.format,d.is_active,d.cancelled_at
  from exact_event e join public.tournament_divisions d on d.event_id = e.id
), expected_players as materialized (
  select p.key,p.name,p.email,p."seedPoints" as points,p."licenceSeason" as season
  from packet input cross join lateral jsonb_to_recordset(input.fixture->'players') p(key text,name text,email text,"seedPoints" integer,"licenceSeason" integer)
  where p.key ~ '^player-[0-9]{3}$'
    and p.email = 'rehearsal-' || (input.fixture->>'run') || '-' || (input.event->>'start_date') || '-' || right(p.key,3) || '@example.test'
    and p."licenceSeason" = extract(year from (input.event->>'start_date')::date)
), resolved_players as materialized (
  select expected.key,expected.season,min(p.id) as id
  from exact_event e cross join expected_players expected
  join public.players p on lower(btrim(p.email)) = expected.email
  group by expected.key,expected.season,expected.name,expected.points
  having count(*) = 1 and bool_and(p.approved is true and p.account_type = 'player' and p.rankedin_id is null
      and p.name = expected.name and p.points = expected.points)
), licensed_players as materialized (
  select p.id from exact_event e cross join resolved_players p
  where exists (select from public.annual_licenses a where a.player_id = p.id and a.season_year = p.season
      and a.revoked_at is null and a.valid_from <= e.start_date)
    and public.player_license_eligibility(p.id,e.id)->'full' = 'true'::jsonb
), expected_registrations as materialized (
  select d.name as division, p.email,p.name as full_name, partner.email as partner_email,partner.name as partner_name,
    s.status,s.payment_status,s.is_test
  from packet input cross join lateral jsonb_to_recordset(input.fixture->'registrations')
    s("divisionKey" text,"playerKey" text,"partnerKey" text,status text,payment_status text,is_test boolean)
  join expected_divisions d on d.key = s."divisionKey"
  join expected_players p on p.key = s."playerKey"
  join expected_players partner on partner.key = s."partnerKey"
  where s.status = 'registered' and s.payment_status = 'paid' and s.is_test is true and p.email <> partner.email
), stored_registrations as materialized (
  select d.name as division,lower(btrim(r.email)) as email,r.full_name,
    lower(btrim(r.partner_email)) as partner_email,r.partner_name,r.status,r.payment_status,r.is_test
  from exact_event e join public.event_registrations r on r.event_id = e.id
  left join stored_divisions d on d.id = r.division_id
), expected_days as materialized (
  select d.play_date,d.start_time,d.end_time,d.courts_count,d.minimum_break_minutes,d.match_duration_minutes,d.is_active
  from packet input cross join lateral jsonb_to_recordset(input.fixture->'playDays') d(
    play_date date,start_time time,end_time time,courts_count integer,minimum_break_minutes integer,match_duration_minutes integer,is_active boolean)
), stored_days as materialized (
  select d.play_date,d.start_time,d.end_time,d.courts_count,d.minimum_break_minutes,d.match_duration_minutes,d.is_active
  from exact_event e join public.event_play_days d on d.event_id = e.id where d.is_removed is false
), registration_differences as (
  (select * from expected_registrations except all select * from stored_registrations)
  union all
  (select * from stored_registrations except all select * from expected_registrations)
), day_differences as (
  (select * from expected_days except all select * from stored_days)
  union all
  (select * from stored_days except all select * from expected_days)
), checks(position,check_name,expected,observed) as (
  values
    (1, 'Generated synthetic fixture', 1, (select count(*) from packet)),
    (2, 'Exact seeded Calendar event', 1, (select count(*) from exact_event)),
    (3, 'Private native tournament with payments disabled', 1, (select count(*) from exact_event
      where is_visible is false and is_league is not true and event_status = 'active' and allow_payments is false
        and rankedin_id is null and rankedin_url is null)),
    (4, 'Stored divisions', 4, (select count(*) from stored_divisions)),
    (5, 'Exact active knockout divisions', 4, (select count(*) from expected_divisions expected
      where expected.format = 'knockout' and (select count(*) from stored_divisions d where d.name = expected.name
        and d.format = expected.format and d.is_active is true and d.cancelled_at is null) = 1)),
    (6, 'Exact approved 4M player profiles', 196, (select count(distinct id) from resolved_players)),
    (7, 'Event-year full licences', 196, (select count(distinct id) from licensed_players)),
    (8, 'Expected test registrations', 201, (select count(*) from expected_registrations)),
    (9, 'Registration differences', 0, (select count(*) from registration_differences)),
    (10, 'Registered pairs across divisions', 101, (select count(distinct row(division,least(email,partner_email),greatest(email,partner_email)))
      from stored_registrations where is_test is true and status = 'registered' and payment_status = 'paid')),
    (11, 'Expected play days', 4, (select count(*) from expected_days)),
    (12, 'Play day differences', 0, (select count(*) from day_differences)),
    (13, 'Existing draws', 0, (select count(*) from exact_event e join public.draws d on d.event_id = e.id)),
    (14, 'Existing tournament schedules', 0, (select count(*) from exact_event e join public.tournament_schedules s on s.event_id = e.id)),
    (15, 'Existing ranking awards', 0, (select count(*) from exact_event e join public.player_ranking_points p on p.event_id = e.id)),
    (16, 'Exact rehearsal organiser setup', 1, (select count(*) from verified_host))
)
select check_name,expected,observed,expected = observed as passed,
  bool_and(expected = observed) over () as rehearsal_inputs_passed
from checks order by position;
