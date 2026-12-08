import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canReviewNativeRanking, planNativeRankingAwards } from '../fixtures/nativeRankingAwardPlanning.mjs';
import { divisionEntries, generateDivisionDraw } from '../../src/pages/admin-preview/tournament/utils/tournament/draws.js';
import { generateTournamentSchedule } from '../../src/pages/admin-preview/tournament/utils/tournament/scheduling.js';
import { resolveDrawRoutes } from '../../src/utils/drawBackplates.js';
import { pricePlacement } from '../../src/utils/matchResult.js';
import { deriveKnockoutPlacementProposals } from '../../src/utils/nativeDrawPlacements.js';
import { rehearsalRoster, tournamentRehearsalFixture } from '../../scripts/tournament-rehearsal-fixture.mjs';

const majorPoints = [
    ['winner', 2600], ['finalist', 1560], ['semifinal', 936], ['quarterfinal_5_8', 468],
    ['r16_9', 410], ['r16_10', 351], ['r16_11_12', 293], ['r16_13_16', 234], ['r32_17', 211],
];
const admin = '00000000-0000-4000-8000-000000000001';
const resultsOnly = '00000000-0000-4000-8000-000000000002';
const eventId = 9981;
const uuid = n => '98100000-0000-4000-8000-' + String(n).padStart(12, '0');
const date = '2035-09-07';
const awardedAt = '2035-09-11T19:00:00.000Z';
const inputReportSql = readFileSync(new URL('../../scripts/check-tournament-rehearsal-inputs.sql', import.meta.url), 'utf8');
const inputReport = inputReportSql
    .replace(":'rehearsal_event_id'", '(SELECT event_id FROM pg_temp.rehearsal_input_request)')
    .replace(":'rehearsal_fixture'", '(SELECT fixture FROM pg_temp.rehearsal_input_request)');
const outcomeReport = readFileSync(new URL('../../scripts/check-tournament-rehearsal-outcome.sql', import.meta.url), 'utf8');
const literal = value => "'" + String(typeof value === 'object' ? JSON.stringify(value) : value).replaceAll("'", "''") + "'";

function rehearseResults(draft) {
    let expected = resolveDrawRoutes(draft.matches);
    const scores = {};
    for (const fixture of [...draft.matches].sort((a, b) => a.round_number - b.round_number || a.bracket_position - b.bracket_position)) {
        const match = expected.find(row => row.id === fixture.id);
        if (match.status !== 'pending') continue;
        assert.ok(match.entry_one_id && match.entry_two_id, `Unresolved fixture ${match.key}`);
        const oneWins = Object.keys(scores).length % 2 === 0;
        const outcome = { kind: 'played', winner: oneWins ? match.entry_one_id : match.entry_two_id, sets: oneWins ? [[6, 3], [6, 4]] : [[3, 6], [4, 6]] };
        Object.assign(match, { status: 'completed', winner_entry_id: outcome.winner, loser_entry_id: oneWins ? match.entry_two_id : match.entry_one_id });
        scores[match.id] = outcome;
        expected = resolveDrawRoutes(expected);
    }
    return { expected, scores };
}

function nationalsScaleScenario(fixtureStart = date) {
    const fixture = tournamentRehearsalFixture('local-sql', fixtureStart);
    const event = { id: eventId, ...fixture.event, event_status: 'active' };
    const rosterInputs = rehearsalRoster(index => {
        const id = 98000 + index;
        const { name, email, seedPoints } = fixture.players[index];
        return { id, name, email, license_type: 'full', points: seedPoints };
    });
    const data = { event, divisions: [], draws: [], registrations: [], players: rosterInputs.players, entries: [], matches: [], playDays: fixture.playDays };
    let nextId = 100;
    let seed = 2026;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
    const fixtures = [];
    for (const { name, category, count, pairs, configuration } of rosterInputs.divisions) {
        const division = { id: uuid(nextId++), event_id: eventId, name, format: configuration.format, gender: category === 'men' ? 'Men' : 'Ladies' };
        data.divisions.push(division);
        for (const [i, pair] of pairs.entries()) {
            for (let side = 0; side < 2 && i * 2 + side < count; side++) {
                data.registrations.push({
                    id: uuid(nextId++), event_id: eventId, division_id: division.id,
                    full_name: pair[side].name, email: pair[side].email, partner_name: pair[1 - side].name,
                    partner_email: pair[1 - side].email, payment_status: 'paid', status: 'registered', is_test: true,
                });
            }
        }
        const roster = divisionEntries(data, division.id);
        const review = { excluded: [], exceptions: {}, seeds: roster.map(row => row.source_registration_id) };
        const initialRandom = seed;
        let replayId = nextId;
        const draft = generateDivisionDraw(data, division.id, configuration, review, () => uuid(nextId++), random);
        const finalRandom = seed;
        seed = initialRandom;
        const profiles = new Map(data.players.map(player => [String(player.id), player]));
        const nativeReview = { ...review, native_seeding: { category, edition: '2026-11-30', editionRevision: 1,
            entries: roster.map(row => ({ registrationId: row.source_registration_id, points: row.seeding_value,
                players: [row.player_one_id, row.player_two_id].map(id => ({ playerId: String(id), status: 'ranked', points: profiles.get(String(id)).points })),
            })),
        } };
        const nativeDraft = generateDivisionDraw({ ...data, players: [] }, division.id,
            { ...configuration, ranking_source: `fourm:sapa-main:${category}` }, nativeReview, () => uuid(replayId++), random);
        assert.deepEqual(nativeDraft.matches, draft.matches, 'The reviewed 4M edition must generate the same draw without profile rankings');
        assert.deepEqual(nativeDraft.entries.map(entry => entry.seeding_value), draft.entries.map(entry => entry.seeding_value));
        seed = finalRandom;
        assert.equal(draft.entries.length, Math.ceil(count / 2));
        const draw = { id: uuid(nextId++), event_id: eventId, division_id: division.id, draw_kind: 'main', format: 'knockout', status: 'published' };
        data.draws.push(draw);
        data.entries.push(...draft.entries.map(entry => ({ ...entry, draw_id: draw.id })));
        data.matches.push(...draft.matches.map(match => ({ ...match, draw_id: draw.id })));
        fixtures.push({ division, draw, configuration, review, nativeReview, draft, nativeDraft, count, ...rehearseResults(draft) });
    }
    assert.equal(data.registrations.length, 201);
    assert.equal(data.entries.length, 101);
    assert.equal(data.players.length, 196);
    const timings = { duration: 45, rest: 20 };
    const legacySchedule = generateTournamentSchedule(data, timings);
    assert.equal(Object.keys(legacySchedule.assignments).length, 126);
    const automaticMatches = new Set(fixtures.flatMap(({ expected }) => expected.filter(match =>
        match.stage === 'placement' && (match.status === 'walkover' || match.status === 'cancelled')).map(match => match.id)));
    const dependencies = id => automaticMatches.has(id)
        ? data.matches.filter(match => match.winner_to_match_id === id || match.loser_to_match_id === id).flatMap(match => dependencies(match.id))
        : [id];
    data.automaticPlacementRoutes = Object.fromEntries([...automaticMatches].map(id => [id, [...new Set(dependencies(id))].sort()]));
    assert.equal(automaticMatches.size, 13);
    const schedule = generateTournamentSchedule(data, timings);
    assert.equal(Object.keys(schedule.assignments).length, 113);
    assert.ok([...automaticMatches].every(id => !schedule.assignments[id]));
    return { fixture, event, data, fixtures, automaticMatches, legacySchedule, schedule };
}

