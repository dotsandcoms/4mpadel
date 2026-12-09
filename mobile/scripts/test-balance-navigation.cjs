const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const reference = 'MBAL-' + 'a'.repeat(48);
const registrationId = '11111111-1111-4111-8111-111111111111';
const balanceContract = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/entry-balance-contract.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: balanceContract, URL });
async function screen(returning = false, paid = true, options = {}) {
  let cursor = 0, mounted = false;
  const states = [], effects = [], calls = [], browsers = [], routes = [], invalidations = [];
  const quote = { eventId: 1, eventName: 'Test', registrationId, division: 'Open', known: true, paid: 1, price: 1.5, due: .5, total: .5, ...options.quote };
  let actor = 'viewer';
  const modules = {
    '@/lib/entry-balance-contract': balanceContract,
    '@/lib/home-feed-cache': { homeFeedCache: { invalidate: keys => invalidations.push([...keys]) } },
    '@/lib/paid-staging-checkout-config': { isPaidStagingCheckoutEvent: () => false },
    '@/lib/analytics': { trackEvent() {}, recordAnalyticsCheckout() {}, trackConfirmedPurchase() {} },
    react: { useState: initial => { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], v => states[i] = v]; }, useRef: initial => { const i = cursor++; if (!(i in states)) states[i] = { current: initial }; return states[i]; }, useEffect: fn => { cursor++; if (!mounted) effects.push(fn); } },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' },
    'react-native': { ...Object.fromEntries(['ActivityIndicator', 'Pressable', 'ScrollView', 'Text', 'View'].map(x => [x, x])), Platform: { OS: 'ios' }, Linking: { addEventListener: () => ({ remove() {} }) } },
    'expo-router': { Stack: { Screen: 'Stack' }, useLocalSearchParams: () => returning ? { reference } : { registrationId }, useRouter: () => ({ back() {}, replace: v => routes.push(v) }) },
    'expo-web-browser': { openBrowserAsync: async url => { browsers.push(url); return { type: 'dismiss' }; } },
    '@/lib/event-rules': { formatMoney: n => `R ${n}` }, '@/theme/tokens': { lightBrand: {} },
    '@/lib/supabase': { supabase: {
      auth: { getSession: async () => ({ data: { session: { user: { id: actor } } } }) },
      functions: { invoke: async (name, { body }) => {
        calls.push(body);
        if (body.action === 'confirm') return { data: options.confirmation || (paid ? { paid: true, eventId: 1,
          balance: { registrationId, due: 0, division: 'Open' } } : { pending: true, message: 'Payment not confirmed' }) };
        if (body.action === 'quote') return { data: { quote, ...options.savedQuote } };
        return { data: { quote, reference, authorizationUrl: 'https://checkout.paystack.com/test', ...options.checkout } };
      } },
    } },
  };
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/app/events/pay-balance.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, { exports, require: name => modules[name], console });
  const render = () => { cursor = 0; const route = exports.default(); const tree = route.type(route.props); mounted = true; return tree; };
  function find(label) {
    function walk(n) { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) { for (const child of n) { const found = walk(child); if (found) return found; } } else { if (n.type === 'Pressable' && n.props.children?.props?.children === label) return n; return walk(n.props?.children); } }
    return walk(render());
  }
  render(); effects.forEach(f => f());
  await new Promise(r => setImmediate(r));
  return { calls, browsers, routes, invalidations, find, signInAs: id => { actor = id; }, flush: () => new Promise(r => setImmediate(r)) };
}
test('native balance review pays R0.50, verifies after browser closes, then opens native entry', async () => {
  const app = await screen();
  app.find('Pay balance · R 0.5').props.onPress(); await app.flush();
  assert.equal(app.calls[1].acceptedTotal, .5);
  assert.equal(app.browsers[0], 'https://checkout.paystack.com/test');
  assert.equal(app.calls[2].action, 'confirm');
  assert.equal(app.calls[2].reference, reference);
  app.find('View my entry').props.onPress();
  assert.equal(app.routes[0].pathname, '/events/[id]');
});
test('cold payment return verifies the reference without initializing another payment', async () => {
  const app = await screen(true);
  assert.ok(app.find('View my entry'));
  assert.deepEqual(app.calls.map(c => c.action), ['confirm']);
  assert.equal(app.browsers.length, 0);
});
test('cancelled or pending payment offers a status retry without showing success', async () => {
  const app = await screen(true, false);
  assert.equal(app.find('View my entry'), undefined);
  app.find('Check payment status').props.onPress(); await app.flush();
  assert.deepEqual(app.calls.map(c => c.action), ['confirm', 'confirm']);
  assert.equal(app.browsers.length, 0);
});
test('reviewed moves recheck the exact saved amount and reference before resuming Paystack', async () => {
  const options = { quote: { reviewedDivisionMove: true, canPayBalance: true },
    savedQuote: { reference, authorizationUrl: 'https://checkout.paystack.com/cached' } };
  const app = await screen(false, false, options);
  app.find('Resume payment').props.onPress(); await app.flush();
  assert.deepEqual(app.calls.map(c => c.action), ['quote', 'confirm', 'checkout', 'confirm']);
  assert.equal(app.calls[2].reference, reference);
  assert.equal(app.calls[2].acceptedTotal, .5);
  assert.equal(app.browsers[0], 'https://checkout.paystack.com/test');
  const switched = await screen(false, false, options);
  switched.signInAs('another-account');
  switched.find('Resume payment').props.onPress(); await switched.flush();
  assert.deepEqual(switched.calls.map(c => c.action), ['quote', 'confirm']);
  assert.equal(switched.browsers.length, 0);
});

