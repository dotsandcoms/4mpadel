import assert from 'node:assert/strict';
import test from 'node:test';
import { rankingDivisions, rankingTiers, sapaWinnerPoints } from '../mobile/src/lib/website/ranking-tiers.ts';
import { deriveKnockoutPlacementProposals } from '../src/utils/nativeDrawPlacements.js';
import { sapaBuilderSchedule, sapaRuleApplies } from '../src/utils/sapaSchedule.js';
import { pricePlacement } from '../src/utils/matchResult.js';
import { requestNativeAwardsEdition, sapaCountedLimit } from '../src/pages/admin-preview/nativeAwardsEdition.js';

test('SAPA Main uses the edition date for the catalogue and rejects the wrong review limit', async () => {
  const context = { scopeId: 'all', userId: 'admin', isCurrent: () => true };
  for (const [edition, limit] of [['2026-12-31', 8], ['2027-01-01', 10]]) {
    assert.equal(sapaCountedLimit(edition), limit);
    let policy = 'sapa_main_best_' + limit + '_rolling_12_months';
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: 'admin', email: 'admin@example.org' } } }) },
      rpc(name) {
        if (['account_is_active', 'is_super_admin'].includes(name)) return { data: true };
        assert.equal(name, 'list_admin_native_sapa_award_divisions');
        return { data: { category: 'women', edition, from: '2026-01-01', through: edition,
          query: null, policy, divisions: [], hasMore: false, nextOffset: null } };
      },
    };
    const args = { p_category: 'women', p_edition: edition, p_from: '2026-01-01', p_through: edition, p_query: null, p_limit: 25 };
    assert.equal((await requestNativeAwardsEdition(client, context, 'list', args)).policy, policy);
    policy = 'sapa_main_best_' + (18 - limit) + '_rolling_12_months';
    await assert.rejects(requestNativeAwardsEdition(client, context, 'list', args), /Could not verify/);
    await assert.rejects(requestNativeAwardsEdition(client, context, 'review', { ...args, p_counted_limit: 18 - limit }), /event limit/);
  }
});

// Independently transcribed SAPA tables. Each column lists places 1–16,
// followed by the round-of-32 value. Shared finishes use 4th, 8th and 16th.
const expected = {
  Major: [
    [2600,1560,1248,936,819,702,585,468,439,410,380,351,322,293,263,234,117],
    [416,250,200,150,131,112,94,75,70,66,61,56,52,47,42,37,19],
    [139,83,67,50,44,37,31,25,23,22,20,19,17,16,14,12,6],
  ],
  'Super Gold': [
    [1500,900,720,540,473,405,338,270,253,236,219,203,186,169,152,135,68],
    [240,144,115,86,76,65,54,43,40,38,35,32,30,27,24,22,11],
    [80,48,38,29,25,22,18,14,13,13,12,11,10,9,8,7,4],
  ],
  Gold: [
    [1000,600,480,360,315,270,225,180,169,158,146,135,124,113,101,90,45],
    [160,96,77,58,50,43,36,29,27,25,23,22,20,18,16,14,7],
    [53,32,26,19,17,14,12,10,9,8,8,7,7,6,5,5,2],
  ],
  Silver: [
    [400,240,192,144,126,108,90,72,68,63,59,54,50,45,41,36,18],
    [64,38,31,23,20,17,14,12,11,10,9,9,8,7,7,6,3],
    [21,13,10,8,7,6,5,4,4,3,3,3,3,2,2,2,1],
  ],
  Bronze: [
    [200,120,96,72,63,54,45,36,34,32,29,27,25,23,20,18,9],
    [32,19,15,12,10,9,7,6,5,5,5,4,4,4,3,3,1],
    [11,6,5,4,3,3,2,2,2,2,2,1,1,1,1,1,0],
  ],
};

test('SAPA reference tables match every supplied round and playoff award', () => {
  assert.deepEqual(rankingDivisions, ['Open', 'Advanced', 'Intermediate']);
  assert.deepEqual(rankingTiers.map(t => t.name), Object.keys(expected));
  for (const tier of rankingTiers) {
    assert.equal(sapaWinnerPoints[tier.name], String(expected[tier.name][0][0]));
    assert.equal(tier.maxPoints, expected[tier.name][0][0]);
    assert.deepEqual(tier.playoffs.map(p => p.label), ['1st', '2nd', '3rd', ...Array.from({ length: 13 }, (_, i) => (i + 4) + 'th')]);
    for (const [division, column] of expected[tier.name].entries()) {
      const label = tier.name + ' ' + rankingDivisions[division];
      assert.deepEqual(tier.playoffs.map(p => p.points[division]), column.slice(0, 16), label);
      assert.deepEqual(tier.rounds.map(p => p.points[division]), [0, 1, 3, 7, 15, 16].map(i => column[i]), label);
    }
  }
});

test('shared finishes use the same six rounds across all tiers, including Major R16 and Bronze R32 zero', () => {
  const entries = Array.from({ length: 6 }, (_, id) => ({ id: String(id) }));
  const matches = entries.slice(1).map(({ id }) => ({
    stage: 'knockout', status: 'completed', round_number: 6 - Number(id),
    winner_entry_id: '0', loser_entry_id: id,
  }));
  for (const tier of rankingTiers) {
    const tierCode = tier.name.toLowerCase().replace(' ', '_');
    const proposals = deriveKnockoutPlacementProposals({ entries, matches, tierCode });
    const codes = ['winner', 'finalist', 'semifinal', 'quarterfinal', 'r16', 'r32'];
    assert.deepEqual(proposals.map(p => p.roundCode), codes);
    const rules = codes.map((round_code, index) => ({ round_code, points: tier.rounds[index].points[2] }));
    const priced = proposals.map(p => pricePlacement(p, rules).pointsRule.points);
    assert.deepEqual(priced, [0, 1, 3, 7, 15, 16].map(i => expected[tier.name][2][i]));
  }
});

test('admin setup uses the tournament start date, even if past points are reviewed later', () => {
  const tier = { name: 'Bronze', previous_max_points: 300, max_points: 200, revised_from: '2027-01-01' };
  const rules = [1, 2].map(schedule_version => ({ schedule_version, ranking_tiers: tier }));
  for (const [date, version, points] of [['2026-12-31', 1, '300'], ['2027-01-01', 2, '200'], ['2027-12-31', 2, '200']]) {
    const setup = sapaBuilderSchedule([tier], date);
    assert.equal(setup.winnerPoints.Bronze, points);
    assert.equal(setup.badge('Bronze'), 'SAPA BRONZE ' + points);
    assert.equal(setup.categories.length, version === 1 ? 4 : 3);
    assert.deepEqual(rules.filter(r => sapaRuleApplies(r, date)).map(r => r.schedule_version), [version]);
  }
});
