import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createStagingDevicePushHandler } from '../mobile/supabase/functions/staging-device-push/worker.mjs';

const project = 'cefmzkwabdqqoagxhekc';
const origin = 'https://' + project + '.supabase.co';
const scope = { eventId: 900000204, recipientAuthId: '12521234-3000-4444-8000-000000000001',
  expoProjectId: '22521234-3000-4444-8000-000000000001' };
const claimId = '32521234-3000-4444-8000-000000000001';
const defaultUser = { id: scope.recipientAuthId, email: 'rehearsal-device-push-001@example.test',
  email_confirmed_at: '2026-12-09T00:00:00Z', is_anonymous: false };
const operatorSecret = 'fictional-operator-fixture-aaaaaaaaaaaaaaaaaaaaaaa';
const pushToken = 'ExpoPushToken[fictional-isolated-device]';
const ticketId = 'fictional-provider-ticket';
const providerToken = 'fictional-isolated-provider-secret';
const operatorHeaders = { apikey: 'fixture-gateway-key', 'x-fourm-staging-push-secret': operatorSecret };
const userHeaders = { apikey: 'fixture-gateway-key', Authorization: 'Bearer fixture.user.session' };
const register = { action: 'register', token: pushToken, expoProjectId: scope.expoProjectId };
const send = { action: 'send', confirm: true, expectedScope: scope };
const status = { action: 'status', expectedScope: scope };
const poll = { ...status, checkReceipt: true };

function fixture({ env = {}, user = defaultUser, provider, loseClaimReply = false, loseFinishReply = false } = {}) {
  const envReads = [], clients = [], rpc = [], providerCalls = [], userCalls = [];
  const scopeArgs = { p_event_id: scope.eventId, p_recipient_id: scope.recipientAuthId, p_expo_project_id: scope.expoProjectId };
  let state = 'unregistered', storedTicket = null, token = null;
  const read = () => ({ state, ...(state === 'claimed' || storedTicket ? { claimId } : {}),
    ...(storedTicket ? { ticketId: storedTicket } : {}) });
  const values = {
    SUPABASE_URL: origin,
    DENO_DEPLOYMENT_ID: project + '_42521234-3000-4444-8000-000000000001_1',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
    SUPABASE_ANON_KEY: 'fixture-user-api',
    FOURM_STAGING_PUSH_EVENT_ID: String(scope.eventId),
    FOURM_STAGING_PUSH_RECIPIENT_AUTH_ID: scope.recipientAuthId,
    FOURM_STAGING_PUSH_EXPO_PROJECT_ID: scope.expoProjectId,
    FOURM_STAGING_PUSH_OPERATOR_SECRET: operatorSecret,
    FOURM_STAGING_PUSH_TOKEN_SHA256: createHash('sha256').update(pushToken).digest('hex'),
    FOURM_STAGING_PUSH_EXPO_ACCESS_TOKEN: providerToken,
    ...env,
  };
  const handler = createStagingDevicePushHandler({
    env: name => { envReads.push(name); return values[name]; },
    createClient(url, key, options) {
      assert.equal(url, origin);
      assert.equal(options.auth.persistSession, false);
      clients.push(key);
      if (key === values.SUPABASE_ANON_KEY) return { auth: {
        getUser: async jwt => {
          userCalls.push(jwt);
          return jwt === 'fixture.user.session' ? { data: { user } } : { error: { message: 'invalid JWT' } };
        },
      } };
      assert.equal(key, values.SUPABASE_SERVICE_ROLE_KEY);
      return { rpc: async (name, { p_claim_id, p_state, p_ticket_id, p_token, ...args }) => {
        assert.deepEqual(args, scopeArgs);
        rpc.push({ name, p_claim_id, p_state, p_ticket_id });
        if (name === 'register_staging_device_push') {
          assert.equal(p_token, pushToken);
          if (state === 'unregistered') { state = 'registered'; token = p_token; }
          return { data: read() };
        }
        if (name === 'claim_staging_device_push') {
          if (state !== 'registered') return { data: read() };
          state = 'claimed';
          return loseClaimReply ? { error: { code: 'XX000' } } : { data: { ...read(), token } };
        }
        if (name === 'get_staging_device_push') return { data: read() };
        assert.equal(name, 'finish_staging_device_push');
        assert.equal(p_claim_id, claimId);
        if (state !== 'claimed' && !(state === 'accepted' && ['receipt_ok', 'failed'].includes(p_state))) {
          return { error: { code: '40001' } };
        }
        if (loseFinishReply && p_state === 'accepted') return { error: { code: 'XX000' } };
        state = p_state;
        storedTicket = p_ticket_id;
        return { data: read() };
      } };
    },
    async fetchProvider(url, options) {
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer ' + providerToken);
      assert.ok(options.signal instanceof AbortSignal);
      const body = JSON.parse(options.body);
      providerCalls.push({ url, body });
      if (provider) return provider(url, body);
      if (url.endsWith('/send')) return Response.json({ data: [{ status: 'ok', id: ticketId }] });
      assert.ok(url.endsWith('/getReceipts'));
      assert.deepEqual(body, { ids: [ticketId] });
      return Response.json({ data: { [ticketId]: { status: 'ok' } } });
    },
  });
  const invoke = (body, headers = operatorHeaders) => handler(new Request('https://edge.example.test/rehearsal', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }));
  return { envReads, clients, rpc, providerCalls, userCalls, invoke, handler };
}