function nationalsPointsReference(event, ranked) {
    const tier = { id: null, code: 'major', name: 'Major' };
    const rules = majorPoints.map(([round_code, points]) => ({ round_code, round_label: round_code, points }));
    const proposals = deriveKnockoutPlacementProposals({ entries: ranked.draft.entries, matches: ranked.expected, tierCode: tier.code })
        .map(proposal => pricePlacement(proposal, rules));
    const completedDraw = { ...ranked.draw, status: 'completed' };
    assert.equal(canReviewNativeRanking(ranked.draw), false);
    assert.equal(canReviewNativeRanking(completedDraw), true);
    const snapshot = { event, draw: completedDraw, division: { ...ranked.division, ranking_category: 1 }, tier, rules, proposals, entries: ranked.draft.entries, existing: [] };
    const unreviewed = planNativeRankingAwards(snapshot, {}, awardedAt);
    assert.match(unreviewed.issue, /points rule for every placement/);
    assert.equal(unreviewed.rows.length, 0);
    const manual = proposals.filter(proposal => proposal.requiresManualPlacement);
    // The synthetic director explicitly selects the fixture's "17th+" rule for
    // the first-round exits. The live event's treatment of R64 is not assumed.
    assert.equal(manual.length, 15);
    const overrides = Object.fromEntries(manual.map(proposal => [proposal.entry_id, 'r32_17']));
    const award = planNativeRankingAwards(snapshot, overrides, awardedAt);
    assert.equal(award.issue, undefined);
    assert.equal(award.rows.length, 94);
    assert.equal(award.rows.filter(row => row.points === 2600).length, 2);
    assert.deepEqual(new Set(award.rows.map(row => row.round_code)), new Set(majorPoints.map(([code]) => code)));
    assert.equal(planNativeRankingAwards({ ...snapshot, existing: award.rows }, overrides, awardedAt).rows.length, 0);
    const expectedStandings = award.rows.map(row => ({
        playerId: String(row.player_id),
        rank: 1 + award.rows.filter(other => other.points > row.points).length,
        points: row.points,
    }));
    return { overrides, award, expectedStandings };
}

function schedulingFixture({ event, data, fixtures, automaticMatches, schedule }) {
    return {
        event,
        divisions: fixtures.map(({ division, configuration, review, draft, expected, scores }) => ({
            ...division, configuration, seeds: review.seeds, draft,
            expected: expected.map(({ id, status, winner_entry_id, loser_entry_id }) => ({
                id, status, winner_entry_id: winner_entry_id ?? null, loser_entry_id: loser_entry_id ?? null,
            })),
            results: Object.entries(scores).map(([matchId, score]) => ({
                matchId, result: { ...score, sets: score.sets.map(games => ({ games })) },
            })),
        })),
        registrations: data.registrations,
        players: data.players,
        playDays: data.playDays,
        assignments: schedule.assignments,
        settings: schedule.settings,
        automatic: [...automaticMatches],
    };
}

export function nationalsSchedulingFixture() {
    return schedulingFixture(nationalsScaleScenario());
}

export function nationalsAwardsFixture(fixtureStart) {
    const scenario = nationalsScaleScenario(fixtureStart);
    const { event, fixtures } = scenario;
    const ranked = fixtures.find(row => row.count === 94);
    const { overrides, award, expectedStandings } = nationalsPointsReference(event, ranked);
    const seedReviews = Object.fromEntries(fixtures.map(({ division, nativeReview }) => [division.id, nativeReview.native_seeding]));
    return { ...schedulingFixture(scenario), seedReviews,
        awardReference: { divisionId: ranked.division.id, overrides, rows: award.rows, standings: expectedStandings } };
}