test('a checkout receipt without a valid URL retains the exact reference for status only', async () => {
  const quote = { reviewedDivisionMove: true, canPayBalance: true };
  for (const authorizationUrl of [null, 'https://checkout.paystack.com.invalid/test']) {
    const app = await screen(false, false, { quote, checkout: { reference, authorizationUrl } });
    app.find('Pay balance · R 0.5').props.onPress(); await app.flush();
    assert.equal(app.find('Resume payment'), undefined);
    assert.equal(app.find('Pay balance · R 0.5'), undefined);
    app.find('Check payment status').props.onPress(); await app.flush();
    assert.deepEqual(app.calls.map(c => c.action), ['quote', 'checkout', 'confirm']);
    assert.equal(app.calls[2].reference, reference);
    assert.equal(app.calls[2].registrationId, registrationId);
    assert.equal(app.browsers.length, 0);
  }
  const reloaded = await screen(false, false, {
    quote: { ...quote, canPayBalance: false, paymentReference: reference }, savedQuote: { reference, authorizationUrl: null },
  });
  assert.equal(reloaded.find('Resume payment'), undefined);
  reloaded.find('Check payment status').props.onPress(); await reloaded.flush();
  assert.deepEqual(reloaded.calls.map(c => c.action), ['quote', 'confirm']);
  assert.equal(reloaded.calls[1].reference, reference);
  assert.equal(reloaded.browsers.length, 0);
});

test('a verified R600 credit pays R200 and refreshes the event and Home payment state', async () => {
  const quote = { reviewedDivisionMove: true, canPayBalance: true, paid: 600, price: 800, due: 200, total: 200 };
  const app = await screen(false, true, { quote });
  app.find('Pay balance · R 200').props.onPress(); await app.flush();
  assert.deepEqual(app.calls.map(call => call.action), ['quote', 'checkout', 'confirm']);
  assert.equal(app.calls[1].acceptedTotal, 200);
  assert.deepEqual(app.invalidations, [['payments', 'schedule']]);
  app.find('View my entry').props.onPress();
  assert.equal(app.routes[0].params.id, '1');
});

test('an inconsistent reviewed amount cannot open checkout and a held capture remains status-only', async () => {
  const quote = { reviewedDivisionMove: true, canPayBalance: true, paid: 600, price: 800, due: 200, total: 200 };
  const inconsistent = await screen(false, false, { quote: { ...quote, due: 800, total: 800 } });
  assert.equal(inconsistent.find('Pay balance · R 800'), undefined);
  assert.deepEqual(inconsistent.calls.map(call => call.action), ['quote']);
  const held = await screen(false, false, { quote, savedQuote: { reference, authorizationUrl: 'https://checkout.paystack.com/test' },
    confirmation: { paid: false, needsReview: true, message: 'Payment needs review' } });
  assert.equal(held.find('Resume payment'), undefined);
  assert.ok(held.find('Check payment status'));
  assert.equal(held.browsers.length, 0);
});
