const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
function moduleAt(path, mocks = {}, globals = {}) {
  const exports = {};
  const context = { exports, URLSearchParams, require: name => mocks[name] ?? {}, console, process: { env: {} }, ...globals };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return exports;
}
const catalog = moduleAt('src/lib/notification-events.ts');
const policy = moduleAt('supabase/functions/deliver-push/policy.ts');
const now = Date.now();
const outbox = { email: 'player@example.com', type: 'event_cancelled', created_at: new Date(now).toISOString() };
const token = { email: 'PLAYER@example.com', token_kind: 'expo' };
test('delivery checks current preferences, account ownership and expiry', () => {
  assert.equal(policy.deliveryDecision(outbox, token, {}, now), null);
  assert.match(policy.deliveryDecision(outbox, token, { push_enabled: false }, now), /Disabled/);
  assert.match(policy.deliveryDecision(outbox, token, { event_cancelled: false }, now), /Disabled/);
  assert.match(policy.deliveryDecision(outbox, { ...token, email: 'other@example.com' }, {}, now), /belongs/);
  assert.match(policy.deliveryDecision(outbox, null, {}, now), /belongs/);
  assert.match(policy.deliveryDecision(outbox, token, {}, now + 86400001), /expired/);
});
test('retry delay is exponential and bounded', () => {
  assert.equal(policy.retryDelay(1), 30000);
  assert.equal(policy.retryDelay(2), 60000);
  assert.equal(policy.retryDelay(20), 3600000);
});
const native = moduleAt('src/lib/notification-routing.ts', {
  './notification-events': catalog, 'react-native': { Platform: { OS: 'web' } },
});
test('push routes reject external, auth and prototype payloads', () => {
  for (const path of ['//evil.test', '/reset-password', '/calendar?redirect=evil', '/unknown', 'https://evil.test']) assert.equal(native.pathFromNotificationData({ path }), null);
  assert.equal(native.pathFromNotificationData({ type: '__proto__' }), null);
  assert.equal(native.pathFromNotificationData({ type: 'event_cancelled' }), '/calendar');
  assert.equal(native.pathFromNotificationData({ path: '/(tabs)/calendar' }), '/calendar');
  assert.equal(native.pathFromNotificationData({ path: '/(tabs)' }), '/(tabs)');
  for (const path of ['/(tabs)?redirect=evil', '/(tabs)/../reset-password', '/(tabs)//']) assert.equal(native.pathFromNotificationData({ path }), null);
});
test('starred match alerts open only valid native match paths', () => {
  assert.equal(native.pathFromNotificationData({ path: '/pro/match/13744' }), '/pro/match/13744');
  for (const path of ['/pro/match/0', '/pro/match/13744?redirect=evil', '/pro/match/13744/../settings', '/pro/match/999999999999999', '/pro/match/-1']) assert.equal(native.pathFromNotificationData({ path }), null);
});
test('every event has a route and nonempty notification copy', () => {
  for (const type of catalog.NOTIFICATION_TYPES) {
    assert.ok(catalog.NOTIFICATION_PATHS[type]);
    const copy = catalog.pushCopy(type);
    assert.ok(copy.title && copy.body, type);
  }
});
test('admin broadcasts open their destination and respect the announcement preference', () => {
  assert.equal(native.pathFromNotificationData({ type: 'admin_broadcast' }), '/calendar');
  assert.equal(native.pathFromNotificationData({ type: 'admin_broadcast', path: '/events/101' }), '/events/101');
  const broadcast = { ...outbox, type: 'admin_broadcast' };
  assert.equal(policy.deliveryDecision(broadcast, token, {}, now), null);
  assert.match(policy.deliveryDecision(broadcast, token, { admin_broadcast: false }, now), /Disabled/);
  assert.match(policy.deliveryDecision(broadcast, token, { push_enabled: false }, now), /Disabled/);
});
test('sign-out waits for token deregistration instead of silently retaining delivery', async () => {
  let signedOut = false;
  const auth = moduleAt('src/lib/auth.ts', {
    'react-native': { Platform: { OS: 'web' } },
    './notifications': { unregisterPushToken: async () => { throw new Error('offline'); } },
    './supabase': { supabase: { auth: { signOut: async () => { signedOut = true; return {}; } } } },
  });
  await assert.rejects(auth.signOut(), /offline/);
  assert.equal(signedOut, false);
});

