const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
function moduleAt(path, mocks = {}) {
  const exports = {};
  const context = { exports, URLSearchParams, require: name => mocks[name] ?? {}, console, process: { env: {} } };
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
test('urgent match alerts give Expo the queue deadline and never send without it', () => {
  const expiry = new Date(now + 5 * 60000).toISOString();
  for (const type of ['schedule_published', 'schedule_changed', 'tournament_live']) {
    const alert = { ...outbox, type, expires_at: expiry, data: { urgent_match_alert: true } };
    const options = policy.expoDeliveryOptions(alert);
    assert.equal(options.expiration, Math.floor(Date.parse(expiry) / 1000));
    assert.equal(options.priority, 'high');
    assert.equal(policy.deliveryDecision(alert, token, {}, now), null);
    assert.match(policy.deliveryDecision(alert, token, {}, Date.parse(expiry)), /expired/);
    assert.match(policy.deliveryDecision({ ...alert, expires_at: null }, token, {}, now), /expired/);
    assert.match(policy.deliveryDecision(alert, token, { [type]: false }, now), /Disabled/);
  }
  assert.equal(policy.expoDeliveryOptions({ ...outbox, expires_at: expiry, data: { urgent_match_alert: true } }).expiration, undefined);
  assert.equal(policy.expoDeliveryOptions({ ...outbox, type: 'schedule_changed', expires_at: expiry }).expiration, undefined);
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
