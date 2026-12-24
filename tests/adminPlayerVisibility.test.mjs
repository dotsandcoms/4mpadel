import test from 'node:test';
import assert from 'node:assert/strict';
import { directoryLicense, filterPlayers, getPlayerMobilePlatform, isPublicPlayer, loadDirectory, playerStats } from '../src/pages/admin-preview/playersData.js';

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
  assert.deepEqual(playerStats(players), {
    total: 5, visible: 3, unpaid: 1, temporary: 1, full: 3, unknown: 0, mobilePlatformCounts: { ios: 0, android: 0 },
  });
});

test('visibility and licence filters can be combined in the player directory', () => {
  const ids = filters => filterPlayers(players, filters).map(p => p.id);
  assert.deepEqual(ids({ visibility: 'visible' }), [1, 2, 3]);
  assert.deepEqual(ids({ visibility: 'hidden' }), [4, 5]);
  assert.deepEqual(ids({ visibility: 'visible', licence: 'unpaid' }), [1]);
  assert.deepEqual(ids({ visibility: 'hidden', licence: 'full' }), [4, 5]);
});

test('mobile counts and card platforms use the latest app platform across all accessible directory pages', async () => {
  const rows = [
    ...Array.from({ length: 500 }, (_, index) => ({ id: index + 1, mobilePlatform: null })),
    { id: 501, mobilePlatform: ' iOS ', signup_source: 'web' },
    { id: 502, mobilePlatform: 'android', signup_source: 'ios', approved: false },
    { id: 503, mobilePlatform: 'web' },
  ];
  const client = {
    from(table) {
      assert.ok(['players', 'clubs'].includes(table));
      return {
        select(fields) {
          if (table === 'players') {
            assert.ok(fields.split(',').includes('mobilePlatform:last_app_device->>source'));
            assert.ok(!fields.split(',').includes('last_app_device'));
          }
          return this;
        },
        order() { return this; },
        range(from, to) { return { data: table === 'players' ? rows.slice(from, to + 1) : [] }; },
      };
    },
  };
  const { players: directory } = await loadDirectory(client);
  assert.equal(directory.length, rows.length);
  assert.deepEqual(playerStats(directory).mobilePlatformCounts, { ios: 1, android: 1 });
  assert.deepEqual(directory.slice(-4).map(getPlayerMobilePlatform), [null, 'ios', 'android', null]);
});