async function assertReceipt(response, state, ticket) {
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...scope, state, ...(ticket ? { ticketId: ticket } : {}) });
}

test('the worker refuses alternate projects and production Expo identity before clients or providers', async () => {
  for (const env of [
    { SUPABASE_URL: 'https://different-project.supabase.co' },
    { SUPABASE_URL: origin + '/' },
    { DENO_DEPLOYMENT_ID: undefined },
    { DENO_DEPLOYMENT_ID: project + '_' },
    { DENO_DEPLOYMENT_ID: 'different-project_42521234-3000-4444-8000-000000000001_1' },
    { FOURM_STAGING_PUSH_EXPO_PROJECT_ID: '3ed962c3-654a-4a9c-8586-3ee01cd6cb10' },
    { FOURM_STAGING_PUSH_TOKEN_SHA256: 'not-a-hash' },
  ]) {
    const { invoke, clients, providerCalls, envReads } = fixture({ env });
    assert.equal((await invoke(send)).status, 503);
    assert.deepEqual(clients, []);
    assert.deepEqual(providerCalls, []);
    assert.ok(!envReads.includes('FOURM_STAGING_PUSH_EXPO_ACCESS_TOKEN'));
  }
});

test('registration accepts only the configured verified Auth user and pinned device with no provider access', async () => {
  for (const user of [
    { ...defaultUser, id: '62521234-3000-4444-8000-000000000001' },
    { ...defaultUser, email: 'real-address@example.com' },
    { ...defaultUser, email_confirmed_at: null },
    { ...defaultUser, is_anonymous: true },
  ]) {
    const f = fixture({ user });
    assert.equal((await f.invoke(register, userHeaders)).status, 401);
    assert.deepEqual(f.clients, ['fixture-user-api']);
    assert.deepEqual(f.rpc, []);
    assert.deepEqual(f.providerCalls, []);
  }

  const f = fixture();
  assert.equal((await f.invoke(register)).status, 401);
  assert.equal((await f.invoke({ ...register, expoProjectId: '62521234-3000-4444-8000-000000000001' }, userHeaders)).status, 400);
  assert.equal((await f.invoke({ ...register, token: 'ExpoPushToken[wrong-isolated-device]' }, userHeaders)).status, 401);
  await assertReceipt(await f.invoke(register, userHeaders), 'registered');
  assert.deepEqual(f.userCalls, ['fixture.user.session', 'fixture.user.session']);
  assert.ok(!f.envReads.includes('FOURM_STAGING_PUSH_EXPO_ACCESS_TOKEN'));
  assert.equal(f.rpc.length, 1);
  assert.deepEqual(f.providerCalls, []);
});

test('operator requests require an explicit decision and exact expected scope before any DB or egress', async () => {
  const f = fixture();
  assert.equal((await f.handler(new Request('https://edge.example.test/rehearsal'))).status, 405);
  assert.equal((await f.invoke(send, userHeaders)).status, 401);
  assert.equal((await f.invoke(status, { ...operatorHeaders, Authorization: userHeaders.Authorization })).status, 401);
  assert.equal((await f.invoke({ ...send, expectedScope: { ...scope, eventId: scope.eventId + 1 } })).status, 409);
  assert.equal((await f.invoke({ ...status, expectedScope: { ...scope, eventId: String(scope.eventId) } })).status, 409);
  assert.equal((await f.invoke({ ...send, confirm: false })).status, 400);
  assert.equal((await f.invoke({ ...send, title: 'Unapproved copy' })).status, 400);
  assert.equal((await f.invoke({ ...status, checkReceipt: false })).status, 400);
  assert.equal((await f.invoke({ ...send, unexpected: 'a'.repeat(1100) })).status, 400);
  assert.deepEqual(f.clients, []);
  assert.deepEqual(f.providerCalls, []);
});

