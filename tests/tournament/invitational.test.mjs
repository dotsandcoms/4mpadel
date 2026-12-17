import test from 'node:test';
import assert from 'node:assert/strict';
import { changeCompetitionFormat, matchFormatLabel, matchFormatValue, matchScoring, roundFields, selectMatchFormat } from '../../src/utils/matchFormat.js';
import { prepareMatchResult } from '../../src/utils/matchResult.admin.js';
import { generateKnockoutDraft } from '../../src/utils/nativeDrawGenerator.admin.js';

const standard = { format: 'group_knockout', sets_to_win: 2, groups: 4, advancers: 2 };
const rules = selectMatchFormat(standard, 'by_round');
const draw = { draw_kind: 'main', format: standard.format, scoring_rules: rules };
const group = { stage: 'group', round_code: 'group_r3' };
const quarter = { stage: 'knockout', round_code: 'r3' };
const score = (match, games, extra = {}) => prepareMatchResult({
    ...matchScoring(draw, match), sets: [{ games }], ...extra,
});

test('custom rounds are opt-in and do not change qualification or linked draws', () => {
    assert.deepEqual(rules.match_format, { group: 'first_to_3', r3: 'first_to_4', r2: 'one_set', r1: 'one_set' });
    assert.deepEqual(selectMatchFormat(rules, 'best_of_3'), { ...standard, match_tiebreak: false });
    assert.equal(selectMatchFormat(rules, 'one_set').match_format, undefined);
    assert.equal(matchScoring({ ...draw, scoring_rules: standard }, group).setsToWin, 2);
    for (const draw_kind of ['silver', 'bronze']) {
        assert.equal(matchScoring({ ...draw, draw_kind }, quarter).gamesToWin, undefined);
    }
    const previous = { ...rules, match_format: 'invitational' };
    assert.equal(matchFormatLabel(previous), 'Custom by round');
    for (const match of [group, quarter, { stage: 'knockout', round_code: 'r1' }]) {
        assert.deepEqual(matchScoring({ ...draw, scoring_rules: previous }, match), matchScoring(draw, match));
    }
});

test('knockout rounds, groups and placements can use independent formats', () => {
    const custom = { ...rules, playoff_mode: 'top4', match_format: {
        group: 'first_to_4', r5: 'best_of_3', r3: 'best_of_3', r2: 'first_to_3', r1: 'one_set', placement: 'first_to_4',
    } };
    const scoring = (stage, round_code) => matchScoring({ ...draw, scoring_rules: custom }, { stage, round_code });
    assert.deepEqual(roundFields(custom, 32).map(([key]) => key), ['group', 'r5', 'r4', 'r3', 'r2', 'r1', 'placement']);
    assert.equal(scoring('group', 'group_r3').gamesToWin, 4);
    assert.equal(scoring('knockout', 'r5').setsToWin, 2);
    assert.equal(scoring('knockout', 'r4').label, 'One full set');
    assert.equal(scoring('knockout', 'r3').setsToWin, 2);
    assert.equal(scoring('knockout', 'r2').gamesToWin, 3);
    assert.equal(scoring('knockout', 'r1').setsToWin, 1);
    assert.equal(scoring('placement', '3_4').gamesToWin, 4);
    const knockout = changeCompetitionFormat(custom, 'knockout');
    assert.equal(knockout.match_format.group, undefined);
    assert.equal(knockout.match_format.r3, 'best_of_3');
    assert.equal(changeCompetitionFormat(knockout, 'group_knockout').match_format.r2, 'first_to_3');
    assert.equal(matchFormatValue(selectMatchFormat({ format: 'knockout' }, 'by_round')), 'by_round');
});

test('round robin supports all four formats and switching to rally points clears game rules', () => {
    const robin = changeCompetitionFormat(rules, 'group_only');
    assert.deepEqual(robin.match_format, { group: 'first_to_3' });
    for (const format of ['first_to_3', 'first_to_4', 'one_set', 'best_of_3']) {
        const config = selectMatchFormat(robin, format);
        assert.equal(matchFormatValue(config), format);
        assert.equal(config.sets_to_win, format === 'best_of_3' ? 2 : 1);
    }
    const longer = selectMatchFormat(robin, 'first_to_4');
    assert.equal(changeCompetitionFormat(longer, 'group_knockout').match_format.group, 'first_to_4');
    for (const format of ['americano', 'team_americano']) {
        assert.equal(changeCompetitionFormat(longer, format).match_format, undefined);
    }
});

test('short matches end exactly at the target, including a one-game margin', () => {
    for (const [match, target] of [[group, 3], [quarter, 4]]) {
        for (let loser = 0; loser < target; loser++) {
            assert.deepEqual(score(match, [target, loser]).summary, [1, 0]);
            assert.equal(score(match, [loser, target]).winner, 2);
        }
        const tied = [target - 1, target - 1];
        assert.deepEqual(score(match, tied, { kind: 'live' }).summary, [0, 0]);
        assert.deepEqual(score(match, tied, { kind: 'retirement', winner: 1 }).summary, [0, 0]);
        for (const invalid of [tied, [target, target], [target + 1, 1], [6, 3]]) {
            assert.throws(() => score(match, invalid));
        }
        assert.throws(() => score(match, [target, 1], { kind: 'live' }), /final result/);
        assert.throws(() => score(match, [target, 1], { kind: 'retirement', winner: 1 }), /already decide/);
        assert.throws(() => score(match, [target, 1], { detailed: false, totals: [1, 0] }), /game scores/);
        assert.throws(() => score(match, [target, 1], { sets: [{ games: [target, 1], tiebreak: [7, 2] }] }), /tiebreak/);
        assert.throws(() => score(match, [target, 1], { sets: [{ games: [target, 1] }, { games: [1, 2] }] }), /too many/);
        assert.equal(score(match, [], { kind: 'walkover', winner: 2 }).winner, 2);
    }
});

test('quarterfinals follow the actual bracket round and semifinals and finals require a full set', () => {
    for (const size of [4, 8, 16]) {
        const entries = Array.from({ length: size }, (_, i) => ({ id: String(i + 1), seed_number: i + 1 }));
        const { matches } = generateKnockoutDraft(entries, { seedingMethod: 'manual' });
        assert.equal(matches.filter(m => matchScoring(draw, m).gamesToWin === 4).length, size >= 8 ? 4 : 0);
        for (const match of matches) {
            if (match.round_label === 'Quarterfinals') assert.equal(score(match, [4, 3]).winner, 1);
            else {
                assert.throws(() => score(match, [4, 3]));
                assert.throws(() => score(match, [6, 5]));
                for (const games of [[6, 4], [7, 5], [7, 6]]) assert.equal(score(match, games).winner, 1);
            }
        }
    }
});
