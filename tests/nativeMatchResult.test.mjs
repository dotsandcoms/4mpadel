import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareMatchResult, matchScoreText, pricePlacement } from '../src/utils/matchResult.js';
import { generateKnockoutDraft } from '../src/utils/nativeDrawGenerator.js';
import { resolveDrawRoutes, routeIds } from '../src/utils/drawBackplates.js';
import { deriveKnockoutPlacementProposals } from '../src/utils/nativeDrawPlacements.js';
import { planNativeRankingAwards, readNativeRankingReview } from '../src/pages/admin-preview/nativeDrawRanking.js';

const set = (a, b, tiebreak = null, duration = '') => ({ games: [a, b], tiebreak, duration });
test('game scores choose the second team automatically and preserve bracket order', () => {
    const result = prepareMatchResult({ sets: [set(6, 3), set(3, 6), set(4, 6)] });
    assert.equal(result.winner, 2);
    assert.deepEqual(result.summary, [1, 2]);
    assert.deepEqual(result.sets[0].games, [6, 3]);
});
test('summary-only results do not manufacture game scores', () => {
    assert.deepEqual(prepareMatchResult({ detailed: false, totals: ['2', '1'] }), { kind: 'played', winner: 1, summary: [2, 1], sets: [] });
    assert.throws(() => prepareMatchResult({ detailed: false, totals: ['1', '1'] }), /win 2 sets/);
    assert.throws(() => prepareMatchResult({ detailed: false, totals: ['', ''] }), /overall set score/);
});
test('live scores allow an unfinished last set and never select a winner', () => {
    const live = prepareMatchResult({ kind: 'live', sets: [set(6, 1), set(3, 2)] });
    assert.equal(live.winner, null);
    assert.deepEqual(live.summary, [1, 0]);
    assert.throws(() => prepareMatchResult({ sets: [set(6, 1), set(3, 2)] }), /finished set/);
    assert.throws(() => prepareMatchResult({ kind: 'live', sets: [set(6, 1), set(6, 2)] }), /final result/);
    assert.throws(() => prepareMatchResult({ kind: 'live', sets: [set(7, 7)] }), /finished set/);
    assert.deepEqual(prepareMatchResult({ kind: 'live', sets: [set(6, 6)] }).summary, [0, 0]);
});
test('rejects half sets, negative scores, invalid finished sets and extra sets', () => {
    for (const sets of [[set(6, '')], [set(-1, 0)], [set(6, 5), set(6, 2)], [set(6, 1), set(6, 2), set(6, 3)]]) assert.throws(() => prepareMatchResult({ sets }));
});
test('tiebreak points and duration survive and must agree with the set winner', () => {
    const result = prepareMatchResult({ sets: [set(7, 6, [9, 7], 65), set(6, 4)] });
    assert.deepEqual(result.sets[0].tiebreak, [9, 7]);
    assert.equal(result.sets[0].duration, 65);
    assert.throws(() => prepareMatchResult({ sets: [set(7, 6, [5, 7]), set(6, 4)] }), /tiebreak/);
    assert.throws(() => prepareMatchResult({ sets: [set(7, 6, [8, 5]), set(6, 4)] }), /tiebreak/);
});
test('retirement needs a winner but accepts no detailed scores', () => {
    assert.deepEqual(prepareMatchResult({ kind: 'retirement', winner: 2 }), { kind: 'retirement', winner: 2, summary: null, sets: [] });
    assert.throws(() => prepareMatchResult({ kind: 'retirement' }), /winning team/);
    assert.deepEqual(prepareMatchResult({ kind: 'walkover', winner: 1 }).sets, []);
});
test('set display includes summary-only and retirement scores', () => {
    assert.equal(matchScoreText({ id: 'm', result_summary: [1, 2] }), '1–2 sets');
    assert.equal(matchScoreText({ id: 'm', result_type: 'retirement' }), 'Retirement');
});
test('exact event finishing points override shared round bands, including zero', () => {
    const schedule = { placements: { '3rd': 1248, '5th': 819, '13th': 0 }, source_url: 'https://www.rankedin.com/en/tournament/75153/results' };
    for (const [placement, points] of Object.entries(schedule.placements)) {
        const priced = pricePlacement({ placement, roundCode: 'semifinal' }, [{ id: 'band', round_code: 'semifinal', points: 936 }], schedule);
        assert.equal(priced.pointsRule.points, points);
        assert.equal(priced.pointsRule.id, null);
    }
    assert.equal(pricePlacement({ placement: '3rd', roundCode: 'semifinal' }, [{ round_code: 'semifinal', points: 936 }]).pointsRule.points, 936);
});
test('all 14 finishing positions derive from main, Silver and Bronze regardless of row order', () => {
    const entries = Array.from({ length: 14 }, (_, i) => ({ id: `e${i}`, team_name: `Team ${i}`, seed_number: i + 1 }));
    const draw = generateKnockoutDraft(entries, { plateMode: 'triple', placementPlayoff: 'top8' });
    const routes = routeIds(draw.matches, m => m.key);
    let matches = resolveDrawRoutes(draw.matches.map(m => ({ ...m, id: m.key, entry_one_id: m.entry_one?.id || null, entry_two_id: m.entry_two?.id || null, winner_entry_id: m.winner?.id || null, ...routes.get(m.key) })));
    for (let i = 0; i < matches.length; i++) {
        const m = matches.find(m => m.status === 'pending' && m.entry_one_id && m.entry_two_id);
        if (!m) break;
        Object.assign(m, { status: 'completed', winner_entry_id: m.entry_one_id, loser_entry_id: m.entry_two_id });
        matches = resolveDrawRoutes(matches);
    }
    const proposals = deriveKnockoutPlacementProposals({ entries, matches, tierCode: 'major' });
    const reversed = deriveKnockoutPlacementProposals({ entries, matches: [...matches].reverse(), tierCode: 'major' });
    assert.deepEqual(proposals, reversed);
    assert.deepEqual(proposals.map(p => p.placement), ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th–12th', '11th–12th', '13th', '14th']);
    assert.equal(proposals[8].roundCode, 'r16_9');
    assert.equal(proposals[10].roundCode, 'r16_11_12');
    assert.equal(proposals[13].roundCode, 'r16_13_16');
});

test('native awards keep the bracket placement and manually reviewed points rule as separate evidence', () => {
    const entry = {
        id: 'entry-a', team_name: 'Avery / Morgan',
        player_one_id: 201, player_one_name: 'Avery',
        player_two_id: 202, player_two_name: 'Morgan',
    };
    const rule = { id: 'ninth', round_code: 'r16_9', round_label: '9th place', points: 450 };
    const proposal = { entry_id: entry.id, entry, placement: '9th–16th', requiresManualPlacement: true };
    const snapshot = {
        event: { id: 11, start_date: '2026-10-31' },
        draw: { id: 'draw-a' },
        division: { id: 'division-a', ranking_category: 1 },
        tier: { id: 'major', code: 'major', name: 'Major' },
        rules: [rule], proposals: [proposal], entries: [entry], existing: [],
    };
    const awardedAt = '2026-11-01T09:00:00.000Z';
    const overrides = { [entry.id]: rule.round_code };
    assert.match(planNativeRankingAwards(snapshot, {}, awardedAt).issue, /Review a points rule/);
    const initial = planNativeRankingAwards(snapshot, overrides, awardedAt);
    assert.deepEqual(initial.rows.map(row => [row.event_id, row.division_id, row.player_id]), [
        [11, 'division-a', 201], [11, 'division-a', 202],
    ]);
    const [award] = initial.rows;
    assert.equal(award.config_snapshot.final_placement, '9th–16th');
    assert.equal(award.config_snapshot.draw_id, 'draw-a');
    assert.deepEqual(award.config_snapshot.points_rule, {
        id: 'ninth', round_code: 'r16_9', round_label: '9th place', points: 450,
        source: 'ranking_points_table', basis: null, selection: 'manual',
    });

    const updatedEntry = { ...entry, player_one_name: 'Avery Updated', player_two_name: 'Avery' };
    const later = planNativeRankingAwards({
        ...snapshot,
        rules: [{ ...rule, points: 510, round_label: 'Ninth place updated' }],
        proposals: [{ ...proposal, entry: updatedEntry }],
        entries: [updatedEntry],
        existing: [{ ...award, id: 'award-a', player_id: '201' }],
    }, overrides, awardedAt);
    assert.deepEqual(later.recorded, [{
        id: 'award-a', playerId: '201', name: 'Avery', points: 450,
        placement: '9th–16th', rule: '9th place', roundCode: 'r16_9',
    }]);
    assert.deepEqual(later.rows.map(row => [row.player_id, row.points]), [[202, 510]]);
});

test('ranking review keeps legacy receipts readable and filters event and division exactly', async () => {
    const records = {
        tournament_divisions: [{ id: 'division-a', event_id: 11 }],
        calendar: [{ id: 11 }],
        draw_entries: [{ id: 'entry-a', draw_id: 'draw-a', player_one_id: 201, player_one_name: 'Avery' }],
        player_ranking_points: [
            { id: 'legacy-a', event_id: 11, division_id: 'division-a', player_id: 201, points: 0, round_code: 'r16_13_16' },
            { id: 'legacy-b', event_id: 11, division_id: 'division-a', player_id: 202, points: 50, round_code: 'r16_10' },
            { id: 'other-event', event_id: 12, division_id: 'division-a', player_id: 201, points: 90 },
            { id: 'other-division', event_id: 11, division_id: 'division-b', player_id: 201, points: 99 },
        ],
    };
    const client = { from(table) {
        let rows = records[table];
        return {
            select() { return this; },
            eq(field, value) { rows = rows.filter(row => row[field] === value); return this; },
            order() { return this; },
            single() { return { data: rows[0] }; },
            range(from, to) { return { data: rows.slice(from, to + 1) }; },
        };
    } };
    const snapshot = await readNativeRankingReview({ client, event: { id: 11 }, draw: {
        id: 'draw-a', division_id: 'division-a', draw_kind: 'main', status: 'completed', format: 'knockout',
    } });
    const plan = planNativeRankingAwards(snapshot, {}, '2026-11-01');
    assert.match(plan.issue, /Set this division’s ranking tier/);
    assert.deepEqual(plan.rows, []);
    assert.deepEqual(plan.recorded, [
        { id: 'legacy-a', playerId: 201, name: 'Avery', points: 0, placement: null, rule: null, roundCode: 'r16_13_16' },
        { id: 'legacy-b', playerId: 202, name: 'Player #202', points: 50, placement: null, rule: null, roundCode: 'r16_10' },
    ]);
});
