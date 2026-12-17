const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function appleAuth({ email, userId = 'original-account', linkError = null }) {
  const calls = [];
  const credential = { email, identityToken: 'apple-token', fullName: null };
  const dependencies = {
    'react-native': { Platform: { OS: 'ios' } },
    '@react-native-google-signin/google-signin': { GoogleSignin: { configure() {} } },
    'expo-apple-authentication': {
      AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
      signInAsync: async options => { calls.push(['apple', options.nonce]); return credential; },
    },
    'expo-crypto': {
      randomUUID: () => 'raw-nonce',
      CryptoDigestAlgorithm: { SHA256: 'SHA256' },
      digestStringAsync: async (_algorithm, value) => 'hashed-' + value,
    },
    './analytics': { trackEvent() {} },
    './signup-source': { recordAppDevice() {} },
    './supabase': {
      supabase: { auth: {
        getUser: async () => ({ data: { user: { id: userId } }, error: null }),
        signInWithIdToken: async options => { calls.push(['sign-in', options]); return { data: { user: null }, error: null }; },
        linkIdentity: async options => { calls.push(['link', options]); return { error: linkError }; },
      } },
    },
  };
  const mod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/auth.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    module: mod, exports: mod.exports, require: name => dependencies[name] ?? {}, process,
  });
  return { ...mod.exports, calls };
}

test('first-time Apple relay users can stop before creating a second Auth account', async () => {
  const h = appleAuth({ email: 'relay@privaterelay.appleid.com' });
  await assert.rejects(h.signInWithApple(async () => false), h.AuthCancelled);
  assert.deepEqual(h.calls.map(call => call[0]), ['apple']);
  await h.signInWithApple(async () => true);
  assert.deepEqual(h.calls.map(call => call[0]), ['apple', 'apple', 'sign-in']);
});

test('Apple with a regular email and returning Apple credentials skip the account prompt', async () => {
  for (const email of ['player@example.test', null]) {
    const h = appleAuth({ email });
    await h.signInWithApple(async () => assert.fail('Unexpected prompt'));
    assert.deepEqual(h.calls.map(call => call[0]), ['apple', 'sign-in']);
  }
});

test('Apple is linked to the signed-in account with the nonce-bound identity token', async () => {
  const h = appleAuth({ email: null });
  await h.linkAppleToAccount('original-account');
  assert.equal(h.calls[0][1], 'hashed-raw-nonce');
  assert.equal(h.calls[1][0], 'link');
  assert.equal(h.calls[1][1].provider, 'apple');
  assert.equal(h.calls[1][1].nonce, 'raw-nonce');
  assert.equal(h.calls[1][1].token, 'apple-token');
});

test('Apple linking never signs into a second account if the existing session changes or linking conflicts', async () => {
  const changed = appleAuth({ email: null, userId: 'different-account' });
  await assert.rejects(changed.linkAppleToAccount('original-account'), /Sign in to your 4M Padel account/);
  assert.deepEqual(changed.calls.map(call => call[0]), ['apple']);
  const conflict = appleAuth({ email: null, linkError: new Error('identity_already_exists') });
  await assert.rejects(conflict.linkAppleToAccount('original-account'), /identity_already_exists/);
  assert.deepEqual(conflict.calls.map(call => call[0]), ['apple', 'link']);
});

function profileLookup(result) {
  const queries = [];
  const query = {
    select: columns => { queries.push(['select', columns]); return query; },
    ilike: (column, value) => { queries.push(['ilike', column, value]); return query; },
    maybeSingle: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
  };
  const mod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/profile.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    module: mod, exports: mod.exports,
    require: name => name === './supabase'
      ? { supabase: { from: table => { assert.equal(table, 'players'); return query; } } }
      : {},
  });
  return { ...mod.exports, queries };
}

const session = { user: { id: 'returning-player', email: 'player@example.com' } };

test('existing players go home even when their mobile number or other details are missing', async () => {
  for (const row of [
    { id: 407, name: 'Returning Player', contact_number: null, gender: 'Male', region: 'Western Cape' },
    { id: 408, name: null, contact_number: null, gender: null, region: null },
  ]) {
    const h = profileLookup({ data: row, error: null });
    assert.equal(await h.destinationAfterAuth(session), '/(tabs)');
    // A new login/startup performs the same server check and still goes home.
    assert.equal(await h.destinationAfterAuth(session), '/(tabs)');
  }
});