export function nationalsScaleSql() {
    const { fixture, event, data, fixtures, automaticMatches, legacySchedule, schedule } = nationalsScaleScenario();
    const sql = [];
    const insert = (table, rows, fields) => {
        const values = rows.map(row => '(' + fields.map(field => literal(row[field])).join(',') + ')').join(',\n');
        sql.push(`INSERT INTO ${table}(${fields.join(',')}) VALUES\n${values};`);
    };
    insert('calendar', [event], ['id', 'slug', 'event_name', 'start_date', 'end_date', 'venue', 'is_manual', 'allow_payments', 'is_visible', 'event_status']);
    insert('tournament_divisions', data.divisions, ['id', 'event_id', 'name', 'format', 'gender']);
    insert('players', data.players, ['id', 'name', 'email', 'license_type', 'points']);
    insert('event_registrations', data.registrations, ['id', 'event_id', 'division_id', 'full_name', 'email', 'partner_name', 'partner_email', 'payment_status', 'status', 'is_test']);
    insert('annual_licenses', data.players.map(player => ({ player_id: player.id, season_year: 2035, valid_from: '2035-01-01' })), ['player_id', 'season_year', 'valid_from']);
    insert('event_play_days', data.playDays.map(day => ({ ...day, event_id: eventId })), ['event_id', 'play_date', 'start_time', 'end_time', 'courts_count', 'minimum_break_minutes', 'match_duration_minutes', 'is_active']);
    sql.push(`CREATE TEMP TABLE rehearsal_input_request (event_id bigint,fixture jsonb);
INSERT INTO rehearsal_input_request VALUES (${eventId},${literal(fixture)});
CREATE TEMP VIEW rehearsal_inputs AS ${inputReport}
DO $$ DECLARE failed text; BEGIN
  SELECT string_agg(check_name || ' (' || observed || ' of ' || expected || ')', ', ') INTO failed
  FROM pg_temp.rehearsal_inputs WHERE NOT passed;
  IF failed IS NOT NULL OR NOT EXISTS (SELECT FROM pg_temp.rehearsal_inputs WHERE rehearsal_inputs_passed) THEN
    RAISE EXCEPTION 'The seeded Nationals inputs did not match the fixture: %', failed;
  END IF;
END $$;
SAVEPOINT rehearsal_input_drift;
UPDATE calendar SET is_visible = true, allow_payments = true WHERE id = ${eventId};
UPDATE event_registrations SET partner_email = ${literal(data.players.at(-1).email)} WHERE id = '${data.registrations[0].id}';
UPDATE players SET rankedin_id = 'R000000001' WHERE id = ${data.players[0].id};
UPDATE annual_licenses SET revoked_at = now() WHERE player_id = ${data.players[1].id};
UPDATE event_play_days SET start_time = '07:15' WHERE event_id = ${eventId} AND play_date = '${date}';
INSERT INTO draws (id,event_id,division_id,draw_kind,format,status) VALUES
  ('${data.draws[0].id}',${eventId},'${data.divisions[0].id}','main','knockout','draft');
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_temp.rehearsal_inputs WHERE rehearsal_inputs_passed)
    OR (SELECT count(*) FROM pg_temp.rehearsal_inputs WHERE NOT passed AND check_name IN (
      'Private native tournament with payments disabled','Registration differences','Exact approved 4M player profiles',
      'Event-year full licences','Play day differences','Existing draws')) <> 6 THEN
    RAISE EXCEPTION 'The seeded Nationals report missed altered rehearsal inputs';
  END IF;
END $$;
ROLLBACK TO SAVEPOINT rehearsal_input_drift;
SAVEPOINT rehearsal_input_wrong_event;
UPDATE rehearsal_input_request SET event_id = event_id + 1;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_temp.rehearsal_inputs WHERE rehearsal_inputs_passed)
    OR EXISTS (SELECT FROM pg_temp.rehearsal_inputs WHERE observed <> 0 AND check_name IN (
      'Exact seeded Calendar event','Stored divisions','Exact approved 4M player profiles','Registered pairs across divisions')) THEN
    RAISE EXCEPTION 'The seeded Nationals report inspected another event';
  END IF;
END $$;
ROLLBACK TO SAVEPOINT rehearsal_input_wrong_event;
SELECT 'Seeded Nationals rehearsal input report and negative controls passed' AS result;
UPDATE calendar SET is_visible = true WHERE id = ${eventId};`);
    insert('draws', data.draws.map(draw => ({ ...draw, status: 'draft' })), ['id', 'event_id', 'division_id', 'draw_kind', 'format', 'status']);
    const ranked = fixtures.find(row => row.count === 94);
    sql.push(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${admin}', false);
UPDATE tournament_divisions SET ranking_tier_id=(SELECT id FROM ranking_tiers WHERE code='major'), ranking_category=1 WHERE id='${ranked.division.id}';
SELECT tm_set_access(${eventId}, 'results@example.test', ARRAY['results']);`);
    for (const category of ['men', 'women']) {
        const byPlayer = new Map();
        for (const { nativeReview } of fixtures.filter(row => row.nativeReview.native_seeding.category === category)) {
            for (const team of nativeReview.native_seeding.entries) {
                for (const player of team.players) byPlayer.set(player.playerId, player.points);
            }
        }
        const rows = [...byPlayer].sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))
            .map(([playerId, points], index) => ({ playerId, points, rank: index + 1 }));
        const publication = `'${category}', DATE '2026-11-30', 'Synthetic Nationals rehearsal', ${literal(rows)}`;
        sql.push(`SELECT publish_native_sapa_main_ranking_edition(${publication},
  review_native_sapa_main_ranking_edition(${publication})->>'reviewKey');`);
    }
    for (const { division, configuration, review, nativeReview, nativeDraft } of fixtures) {
        const rankingSource = `fourm:sapa-main:${nativeReview.native_seeding.category}`;
        sql.push(`SELECT tm_confirm(${eventId}, '${division.id}', 'players', '{"excluded":[],"exceptions":{}}', 0);
SELECT tm_confirm_native_sapa_seeding(${eventId}, '${division.id}', ${literal({ ...configuration, ranking_source: rankingSource })},
  ${literal(review.seeds)}, 1, tm_review_native_sapa_seeding(${eventId}, '${division.id}', '${rankingSource}', 1)->>'reviewToken');
SELECT tm_save_draw(${eventId}, '${division.id}', 3, ${literal(nativeDraft)});`);
    }
    sql.push(`DO $$ BEGIN
  IF (SELECT count(*) FROM draws d WHERE d.event_id=${eventId} AND d.scoring_rules#>>'{native_seed_edition,edition}'='2026-11-30')<>4
    OR (SELECT count(*) FROM draw_entries e JOIN draws d ON d.id=e.draw_id WHERE d.event_id=${eventId} AND e.seeding_value IS NOT NULL)<>101
    OR (SELECT count(*) FROM draw_entries e JOIN draws d ON d.id=e.draw_id WHERE d.event_id=${eventId} AND e.seed_number IS NOT NULL)<>32 THEN
    RAISE EXCEPTION 'The reviewed editions, points or protected seeds were not frozen to the Nationals draws';
  END IF;
END $$;`);
    const publishDraw = ({ draw }) => `SELECT tm_publish_draw(${eventId}, '${draw.id}', (SELECT updated_at FROM draws WHERE id='${draw.id}'));`;
    sql.push(publishDraw(fixtures[0]));
    const privateDivision = fixtures[1];
    const privateMatch = Object.keys(privateDivision.scores)[0];
    const opening = fixtures.slice(0, 2).map(({ draft }) => draft.matches.find(match => match.round_number === 1 && match.entry_one_id && match.entry_two_id));
    const { assignments, settings } = schedule;
    const openingRegistration = data.registrations.find(row => row.id === data.entries.find(entry => entry.id === opening[0].entry_one_id).source_registration_id);
    const openingPlayer = data.players.find(player => player.email === openingRegistration.email);
    // Every fixture here is materialised. Provisional group reservations are covered separately.
    const firstBooked = Object.keys(assignments)[0];
    const oldAssignments = legacySchedule.assignments;
    const firstAutomatic = [...automaticMatches][0];
    const firstFeeder = data.matches.find(match => match.loser_to_match_id === firstAutomatic || match.winner_to_match_id === firstAutomatic);
    const route = firstFeeder.loser_to_match_id === firstAutomatic ? 'loser' : 'winner';
    sql.push(`SAVEPOINT awaiting_confirmation;
UPDATE event_registrations SET full_name='Changed synthetic entrant' WHERE id='${privateDivision.draft.entries[0].source_registration_id}';
DO $$ BEGIN
  IF tm_snapshot(${eventId})->'privateScheduleBlockers' IS DISTINCT FROM
    '[{"divisionId":"${privateDivision.division.id}","reason":"refresh-draft"}]'::jsonb THEN
    RAISE EXCEPTION 'A changed draft roster was not marked for review';
  END IF;
END $$;
SELECT pg_temp.host_expect_error($unready$SELECT tm_save_schedule(${eventId},0,(tm_snapshot(${eventId})->>'sourceFingerprint'),
  ${literal(assignments)},'[]',${literal(settings)})$unready$,'Save a current draw');
ROLLBACK TO SAVEPOINT awaiting_confirmation;
DO $$ BEGIN
  IF (tm_snapshot(${eventId})->>'privateSchedulePlanning') IS DISTINCT FROM 'true'
    OR (tm_snapshot(${eventId})->'privateScheduleBlockers') IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'The ready private draws were not made available for planning';
  END IF;
  IF (tm_snapshot(${eventId})->'automaticPlacementRoutes') IS DISTINCT FROM ${literal(data.automaticPlacementRoutes)}::jsonb THEN
    RAISE EXCEPTION 'Court-free placement routes did not match the known draw outcomes';
  END IF;
  UPDATE draw_matches SET scheduled_start='2035-09-07T05:30:00Z', scheduled_end='2035-09-07T06:15:00Z', court_name='Court 8'
  WHERE id='${firstAutomatic}';
  IF tm_snapshot(${eventId})->'automaticPlacementRoutes' ? '${firstAutomatic}' THEN
    RAISE EXCEPTION 'A placement with an existing booking was marked court-free';
  END IF;
  UPDATE draw_matches SET scheduled_start=NULL, scheduled_end=NULL, court_name=NULL WHERE id='${firstAutomatic}';
  UPDATE draw_matches SET ${route}_to_match_id=NULL, ${route}_to_slot=NULL WHERE id='${firstFeeder.id}';
  IF tm_snapshot(${eventId})->'automaticPlacementRoutes' ? '${firstAutomatic}' THEN
    RAISE EXCEPTION 'An incomplete placement route was marked court-free';
  END IF;
  UPDATE draw_matches SET ${route}_to_match_id='${firstAutomatic}', ${route}_to_slot=${firstFeeder[route + '_to_slot']} WHERE id='${firstFeeder.id}';
END $$;
SELECT pg_temp.host_expect_error($invalid$SELECT tm_save_schedule(${eventId}, 0,
  (tm_snapshot(${eventId})->>'sourceFingerprint'), ${literal(assignments)}::jsonb-'${firstBooked}', '[]', ${literal(settings)})$invalid$,
  'Every active match needs a court and time');
SELECT pg_temp.host_expect_error($conflicted$SELECT tm_save_schedule(${eventId},0,
  (tm_snapshot(${eventId})->>'sourceFingerprint'), ${literal({ ...assignments, [opening[1].id]: assignments[opening[0].id] })}, '[]',
  ${literal(settings)})$conflicted$,'Court overlap');
SELECT tm_save_schedule(${eventId},0,(tm_snapshot(${eventId})->>'sourceFingerprint'),${literal(assignments)},'[]',${literal(settings)})->>'revision';
SET LOCAL ROLE anon;
DO $$ BEGIN
  IF public.get_public_player_upcoming_fixtures(${openingPlayer.id})->'fixtures' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'Nationals private court plan appeared in the player schedule';
  END IF;
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.host_expect_error($premature$SELECT tm_publish_schedule(${eventId},1)$premature$,'Publish every active division draw');
SELECT pg_temp.host_expect_error($draftscore$SELECT tm_record_result(${eventId},'${privateMatch}',
  (SELECT updated_at FROM draw_matches WHERE id='${privateMatch}'),' {"kind":"live"}')$draftscore$,'Match changed or is locked');
SELECT pg_temp.host_expect_error($nativescore$SELECT native_record_draw_result('${privateMatch}',
  (SELECT updated_at FROM draw_matches WHERE id='${privateMatch}'),' {"kind":"live","sets":[]}')$nativescore$,'Match changed or is locked');
SELECT pg_temp.expect_denied($reviewedscore$SELECT native_record_reviewed_main_result(NULL,${eventId},'${privateDivision.draw.id}',
  (SELECT updated_at FROM draws WHERE id='${privateDivision.draw.id}'),'${privateMatch}',
  (SELECT updated_at FROM draw_matches WHERE id='${privateMatch}'),' {"kind":"live","sets":[]}')$reviewedscore$);
SELECT tm_set_access(${eventId},'results@example.test',ARRAY['schedule','results']);
SELECT set_config('request.jwt.claim.sub','${resultsOnly}',false);
DO $$ DECLARE readback jsonb:=tm_snapshot(${eventId}); BEGIN
  IF readback ? 'privateSchedulePlanning' OR readback ? 'privateScheduleBlockers' OR readback ? 'automaticPlacementRoutes'
    OR readback->'schedule' IS DISTINCT FROM 'null'::jsonb
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(readback->'draws') d WHERE d->>'status'='draft') THEN
    RAISE EXCEPTION 'Schedule-only delegation exposed private draw planning data';
  END IF;
END $$;
SELECT pg_temp.host_expect_error($retry$SELECT tm_save_schedule(${eventId},0,(tm_snapshot(${eventId})->>'sourceFingerprint'),'{}','[]','{}')$retry$,
  'Publish every active division draw');
SELECT set_config('request.jwt.claim.sub','${admin}',false);
SELECT tm_set_access(${eventId},'results@example.test',ARRAY['results']);
SELECT set_config('request.jwt.claim.sub','',false);
SET ROLE anon;
SELECT pg_temp.expect_denied('SELECT * FROM public.tournament_schedules');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM draw_matches m JOIN draws d ON d.id=m.draw_id WHERE d.event_id=${eventId} AND m.scheduled_start IS NOT NULL)
    OR EXISTS (SELECT 1 FROM draws WHERE id='${privateDivision.draw.id}') THEN
    RAISE EXCEPTION 'A private court plan or private draw became public';
  END IF;
END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${admin}',false);
SAVEPOINT changed_during_publication;
RESET ROLE;
CREATE FUNCTION pg_temp.nationals_publication_changes_courts() RETURNS trigger LANGUAGE plpgsql AS $trigger$
BEGIN
  UPDATE public.draw_matches SET scheduled_start='2035-09-07T05:30:00Z',scheduled_end='2035-09-07T06:15:00Z',court_name='Court 8'
   WHERE id='${privateMatch}';
  RETURN NEW;
END $trigger$;
CREATE TRIGGER nationals_publication_changes_courts AFTER UPDATE OF status ON draws FOR EACH ROW
WHEN (OLD.id='${privateDivision.draw.id}' AND OLD.status='draft' AND NEW.status='published')
EXECUTE FUNCTION pg_temp.nationals_publication_changes_courts();
SET ROLE authenticated;
${publishDraw(privateDivision)}
DO $$ DECLARE readback jsonb:=tm_snapshot(${eventId}); BEGIN
  IF (readback->'schedule'->>'source_fingerprint') IS NOT DISTINCT FROM (readback->>'sourceFingerprint') THEN
    RAISE EXCEPTION 'A court change at draw publication silently accepted an outdated schedule';
  END IF;
END $$;
ROLLBACK TO SAVEPOINT changed_during_publication;
${fixtures.slice(1).map(publishDraw).join('\n')}
DO $$ DECLARE readback jsonb:=tm_snapshot(${eventId}); BEGIN
  IF (readback->'schedule'->>'source_fingerprint') IS DISTINCT FROM (readback->>'sourceFingerprint')
    OR (readback->'schedule'->'assignments') IS DISTINCT FROM ${literal(assignments)}::jsonb
    OR (readback->'schedule'->>'revision') IS DISTINCT FROM '1'
    OR (readback->'schedule'->>'status') IS DISTINCT FROM 'draft'
    OR EXISTS (SELECT 1 FROM draw_matches m JOIN draws d ON d.id=m.draw_id WHERE d.event_id=${eventId} AND m.scheduled_start IS NOT NULL) THEN
    RAISE EXCEPTION 'Publishing draws changed or prematurely published the reviewed schedule';
  END IF;
END $$;
SAVEPOINT previous_client;
SELECT tm_save_schedule(${eventId},1,(tm_snapshot(${eventId})->>'sourceFingerprint'),${literal(oldAssignments)},'[]',${literal(settings)})->>'revision';
SELECT tm_publish_schedule(${eventId},2);
DO $$ BEGIN
  IF (SELECT count(*) FROM draw_matches m JOIN draws d ON d.id=m.draw_id WHERE d.event_id=${eventId} AND m.scheduled_start IS NOT NULL) <> ${Object.keys(oldAssignments).length} THEN
    RAISE EXCEPTION 'An existing schedule with automatic placement bookings could not be published';
  END IF;
END $$;
ROLLBACK TO SAVEPOINT previous_client;
SELECT tm_publish_schedule(${eventId}, 1);
DO $$ BEGIN
  IF (SELECT count(*) FROM draw_matches m JOIN draws d ON d.id=m.draw_id WHERE d.event_id=${eventId} AND m.scheduled_start IS NOT NULL) <> ${Object.keys(assignments).length} THEN
    RAISE EXCEPTION 'Nationals rehearsal lost a published court booking';
  END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.get_public_player_upcoming_fixtures(${openingPlayer.id})->'fixtures') fixture
    WHERE fixture->>'id'='${opening[0].id}' AND fixture->>'eventId'='${eventId}'
      AND fixture->>'divisionName'=${literal(fixtures[0].division.name)}
      AND (fixture->>'startsAt')::timestamptz=${literal(assignments[opening[0].id].scheduled_start)}::timestamptz
      AND fixture->>'court'=${literal(assignments[opening[0].id].court_name)}
      AND fixture->>'status'='scheduled' AND fixture->>'playerTeam'='1'
  ) THEN RAISE EXCEPTION 'A published Nationals booking was missing from the exact player schedule'; END IF;
