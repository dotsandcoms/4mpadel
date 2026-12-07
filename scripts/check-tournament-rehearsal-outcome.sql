-- Inspect one completed fictional Nationals exercise after the schema check passes.
-- Supply the exact Calendar ID and generated slug as psql variables. The report
-- emits counts only, even when the supplied event fails the fixture checks.
with fixture as materialized (
  select c.id, c.start_date, c.end_date, c.slug, c.allow_payments, c.rankedin_id, c.rankedin_url
  from public.calendar c
  where c.id = :'rehearsal_event_id'::bigint and c.slug = :'rehearsal_slug'
    and c.slug ~ '^nationals-rehearsal-[a-z0-9]+(-[a-z0-9]+)*-[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and c.is_manual is true and c.venue = 'Fictional rehearsal courts'
), expected_divisions(name, category, registrations, pairs) as (
  values ('Men''s Elite (indicative 5+)', 'men', 38, 19),
    ('Ladies Elite (indicative 4+)', 'women', 20, 10),
    ('Men''s Advanced (indicative 3 - 5.2)', 'men', 94, 47),
    ('Ladies Advanced (indicative 2 - 4)', 'women', 49, 25)
), divisions as materialized (
  select v.id, v.event_id, x.category, x.registrations, x.pairs
  from fixture f join public.tournament_divisions v on v.event_id = f.id
  join expected_divisions x on x.name = v.name
  where v.is_active and v.cancelled_at is null
), registrations as materialized (
  select r.id, r.division_id,
    r.is_test is true and r.status = 'registered' and r.payment_status = 'paid'
      and r.email like 'rehearsal-' || substr(f.slug, length('nationals-rehearsal-') + 1) || '-___@example.test'
      and r.partner_email like 'rehearsal-' || substr(f.slug, length('nationals-rehearsal-') + 1) || '-___@example.test'
      as synthetic_registration
  from fixture f join public.event_registrations r on r.event_id = f.id
), draws as materialized (
  select d.id, d.division_id, d.status, d.scoring_rules, d.completed_at, d.published_at, d.format, v.category
  from divisions v join public.draws d on d.event_id = v.event_id and d.division_id = v.id and d.draw_kind = 'main'
), entries as materialized (
  select e.id, d.division_id, e.draw_id, e.source_registration_id, e.player_one_id, e.player_two_id,
    e.seeding_value, e.seed_number, e.status
  from draws d join public.draw_entries e on e.draw_id = d.id
), matches as materialized (
  select m.id, m.status, m.scheduled_start, m.scheduled_end, m.court_name,
    array_remove(array[e1.player_one_id, e1.player_two_id, e2.player_one_id, e2.player_two_id], null) as players,
    m.status = 'completed' and m.result_type = 'played' and m.actual_finish is not null
      and e1.id is not null and e2.id is not null
      and (m.winner_entry_id, m.loser_entry_id) in ((e1.id, e2.id), (e2.id, e1.id))
      and (select count(*) from public.draw_match_sets s where s.match_id = m.id) between 2 and 3 as scored
  from draws d join public.draw_matches m on m.draw_id = d.id
  left join entries e1 on e1.id = m.entry_one_id and e1.draw_id = d.id
  left join entries e2 on e2.id = m.entry_two_id and e2.draw_id = d.id
), published_bookings as materialized (
  select a.key as match_id, a.value->>'court_name' as court_name,
    case when pg_input_is_valid(a.value->>'scheduled_start', 'timestamptz') then (a.value->>'scheduled_start')::timestamptz end as starts_at,
    case when pg_input_is_valid(a.value->>'scheduled_end', 'timestamptz') then (a.value->>'scheduled_end')::timestamptz end as ends_at
  from fixture f join public.tournament_schedules s on s.event_id = f.id
  cross join lateral jsonb_each(case when jsonb_typeof(s.published_assignments) = 'object' then s.published_assignments else '{}'::jsonb end) a
  where s.status = 'published' and s.published_revision = s.revision
), played_bookings as materialized (
  select m.id, m.players, b.court_name, b.starts_at, b.ends_at
  from matches m join published_bookings b on b.match_id = m.id::text
  where m.scored and (m.court_name, m.scheduled_start, m.scheduled_end) = (b.court_name, b.starts_at, b.ends_at)
    and b.ends_at - b.starts_at = interval '45 minutes'
), awards as materialized (
  select a.id, a.player_id, a.event_id, a.division_id, a.round_code, a.points,
    a.config_snapshot#>>'{points_rule,selection}' as selection,
    a.event_date = f.start_date and a.config_snapshot->>'source' = 'native_draw'
      and a.config_snapshot#>>'{ranking_tier,code}' = 'major'
      and a.config_snapshot#>'{points_rule,round_code}' = to_jsonb(a.round_code)
      and a.config_snapshot#>'{points_rule,points}' = to_jsonb(a.points)
      and v.id is not null and e.id is not null and a.reversal_of is null
      and not exists (select from public.player_ranking_points r where r.reversal_of = a.id) as verified
  from fixture f join public.player_ranking_points a on a.event_id = f.id
  left join divisions v on v.id = a.division_id and v.category = 'men' and v.pairs = 47
  left join draws d on d.division_id = v.id and d.id::text = a.config_snapshot->>'draw_id'
  left join entries e on e.draw_id = d.id and e.id::text = a.config_snapshot->>'entry_id'
    and a.player_id in (e.player_one_id, e.player_two_id)
), edition as materialized (
  select e.category, e.revision, e.edition
  from private.native_sapa_main_ranking_editions e
  where e.category = 'men' and exists (select from fixture)
  order by e.revision desc limit 1
), breakdown as materialized (
  select a.id
  from awards a cross join fixture f join edition e on e.edition >= f.end_date
  join private.native_sapa_main_ranking_rows s on s.category = e.category and s.revision = e.revision
    and s.player_id = a.player_id and s.points = a.points
  join private.native_ranking_breakdown_rows b on b.category = e.category and b.edition_revision = e.revision
    and b.player_id = a.player_id and b.event_id = a.event_id and b.division_id = a.division_id::text
    and b.points = a.points and b.counted is true
  where a.verified and b.revision = (select max(p.revision) from private.native_ranking_breakdown_publications p
    where p.category = e.category and p.edition_revision = e.revision)
), points_sheet as materialized (
  select public.get_event_points_sheet(f.id) as sheet from fixture f
), checks(position, check_name, expected, observed) as (
  values
    (1, 'Exact fictional event', 1, (select count(*) from fixture)),
    (2, 'Native event with payments disabled', 1, (select count(*) from fixture where allow_payments is false and rankedin_id is null and rankedin_url is null)),
    (3, 'Active divisions', 4, (select count(*) from fixture f join public.tournament_divisions v on v.event_id = f.id where v.is_active and v.cancelled_at is null)),
    (4, 'Synthetic registrations', 201, (select count(*) from registrations where synthetic_registration)),
    (5, 'Unexpected registrations', 0, (select count(*) from registrations where synthetic_registration is distinct from true)),
    (6, 'Divisions with the expected registrations and pairs', 4, (select count(*) from divisions v
      where (select count(*) from registrations r where r.division_id = v.id and r.synthetic_registration) = v.registrations
        and (select count(*) from entries e where e.division_id = v.id and e.status = 'active') = v.pairs)),
    (7, 'Pairs with confirmed 4M seed points', 101, (select count(*) from entries e join registrations r
      on r.id = e.source_registration_id and r.division_id = e.division_id where r.synthetic_registration and e.seeding_value is not null)),
    (8, 'Protected seeds', 32, (select count(*) from entries where seed_number is not null)),
    (9, 'Completed draws seeded from 4M editions', 4, (select count(*) from draws d
      where d.format = 'knockout' and d.status = 'completed' and d.completed_at is not null and d.published_at is not null
        and d.scoring_rules#>>'{native_seed_edition,category}' = d.category
        and nullif(d.scoring_rules#>>'{native_seed_edition,edition}', '') is not null
        and nullif(d.scoring_rules#>>'{native_seed_edition,editionRevision}', '') is not null)),
    (10, 'Published court bookings', 113, (select count(*) from published_bookings)),
    (11, 'Matches with scores', 113, (select count(*) from matches where scored)),
    (12, 'Scored matches matching their published booking', 113, (select count(*) from played_bookings)),
    (13, 'Court clashes', 0, (select count(*) from played_bookings a join played_bookings b
      on a.id < b.id and a.court_name = b.court_name and a.starts_at < b.ends_at and b.starts_at < a.ends_at)),
    (14, 'Player clashes or less than 20 minutes rest', 0, (select count(*) from played_bookings a join played_bookings b
      on a.id < b.id and a.players && b.players and a.starts_at < b.ends_at + interval '20 minutes'
        and b.starts_at < a.ends_at + interval '20 minutes')),
    (15, 'Unresolved matches', 0, (select count(*) from matches where status not in ('completed', 'walkover', 'retired', 'cancelled'))),
    (16, 'Current division finalisations', 4, (select count(*) from divisions v join public.tournament_finalisations f
      on f.division_id = v.id and f.event_id = v.event_id where f.fingerprint = public.tm_result_fingerprint(v.id))),
    (17, 'Verified fictional Major awards', 94, (select count(*) from awards where verified)),
    (18, 'Unexpected awards', 0, (select count(*) from awards where verified is distinct from true)),
    (19, 'Awards using the fictional manual placement rule', 30, (select count(*) from awards
      where verified and selection = 'manual' and round_code = 'r32_17')),
    (20, 'Winner awards of 2,600 points', 2, (select count(*) from awards where verified and round_code = 'winner' and points = 2600)),
    (21, 'Award rows in the public event points sheet', 94, (select count(*) from points_sheet p
      cross join lateral jsonb_array_elements(p.sheet->'divisions') d cross join lateral jsonb_array_elements(d->'rows') r)),
    (22, 'Awards in the current 4M standings and player breakdowns', 94, (select count(*) from breakdown))
)
select check_name, expected, observed, expected = observed as passed,
  bool_and(expected = observed) over () as stored_outcome_passed
from checks order by position;
