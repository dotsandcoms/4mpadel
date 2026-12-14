const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const vm = require('node:vm');
const configBinding = require('../staging-device-push-config.cjs');
const appConfig = require('../app.config.js');
const originalApp = require('../app.json').expo;

const expoProjectId = '11111111-1111-4111-8111-111111111111';
const authId = '22222222-2222-4222-8222-222222222222';
const email = 'rehearsal-push-test-2033-01-09-001@example.test';
const eventId = 900000101;
const backend = configBinding.stagingSupabaseUrl;
const push = { type: 'staging_device_push', eventId };
const expoToken = 'ExponentPushToken[fictional_test_push_token]';
const accessToken = 'synthetic-staging-user-session';
const stageEnv = {
  EXPO_PUBLIC_STAGING_PUSH_REHEARSAL: '1',
  EXPO_PUBLIC_STAGING_PUSH_EAS_PROJECT_ID: expoProjectId,
  EXPO_PUBLIC_STAGING_PUSH_AUTH_ID: authId,
  EXPO_PUBLIC_STAGING_PUSH_EMAIL: email,
  EXPO_PUBLIC_SUPABASE_URL: backend,
  EXPO_PUBLIC_PAID_STAGING_EVENT_ID: String(eventId),
};

function withPublicEnvironment(t, env) {
  const names = [...Object.keys(stageEnv), 'EXPO_PUBLIC_EAS_PROJECT_ID', 'EAS_BUILD', 'EAS_BUILD_PROFILE', 'EAS_BUILD_PLATFORM'];
  const original = Object.fromEntries(names.map(key => [key, process.env[key]]));
  for (const key of names) delete process.env[key];
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of names) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  return () => appConfig({ config: originalApp });
}