test('tournament deep links accept scoped match routes and reject extra or duplicate parameters', () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  assert.equal(native.pathFromNotificationData({ path: `/events/12?division=${id}&match=${id}` }), `/events/12?division=${id}&match=${id}`);
  assert.equal(native.pathFromNotificationData({ path: `/events/12?division=${id}&tab=Results` }), `/events/12?division=${id}&tab=Results`);
  for (const path of ['/events/12?redirect=https://evil.test', '/events/12?tab=Draws&tab=Results', '/events/12?match=bad', '/events/12/../reset-password', '/events/0']) {
    assert.equal(native.pathFromNotificationData({ path }), null, path);
  }
});

test('messaging categories and discussion mode use the own-account messaging API', async () => {
  const calls = [], prefs = moduleAt('src/lib/notification-preferences.ts', { './supabase': { supabase: { rpc: async (name, data) => { calls.push({ name, data }); return { error: null }; } } } });
  await prefs.saveNotificationPreference('chat_announcements', false);
  assert.equal(calls[0].name, 'messaging_api'); assert.equal(calls[0].data.p_action, 'notification_preferences'); assert.equal(calls[0].data.p_data.chat_announcements, false);
  await prefs.saveDiscussionNotifications('replies'); assert.equal(calls[1].data.p_data.chat_discussion, 'replies');
  await assert.rejects(prefs.saveDiscussionNotifications('unknown')); assert.equal(calls.length, 2);
  await prefs.saveNotificationPreference('event_cancelled', false); assert.equal(calls[2].name, 'set_notification_pref');
});

function nativePushClientFixture(platform, env) {
  const calls = [];
  const deviceToken = 'fictional-device-token';
  const values = new Map();
  let permission = 'undetermined';
  const session = { user: { id: 'fictional-staging-player' } };
  const profile = moduleAt('src/lib/paid-staging-checkout-config.ts', {}, { process: { env } });
  const notifications = {
    AndroidImportance: { DEFAULT: 'default' },
    IosAuthorizationStatus: { PROVISIONAL: 'provisional' },
    PermissionStatus: { GRANTED: 'granted' },
    setNotificationHandler: () => { calls.push('handler'); },
    getPermissionsAsync: async () => { calls.push('permission-read'); return { status: permission }; },
    requestPermissionsAsync: async () => { calls.push('permission-prompt'); permission = 'granted'; return { status: permission }; },
    setNotificationChannelAsync: async () => { calls.push('channel'); },
    getExpoPushTokenAsync: async () => { calls.push('expo-token'); return { data: deviceToken }; },
    addPushTokenListener: () => { calls.push('watch-token'); return { remove() {} }; },
  };
  const client = {
    rpc: async (name, args) => { calls.push([name, args.p_token]); return { error: null }; },
    auth: { getSession: async () => { calls.push('session-read'); return { data: { session } }; } },
  };
  const reactNative = {
    Platform: { OS: platform, Version: platform === 'ios' ? '18.0' : 35 },
    AppState: { addEventListener: () => { calls.push('watch-foreground'); return { remove() {} }; } },
  };
  const mobile = moduleAt('src/lib/notifications.ts', {
    './paid-staging-checkout-config': profile,
    './supabase': { supabase: client },
    './analytics': { trackEvent: async () => {} },
    'expo-constants': { __esModule: true, default: { easConfig: { projectId: 'normal-app-project' } } },
    'expo-notifications': notifications,
    'react-native': reactNative,
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async key => { calls.push('storage-read'); return values.get(key) ?? null; },
      setItem: async (key, value) => { calls.push('storage-write'); values.set(key, value); },
      removeItem: async key => { calls.push('storage-remove'); values.delete(key); },
    } },
  }, { process: { env } });
  const pins = moduleAt('src/lib/pro-live-score-pin.ts', {
    '@/lib/paid-staging-checkout-config': profile,
    '@/lib/supabase': { supabase: client },
    '@/lib/notifications': mobile,
    'react-native': reactNative,
    'expo': { requireOptionalNativeModule: () => { calls.push('live-activities-module'); return {}; } },
  }, { process: { env } });
  return { mobile, pins, calls, deviceToken, values, session, client };
}

