import assert from 'node:assert/strict';
import test from 'node:test';
import { readPlayerCompletedMatches } from '../mobile/src/lib/player-completed-matches.ts';

const playerId = '9007199254740995';
const completed = {
  id: '00000004-0000-4000-8000-000000000001', eventId: '9007199254740997',
  eventName: 'Completed fixture', divisionName: 'Open', roundLabel: 'Final', playedAt: '2026-10-18T19:00:00+02:00',
  teamOne: ['First opponent'], teamTwo: ['Player', 'Partner'], playerTeam: 2, winnerTeam: 2,
  retired: false, sets: [[0, 6], [4, 6]], resultSummary: null,
};

function client(data, error) {
  return { rpc: () => Promise.resolve({ data, error }) };
}

test('reads the exact player, event and saved match without rounding bigints or zero scores', async () => {
  const signal = new AbortController().signal;
  const match = { ...completed, eventId: '9223372036854775807', retired: true,
    sets: [], resultSummary: [0, 1] };
  const data = { playerId, matches: [match] };
  const authClient = { rpc(method, args) {
    assert.equal(method, 'get_public_player_completed_matches');
    assert.deepEqual(args, { p_player_id: playerId });
    return Object.assign(Promise.resolve({ data }), { abortSignal(requestSignal) {
      assert.equal(requestSignal, signal);
      return this;
    } });
  } };
  assert.deepEqual(await readPlayerCompletedMatches(authClient, playerId, signal), data);
  assert.deepEqual(await readPlayerCompletedMatches(client({ playerId, matches: [completed] }), playerId),
    { playerId, matches: [completed] });
});

test('separates an empty history, an unavailable RPC and a changed request', async () => {
  assert.deepEqual(await readPlayerCompletedMatches(client({ playerId, matches: [] }), playerId), { playerId, matches: [] });
  assert.equal(await readPlayerCompletedMatches(client(null), playerId), null);
  for (const code of ['PGRST202', '42883']) assert.equal(await readPlayerCompletedMatches(client(null, { code }), playerId), undefined);
  await assert.rejects(readPlayerCompletedMatches(client(null, { code: '42501' }), playerId), /could not be loaded/);
  const unexpected = { rpc: () => assert.fail('Invalid input reached the server') };
  for (const id of ['9223372036854775808', '0001', 'two', Number(playerId)]) {
    assert.equal(await readPlayerCompletedMatches(unexpected, id), null);
  }
  const controller = new AbortController();
  assert.equal(await readPlayerCompletedMatches({ rpc() {
    controller.abort();
    return Promise.resolve({ data: { playerId, matches: [completed] } });
  } }, playerId, controller.signal), null);
});

test('rejects foreign, malformed, duplicate or out of order results', async () => {
  const wrongRows = [
    [completed, completed],
    [{ ...completed, eventId: Number(completed.eventId) }],
    [{ ...completed, id: 'provider-match-12' }],
    [{ ...completed, playerTeam: '2' }],
    [{ ...completed, sets: [[0, -1]] }],
    [{ ...completed, playedAt: '2026-10-18' }],
    [{ ...completed, playedAt: null }, { ...completed, id: '00000004-0000-4000-8000-000000000002' }],
    Array.from({ length: 21 }, () => completed),
  ];
  for (const matches of wrongRows) {
    await assert.rejects(readPlayerCompletedMatches(client({ playerId, matches }), playerId), /Invalid 4M match/);
  }
  await assert.rejects(readPlayerCompletedMatches(client({ playerId: '4', matches: [completed] }), playerId), /Invalid 4M match history/);
});
