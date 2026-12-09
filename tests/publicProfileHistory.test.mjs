import assert from 'node:assert/strict';
import test from 'node:test';
import { archivedTournamentDateLabel, readArchivedPlayerHistory, readArchivedPlayerTournamentResults } from '../mobile/src/lib/player-match-archive.ts';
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

function historyClient(page, tournamentPage = null) {
  return { async rpc(name, args) {
    assert.equal(args.p_player_id, playerId);
    switch (name) {
      case 'get_public_player_competition_results': return { error: { code: 'PGRST202' } };
      case 'get_public_player_completed_matches': return { data: { playerId, matches: [nativeMatch] } };
      case 'get_public_player_rankedin_match_history':
        assert.equal(args.p_rankedin_id, rankedinId);
        assert.equal(args.p_offset, 0);
        return { data: await page };
      case 'get_public_player_archived_tournament_results':
        assert.equal(args.p_rankedin_id, rankedinId);
        return { data: await tournamentPage };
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
    onSavedMatches: showNative });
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

test('an older database without any history RPC keeps the legacy website history', async () => {
  const missing = { rpc: async () => ({ error: { code: 'PGRST202' } }) };
  assert.deepEqual(await readPublicProfileHistory({
    client: missing, playerId, rankedinId, loadLegacy: async () => [legacyMatch],
  }), [legacyMatch]);
});

test('discards late reads when a different player profile is opened', async () => {
  const controller = new AbortController();
  const request = readPublicProfileHistory({ client: historyClient(archivedPage), playerId, rankedinId,
    loadLegacy: failLegacy, onSavedMatches: failLegacy, signal: controller.signal });
  controller.abort();
  assert.deepEqual(await request, []);
});


const recovered = {
  MatchId: '9007199254740997', Info: { EventName: 'Saved tournament match', EventStartDate: '2026-11-04' },
  Score: { Score: [{ Score1: 2, Score2: 0 }], IsSummary: true },
};
const tournamentReceipt = {
  source: 'archive', coverage: 'published-tournament-results', playerId, rankedinId,
  revision: '0123456789abcdef0123456789abcdef', total: 1, matches: [recovered],
};

test('saved tournament results render before the provider then remain available after provider failure', async () => {
  let rejectProvider;
  const provider = new Promise((_, reject) => { rejectProvider = reject; });
  let showRecovered;
  const preview = new Promise(resolve => { showRecovered = resolve; });
  const completed = readPublicProfileHistory({
    client: historyClient(null, tournamentReceipt), playerId, rankedinId, loadLegacy: () => provider,
    onSavedMatches: rows => {
      const row = rows.find(row => row.MatchId === recovered.MatchId);
      if (row) showRecovered(row);
    },
  });
  const match = await preview;
  assert.equal(match.Info.ArchivedTournamentResult, true);
  assert.equal(Object.hasOwn(match.Info, 'Date'), false);
  assert.equal(Object.hasOwn(match.Info, 'IsWinner'), false);
  assert.match(archivedTournamentDateLabel(match.Info), /^Event date · /);
  rejectProvider(new Error('Provider offline'));
  assert.deepEqual((await completed).map(row => row.Info.EventName), [nativeMatch.eventName, recovered.Info.EventName]);
});

test('exact match IDs merge saved scores with legacy results without changing their date or their outcome', async () => {
  const overlap = { MatchId: recovered.MatchId, Info: { EventName: recovered.Info.EventName, Date: '06/11/2026 10:30', IsWinner: false } };
  const sameNumberDifferentNamespace = { ChallengeId: recovered.MatchId, Info: { EventName: 'Distinct legacy result' } };
  const rows = await readPublicProfileHistory({ client: historyClient(null, tournamentReceipt), playerId, rankedinId,
    loadLegacy: async () => [overlap, sameNumberDifferentNamespace] });
  assert.equal(rows.length, 3);
  assert.equal(rows[1].Info.Date, overlap.Info.Date);
  assert.equal(rows[1].Info.IsWinner, false);
  assert.equal(rows[1].Info.ArchivedTournamentResult, undefined);
  assert.deepEqual(rows[1].Score, recovered.Score);
  assert.equal(rows[2], sameNumberDifferentNamespace);
});

test('a full archived career, including verified zero, never consults supplemental records', async () => {
  for (const page of [archivedPage, { ...archivedPage, total: 0, matches: [], career: { played: 0, wins: 0, losses: 0 } }]) {
    const client = historyClient(page);
    const request = client.rpc;
    client.rpc = (name, args) => {
      assert.notEqual(name, 'get_public_player_archived_tournament_results');
      return request(name, args);
    };
    assert.equal((await readPublicProfileHistory({ client, playerId, rankedinId, loadLegacy: failLegacy })).length, 1 + page.total);
  }
});

test('paginated supplementary results reject crossed identities, duplicate rows and changing revisions', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...recovered, MatchId: String(200 + i) }));
  for (const wrong of [null, { playerId: Number(playerId) }, { rankedinId: 'R900000009' },
    { revision: '0123456789abcdef0123456789abcdef'.replace('0', '1') }, { matches: rows.slice(0, 1) }]) {
    const offsets = [];
    const client = {
      async rpc(name, args) {
        assert.equal(name, 'get_public_player_archived_tournament_results');
        assert.equal(args.p_player_id, playerId);
        assert.equal(args.p_limit, 100);
        offsets.push(args.p_offset);
        return { data: { ...tournamentReceipt, total: rows.length, matches: rows.slice(args.p_offset, args.p_offset + 100),
          ...(args.p_offset ? wrong : {}) } };
      },
    };
    const result = await readArchivedPlayerTournamentResults(client, playerId, rankedinId);
    assert.deepEqual(offsets, [0, 100]);
    assert.equal(result.length, wrong ? 0 : 101);
  }
  assert.deepEqual(await readArchivedPlayerTournamentResults({ rpc: failLegacy }, Number(playerId), rankedinId), []);
  assert.deepEqual(await readArchivedPlayerTournamentResults({
    rpc: async () => ({ data: { ...tournamentReceipt, matches: [{ ...recovered, MatchId: 9007199254740996 }] } }),
  }, playerId, rankedinId), []);
});