END $$;
SET LOCAL ROLE authenticated;`);

    let matchesScored = 0;
    for (const { draw, draft, division, expected, scores } of fixtures) {
        for (const [id, result] of Object.entries(scores)) {
            assert.ok(assignments[id], `The playable fixture ${id} was not scheduled`);
            const recordResult = payload => `SELECT tm_record_result(${eventId}, '${id}', (SELECT updated_at FROM draw_matches WHERE id='${id}'), ${literal(payload)});`;
            if (matchesScored === 0) sql.push(`SELECT set_config('request.jwt.claim.sub', '${resultsOnly}', false);`, recordResult({ kind: 'live' }));
            sql.push(recordResult(result));
            if (id === opening[0].id) sql.push(`SET LOCAL ROLE anon;
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.get_public_player_upcoming_fixtures(${openingPlayer.id})->'fixtures') f
    WHERE f->>'id'='${id}'
  ) THEN RAISE EXCEPTION 'The scored Nationals match remained on the upcoming player schedule'; END IF;
END $$;
SET LOCAL ROLE authenticated;`);
            if (matchesScored === 0) sql.push(`SELECT set_config('request.jwt.claim.sub', '${admin}', false);`);
            matchesScored++;
        }
        const outcomes = expected.map(({ id, status, winner_entry_id, loser_entry_id }) => ({ id, status, winner_entry_id: winner_entry_id ?? null, loser_entry_id: loser_entry_id ?? null }));
        sql.push(`DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(${literal(outcomes)}) AS e(id uuid, status text, winner_entry_id uuid, loser_entry_id uuid)
    LEFT JOIN draw_matches m USING (id) WHERE (m.status,m.winner_entry_id,m.loser_entry_id) IS DISTINCT FROM (e.status,e.winner_entry_id,e.loser_entry_id)) THEN
    RAISE EXCEPTION 'Nationals rehearsal stored a different winner or loser route';
  END IF;
