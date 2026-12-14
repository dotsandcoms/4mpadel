import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { transform } from 'esbuild';

const cutoverFlag = 'FOURM_DISABLE_RANKEDIN_TOURNAMENT_SYNC';
const functionUrl = new URL('../supabase/functions/sync-to-rankedin/index.ts', import.meta.url);
const rankingUrl = new URL('../supabase/functions/sync-to-rankedin/ranking-sync.mjs', import.meta.url).href;
const original = await fs.readFile(functionUrl, 'utf8');
const source = original
  .replace(/import \{ serve \} from '[^']+';/, 'const serve = globalThis.__rankedinTestServe;')
  .replace(/import \{ createClient, type SupabaseClient \} from '[^']+';/, 'const createClient = globalThis.__rankedinTestCreateClient;')
  .replace("'./ranking-sync.mjs'", JSON.stringify(rankingUrl));
const { code } = await transform(source, { loader: 'ts', format: 'esm' });

async function runSync(body = {}, {
  invalidRankings = false, unauthorized = false, userEmail = 'brad@dotsandcoms.co.za',
  canManageEvent = true, permissionError = null, cutover, method = 'POST',
  calendar = {}, handover = null, handoverError = null, changeLinkAt = null, linkUpdateRaced = false,
  paidPair = false,
} = {}) {
  const previous = { fetch: globalThis.fetch, Deno: globalThis.Deno, log: console.log, warn: console.warn, error: console.error };
  const posts = []; const requests = []; const permissionCalls = []; const databaseCalls = []; const databaseWrites = []; const handoverCalls = [];
  const environmentReads = []; const clientCreations = [];
  let handler; let savedSettings;
  let rankings = { selectedRankings: [{ id: 7 }], seedRankingId: 7 };
  const rows = [
    { Id: 101, IsDrawCreated: false, IsAnyMatchGenerated: false, Paid: false, Participant: { TournamentPlayerId: 101, Seed: '', FirstPlayer: { Id: 1, RankedinId: 'R1' }, SecondPlayer: { Id: 2, RankedinId: 'R2' } } },
    { Id: 102, IsDrawCreated: false, IsAnyMatchGenerated: false, Paid: true, Participant: { TournamentPlayerId: 102, Seed: '', FirstPlayer: { Id: 3, RankedinId: 'R3' }, SecondPlayer: { Id: 4, RankedinId: 'R4' } } },
  ];
  const settings = { Id: 75314, SelectedTournamentClass: 178290, EventState: 5, IsAdmin: true, Participants: rows };
  const players = [1, 2, 3, 4].map((id) => ({ rankedin_id: `R${id}`, rankings: [{ org: 'SAPA ranking', age_group: 'Men-Main', match_type: 'Men-Doubles', points: id * 100 }] }));
  const pair = [{ name: 'Fixture player A', email: 'a@fixture.test', rankedin_id: '501' },
    { name: 'Fixture player B', email: 'b@fixture.test', rankedin_id: '502' }];
  const tables = {
    calendar: { id: 479, event_name: 'Test Open', is_manual: true, rankedin_id: '75314', federation_id: 'sapa', federation_sanction_status: 'approved', ...calendar },
    federations: { rankedin_rankings_org_id: '15809' },
    tournament_divisions: [{ id: 'elite', name: "Men's Elite (indicative 5+)", is_active: true, rankedin_class_id: '178290', seeding_ranking_source: 'active' }],
    event_registrations: paidPair ? pair.map((player, index) => ({
      id: `entry-${index}`, email: player.email, full_name: player.name, partner_email: pair[1 - index].email,
      division_id: 'elite', status: 'registered', payment_status: 'paid',
    })) : [], players_public: players, players: pair,
  };
  const userClient = {
    auth: { getUser: async () => ({ data: { user: unauthorized ? null : { id: 'test-user', email: userEmail } } }) },
    async rpc(name, args) {
      permissionCalls.push({ name, args });
      return { data: canManageEvent, error: permissionError };
    },
  };
  const adminClient = {
    async rpc(name, args) {
      handoverCalls.push({ name, args });
      assert.equal(name, 'get_public_event_competition_handover');
      return { data: handover, error: handoverError };
    },
    from(table) {
      databaseCalls.push(table);
      let write;
      const query = { select() { return this; }, eq() { return this; }, is() { return this; }, ilike() { return this; }, order() { return this; }, in() { return this; }, or() { return this; },
        update(values) { write = values; return this; }, maybeSingle() { return this; },
        then(resolve) {
          if (write && table === 'calendar' && linkUpdateRaced) return resolve({ data: null, error: null });
          if (write) {
            databaseWrites.push({ table, values: write });
            if (table === 'calendar') Object.assign(tables.calendar, write);
          }
          resolve({ data: tables[table], error: null });
        } };
      return query;
    } };
  globalThis.__rankedinTestServe = (callback) => { handler = callback; };
  globalThis.__rankedinTestCreateClient = (_url, key, options) => {
    clientCreations.push(key);
    if (key === 'test-anon-key') {
      assert.equal(options.global.headers.Authorization, 'Bearer test');
      return userClient;
    }
    assert.equal(key, 'test-service-key');
    return adminClient;
  };
  globalThis.Deno = { env: { get: (name) => {
    environmentReads.push(name);
    if (name === cutoverFlag) return cutover;
    return {
      SUPABASE_URL: 'https://example.test', SUPABASE_ANON_KEY: 'test-anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
    }[name] || 'test-value';
  } } };
  console.log = console.warn = console.error = () => {};
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url).pathname.replace(/\/$/, ''); requests.push(path);
    if (changeLinkAt && path.endsWith(changeLinkAt)) {
      tables.calendar.rankedin_id = null;
      tables.calendar.rankedin_url = null;
    }
    const reply = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers });
    if (options.method === 'POST') posts.push({ path, body: JSON.parse(options.body) });
    if (path.endsWith('/LogInAsync')) return reply(true, 200, { 'Set-Cookie': 'rin-auth=test-session; Path=/' });
    if (path.endsWith('/GetInfoAsync')) return reply({ TournamentSidebarModel: { Name: 'Test Open' } });
    if (path.endsWith('/GetClassesAndDrawNamesAsync')) return reply([{ Id: 178290, Name: "Men's Elite (indicative 5+)" }]);
    if (path.endsWith('/GetPlayersForClassAsync')) return reply({ Participants: [] });
    if (path.endsWith('/GetAutoAddModelAsync')) return reply({ EndPoint: 'https://api.rankedin.test/v1/tournament/MultiSignInDoublesAsync' });
    if (path.endsWith('/MultiSignInDoublesAsync')) return reply({ ok: true });
    if (path.endsWith('/GetEditModelAsync')) return reply({ Id: 75314, TournamentName: 'Test Open', SeedRankingId: 7, UtcoffsetInMinutes: 120, Location: {} });
    if (path.endsWith('/GetSelectedRankingsForEventAsync')) return invalidRankings ? reply({}, 503) : reply(rankings);
    if (path.endsWith('/editasync')) { rankings = { selectedRankings: JSON.parse(options.body).SelectedRankings, seedRankingId: JSON.parse(options.body).SeedRankingId }; return reply(true); }
    if (path.endsWith('/PlayerSettingsAsync')) return reply(savedSettings || settings);
    if (path.endsWith('/UpdatePlayerSettingsAsync')) { savedSettings = JSON.parse(options.body); return reply(true); }
    throw new Error(`Unexpected request ${path}`);
  };
  try {
    await import(`data:text/javascript;base64,${Buffer.from(code + `\n// ${Math.random()}`).toString('base64')}`);
    const response = await handler(new Request('https://example.test/sync', {
      method, headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify({ eventId: 479, ...body }) } : {}),
    }));
    const result = method === 'OPTIONS' ? await response.text() : await response.json();
    return { status: response.status, result, posts, requests, settings, permissionCalls, databaseCalls,
      databaseWrites, handoverCalls, environmentReads, clientCreations, cors: response.headers.get('Access-Control-Allow-Origin') };
  } finally {
    globalThis.fetch = previous.fetch; globalThis.Deno = previous.Deno;
    console.log = previous.log; console.warn = previous.warn; console.error = previous.error;
    delete globalThis.__rankedinTestServe; delete globalThis.__rankedinTestCreateClient;
  }
}