test('a confirmed missing player still starts profile setup', async () => {
  const h = profileLookup({ data: null, error: null });
  assert.equal(await h.destinationAfterAuth(session), '/(auth)/complete-profile');
});

test('Apple and Google accounts land on Home so the profile prompt can guide them', async () => {
  for (const provider of ['apple', 'google']) {
    const h = profileLookup(new Error('The Home load owns this lookup'));
    const socialSession = { user: { ...session.user, app_metadata: { provider } } };
    assert.equal(await h.destinationAfterAuth(socialSession), '/(tabs)');
    assert.deepEqual(h.queries, []);
  }
});

test('database and duplicate-row errors never send an existing account to signup', async () => {
  for (const code of ['42501', 'PGRST116', '503']) {
    const h = profileLookup({ data: null, error: { code, message: 'Lookup failed' } });
    await assert.rejects(h.destinationAfterAuth(session), /load your player profile/i);
  }
});

test('a network failure propagates without returning a setup destination', async () => {
  const h = profileLookup(new Error('Network unavailable'));
  await assert.rejects(h.destinationAfterAuth(session), /Network unavailable/);
});

test('signed-out accounts go to sign-in without querying player data', async () => {
  const h = profileLookup({ data: null, error: null });
  assert.equal(await h.destinationAfterAuth(null), '/(auth)/sign-in');
  assert.deepEqual(h.queries, []);
});

test('profile lookup trims the account email and treats pattern characters literally', async () => {
  const h = profileLookup({ data: { id: 409 }, error: null });
  assert.equal(await h.hasPlayerProfile('  Player_100%@Example.com  '), true);
  assert.deepEqual(h.queries.find(([method]) => method === 'ilike'), ['ilike', 'email', 'Player\\_100\\%@Example.com']);
});

test('an absent email does not query player data', async () => {
  const h = profileLookup({ data: null, error: null });
  assert.equal(await h.hasPlayerProfile(undefined), false);
  assert.equal(await h.hasPlayerProfile('   '), false);
  assert.deepEqual(h.queries, []);
});

function authScreen(intent, providers) {
  const React = require('react');
  const { act, create } = require('react-test-renderer');
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const native = Object.fromEntries(
    ['ActivityIndicator', 'KeyboardAvoidingView', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View']
      .map(name => [name, name]),
  );
  const dependencies = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': { ...native, Platform: { OS: 'ios' }, Keyboard: { dismiss() {} } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    'react-native-reanimated': {
      __esModule: true, default: { View: 'AnimatedView' },
      Easing: { out: easing => easing }, useAnimatedStyle: style => style(),
      useSharedValue: value => React.useRef({ value }).current,
      withRepeat: value => value, withTiming: value => value, interpolateColor: () => '#000',
    },
    'expo-image': { Image: 'Image' },
    'expo-symbols': { SymbolView: 'Symbol' },
    'expo-router': { useLocalSearchParams: () => ({ intent }), useRouter: () => ({}) },
    '@/assets/images/4m-logo.png': 1,
    '@/assets/images/google-g.png': 2,
    '@/components/mascot': { Court: 'Court', Mascot: 'Mascot', Wordmark: 'Wordmark' },
    '@/components/field-colors': { useFieldColors: () => ({}) },
    '@/components/expand-reveal': { ExpandReveal: ({ open, children }) => open ? children : null },
    '@/components/fade-up': { FadeUp: ({ children }) => children },
    '@/components/observe-ready': { ObserveReady: () => null },
    '@/components/pressable-scale': { PressableScale: 'AuthButton' },
    '@/hooks/use-reduced-motion': { useReducedMotion: () => true },
    '@/lib/analytics': { trackEvent() {} },
    '@/lib/auth': { AuthCancelled: class extends Error {}, isAppleAvailable: async () => false, ...providers },
    '@/lib/haptics': { hapticError() {} },
    '@/theme/tokens': { lightBrand: {}, motion: { duration: {} } },
  };
  function load(fileName) {
    const module = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
      fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, require: name => dependencies[name] ?? {} });
    return module.exports;
  }
  dependencies['@/components/liquid-field'] = load('src/components/liquid-field.tsx');
  const Screen = load('src/app/(auth)/sign-in.tsx').default;
  return { act, render: () => create(React.createElement(Screen)) };
}

