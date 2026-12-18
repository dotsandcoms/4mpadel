const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies = {}) {
  const module = { exports: {} };
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  vm.runInNewContext(outputText, { module, exports: module.exports, require: name => dependencies[name] ?? {}, AbortController, URL });
  return module.exports;
}

test('organisation logo links resolve to the Expo Router profile', async () => {
  const routes = [], browser = [];
  const { openSitePath } = load('src/lib/site.ts', {
    'expo-router': { router: { push: route => routes.push(route) } },
    'expo-web-browser': { openBrowserAsync: async url => browser.push(url), WebBrowserPresentationStyle: { AUTOMATIC: 0 } },
  });
  await openSitePath('/organisations/sa-grand-tour?source=event');
  assert.equal(routes[0].pathname, '/organisations/[slug]');
  assert.equal(routes[0].params.slug, 'sa-grand-tour');
  assert.deepEqual(browser, []);
});

test('an invalid or unapproved organisation does not load related records', async () => {
  const filters = [], tables = [];
  const query = {
    select: () => query,
    eq(column, value) { filters.push([column, value]); return query; },
    abortSignal: () => query,
    maybeSingle: async () => ({ data: null }),
  };
  const { fetchOrganisationProfile } = load('src/lib/organisations.ts', {
    './supabase': { supabase: { from(table) { tables.push(table); return query; } } },
  });
  const { signal } = new AbortController();
  assert.equal(await fetchOrganisationProfile('../another-page', signal), null);
  assert.deepEqual(tables, []);
  assert.equal(await fetchOrganisationProfile('not-approved', signal), null);
  assert.deepEqual(tables, ['organisations']);
  assert.deepEqual(filters, [['slug', 'not-approved'], ['status', 'approved']]);
});

test('the organisation profile opens its events, clubs and albums inside the app', async () => {
  const routes = [], states = [], effects = [], requested = [];
  let cursor = 0, mounted = false;
  const jsx = (type, props) => ({ type, props });
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], value => { states[index] = value; }];
    },
    useEffect(effect) { if (!mounted) effects.push(effect); },
  };
  const profile = {
    name: 'SA Grand Tour', about: 'Padel tournaments.', subtitle: 'Tournament Organiser',
    upcoming: [{ id: 522, name: 'SA Grand Open', isSapaProTour: true, location: 'Net Set Padel Sandton City', clubSlug: 'net-set-padel-sandton-city' }], recent: [],
    clubs: [{ id: 'club', name: 'Gayle Padel', slug: 'gayle-padel' }],
    albums: [{ id: 'album', title: 'Finale photos' }],
  };
  const { default: Screen } = load('src/app/organisations/[slug].tsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', ScrollView: 'ScrollView', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: value => value } },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'expo-router': { Stack: { Screen: 'StackScreen' }, useRouter: () => ({ push: route => routes.push(route) }), useLocalSearchParams: () => ({ slug: 'sa-grand-tour' }) },
    '@/lib/organisations': { fetchOrganisationProfile: async slug => { requested.push(slug); return profile; } },
    '@/lib/home': { formatEventRange: () => '21 JAN', eventDayParts: () => ({ day: '21', month: 'JAN' }) },
    '@/theme/sapa': { sapaLabel: () => null, lightSapaTone: () => ({}) },
    '@/lib/clubs': { clubLocation: () => '' },
    '@/theme/tokens': { lightBrand: {} },
  });
  const render = () => { cursor = 0; return Screen(); };
  render();
  mounted = true;
  effects.forEach(effect => effect());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requested, ['sa-grand-tour']);
  const buttons = new Map(), tabs = new Map(), headings = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (typeof node.type === 'function') { visit(node.type(node.props)); return; }
    if (node.props.accessibilityRole === 'header') headings.push(node.props.children);
    if (['button', 'link'].includes(node.props.accessibilityRole)) buttons.set(node.props.accessibilityLabel, node.props.onPress);
    if (node.props.accessibilityRole === 'tab') tabs.set(node.props.accessibilityLabel, node.props);
    [node.props.children].flat(Infinity).forEach(visit);
  }
  function onTab(tab) {
    if (tabs.size) tabs.get(tab).onPress();
    buttons.clear();
    visit(render());
    assert.equal(tabs.get(tab).accessibilityState.selected, true);
  }
  onTab('Calendar');
  assert.ok(headings.includes('SA Grand Tour'));
  buttons.get('SA Grand Open. 21 JAN. Net Set Padel Sandton City. SAPA Pro Tour')();
  buttons.get('Club details for Net Set Padel Sandton City')();
  onTab('Clubs');
  buttons.get('Gayle Padel')();
  onTab('Media');
  buttons.get('Finale photos')();
  assert.deepEqual(routes.map(route => [route.pathname, route.params.id ?? route.params.slug]), [
    ['/events/[id]', '522'], ['/clubs/[slug]', 'net-set-padel-sandton-city'],
    ['/clubs/[slug]', 'gayle-padel'], ['/media/[id]', 'album'],
  ]);
});