test('only the opt-in internal iPhone variant uses the separate EAS project, app identity, scheme and push configuration', t => {
  const config = withPublicEnvironment(t, stageEnv);
  const staging = config();
  assert.equal(staging.name, '4M Padel Staging');
  assert.equal(staging.slug, configBinding.stagingSlug);
  assert.equal(staging.scheme, configBinding.stagingScheme);
  assert.equal(staging.ios.bundleIdentifier, configBinding.stagingAppId);
  assert.equal(staging.android.package, configBinding.stagingAppId);
  assert.equal(staging.extra.eas.projectId, expoProjectId);
  assert.deepEqual(staging.extra.stagingDevicePush, { expoProjectId, eventId, authId, email });
  assert.deepEqual(staging.updates, { enabled: false });
  assert.equal(staging.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-notifications')[1].mode, 'production');
  assert.equal(originalApp.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-notifications')[1].mode, undefined);
  for (const forbidden of ['4mpadel.co.za', configBinding.productionExpoProjectId, 'GoogleService-Info.plist',
    'google-services.json', 'group.com.fourmpadel.app', '@bacons/apple-targets', 'com.googleusercontent.apps']) {
    assert.ok(!JSON.stringify(staging).includes(forbidden), forbidden);
  }
  assert.deepEqual(Object.keys(require('../eas.json').build), ['preview', 'simulator', 'production']);
  process.env.EAS_BUILD = 'true';
  assert.throws(config, /internal preview profile on iOS/);
  process.env.EAS_BUILD_PROFILE = 'production';
  process.env.EAS_BUILD_PLATFORM = 'ios';
  assert.throws(config, /internal preview profile on iOS/);
  process.env.EAS_BUILD_PROFILE = 'preview';
  process.env.EAS_BUILD_PLATFORM = 'android';
  assert.throws(config, /internal preview profile on iOS/);
  process.env.EAS_BUILD_PLATFORM = 'ios';
  assert.equal(config().extra.eas.projectId, expoProjectId);
  process.env.EXPO_PUBLIC_EAS_PROJECT_ID = configBinding.productionExpoProjectId;
  assert.throws(config, /separate Expo project UUID/);

  delete process.env.EXPO_PUBLIC_STAGING_PUSH_REHEARSAL;
  const normal = config();
  assert.equal(normal.ios.bundleIdentifier, originalApp.ios.bundleIdentifier);
  assert.equal(normal.extra.eas.projectId, configBinding.productionExpoProjectId);
  assert.equal(normal.updates.url, originalApp.updates.url);
  assert.ok(!Object.hasOwn(normal.extra, 'stagingDevicePush'));
});

const modules = new Map();
function load(path, mocks, env) {
  let code = modules.get(path);
  if (!code) {
    code = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    modules.set(path, code);
  }
  const exports = {};
  vm.runInNewContext(code, { exports, URLSearchParams, Date, console, process: { env }, require: name => mocks[name] ?? {} });
  return exports;
}

function nativeFixture({ env = stageEnv, projectId = expoProjectId, platform = 'ios',
  installedId = configBinding.stagingAppId, apns = 'production' } = {}) {
  const calls = [];
  const data = new Map();
  const records = [];
  let handling;
  let tap;
  let last;
  const user = { id: authId, email };
  const claims = { role: 'authenticated', aud: 'authenticated', iss: backend + '/auth/v1', sub: authId, email };
  const result = { state: 'registered', expoProjectId, eventId, recipientAuthId: authId };
  const Notification = payload => ({ request: { content: { data: payload } } });
  const core = {
    'expo-application': { applicationId: installedId, getIosPushNotificationServiceEnvironmentAsync: async () => apns },
    'expo-constants': { __esModule: true, default: {
      easConfig: { projectId },
      expoConfig: {
        slug: configBinding.stagingSlug, scheme: configBinding.stagingScheme,
        extra: { eas: { projectId: expoProjectId }, stagingDevicePush: { expoProjectId, eventId, authId, email } },
      },
    } },
    'react-native': { Platform: { OS: platform } },
    '../../staging-device-push-config.cjs': configBinding,
  };
  const notifications = {
    getPermissionsAsync: async () => { calls.push('permission'); return { granted: false, canAskAgain: true }; },
    requestPermissionsAsync: async () => { calls.push('prompt'); return { granted: true }; },
    getExpoPushTokenAsync: async ({ projectId, development }) => { calls.push(['token', projectId, development]); return { data: expoToken }; },
    setNotificationHandler: handler => { handling = handler; },
    addNotificationResponseReceivedListener: listener => { tap = listener; return { remove() {} }; },
    getLastNotificationResponse: () => last ? { notification: Notification(last) } : null,
    clearLastNotificationResponse: () => { last = null; },
  };
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: { user, access_token: accessToken } }, error: null }),
      getClaims: async token => { calls.push('claims'); assert.equal(token, accessToken); return { data: { claims }, error: null }; },
    },
    rpc: () => { throw new Error('Generic registration must stay disabled'); },
    functions: {
      invoke: async (name, options) => { calls.push(['register', name, options]); return { data: result, error: null }; },
    },
  };
  const scope = load('src/lib/staging-device-push-scope.ts', core, env);
  const stage = load('src/lib/staging-device-push.ts', {
    ...core,
    './supabase': { supabase },
    './staging-device-push-scope': scope,
    'expo-notifications': notifications,
    'expo-crypto': { CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, digestStringAsync: async (algorithm, data) => {
      assert.equal(algorithm, 'SHA-256'); return createHash('sha256').update(data).digest('hex');
    } },
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async key => data.get(key),
      setItem: async (key, value) => { data.set(key, value); records.push(JSON.parse(value)); },
    } },
  }, env);
  const helpers = load('src/lib/notifications.ts', {
    ...core,
    './staging-device-push-scope': scope,
    './staging-device-push': stage,
    'expo-notifications': notifications,
    './supabase': { supabase },
    './paid-staging-checkout-config': { isCompiledPaidStagingCheckout: () => true },
    './notification-routing': { pathFromNotificationData() { throw new Error('Generic routes must stay disabled'); } },
  }, env);
  return { user, claims, result, scope, stage, calls, records, helpers,
    sendTap: payload => tap({ notification: Notification(payload) }),
    setInitial: payload => { last = payload; },
    receive: payload => handling.handleNotification(Notification(payload)),
  };
}