test('signup replaces local format feedback with the full server password error until edited', async () => {
  for (const [issue, expected] of [
    [{ code: 'weak_password', reasons: ['pwned'] }, 'Choose a different password. This one has appeared in a data breach.'],
    [{ code: 'weak_password', reasons: ['length'], message: 'Password should be at least 12 characters.' }, 'Use at least 12 characters.'],
    [{ code: 'weak_password', reasons: ['characters'] }, 'Use uppercase and lowercase letters, a number and a symbol such as @ or #.'],
    [{ code: 'weak_password' }, 'Choose a longer, unique password.'],
  ]) {
    const { act, render } = authScreen('signup', { signUpWithEmail: async () => { throw issue; } });
    let screen;
    try {
      await act(async () => { screen = render(); });
      assert.equal(screen.root.findByType('Mascot').props.pose, 'play');
      const input = label => screen.root.findAllByType('TextInput').find(node => node.props.accessibilityLabel === label);
      const textIsShown = text => screen.root.findAllByType('Text').some(node => node.props.children === text);
      await act(async () => input('Email address').props.onChangeText('test@example.test'));
      await act(async () => {
        input('Password').props.onChangeText('TestValue9@');
        input('Confirm password').props.onChangeText('TestValue9@');
      });
      assert.ok(textIsShown('Length and character checks passed'));
      const createAccount = screen.root.findAllByType('AuthButton').find(node => node.props.accessibilityLabel === 'Create account');
      await act(async () => createAccount.props.onPress());
      assert.equal(input('Password').props['aria-invalid'], true);
      assert.ok(textIsShown(expected));
      assert.equal(screen.root.findByType('Mascot').props.pose, 'oops');
      assert.equal(textIsShown('Length and character checks passed'), false);
      await act(async () => input('Password').props.onChangeText('DifferentTestValue54@'));
      assert.equal(input('Password').props['aria-invalid'], false);
      assert.equal(textIsShown(expected), false);
      assert.ok(textIsShown('Length and character checks passed'));
    } finally {
      if (screen) await act(async () => screen.unmount());
    }
  }
});

test('the sign-in mascot reacts to focus, an invalid login and correcting the password', async () => {
  let count = 0;
  const { act, render } = authScreen('signin', {
    signInWithEmail: async () => {
      count++;
      throw new Error('Invalid login credentials');
    },
  });
  let screen;
  try {
    await act(async () => { screen = render(); });
    const pose = () => screen.root.findByType('Mascot').props.pose;
    const input = label => screen.root.findAllByType('TextInput').find(node => node.props.accessibilityLabel === label);
    const submit = () => screen.root.findByProps({ accessibilityLabel: 'Sign in' }).props.onPress();
    assert.equal(pose(), 'wave');
    await act(async () => submit());
    assert.equal(pose(), 'oops');
    assert.equal(count, 0);
    await act(async () => input('Email address').props.onChangeText('user@example.test'));
    assert.equal(pose(), 'cheer');
    await act(async () => input('Password').props.onFocus({}));
    assert.equal(pose(), 'privacy');
    await act(async () => input('Password').props.onChangeText('Example9@'));
    assert.equal(pose(), 'privacy');
    await act(async () => submit());
    assert.equal(count, 1);
    assert.equal(pose(), 'oops');
    assert.equal(input('Password').props['aria-invalid'], true);
    assert.match(input('Password').props.accessibilityHint, /Email or password is incorrect/);
    await act(async () => input('Password').props.onChangeText('Example8@'));
    assert.equal(pose(), 'privacy');
    assert.equal(input('Password').props['aria-invalid'], false);
    await act(async () => input('Password').props.onBlur({}));
    assert.equal(pose(), 'cheer');
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});
