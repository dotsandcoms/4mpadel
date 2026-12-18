import test from 'node:test';
import assert from 'node:assert/strict';
import { setPlayerPassword, withPlayerActionDeadline } from '../src/pages/admin-preview/playerAccountActions.js';
import { createPasswordHandler } from '../supabase/functions/admin-set-password/handler.mjs';

const player = { id: 42, name: 'Test Player', email: 'Player_42@example.test', account_type: 'player' };
const actor = { id: 'admin', email: 'admin@example.test', email_confirmed_at: '2026-01-01' };
const context = { userId: actor.id, scopeId: 'all', isCurrent: () => true };
const password = ' Sample#45 ';
const body = { playerId: player.id, email: player.email, newPassword: password, createIfMissing: false };

function fixture(options = {}) {
  const calls = [];
  const caller = {
    auth: { getUser: async () => options.invalid ? { error: {} } : { data: { user: actor } } },
    async rpc(name, args) {
      if (name === 'account_is_active') return { data: !options.inactive };
      assert.equal(name, 'is_super_admin');
      return { data: args.user_email === actor.email ? !options.denied : !!options.protected };
    },
    from(table) {
      assert.equal(table, 'players');
      return {
        select() { return this; },
        eq(field, id) { assert.equal(field, 'id'); assert.equal(id, player.id); return this; },
        single: async () => ({ data: options.changed || player }),
        ilike(field, email) { assert.equal(field, 'email'); assert.equal(email, 'player\\_42@example.test'); return this; },
        maybeSingle: async () => ({ data: options.serverPlayer || player }),
      };
    },
  };
  const admin = {
    async listUsers({ page }) {
      calls.push(['list', page]);
      if (options.noLogin) return { data: { users: [] } };
      return { data: page === 1 ? { users: [{ id: 'other', email: 'playerA42@example.test' }], nextPage: 2 }
        : { users: [{ id: 'login', email: player.email.toLowerCase() }] } };
    },
    async updateUserById(id, changes) {
      calls.push(['update', id, changes.password === password]);
      if (options.reject) return { error: { code: 'weak_password', message: password } };
      return { data: { user: { id } } };
    },
    async createUser({ email }) {
      calls.push(['create', email]);
      return options.exists ? { error: { message: password } } : { data: { user: { id: 'owner' } } };
    },
  };
  const handler = createPasswordHandler({
    url: 'https://example.test', key: 'public', serviceKey: 'service',
    createClient(_url, key) {
      if (key === 'public') return caller;
      calls.push(['service']);
      return { auth: { admin } };
    },
  });
  const request = (data = body, authorization = 'Bearer example') => handler(new Request('https://example.test', {
    method: 'POST', headers: { authorization }, body: JSON.stringify(data),
  }));
  const client = { ...caller, functions: { async invoke(name, args) {
    assert.equal(name, 'admin-set-password');
    assert.deepEqual(args.body, body);
    calls.push(['invoke']);
    const response = await request(args.body);
    return response.ok ? { data: await response.json() } : { error: { context: response } };
  } } };
  return { client, request, calls };
}

test('manual reset changes only the exact existing Auth login, preserving password whitespace', async () => {
  const { client, calls } = fixture();
  await setPlayerPassword(client, player, password, context);
  assert.deepEqual(calls, [['invoke'], ['service'], ['list', 1], ['list', 2], ['update', 'login', true]]);
});

test('client stops stale selections, invalid email, expired context, restricted scopes and revoked access before sending', async () => {
  for (const [options, selected, guard] of [
    [{ changed: { ...player, email: 'changed@example.test' } }, player, context],
    [{}, { ...player, email: ' ' }, context], [{}, player, { ...context, scopeId: 'club' }],
    [{}, player, { ...context, userId: 'someone-else' }], [{}, player, { ...context, isCurrent: () => false }],
    [{ inactive: true }, player, context], [{ denied: true }, player, context],
  ]) {
    const { client, calls } = fixture(options);
    await assert.rejects(setPlayerPassword(client, selected, password, guard));
    assert.deepEqual(calls, []);
  }
  const { client, calls } = fixture();
  await assert.rejects(withPlayerActionDeadline(async guard => {
    await new Promise(resolve => setTimeout(resolve, 15));
    return setPlayerPassword(client, player, password, guard);
  }, context, 1), /timed out/);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(calls, []);
});

test('the server independently rejects invalid callers, wrong players, non-player and protected accounts', async () => {
  for (const options of [{ invalid: true }, { inactive: true }, { denied: true }, { protected: true },
    { serverPlayer: { ...player, id: 88 } }, { serverPlayer: { ...player, email: 'playerA42@example.test' } },
    { serverPlayer: { ...player, account_type: 'organisation' } }]) {
    const { calls, request } = fixture(options);
    assert.ok((await (await request()).json()).error);
    assert.deepEqual(calls, []);
  }
  const { request, calls } = fixture();
  assert.equal((await request(body, '')).status, 401);
  assert.equal((await request({ ...body, createIfMissing: true })).status, 400);
  assert.deepEqual(calls, []);
});

test('both client and server enforce length and all four password character groups', async () => {
  const { client, request, calls } = fixture();
  for (const value of ['Aa1#', 'lower1#', 'UPPER1#', 'Missing#', 'NoSymbol1 ']) {
    await assert.rejects(setPlayerPassword(client, player, value, context));
    assert.equal((await (await request({ ...body, newPassword: value })).json()).code, 'PASSWORD_REJECTED');
  }
  assert.deepEqual(calls, []);
});

test('missing logins never create accounts and failures never echo a password or claim success', async () => {
  const missing = fixture({ noLogin: true });
  await assert.rejects(setPlayerPassword(missing.client, player, password, context), /Send login invite/);
  assert.deepEqual(missing.calls, [['invoke'], ['service'], ['list', 1]]);
  const refused = await fixture({ reject: true }).request();
  assert.ok(!(await refused.text()).includes(password));
  for (const result of [{ data: { error: password } }, { data: { created: true, userId: 'created' } },
    { data: { created: false, userId: 'login', playerId: 55 } }, { error: { message: password } }, {}, null]) {
    const { client } = fixture();
    client.functions.invoke = async () => { if (!result) throw new Error(password); return result; };
    await assert.rejects(setPlayerPassword(client, player, password, context), /Could not confirm the password change/);
  }
});

test('legacy player resets and separate organisation creation still work without overwriting an existing owner', async () => {
  const legacy = fixture();
  const reset = await legacy.request({ email: player.email, newPassword: password });
  assert.equal((await reset.json()).created, false);
  for (const exists of [true, false]) {
    const { calls, request } = fixture({ exists });
    const result = await (await request({ email: 'owner@example.test', newPassword: password, createIfMissing: true })).json();
    assert.equal(Boolean(result.error), exists);
    assert.deepEqual(calls, [['service'], ['create', 'owner@example.test']]);
  }
});
