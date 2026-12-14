const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

test('NativeWind and Expo accents stay aligned with the app palette', () => {
  const palette = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/theme/tokens.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: palette });
  const colors = require('../tailwind.config.js').theme.extend.colors;
  const app = require('../app.json').expo;
  assert.equal(palette.lightBrand.page, '#F2F6FA');
  assert.equal(palette.lightBrand.premium, '#122F4A');
  for (const key of ['page', 'elevated', 'surface', 'panel', 'muted', 'faint', 'edge', 'accent', 'danger', 'glass']) {
    assert.equal(colors.court[key], palette.lightBrand[key]);
  }
  assert.equal(colors.court.ink, palette.lightBrand.premium);
  assert.equal(app.backgroundColor, palette.lightBrand.page);
  assert.equal(palette.onAccent(palette.lightBrand.ice), palette.lightBrand.premium);
  assert.equal(palette.onAccent(palette.lightBrand.messagingAction), '#FFFFFF');
  const splash = app.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-splash-screen')[1];
  assert.equal(splash.backgroundColor, palette.lightBrand.page);
  assert.ok(fs.statSync(splash.image).size > 0);
  assert.equal(colors.padel, palette.brand.padel);
  assert.equal(colors.court.action, palette.lightBrand.messagingAction);
  assert.equal(app.primaryColor, palette.lightBrand.messagingAction);
  assert.equal(app.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-notifications')[1].color, palette.lightBrand.messagingAction);
});

// Run the screen's actual controls with isolated navigation, storage and hooks.
function screen(markSeen = async () => {}, replay = false) {
  const hooks = [], paths = [];
  let cursor = 0;
  const ref = value => hooks[cursor++] ??= { current: value };
  const react = {
    useRef: ref,
    useState(value) {
      const slot = cursor++;
      hooks[slot] ??= { value };
      return [hooks[slot].value, next => { hooks[slot].value = next; }];
    },
    useCallback: fn => fn,
    useMemo: fn => fn(),
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'expo-image': { Image: 'Image' },
    'expo-router': {
      useLocalSearchParams: () => replay ? { replay: '1' } : {},
      useRouter: () => ({ replace: path => paths.push(path), canGoBack: () => replay, back: () => paths.push('back') }),
    },
    'react-native': { Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View', useWindowDimensions: () => ({ width: 412, height: 914, fontScale: 1 }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 24 }) },
    'react-native-gesture-handler': {
      GestureHandlerRootView: 'GestureHandlerRootView', GestureDetector: 'GestureDetector',
      Gesture: { Pan: () => { const pan = {}; for (const key of ['activeOffsetX', 'failOffsetY', 'onEnd']) pan[key] = () => pan; return pan; } },
    },
    'react-native-reanimated': {
      __esModule: true, default: { View: 'AnimatedView' },
      useSharedValue: value => { const slot = ref({ value }); return slot.current; },
    },
    '@/components/onboarding-previews': { TournamentFollowPreview: 'Preview' },
    '@/components/mascot': { Court: 'Court', Wordmark: 'Wordmark', Mascot: 'Mascot' },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    '@/components/pressable-scale': { PressableScale: 'PressableScale' },
    '@/components/observe-ready': { ObserveReady: 'ObserveReady' },
    '@/hooks/use-reduced-motion': { useReducedMotion: () => false },
    '@/lib/haptics': { hapticLight() {}, hapticMedium() {} },
    '@/lib/onboarding': { markOnboardingSeen: markSeen },
    '@/theme/tokens': { lightBrand: {}, motion: {} },
  };
  const mod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/app/(auth)/onboarding.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { module: mod, exports: mod.exports, require: name => modules[name] ?? {}, Date });
  function render() { cursor = 0; return mod.exports.default(); }
  function find(tree, label) {
    if (!tree || typeof tree !== 'object') return null;
    if (tree.props?.accessibilityLabel === label) return tree;
    for (const child of [tree.props?.children].flat(Infinity)) {
      const found = find(child, label); if (found) return found;
    }
    return null;
  }
  return { render, find, paths };
}

test('replaying returns to the existing screen without signing out or marking onboarding again', () => {
  const h = screen(() => assert.fail('Replay should not change onboarding state'), true);
  assert.equal(h.find(h.render(), 'Sign in'), null);
  for (let i = 1; i < 5; i++) h.find(h.render(), 'Next').props.onPress();
  assert.equal(h.find(h.render(), 'Onboarding, slide 5 of 5').props.accessibilityValue.text, 'Slide 5 of 5');
  h.find(h.render(), 'Done').props.onPress();
  assert.deepEqual(h.paths, ['back']);
});

test('two rapid Next taps advance two slides during animation', () => {
  const h = screen(), next = h.find(h.render(), 'Next');
  next.props.onPress(); next.props.onPress();
  assert.ok(h.find(h.render(), 'Onboarding, slide 3 of 5'));
});

test('Skip navigates immediately even when storage never resolves', () => {
  const h = screen(() => new Promise(() => {}));
  h.find(h.render(), 'Skip onboarding').props.onPress();
  assert.deepEqual(h.paths, ['/(auth)/sign-in']);
});

test('all five slides finish in signup without waiting for storage', () => {
  const h = screen(() => new Promise(() => {}));
  for (let i = 1; i < 5; i++) h.find(h.render(), 'Next').props.onPress();
  h.find(h.render(), 'Build my player profile').props.onPress();
  assert.deepEqual(h.paths, ['/(auth)/sign-in?intent=signup']);
});

test('Skip remains available on the final slide; repeated taps navigate once', () => {
  const h = screen();
  for (let i = 1; i < 5; i++) h.find(h.render(), 'Next').props.onPress();
  const skip = h.find(h.render(), 'Skip onboarding');
  assert.ok(skip);
  skip.props.onPress(); skip.props.onPress();
  assert.deepEqual(h.paths, ['/(auth)/sign-in']);
});

test('returning players can sign in directly from every slide', () => {
  for (let index = 0; index < 5; index++) {
    const h = screen();
    for (let step = 0; step < index; step++) h.find(h.render(), 'Next').props.onPress();
    h.find(h.render(), 'Sign in').props.onPress();
    assert.deepEqual(h.paths, ['/(auth)/sign-in']);
  }
});