test('only the installed Staging identity and exact session can get a fingerprint and register an exact pinned token', async () => {
  const f = nativeFixture();
  const prepared = await f.stage.prepareStagingPushDevice();
  assert.equal(prepared.fingerprint, createHash('sha256').update(expoToken).digest('hex'));
  assert.ok(!JSON.stringify(prepared).includes(expoToken));
  assert.deepEqual(Array.from(Object.keys(prepared)), ['fingerprint', 'register']);
  assert.deepEqual(f.calls, ['claims', 'permission', 'prompt', ['token', expoProjectId, false]]);
  f.user.email = 'someone-else@example.test';
  await assert.rejects(prepared.register(), /designated fictional Staging player/);
  assert.ok(!f.calls.some(call => call?.[0] === 'register'));
  f.user.email = email;
  await prepared.register();
  const [, endpoint, request] = f.calls.at(-1);
  assert.equal(endpoint, 'staging-device-push');
  assert.deepEqual(JSON.parse(JSON.stringify(request.body)), { action: 'register', token: expoToken, expoProjectId });
  assert.equal(request.headers.Authorization, 'Bearer ' + accessToken);
  f.result.eventId++;
  await assert.rejects(prepared.register(), /Could not register this device/);
  assert.equal(f.helpers.easProjectId(), undefined);
  assert.equal(await f.helpers.requestPushPermission(), false);
});

test('a wrong native ID, Stage origin, Expo project or JWT issuer/audience never reaches a token or provider call', async () => {
  for (const setup of [
    { installedId: 'com.fourmpadel.app' },
    { projectId: configBinding.productionExpoProjectId },
    { platform: 'android' },
    { env: { ...stageEnv, EXPO_PUBLIC_SUPABASE_URL: 'https://wrong.supabase.co' } },
    { env: { ...stageEnv, EXPO_PUBLIC_STAGING_PUSH_EMAIL: email.replace('001', 'organiser') } },
  ]) {
    const f = nativeFixture(setup);
    assert.equal(f.scope.installedStagingDevicePushScope(), null);
    await assert.rejects(f.stage.prepareStagingPushDevice(), /installed build does not match/);
    assert.deepEqual(f.calls, []);
  }
  const developmentProvisioning = nativeFixture({ apns: 'development' });
  await assert.rejects(developmentProvisioning.stage.prepareStagingPushDevice(), /Could not get a device fingerprint/);
  assert.deepEqual(developmentProvisioning.calls, ['claims']);

  const f = nativeFixture();
  f.claims.aud = ['authenticated', 'service_role'];
  await assert.rejects(f.stage.prepareStagingPushDevice(), /designated fictional Staging player/);
  f.claims.aud = 'authenticated';
  f.claims.iss = 'https://wrong.supabase.co/auth/v1';
  await assert.rejects(f.stage.prepareStagingPushDevice(), /designated fictional Staging player/);
  assert.deepEqual(f.calls, ['claims', 'claims']);
});

test('the receiver records a synthetic notification and opens only the exact fictional event once with the expected signed-in user', async () => {
  const f = nativeFixture();
  const paths = [];
  f.helpers.addNotificationResponseListener(path => paths.push(path));
  for (const payload of [
    { ...push, eventId: String(eventId) }, { ...push, eventId: 11 }, { ...push, path: '/settings' },
    { type: 'admin_broadcast', eventId }, ['staging_device_push', eventId],
  ]) {
    assert.equal((await f.receive(payload)).shouldShowBanner, false);
    f.sendTap(payload);
  }
  f.user.id = 'another-account';
  assert.equal((await f.receive(push)).shouldShowBanner, false);
  f.setInitial(push);
  assert.equal(f.helpers.consumeInitialNotificationPath(f.user), null);
  assert.deepEqual(f.records, []);
  f.user.id = authId;
  assert.equal((await f.receive(push)).shouldShowBanner, true);
  f.setInitial(push);
  assert.equal(f.helpers.consumeInitialNotificationPath(f.user), '/events/' + eventId);
  f.sendTap(push);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(paths, []);
  assert.equal(f.records.length, 2);
  assert.ok(f.records.at(-1).receivedAt);
  assert.ok(f.records.at(-1).openedAt);
  const cold = nativeFixture();
  cold.setInitial(push);
  assert.equal(cold.helpers.consumeInitialNotificationPath(cold.user), '/events/' + eventId);
  assert.equal(cold.helpers.consumeInitialNotificationPath(cold.user), null);
});

test('the EAS post-install check uses the isolated iOS configuration without the production Firebase files', () => {
  const result = spawnSync(process.execPath, ['scripts/check-build-env.cjs'], {
    cwd: process.cwd(), env: { ...stageEnv, EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'ios', EAS_BUILD_PROFILE: 'preview',
      EAS_BUILD_IOS_BUILD_NUMBER: '5', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fictional-publishable-key' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Required app build configuration is present/);
});