END $$;
SELECT tm_finalise(${eventId}, '${division.id}');`);
        if (draft.entries.length === 19) {
            assert.equal(draft.matches.filter(match => match.stage === 'knockout').length, 31);
            assert.equal(expected.filter(match => match.round_code.startsWith('places_17_32_') && match.status === 'completed').length, 2);
        }
    }

    const { overrides, award, expectedStandings } = nationalsPointsReference(event, ranked);
    sql.push(`SELECT set_config('request.jwt.claim.sub', '${resultsOnly}', false);
DO $$ BEGIN
  IF tm_snapshot(${eventId}) ? 'automaticPlacementRoutes' THEN
    RAISE EXCEPTION 'A results-only operator received schedule planning metadata';
  END IF;
END $$;
SELECT pg_temp.expect_denied($$INSERT INTO player_ranking_points(player_id,event_id,division_id,round_code,points)
  VALUES(${award.rows[0].player_id},${eventId},'${ranked.division.id}','winner',2600)$$);
SELECT pg_temp.expect_denied($$SELECT review_admin_native_ranking_awards(${eventId},'${ranked.division.id}','${ranked.draw.id}')$$);
SELECT pg_temp.expect_denied($$SELECT confirm_admin_native_ranking_awards(${eventId},'${ranked.division.id}','${ranked.draw.id}',gen_random_uuid())$$);
SELECT pg_temp.expect_denied($$SELECT review_admin_native_sapa_ranking_edition('men',current_date,
  ARRAY['${ranked.division.id}'::uuid],'Synthetic Nationals',8)$$);
