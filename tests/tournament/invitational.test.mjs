import test from 'node:test';
import assert from 'node:assert/strict';
import { INVITATIONAL, matchScoring, selectMatchFormat } from '../../src/utils/matchFormat.js';
import { prepareMatchResult } from '../../src/utils/matchResult.admin.js';
import { generateKnockoutDraft } from '../../src/utils/nativeDrawGenerator.admin.js';

const standard = { format: 'group_knockout', sets_to_win: 2, groups: 4, advancers: 2 };
const rules = selectMatchFormat(standard, INVITATIONAL);
const draw = { draw_kind: 'main', format: standard.format, scoring_rules: rules };
const group = { stage: 'group', round_code: 'group_r3' };
const quarter = { stage: 'knockout', round_code: 'r3' };
const score = (match, games, extra = {}) => prepareMatchResult({
    ...matchScoring(draw, match), sets: [{ games }], ...extra,
});

test('Invitational is opt-in and can be removed without changing qualification', () => {
    const knockout = { format: 'knockout', sets_to_win: 2 };
    assert.deepEqual(selectMatchFormat(knockout, INVITATIONAL), knockout);
    assert.deepEqual(rules, { ...standard, match_format: 'invitational', sets_to_win: 1, match_tiebreak: false });
    assert.deepEqual(selectMatchFormat(rules, '2'), { ...standard, match_tiebreak: false });
    assert.equal(selectMatchFormat(rules, '1').match_format, undefined);
    assert.equal(matchScoring({ ...draw, scoring_rules: standard }, group).setsToWin, 2);
    assert.equal(matchScoring({ ...draw, draw_kind: 'silver' }, quarter).gamesToWin, undefined);
    assert.equal(matchScoring({ ...draw, format: 'knockout' }, quarter).gamesToWin, undefined);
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
