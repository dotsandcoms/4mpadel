import test from 'node:test';
import assert from 'node:assert/strict';
import { changeCompetitionFormat, matchFormatLabel, matchScoring, selectMatchFormat } from '../../src/utils/matchFormat.js';
import { venueDays } from '../../src/utils/timedRoundRobin.js';
import { scheduleMatchesAcrossPlayDays } from '../../src/utils/nativeDrawScheduler.js';
import { prepareMatchResult, matchScoreText } from '../../src/utils/matchResult.js';
import { calculateGroupStandings } from '../../src/utils/nativeDrawStandings.js';
import { generateDivisionDraw } from '../../src/pages/admin-preview/tournament/utils/tournament/draws.js';
import { generateTournamentSchedule, localTime } from '../../src/pages/admin-preview/tournament/utils/tournament/scheduling.js';

const original = { format: 'group_only', groups: 4, sets_to_win: 2, match_tiebreak: true };
const config = selectMatchFormat(original, 'timed_games_30');
config.match_format.courts = [9, 8];
const draw = { id: 'draw', division_id: 'open', draw_kind: 'main', format: 'group_only', status: 'draft', scoring_rules: config };
const registrations = [1,2,3,4].map(i => ({ id: String(i), full_name: 'Player ' + i, partner_name: 'Partner ' + i,
    division_id: 'open', email: i + '@example.org', partner_email: 'other' + i + '@example.org' }));
const create = settings => generateDivisionDraw({ registrations, players: [] }, 'open', settings,
    { seeds: registrations.map(r => r.id) });
const preview = create(config);
const matches = preview.matches.map(m => ({ ...m, draw_id: draw.id }));
const scoring = matchScoring(draw, matches[0]);

test('timed round robin restores one group and schedules four pairs in three half-hour rounds', () => {
    assert.equal(config.groups, 1);
    assert.equal(config.match_tiebreak, false);
    assert.equal(matchFormatLabel(config), 'Timed games (30 minutes)');
    assert.throws(() => create(original), /fewer groups/);
    assert.equal(preview.groups.length, 1);
    assert.equal(matches.length, 6);
    const seed = id => preview.entries.find(e => e.id === id).seed_number;
    assert.deepEqual(matches.map(m => [seed(m.entry_one_id), seed(m.entry_two_id)]),
        [[1,2],[3,4],[1,3],[2,4],[2,3],[1,4]]);
    assert.equal(new Set(matches.map(m => [m.entry_one_id, m.entry_two_id].sort().join(':'))).size, 6);
    const data = { divisions: [{ id: 'open', name: 'Open' }], draws: [draw], entries: preview.entries, matches,
        privateSchedulePlanning: true, privateScheduleBlockers: [], playDays: [{ play_date: '2026-12-18', start_time: '06:00',
            end_time: '07:30', courts_count: 2, minimum_break_minutes: 10, is_active: true }] };
    assert.throws(() => generateTournamentSchedule({ ...data, playDays: [{ ...data.playDays[0], courts_count: 1 }] }, {}), /two courts/);
    const plan = generateTournamentSchedule(data, { duration: 60, backToBackGroups: true });
    const alternate = scheduleMatchesAcrossPlayDays({ matches,
        playDays: venueDays([{ ...data.playDays[0], minimum_break_minutes: 0 }], [draw]) });
    for (const booking of alternate) {
        const slot = plan.assignments[booking.id];
        assert.equal(booking.court_name, slot.court_name);
        assert.equal(booking.scheduled_start, slot.scheduled_start);
        assert.equal(booking.scheduled_end, slot.scheduled_end);
    }
    for (const [index, time] of ['06:00', '06:30', '07:00'].entries()) {
        const fixtures = matches.filter(m => m.round_number === index + 1);
        assert.equal(new Set(fixtures.flatMap(m => [m.entry_one_id, m.entry_two_id])).size, 4);
        const slots = fixtures.map(m => plan.assignments[m.id]);
        assert.deepEqual(slots.map(s => s.court_name), ['Court 9','Court 8']);
        assert.ok(slots.every(s => localTime(s.scheduled_start) === time && Date.parse(s.scheduled_end) - Date.parse(s.scheduled_start) === 1800000));
    }
    for (const format of ['group_knockout','knockout','americano']) {
        assert.equal(changeCompetitionFormat(config, format).match_format, undefined);
    }
});

test('records games without set limits and requires a golden point winner for level finals', () => {
    const score = (games, extra) => prepareMatchResult({ ...scoring, sets: [{ games }], ...extra });
    assert.equal(score([5,4]).winner, 1);
    assert.equal(score([9,10]).winner, 2);
    assert.equal(score([0,1]).winner, 2);
    for (const games of [[0,0],[4,4],[8,8]]) assert.throws(() => score(games), /No draws/);
    for (const games of [[null,2],['',3],[-1,2],[4.5,4],[1],[]]) assert.throws(() => score(games));
    assert.throws(() => score([5,4], { winner: 2 }), /winner/);
    assert.throws(() => score([5,4], { detailed: false, totals: [1,0] }), /game scores/);
    assert.throws(() => score([5,4], { sets: [{ games: [7,6], tiebreak: [7,4] }] }), /tiebreak/);
    assert.equal(score([8,8], { kind: 'live' }).winner, null);
    assert.throws(() => score([4,4], { winner: 3 }), /golden point/);
    for (const winner of [1,2]) {
        const final = score([4,4], { winner });
        assert.equal(final.winner, winner);
        assert.deepEqual(final.summary, winner === 1 ? [1,0] : [0,1]);
        assert.deepEqual(final.sets[0].games, [4,4]);
    }
    assert.equal(matchScoreText({ id: 'm', result_type: 'played', result_summary: [0,1] },
        [{ match_id: 'm', entry_one_games: 4, entry_two_games: 4 }], true), '4–4 games · Golden point');
    assert.equal(score([9,6], { kind: 'live' }).winner, null);
    assert.equal(matchScoreText({ id: 'm', result_summary: [0,1] },
        [{ match_id: 'm', entry_one_games: 7, entry_two_games: 8 }], true), '7–8 games');
});

function standings(scores, timedGames = true) {
    const results = matches.map((m,i) => ({ ...m, status: 'completed',
        winner_entry_id: scores[i][0] > scores[i][1] ? m.entry_one_id : m.entry_two_id }));
    const matchSets = scores.map(([a,b],i) => ({ match_id: matches[i].id, entry_one_games: a, entry_two_games: b }));
    const rows = calculateGroupStandings({ entries: preview.entries, matches: results, matchSets,
        groupId: preview.groups[0].id, timedGames });
    return rows;
}

test('wins first, then game difference before direct result, with no games-won fallback', () => {
    const twoWay = [[2,3],[3,2],[8,7],[2,3],[4,3],[8,2]];
    assert.equal(standings(twoWay)[0].seed_number, 1);
    assert.equal(standings(twoWay,false)[0].seed_number, 2);
    const threeWay = [[3,2],[12,11],[8,9],[2,1],[4,3],[8,2]];
    const rows = standings(threeWay);
    assert.deepEqual(rows.map(row => row.seed_number), [1,2,3,4]);
    assert.ok(rows.every(row => !row.requires_manual_resolution));
    threeWay[5] = [3,2];
    assert.deepEqual(standings(threeWay).map(row => row.requires_manual_resolution), [true,true,true,false]);
});
