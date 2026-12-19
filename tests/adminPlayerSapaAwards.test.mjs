import assert from 'node:assert/strict';
import test from 'node:test';
import { loadLatestPlayerSapaAwards } from '../src/pages/admin-preview/playerSapaAwards.js';

test('the directory and an off-page drawer share bounded reads for verified awards', async () => {
  const controller = new AbortController();
  const ids = Array.from({ length: 51 }, (_, index) => String(index + 1));
  const calls = [];
  const award = { playerId: '51', eventName: 'Quick Event Bronze', points: 0 };
  const client = {
    rpc(name, args) {
      calls.push([name, args.p_player_ids]);
      return { abortSignal: signal => {
        assert.equal(signal, controller.signal);
        return Promise.resolve({ data: args.p_player_ids.includes('51') ? [award] : [] });
      } };
    },
  };
  const awards = await loadLatestPlayerSapaAwards(client, ids, controller.signal);
  assert.deepEqual(calls, [
    ['admin_latest_player_sapa_awards', ids.slice(0, 50)],
    ['admin_latest_player_sapa_awards', ['51']],
  ]);
  assert.deepEqual([...awards], [['51', award]]);
});

test('a cancelled or incorrect award response never populates another player row', async () => {
  const controller = new AbortController();
  const ids = Array.from({ length: 51 }, (_, index) => String(index + 1));
  let requests = 0;
  const client = { rpc: async () => {
    requests++;
    controller.abort();
    return { data: [{ playerId: '1', eventName: 'Previous page', points: 45 }] };
  } };
  assert.deepEqual([...(await loadLatestPlayerSapaAwards(client, ids, controller.signal))], []);
  assert.equal(requests, 1);
  const incorrect = { rpc: async () => ({ data: [{ playerId: '2', eventName: 'Different player', points: 45 }] }) };
  await assert.rejects(loadLatestPlayerSapaAwards(incorrect, ['1'], new AbortController().signal), /verify SAPA awards/);
});