RESET ROLE;
-- Scheduling exercised future court slots. Move the now-completed fixture
-- into the rolling period before recording its immutable award dates.
UPDATE calendar SET start_date=(now() at time zone 'Africa/Johannesburg')::date-9,
  end_date=(now() at time zone 'Africa/Johannesburg')::date-6,event_status='finished',sapa_status='Major'
  WHERE id=${eventId};
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${admin}', false);
DO $$ DECLARE
  review jsonb;
  receipt jsonb;
  token uuid;
BEGIN
  review:=review_admin_native_ranking_awards(${eventId},'${ranked.division.id}','${ranked.draw.id}');
  IF review->>'state' IS DISTINCT FROM 'blocked' OR review->>'reviewToken' IS NOT NULL THEN
    RAISE EXCEPTION 'The large-bracket exits must have a reviewed rule before awards are authorised';
  END IF;
  review:=review_admin_native_ranking_awards(${eventId},'${ranked.division.id}','${ranked.draw.id}',${literal(overrides)});
  token:=(review->>'reviewToken')::uuid;
  IF review->>'state' IS DISTINCT FROM 'ready' OR token IS NULL
    OR EXISTS (SELECT 1 FROM player_ranking_points WHERE event_id=${eventId}) THEN
    RAISE EXCEPTION 'The authoritative Nationals review should prepare a token without recording points';
  END IF;
  receipt:=confirm_admin_native_ranking_awards(${eventId},'${ranked.division.id}','${ranked.draw.id}',token);
  IF (receipt->>'awardCount')::integer IS DISTINCT FROM ${award.rows.length}
    OR receipt->'eventId' IS DISTINCT FROM to_jsonb('${eventId}'::text)
    OR receipt->>'divisionId' IS DISTINCT FROM '${ranked.division.id}'
    OR receipt->>'drawId' IS DISTINCT FROM '${ranked.draw.id}'
    OR jsonb_array_length(receipt->'awards') IS DISTINCT FROM ${award.rows.length}
    OR receipt IS DISTINCT FROM confirm_admin_native_ranking_awards(${eventId},'${ranked.division.id}','${ranked.draw.id}',token) THEN
    RAISE EXCEPTION 'The server did not confirm every reviewed award or replay the matching receipt';
  END IF;
  IF jsonb_array_length(tm_snapshot(${eventId})->'finalisations') <> ${data.divisions.length}
    OR (SELECT count(*) FROM player_ranking_points WHERE event_id=${eventId}) <> ${award.rows.length}
    OR (SELECT count(*) FROM player_ranking_points WHERE event_id=${eventId} AND points=2600) <> 2
    OR EXISTS (SELECT 1 FROM player_ranking_points WHERE event_id<>${eventId}) THEN
    RAISE EXCEPTION 'Nationals rehearsal finalisation or Major points did not match the reviewed ledger';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM jsonb_to_recordset(${literal(award.rows)}) AS expected(player_id bigint,event_id bigint,division_id uuid,round_code text,points integer,config_snapshot jsonb)
      LEFT JOIN player_ranking_points saved USING(player_id,event_id,division_id)
      LEFT JOIN ranking_points_table rule ON rule.id=saved.points_table_id
     WHERE (saved.round_code,saved.points,saved.event_date,rule.round_code,rule.points)
       IS DISTINCT FROM (expected.round_code,expected.points,(SELECT start_date FROM calendar WHERE id=${eventId}),expected.round_code,expected.points)
       OR (saved.config_snapshot->>'source',saved.config_snapshot->>'draw_id',saved.config_snapshot->>'entry_id',
           saved.config_snapshot->>'final_placement',saved.config_snapshot#>>'{points_rule,selection}')
       IS DISTINCT FROM (expected.config_snapshot->>'source',expected.config_snapshot->>'draw_id',expected.config_snapshot->>'entry_id',
           expected.config_snapshot->>'final_placement',expected.config_snapshot#>>'{points_rule,selection}')
  ) THEN
    RAISE EXCEPTION 'An authoritative player award differs from the independent Nationals placement calculation';
  END IF;
  BEGIN
    INSERT INTO player_ranking_points(player_id,event_id,division_id,round_code,points)
      VALUES(${award.rows[0].player_id},${eventId},'${ranked.division.id}','winner',9999);
    RAISE EXCEPTION 'A reviewed award could be reapplied to the same player';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;
DO $$ DECLARE
  edition date:=(now() at time zone 'Africa/Johannesburg')::date;
  selected_divisions uuid[]:=ARRAY['${ranked.division.id}'::uuid];
  review jsonb;
  receipt jsonb;
  token uuid;
BEGIN
  review:=review_admin_native_sapa_ranking_edition('men',edition,selected_divisions,'Synthetic Nationals Best 8 policy',8);
  token:=(review->>'reviewToken')::uuid;
  IF token IS NULL OR review->'baseRevision' IS DISTINCT FROM '1'::jsonb
    OR review->'nextRevision' IS DISTINCT FROM '2'::jsonb
    OR review->'standingCount' IS DISTINCT FROM '94'::jsonb
    OR review->'resultCount' IS DISTINCT FROM '94'::jsonb
    OR review#>>'{baseline,source}' IS DISTINCT FROM 'fourm'
    OR review->'removedPlayerCount' IS DISTINCT FROM '32'::jsonb
    OR get_public_native_sapa_main_ranking_edition('men',1)->'revision' IS DISTINCT FROM '1'::jsonb THEN
    RAISE EXCEPTION 'The awards review missed recipients, replaced current standings, or lost the source coverage comparison';
  END IF;
  receipt:=confirm_admin_native_sapa_ranking_edition('men',edition,token,true);
  IF receipt->'editionRevision' IS DISTINCT FROM '2'::jsonb
    OR receipt->'breakdownRevision' IS DISTINCT FROM '1'::jsonb
    OR receipt->'standingCount' IS DISTINCT FROM '94'::jsonb
    OR receipt->'resultCount' IS DISTINCT FROM '94'::jsonb
    OR receipt IS DISTINCT FROM confirm_admin_native_sapa_ranking_edition('men',edition,token,true) THEN
    RAISE EXCEPTION 'Publishing from awards did not record the matching standings and 94 breakdowns exactly once';
  END IF;
  IF (SELECT count(*) FROM draws d WHERE d.event_id=${eventId}
    AND d.scoring_rules#>>'{native_seed_edition,edition}'='2026-11-30'
    AND d.scoring_rules#>>'{native_seed_edition,editionRevision}'='1')<>4 THEN
    RAISE EXCEPTION 'Publishing results changed which rankings edition seeded an existing draw';
  END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ DECLARE
  winner jsonb:=get_public_native_ranking_breakdown('men','${award.rows.find(row => row.points === 2600).player_id}',2);
  sheet jsonb:=get_event_points_sheet(${eventId});
  published jsonb:=get_public_native_sapa_main_ranking_edition('men',100);
BEGIN
  IF winner->>'rank' IS DISTINCT FROM '1' OR winner->>'points' IS DISTINCT FROM '2600'
    OR winner#>>'{rows,0,eventId}' IS DISTINCT FROM '${eventId}'
    OR coalesce(winner#>>'{rows,0,position}','') NOT IN('1','1st')
    OR winner#>>'{rows,0,tier}' IS DISTINCT FROM 'Major'
    OR winner#>'{rows,0,counted}' IS DISTINCT FROM 'true'::jsonb
    OR get_public_native_ranking_breakdown('men','${award.rows.find(row => row.points === 2600).player_id}',1) IS NOT NULL THEN
    RAISE EXCEPTION 'The public winner breakdown lost the exact competition, award or standings revision';
  END IF;
  IF published->'revision' IS DISTINCT FROM '2'::jsonb
    OR jsonb_array_length(published->'rows') IS DISTINCT FROM ${award.rows.length}
    OR get_public_native_sapa_main_ranking_edition('women',1)->'revision' IS DISTINCT FROM '1'::jsonb
    OR EXISTS (
      SELECT 1 FROM jsonb_to_recordset(${literal(expectedStandings)}) AS expected("playerId" text,rank integer,points integer)
      LEFT JOIN jsonb_to_recordset(published->'rows') AS actual("playerId" text,rank integer,points integer) USING("playerId")
      CROSS JOIN LATERAL (SELECT get_public_native_ranking_breakdown('men',expected."playerId",2) evidence) result
      WHERE (actual.rank,actual.points) IS DISTINCT FROM (expected.rank,expected.points)
        OR result.evidence#>'{rows,0,points}' IS DISTINCT FROM to_jsonb(expected.points)
        OR result.evidence#>'{rows,0,counted}' IS DISTINCT FROM 'true'::jsonb
    ) THEN
    RAISE EXCEPTION 'The published table or player breakdowns differ from the independently ranked Nationals awards';
  END IF;
  IF jsonb_array_length(sheet->'divisions') IS DISTINCT FROM 1
    OR jsonb_array_length(sheet#>'{divisions,0,rows}') IS DISTINCT FROM ${award.rows.length}
    OR (SELECT count(*) FROM jsonb_array_elements(sheet#>'{divisions,0,rows}') AS entry
       WHERE entry->>'position'='Winner (1st)' AND entry->'points'='2600'::jsonb) <> 2 THEN
    RAISE EXCEPTION 'The shared web and app points sheet lost recorded Nationals awards';
  END IF;
END $$;
RESET ROLE;
SELECT 'Nationals-scale rehearsal passed: 201 registrations, 101 pairs, 4 finalised divisions, ${Object.keys(assignments).length} bookings, ${matchesScored} scored matches, 94 Major awards, 94 ranked players and 94 breakdowns published together from the award ledger' AS result;`);
    sql.push(`\\set rehearsal_event_id ${eventId}
\\set rehearsal_slug ${event.slug}
CREATE TEMP TABLE rehearsal_outcome AS ${outcomeReport}
DO $$ DECLARE failed text; BEGIN
  SELECT string_agg(check_name || ' (' || observed || ' of ' || expected || ')', ', ') INTO failed
  FROM pg_temp.rehearsal_outcome WHERE NOT passed;
  IF failed IS NOT NULL OR (SELECT count(*) FROM pg_temp.rehearsal_outcome WHERE stored_outcome_passed) <> 22 THEN
    RAISE EXCEPTION 'The stored Nationals report did not match the fixture: %', failed;
  END IF;
END $$;
SAVEPOINT rehearsal_evidence_drift;
UPDATE event_registrations SET is_test = false WHERE id = '${openingRegistration.id}';
UPDATE tournament_schedules SET published_assignments = jsonb_set(published_assignments,
  ARRAY['${firstBooked}', 'scheduled_start'], '"invalid time"') WHERE event_id = ${eventId};
UPDATE draw_match_sets SET entry_one_games = entry_one_games + 1 WHERE match_id = '${firstBooked}' AND set_number = 1;
UPDATE private.native_ranking_breakdown_rows SET counted = false
  WHERE event_id = ${eventId} AND player_id = ${award.rows[0].player_id};
CREATE TEMP TABLE rehearsal_drift AS ${outcomeReport}
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_temp.rehearsal_drift WHERE stored_outcome_passed)
    OR (SELECT count(*) FROM pg_temp.rehearsal_drift WHERE NOT passed AND check_name IN (
      'Unexpected registrations','Scored matches matching their published booking','Current division finalisations',
      'Awards in the current 4M standings and player breakdowns')) <> 4 THEN
    RAISE EXCEPTION 'The stored Nationals report missed altered rehearsal evidence';
  END IF;
END $$;
ROLLBACK TO SAVEPOINT rehearsal_evidence_drift;
\\set rehearsal_slug nationals-rehearsal-another-run-${date}
CREATE TEMP TABLE rehearsal_wrong_identity AS ${outcomeReport}
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_temp.rehearsal_wrong_identity WHERE stored_outcome_passed OR observed <> 0) THEN
    RAISE EXCEPTION 'The stored Nationals report exposed another fixture when its exact slug did not match';
  END IF;
END $$;
SELECT 'Stored Nationals rehearsal outcome report and negative controls passed' AS result;`);
    const importFixture = tournamentRehearsalFixture('import-check', date, { organiser: true });
    const organiserUser = uuid(950);
    sql.push(`SAVEPOINT seed_rehearsal_fixture;
INSERT INTO auth.users (id,email,email_confirmed_at) VALUES ('${organiserUser}',${literal(importFixture.organiser.email)},now());
SELECT ${literal(importFixture)}::text AS rehearsal_fixture \\gset
\\ir rehearsal-seed.sql
CREATE TEMP TABLE rehearsal_seed_check AS ${inputReportSql}
DO $$ BEGIN
  ASSERT (SELECT count(*) = 16 AND bool_and(passed) FROM pg_temp.rehearsal_seed_check);
  ASSERT (SELECT count(*) FROM public.event_registrations r WHERE r.event_id=${eventId})=201;
  ASSERT (SELECT count(*) FROM public.player_ranking_points p WHERE p.event_id=${eventId})=94;
  ASSERT (SELECT count(*) FROM rehearsal_seed_players p JOIN public.annual_licenses l ON l.player_id=p.player_id
     WHERE l.source='complimentary' AND l.season_year=2035)=196;
  ASSERT NOT EXISTS (SELECT FROM public.tournament_access WHERE user_id='${organiserUser}');
END $$;
SELECT set_config('fixture.rehearsal_organisation',organisation_id::text,true),
  set_config('fixture.rehearsal_host_event',event_id::text,true) FROM rehearsal_seed_packet;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${organiserUser}',true);
DO $$ DECLARE
  organisation uuid := current_setting('fixture.rehearsal_organisation')::uuid;
  event_id bigint := current_setting('fixture.rehearsal_host_event')::bigint;
  snapshot jsonb := public.tm_host_draw_preparation(organisation,event_id,'snapshot','{}');
BEGIN
  ASSERT snapshot->>'organisationId'=organisation::text;
  ASSERT jsonb_array_length(snapshot->'registrations')=201;
  PERFORM pg_temp.expect_denied(format('SELECT public.tm_host_draw_preparation(%L,9902,''snapshot'',''{}'')',organisation));
  PERFORM pg_temp.expect_denied(format('SELECT public.tm_host_draw_preparation(%L,9902,''snapshot'',''{}'')',pg_temp.host_id(11)));
  PERFORM pg_temp.expect_denied(format('SELECT public.tm_snapshot(%s)',event_id));
END $$;
RESET ROLE;
UPDATE public.organisation_members SET role='staff'
WHERE organisation_id=(SELECT organisation_id FROM rehearsal_seed_packet);
CREATE TEMP TABLE rehearsal_host_drift AS ${inputReportSql}
DO $$ BEGIN
  ASSERT (SELECT array_agg(check_name) FROM pg_temp.rehearsal_host_drift WHERE NOT passed)=ARRAY['Exact rehearsal organiser setup'];
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_denied(format('SELECT public.tm_host_draw_preparation(%L,%s,''snapshot'',''{}'')',
  current_setting('fixture.rehearsal_organisation'),current_setting('fixture.rehearsal_host_event')));
RESET ROLE;
ROLLBACK TO SAVEPOINT seed_rehearsal_fixture;
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT FROM public.calendar WHERE slug='${importFixture.event.slug}');
  ASSERT NOT EXISTS (SELECT FROM public.organisations WHERE slug='${importFixture.organiser.slug}');
  ASSERT NOT EXISTS (SELECT FROM public.players WHERE email LIKE 'rehearsal-import-check-%@example.test');
END $$;
SELECT 'The transactional seed passed 16 input checks, including exact organiser access, and preserved the reference rehearsal' AS result;`);
    return sql.join('\n');
}