test('the 4M cutover stops all sync modes before reading credentials or making any request', async () => {
  for (const payload of [{}, { pushEntries: false, pushDetails: false },
    { pushEntries: false, pushDetails: false, pushSeeds: true }]) {
    const response = await runSync(payload, { cutover: 'true' });
    assert.equal(response.status, 409);
    assert.equal(response.result.ok, false);
    assert.equal(response.result.code, 'rankedin_tournament_sync_disabled');
    assert.match(response.result.error, /Manage this tournament in 4M/);
    assert.deepEqual(response.environmentReads, [cutoverFlag]);
    for (const calls of [response.clientCreations, response.permissionCalls, response.databaseCalls, response.requests, response.posts]) {
      assert.deepEqual(calls, []);
    }
  }
});

test('the 4M cutover keeps browser preflight available', async () => {
  const response = await runSync({}, { method: 'OPTIONS', cutover: 'true' });
  assert.equal(response.status, 200);
  assert.equal(response.result, 'ok');
  assert.equal(response.cors, '*');
  assert.deepEqual(response.environmentReads, []);
  assert.deepEqual(response.clientCreations, []);
});

test('explicitly switching off cutover preserves the reviewed tournament sync', async () => {
  const response = await runSync({}, { cutover: 'false' });
  assert.equal(response.status, 200);
  assert.equal(response.result.ok, true);
  assert.equal(response.result.seedsPush.updated, 2);
  assert(response.posts.some(call => call.path.endsWith('/UpdatePlayerSettingsAsync')));
});

