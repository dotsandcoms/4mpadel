import test from 'node:test';
import assert from 'node:assert/strict';
import { directoryLicense, filterPlayers, isPublicPlayer, playerStats } from '../src/pages/admin-preview/playersData.js';

const players = [
  { id: 1, approved: true, paid_registration: false, license_type: 'none' },
  { id: 2, approved: true, paid_registration: true, license_type: 'temporary' },
  { id: 3, approved: true, paid_registration: true, license_type: 'full' },
  { id: 4, approved: false, paid_registration: true, license_type: 'full' },
  { id: 5, approved: null, paid_registration: true, license_type: 'full' },
];

test('Admin matches players_public and keeps licence status independent of approval', () => {
  assert.deepEqual(players.map(isPublicPlayer), [true, true, true, false, false]);
  assert.deepEqual(players.map(p => directoryLicense(p).key), ['unpaid', 'temporary', 'full', 'full', 'full']);
  assert.deepEqual(playerStats(players), { total: 5, visible: 3, unpaid: 1, temporary: 1, full: 3, unknown: 0 });
});

test('visibility and licence filters can be combined in the player directory', () => {
  const ids = filters => filterPlayers(players, filters).map(p => p.id);
  assert.deepEqual(ids({ visibility: 'visible' }), [1, 2, 3]);
  assert.deepEqual(ids({ visibility: 'hidden' }), [4, 5]);
  assert.deepEqual(ids({ visibility: 'visible', licence: 'unpaid' }), [1]);
  assert.deepEqual(ids({ visibility: 'hidden', licence: 'full' }), [4, 5]);
});
