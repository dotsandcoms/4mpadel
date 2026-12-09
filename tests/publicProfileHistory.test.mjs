import assert from 'node:assert/strict';
import test from 'node:test';
import { readArchivedPlayerHistory } from '../mobile/src/lib/player-match-archive.ts';
import { readPublicProfileHistory } from '../src/utils/publicProfileHistory.js';

const playerId = '9007199254740995';
const rankedinId = 'R900000001';
const nativeMatch = {
  id: '00000004-0000-4000-8000-000000000001', eventId: '9007199254740997',
  eventName: 'Completed 4M tournament', divisionName: 'Open', roundLabel: 'Final',
  playedAt: '2026-10-18T19:00:00+02:00', teamOne: ['Player', 'Partner'], teamTwo: ['Opponent'],
  playerTeam: 1, winnerTeam: 1, retired: false, sets: [[6, 0], [6, 4]], resultSummary: null,
};
const legacyMatch = { ChallengeId: 48, Info: { EventName: 'Previous tournament', IsWinner: true } };
const archivedPage = {
  source: 'archive', coverage: 'complete-provider-feed', playerId, rankedinId,
  snapshotId: '00000004-0000-4000-8000-000000000002', updatedAt: '2026-10-18T17:00:00Z',
  total: 1, matches: [legacyMatch], career: { played: 1, wins: 1, losses: 0 },
};

function historyClient(page) {
  return { async rpc(name, args) {
    assert.equal(args.p_player_id, playerId);
    switch (name) {
      case 'get_public_player_competition_results': return { error: { code: 'PGRST202' } };
      case 'get_public_player_completed_matches': return { data: { playerId, matches: [nativeMatch] } };
      case 'get_public_player_rankedin_match_history':
        assert.equal(args.p_rankedin_id, rankedinId);
        assert.equal(args.p_offset, 0);
        return { data: await page };
      default: assert.fail(`Unexpected RPC ${name}`);
    }
  } };
}

const failLegacy = () => assert.fail('Legacy provider history should not be requested');

test('shows 4M matches for an unlinked player using the exact player ID', async () => {
  const matches = await readPublicProfileHistory({ client: historyClient(null), playerId, loadLegacy: failLegacy });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].Info.NativeResultId, nativeMatch.id);
  assert.equal(matches[0].Info.NativeEventId, nativeMatch.eventId);
  assert.deepEqual(matches[0].Score.Score, [{ Score1: 6, Score2: 0 }, { Score1: 6, Score2: 4 }]);
});

test('shows native results while the saved history loads, then adds verified historic matches', async () => {
  let resolveArchive;
  const page = new Promise(resolve => { resolveArchive = resolve; });
  let showNative;
  const native = new Promise(resolve => { showNative = resolve; });
  const matches = readPublicProfileHistory({ client: historyClient(page), playerId, rankedinId, loadLegacy: failLegacy,
    onNative: showNative });
  const [row] = await native;
  assert.equal(row.Info.NativeResultId, nativeMatch.id);
  resolveArchive(archivedPage);
  assert.deepEqual(await matches, [row, legacyMatch]);
});

test('distinguishes a verified empty archive from missing or unsafe evidence', async () => {
  const empty = { ...archivedPage, total: 0, matches: [], career: { played: 0, wins: 0, losses: 0 } };
  assert.equal((await readPublicProfileHistory({ client: historyClient(empty), playerId, rankedinId, loadLegacy: failLegacy })).length, 1);

  for (const page of [null, { ...archivedPage, coverage: 'partial' }, { ...archivedPage, playerId: Number(playerId) }]) {
    const results = await readPublicProfileHistory({ client: historyClient(page), playerId, rankedinId,
      loadLegacy: async () => [legacyMatch] });
    assert.equal(results.length, 2);
    assert.deepEqual(results[1], legacyMatch);
  }
  assert.equal(await readArchivedPlayerHistory({ rpc: failLegacy }, Number(playerId), rankedinId), null);
});

test('discards late reads when a different player profile is opened', async () => {
  const controller = new AbortController();
  const request = readPublicProfileHistory({ client: historyClient(archivedPage), playerId, rankedinId,
    loadLegacy: failLegacy, onNative: failLegacy, signal: controller.signal });
  controller.abort();
  assert.deepEqual(await request, []);
});