test('default sync saves seeds even when there are no new paid entries', async () => {
  const { result, posts } = await runSync();
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.writePush.pushed, 0);
  assert.equal(result.seedsPush.updated, 2); assert.equal(result.phase, 4);
  const edit = posts.find((p) => p.path.endsWith('/editasync')).body;
  assert.deepEqual(edit.SelectedRankings, [{ id: 7 }, { id: 15809 }]); assert.equal(edit.SeedRankingId, 7);
  const saved = posts.find((p) => p.path.endsWith('/UpdatePlayerSettingsAsync')).body;
  assert.deepEqual(saved.Participants.map((p) => p.Participant.Seed), ['2', '1']);
  assert.deepEqual(saved.Participants.map((p) => p.Paid), [false, true]);
});
test('mapping-only and pushSeeds=false requests perform no seeding writes', async () => {
  for (const body of [{ pushEntries: false, pushDetails: false }, { pushSeeds: false }]) {
    const { result, posts, requests } = await runSync(body);
    assert.equal(result.seedsPush.status, 'skipped_by_request');
    assert.equal(posts.some((p) => p.path.endsWith('/UpdatePlayerSettingsAsync')), false);
    assert.equal(requests.some((p) => p.endsWith('/PlayerSettingsAsync')), false);
  }
});
test('seed-only sync does not change event details or add registrations', async () => {
  const { result, posts } = await runSync({ pushEntries: false, pushDetails: false, pushSeeds: true });
  assert.equal(result.seedsPush.updated, 2);
  assert.deepEqual(posts.map((p) => p.path.split('/').pop()), ['LogInAsync', 'UpdatePlayerSettingsAsync']);
});
test('failed ranking lookup prevents the tournament details POST', async () => {
  const { result, posts } = await runSync({}, { invalidRankings: true });
  assert.equal(result.detailsPush.status, 'error');
  assert.equal(posts.some((p) => p.path.endsWith('/editasync')), false);
});
test('unauthorized users cannot access any RankedIn write phase', async () => {
  const { status, posts, requests, permissionCalls, databaseCalls } = await runSync({}, { unauthorized: true });
  assert.equal(status, 401); assert.deepEqual(posts, []); assert.deepEqual(requests, []);
  assert.deepEqual(permissionCalls, []); assert.deepEqual(databaseCalls, []);
});

test('event organisers without sidebar permissions can sync their managed event', async () => {
  const { status, result, permissionCalls } = await runSync({}, { userEmail: 'organiser@example.com' });
  assert.equal(status, 200, JSON.stringify(result));
  assert.equal(result.ok, true);
  assert.equal(result.seedsPush.updated, 2);
  assert.deepEqual(permissionCalls, [{ name: 'can_manage_event', args: { p_event_id: 479 } }]);
});

test('event permission is checked for the requested event using the caller session', async () => {
  const { status, result, permissionCalls } = await runSync({ eventId: '480' }, { userEmail: 'manager@example.com' });
  assert.equal(status, 200, JSON.stringify(result));
  assert.deepEqual(permissionCalls, [{ name: 'can_manage_event', args: { p_event_id: 480 } }]);
});

test('denied event permissions stop all database access and RankedIn requests, including for legacy admins', async () => {
  for (const userEmail of ['manager@example.com', 'brad@dotsandcoms.co.za']) {
    const { status, result, permissionCalls, databaseCalls, requests } = await runSync({}, { userEmail, canManageEvent: false });
    assert.equal(status, 403, JSON.stringify(result));
    assert.deepEqual(permissionCalls, [{ name: 'can_manage_event', args: { p_event_id: 479 } }]);
    assert.deepEqual(databaseCalls, []); assert.deepEqual(requests, []);
  }
});

test('permission lookup errors fail closed before database or RankedIn access', async () => {
  const { status, result, databaseCalls, requests } = await runSync({}, { permissionError: { message: 'database unavailable' } });
  assert.equal(status, 500, JSON.stringify(result));
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Could not verify event management permissions');
  assert.deepEqual(databaseCalls, []); assert.deepEqual(requests, []);
});