test('paid Staging suppresses push prompts, token calls and Live Activities on iOS and Android', async () => {
  for (const platform of ['ios', 'android']) {
    const { mobile, pins, calls, values, session, client } = nativePushClientFixture(platform, {
      EXPO_PUBLIC_SUPABASE_URL: 'https://cefmzkwabdqqoagxhekc.supabase.co',
      EXPO_PUBLIC_PAID_STAGING_EVENT_ID: '900000101',
    });
    values.set('push_registered_token', 'previous-install-token');
    assert.equal(await mobile.getPushPermissionStatus(), 'unavailable');
    assert.equal(await mobile.shouldPromptForPush(), false);
    assert.equal(await mobile.requestPushPermission(), false);
    assert.equal(mobile.easProjectId(), undefined);
    await mobile.markPushPromptSeen();
    await mobile.syncPushTokenIfGranted();
    await mobile.unregisterPushToken();
    mobile.watchPushRegistration().remove();

    assert.equal(pins.supportsScorePinning, false);
    assert.equal(pins.supportsFollowedScorePinning, false);
    assert.equal(pins.watchLiveScorePins(), undefined);
    await assert.rejects(pins.pinLiveScore(101), /Pinned scores are unavailable/);
    assert.deepEqual(calls, [], platform);
    assert.equal(values.get('push_registered_token'), 'previous-install-token');
    assert.equal((await client.auth.getSession()).data.session, session);
  }
});

test('normal builds still prompt, register and unregister the native push token', async () => {
  const { mobile, pins, calls, deviceToken, values } = nativePushClientFixture('android', {
    EXPO_PUBLIC_SUPABASE_URL: 'https://normal-app.example.test',
  });
  assert.equal(pins.supportsScorePinning, true);
  assert.equal(mobile.easProjectId(), 'normal-app-project');
  assert.equal(await mobile.shouldPromptForPush(), true);
  assert.equal(await mobile.requestPushPermission(), true);
  assert.equal(values.get('push_registered_token'), deviceToken);
  await mobile.syncPushTokenIfGranted();
  await mobile.unregisterPushToken();
  mobile.watchPushRegistration().remove();
  assert.deepEqual(calls.filter(Array.isArray), [
    ['register_push_token', deviceToken],
    ['register_push_token', deviceToken],
    ['unregister_push_token', deviceToken],
  ]);
  assert.equal(calls.filter(call => call === 'permission-prompt').length, 1);
  assert.ok(calls.includes('watch-token') && calls.includes('watch-foreground'));
  assert.equal(values.has('push_registered_token'), false);
});