test('the one durable claim prevents duplicate sends and status can poll a receipt without resending', async () => {
  let finishProvider;
  let started;
  const reachedSend = new Promise(resolve => { started = resolve; });
  const f = fixture({ provider(url) {
    if (url.endsWith('/send')) {
      started();
      return new Promise(resolve => { finishProvider = resolve; });
    }
    assert.ok(url.endsWith('/getReceipts'));
    return Response.json({ data: { [ticketId]: { status: 'ok' } } });
  } });
  await assertReceipt(await f.invoke(register, userHeaders), 'registered');
  const first = f.invoke(send);
  await reachedSend;
  await assertReceipt(await f.invoke(send), 'claimed');
  await assertReceipt(await f.invoke(poll), 'claimed');
  finishProvider(Response.json({ data: [{ status: 'ok', id: ticketId }] }));
  await assertReceipt(await first, 'accepted', ticketId);
  await assertReceipt(await f.invoke(status), 'accepted', ticketId);
  assert.equal(f.providerCalls.length, 1);
  await assertReceipt(await f.invoke(poll), 'receipt_ok', ticketId);
  await assertReceipt(await f.invoke(poll), 'receipt_ok', ticketId);
  await assertReceipt(await f.invoke(send), 'receipt_ok', ticketId);
  assert.deepEqual(f.providerCalls, [
    { url: 'https://exp.host/--/api/v2/push/send', body: [{
      to: pushToken, title: '4M push rehearsal', body: 'This is a test notification for this device.',
      sound: 'default', channelId: 'default', data: { type: 'staging_device_push', eventId: scope.eventId },
    }] },
    { url: 'https://exp.host/--/api/v2/push/getReceipts', body: { ids: [ticketId] } },
  ]);
});

test('ambiguous in-flight transport is recorded as uncertain and never retransmitted', async () => {
  for (const provider of [
    () => { throw new DOMException('Poisoned provider response', 'TimeoutError'); },
    () => Response.json({ errors: [{ message: pushToken }] }, { status: 503 }),
    () => Response.json({ data: [{ status: 'ok' }] }),
  ]) {
    const f = fixture({ provider });
    await assertReceipt(await f.invoke(register, userHeaders), 'registered');
    await assertReceipt(await f.invoke(send), 'uncertain');
    await assertReceipt(await f.invoke(send), 'uncertain');
    await assertReceipt(await f.invoke(poll), 'uncertain');
    assert.equal(f.providerCalls.length, 1);
    assert.equal(f.rpc.find(call => call.p_state)?.p_state, 'uncertain');
  }
});

test('an unknown claim reply or lost ticket write cannot cause a second send', async () => {
  const unknown = fixture({ loseClaimReply: true });
  await assertReceipt(await unknown.invoke(register, userHeaders), 'registered');
  assert.equal((await unknown.invoke(send)).status, 503);
  await assertReceipt(await unknown.invoke(send), 'claimed');
  assert.deepEqual(unknown.providerCalls, []);

  const lostTicket = fixture({ loseFinishReply: true });
  await assertReceipt(await lostTicket.invoke(register, userHeaders), 'registered');
  await assertReceipt(await lostTicket.invoke(send), 'uncertain');
  await assertReceipt(await lostTicket.invoke(send), 'uncertain');
  assert.equal(lostTicket.providerCalls.length, 1);
});

test('a missing or rejected receipt never exposes provider diagnostics and only the receipt is polled', async () => {
  let available = false;
  const f = fixture({ provider(url) {
    if (url.endsWith('/send')) return Response.json({ data: [{ status: 'ok', id: ticketId }] });
    return Response.json({ data: available ? { [ticketId]: { status: 'error', message: pushToken } } : {} });
  } });
  await assertReceipt(await f.invoke(register, userHeaders), 'registered');
  await assertReceipt(await f.invoke(send), 'accepted', ticketId);
  await assertReceipt(await f.invoke(poll), 'accepted', ticketId);
  available = true;
  await assertReceipt(await f.invoke(poll), 'failed', ticketId);
  await assertReceipt(await f.invoke(poll), 'failed', ticketId);
  assert.equal(f.providerCalls.filter(call => call.url.endsWith('/send')).length, 1);
  assert.equal(f.providerCalls.filter(call => call.url.endsWith('/getReceipts')).length, 2);
});