test('a missing permission result cannot authorise a sync', async () => {
  const { status, databaseCalls, requests } = await runSync({}, { canManageEvent: null });
  assert.equal(status, 403);
  assert.deepEqual(databaseCalls, []); assert.deepEqual(requests, []);
});

test('invalid event IDs are rejected before permission checks or side effects', async () => {
  for (const eventId of [null, '', 0, -1, 1.5, 'invalid', Number.MAX_SAFE_INTEGER + 1]) {
    const { status, permissionCalls, databaseCalls, requests } = await runSync({ eventId });
    assert.equal(status, 400, `eventId=${eventId}`);
    assert.deepEqual(permissionCalls, []); assert.deepEqual(databaseCalls, []); assert.deepEqual(requests, []);
  }
});

test('sync accepts an explicit ID only for the same saved event link', async () => {
  const active = await runSync({ rankedinId: '75314' });
  assert.equal(active.status, 200, JSON.stringify(active.result));
  assert.equal(active.result.rankedinId, '75314');
  assert.deepEqual(active.handoverCalls[0], {
    name: 'get_public_event_competition_handover', args: { p_provider_id: '75314' },
  });
  const urlOnly = await runSync({}, { calendar: { rankedin_id: null, rankedin_url: 'https://www.rankedin.com/en/tournament/75314/test-open' } });
  assert.equal(urlOnly.status, 200, JSON.stringify(urlOnly.result));
  assert.equal(urlOnly.result.rankedinId, '75314');
  for (const [body, calendar] of [
    [{ rankedinId: '75315' }, {}],
    [{ rankedinId: '75314' }, { rankedin_id: null }],
    [{ rankedinId: 'invalid' }, {}],
    [{ rankedinId: '75314' }, { rankedin_url: 'https://www.rankedin.com/en/tournament/75315' }],
  ]) {
    const rejected = await runSync(body, { calendar });
    assert.equal(rejected.status, 409, JSON.stringify(rejected.result));
    assert.deepEqual(rejected.databaseWrites, []);
    assert.deepEqual(rejected.requests, []);
  }
});

test('a completed handover or unavailable receipt check stops the legacy sync before external requests', async () => {
  for (const handover of [{ status: 'moved', eventId: '479' }, { status: 'unavailable' }]) {
    const rejected = await runSync({ rankedinId: '75314' }, { handover });
    assert.equal(rejected.status, 409, JSON.stringify(rejected.result));
    assert.deepEqual(rejected.databaseWrites, []);
    assert.deepEqual(rejected.requests, []);
  }
  const failed = await runSync({}, { handoverError: { message: 'database unavailable' } });
  assert.equal(failed.status, 503, JSON.stringify(failed.result));
  assert.deepEqual(failed.databaseWrites, []);
  assert.deepEqual(failed.requests, []);
});

test('a concurrent link edit prevents both local relink and stale RankedIn write phases', async () => {
  const initialRace = await runSync({}, { linkUpdateRaced: true });
  assert.equal(initialRace.status, 409);
  assert.deepEqual(initialRace.requests, []);
  assert.deepEqual(initialRace.databaseWrites, []);

  const detailsRace = await runSync({}, { changeLinkAt: '/GetEditModelAsync' });
  assert.equal(detailsRace.status, 409);
  assert.deepEqual(detailsRace.posts.map(post => post.path.split('/').pop()), ['LogInAsync']);

  const seedsRace = await runSync({ pushEntries: false, pushDetails: false, pushSeeds: true }, { changeLinkAt: '/PlayerSettingsAsync' });
  assert.equal(seedsRace.status, 409);
  assert.deepEqual(seedsRace.posts.map(post => post.path.split('/').pop()), ['LogInAsync']);

  const entriesOnly = { pushEntries: true, pushDetails: false, pushSeeds: false };
  const activeEntries = await runSync(entriesOnly, { paidPair: true });
  assert.equal(activeEntries.status, 200, JSON.stringify(activeEntries.result));
  assert.equal(activeEntries.result.writePush.pushed, 1, JSON.stringify(activeEntries.result));
  assert.deepEqual(activeEntries.posts.map(post => post.path.split('/').pop()), ['LogInAsync', 'MultiSignInDoublesAsync']);

  const entriesRace = await runSync(entriesOnly, { paidPair: true, changeLinkAt: '/GetAutoAddModelAsync' });
  assert.equal(entriesRace.status, 409, JSON.stringify(entriesRace.result));
  assert.deepEqual(entriesRace.posts.map(post => post.path.split('/').pop()), ['LogInAsync']);
});