const stagingProject = 'cefmzkwabdqqoagxhekc';
function pushWorkerFixture(environment) {
  const requests = [], reads = [], operations = [];
  const env = { PUSH_WORKER_SECRET: 'test-scheduler', SUPABASE_SERVICE_ROLE_KEY: 'test-service',
    EXPO_ACCESS_TOKEN: 'fictional-expo-token', PADEL_API_TOKEN: 'fictional-padel-token', ...environment };
  const job = { id: 'delivery', outbox_id: 'outbox', token_id: 'token', lease_id: 'lease' };
  const resolve = data => ({ data, error: null });
  const device = { ...token, id: 'token', token: 'fictional-device' };
  const client = {
    rpc: async name => {
      operations.push(name);
      if (name === 'claim_push_deliveries') return resolve([job]);
      if (name === 'push_delivery_context') return resolve({ preferences: {} });
      return resolve(null);
    },
    from: table => {
      const row = {
        select() { return row; }, eq() { return row; },
        single: async () => resolve({ ...outbox, title: 'Fictional draw ready', body: 'Your match is available' }),
        maybeSingle: async () => resolve(device),
        update(patch) { operations.push({ table, patch }); return row; },
        then(accept) { accept(resolve(null)); },
      };
      return row;
    },
  };
  let handler;
  moduleAt('supabase/functions/deliver-push/index.ts', {
    'npm:@supabase/supabase-js@2': { createClient: () => { operations.push('client'); return client; } },
    './messaging.ts': { deliverMessagingPush: async () => { operations.push('messages'); } },
    '../_shared/app-badge.ts': { cachedAppBadge: async () => 1 },
    './policy.ts': policy,
    './pro-match-alerts.ts': { refreshProMatchAlerts: async () => {} },
    './pro-live-score-auto.ts': { refreshAutoScorePins: async () => {} },
    './pro-live-scores.ts': { refreshPinnedScores: async () => {} },
    './following-activity.ts': { refreshFollowingActivity: async () => {} },
    '../_shared/padel-api.ts': { createPadelFetch: () => { operations.push('padel-provider'); } },
  }, {
    Deno: { env: { get: key => { reads.push(key); return env[key]; } }, serve: fn => { handler = fn; } },
    Response, AbortSignal,
    fetch: async (url, options) => {
      requests.push({ url, authorization: options.headers.Authorization, body: JSON.parse(options.body) });
      return Response.json({ data: { status: 'ok', id: 'fictional-ticket' } });
    },
  });
  return {
    requests, reads, operations,
    invoke: (method = 'POST', authorization = 'Bearer test-scheduler') => handler(new Request('https://worker.example.test', {
      method, headers: { Authorization: authorization },
    })),
  };
}

test('authenticated Staging push workers stop before clients, jobs, credentials and all provider calls', async () => {
  for (const environment of [
    { SUPABASE_URL: `https://${stagingProject}.supabase.co/` },
    { SUPABASE_URL: 'https://custom-worker.example.test', DENO_DEPLOYMENT_ID: `${stagingProject}_worker_1` },
    { SUPABASE_URL: `https://${stagingProject}.supabase.co`, DENO_DEPLOYMENT_ID: 'another-project_worker_1' },
  ]) {
    const { invoke, operations, requests, reads } = pushWorkerFixture(environment);
    const response = await invoke();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { processed: 0, skipped: true, reason: 'staging_delivery_disabled' });
    assert.deepEqual(operations, []);
    assert.deepEqual(requests, []);
    assert.ok(!reads.includes('SUPABASE_SERVICE_ROLE_KEY'));
    assert.ok(!reads.includes('EXPO_ACCESS_TOKEN'));
    assert.ok(!reads.includes('PADEL_API_TOKEN'));
  }
});

test('the Staging push response is available only to authenticated POST scheduler requests', async () => {
  const { invoke, operations, requests } = pushWorkerFixture({ SUPABASE_URL: `https://${stagingProject}.supabase.co` });
  assert.equal((await invoke('POST', 'Bearer other')).status, 401);
  assert.equal((await invoke('GET')).status, 405);
  assert.deepEqual(operations, []);
  assert.deepEqual(requests, []);
});

test('a normal worker still processes its authorized push and saves the provider ticket', async () => {
  const { invoke, operations, requests } = pushWorkerFixture({
    SUPABASE_URL: 'https://other-project.supabase.co', DENO_DEPLOYMENT_ID: 'other_project_worker_1',
  });
  assert.deepEqual(await (await invoke()).json(), { processed: 1 });
  assert.deepEqual(operations.slice(0, 6), ['client', 'messages', 'padel-provider',
    'refresh_tournament_notifications', 'claim_push_deliveries', 'push_delivery_context']);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://exp.host/--/api/v2/push/send');
  assert.equal(requests[0].authorization, 'Bearer fictional-expo-token');
  assert.equal(requests[0].body.to, 'fictional-device');
  assert.equal(operations.at(-1).table, 'push_deliveries');
  assert.equal(operations.at(-1).patch.status, 'accepted');
  assert.equal(operations.at(-1).patch.ticket_id, 'fictional-ticket');
});
