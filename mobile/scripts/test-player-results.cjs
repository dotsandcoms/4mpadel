const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { act, create } = require('react-test-renderer');

global.IS_REACT_ACT_ENVIRONMENT = true;

function resultsApi({ points = async () => [], trophies = async () => [], snapshot = async () => ({results:[]}), archive = async () => null } = {}) {
  const calls = [], archiveCalls = [];
  const exports = {};
  const rankings = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/rankings.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module: rankings, exports: rankings.exports, require: name => name === './player-ranking-results-archive'
    ? { readArchivedPlayerRankingResults: (_client, scope) => { archiveCalls.push({ ...scope }); return archive(scope); } }
    : name === './sapa-main-ranking-edition'
      ? { SAPA_MAIN_RANKINGS: { men: { rankingType: 3, ageGroup: 82 }, women: { rankingType: 4, ageGroup: 83 } },
        sapaMainRankingCategory: (org, type, age) => org === 15809 && (type === 3 && age === 82 || type === 4 && age === 83) }
      : { supabase: {} } });
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/player-results.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports,
    require: () => ({
      fetchPoints: (...args) => { calls.push(args); return points(...args); },
      fetchTournamentWins: trophies,
      resolveRankingResultSource: rankings.exports.resolveRankingResultSource,
      fetchPointSnapshot: snapshot,
    }),
  });
  return { ...exports, calls, archiveCalls };
}

test('results use the exact ranking participant and age group for counted and full history', async () => {
  const h = resultsApi();
  await h.fetchPlayerTournamentResults({ ranking_participant_id: 201351, age_group_id: 82, ranking_id: 15809 });
  assert.deepEqual(h.calls, [['201351', 82, false], ['201351', 82, true]]);
});

test('Best 8 uses the provider counted list and All preserves the complete history', async () => {
  // Counted results can include proportions or leagues: do not blindly slice to eight.
  const counted = Array.from({ length: 9 }, (_, i) => ({ name: `Counted ${i}`, points: i * 10 }));
  const all = Array.from({ length: 18 }, (_, i) => ({ name: `Event ${i}`, points: i }));
  const h = resultsApi({ points: async (_id, _age, showAll) => showAll ? all : counted });
  const result = await h.fetchPlayerTournamentResults({ ranking_participant_id: 201351, age_group_id: 82 });
  assert.equal(result.counted.length, 9);
  assert.equal(result.counted[0].points, 0);
  assert.equal(counted[0].points, 0);
  assert.equal(result.all.length, 18);
  assert.equal(result.all, all);
});

test('Adam Best 8 matches RankedIn date order and retains the 20 September event second', async () => {
  const counted = [
    ['18/10/2026', 'Growthpoint SA Nationals 2026 - Open', 2600],
    ['20/09/2026', 'The Cape Town Open- CHANGAN SA GRAND TOUR', 1500],
    ['16/08/2026', 'The Pretoria Major', 2600],
    ['05/07/2026', 'SA Grand Open - SAPA 1500 Super Gold', 900],
    ['21/06/2026', 'SAPA 1000 GOLD Tournament @ VAPC LONEHILL', 1000],
    ['14/06/2026', 'Pretoria P1 Wild Card tournament', 1560],
    ['19/04/2026', 'Padel 365 SAPA Cape Town Major presented by Broll', 1560],
    ['29/03/2026', 'BROLL KCC CUP - SAPA 2000 MAJOR JHB', 2600],
  ].map(([date, name, points]) => ({ date, name, points }));
  const h = resultsApi({ points: async (_id, _age, all) => all ? [] : counted });
  const result = await h.fetchPlayerTournamentResults({ ranking_participant_id: 201351, age_group_id: 82 });
  assert.deepEqual(Array.from(result.counted, row => row.date), counted.map(row => row.date));
  assert.equal(result.counted[1].name, 'The Cape Town Open- CHANGAN SA GRAND TOUR');
  assert.equal(result.counted.length, 8);
  assert.equal(result.counted.reduce((sum, row) => sum + row.points, 0), 14320);
});

test('missing ranking identity never substitutes a local ID or another category', async () => {
  for (const ranking of [{}, { ranking_participant_id: 'R000258011', age_group_id: 82 }, { ranking_participant_id: 201351 }, { ranking_participant_id: 201351, age_group_id: -1 }]) {
    const h = resultsApi();
    await assert.rejects(h.fetchPlayerTournamentResults(ranking), /not linked/);
    assert.equal(h.calls.length, 0);
  }
});

test('a failed full-history lookup cannot pass saved Best 8 off as All', async () => {
  const h = resultsApi({ points: async (_id, _age, all) => {
    if (all) throw new Error('History unavailable');
    return [{ name: 'Saved winner', points: 100 }];
  } });
  await assert.rejects(h.fetchPlayerTournamentResults({ ranking_participant_id: 201351, age_group_id: 82 }), /History unavailable/);
});

test('trophies include every organisation and retain standing, date and division for deduplication', async () => {
  let source;
  const h = resultsApi({ trophies: async value => { source = value; return []; } });
  await h.fetchPlayerTrophies({ id: '293', name: 'Player', rankings: [
    { org: 'SAPA ranking', details: [{ name: 'Major', date: '16/08/2026', class: 'Open', place: 1, points: '2600', event_type: 'tournament' }] },
    { org: 'Broll', details: [{ name: 'Major', date: '16/08/2026', class: 'Open', place: '1', points: 1000 }] },
  ] });
  assert.equal(source.profile.rankings.length, 2);
  assert.equal(source.profile.rankings[0].details[0].place, '1');
  assert.equal(source.profile.rankings[0].details[0].points, 2600);
  assert.equal(source.profile.rankings[0].details[0].date, '16/08/2026');
  assert.equal(source.profile.rankings[0].details[0].class, 'Open');
});

test('profile summary uses the provider total and rank from the same counted edition', async () => {
  const h=resultsApi({snapshot:async()=>({points:14320,rank:1,results:[{name:'Nationals',points:2600}]})});
  const row=await h.fetchPlayerRankingSnapshot({ranking_participant_id:201351,age_group_id:82,points:12620,rank:2});
  assert.equal(row.points,14320);assert.equal(row.rank,1);assert.equal(row.details[0].name,'Nationals');
});

const exactProfileProvider = 'R000000123';
const ranking = { ranking_id: 15809, ranking_type: 3, age_group_id: 82, ranking_participant_id: '4242', rank: 3, points: 400 };
const best = { name: 'Counted event', date: '15/11/2026', class: 'Open', event_type: 'Tournament', place: '1', points: 500, eventId: '331' };
const earlier = { ...best, name: 'Uncounted earlier event', eventId: '332', points: 100 };
const archived = { version: 1, coverage: 'complete-provider-feed', providerId: exactProfileProvider, participantId: '4242',
  organisationId: '15809', ageGroup: 82, rankingType: 3, edition: '2026-11-30', rank: 2, points: 500,
  bestCount: 1, allCount: 2, best8: [best], allResults: [best, earlier] };
const exactScope = { providerId: exactProfileProvider, participantId: '4242', organisationId: '15809', ageGroup: 82, rankingType: 3 };

test('profile summary and ranking detail share an exact complete archive while both requests are in flight', async () => {
  const h = resultsApi({
    archive: async () => archived,
    points: async () => assert.fail('unexpected live points request'),
    snapshot: async () => assert.fail('unexpected live snapshot request'),
  });
  const [details, summary] = await Promise.all([
    h.fetchPlayerTournamentResults(ranking, exactProfileProvider, '72'),
    h.fetchPlayerRankingSnapshot(ranking, exactProfileProvider, '72'),
  ]);
  assert.deepEqual(h.archiveCalls, [{ ...exactScope, playerId: '72' }]);
  assert.deepEqual(details.all, archived.allResults);
  assert.deepEqual(details.counted, archived.best8);
  assert.equal(details.edition, archived.edition);
  assert.equal(details.points, 500);
  assert.equal(details.rank, 2);
  assert.deepEqual(summary.details, archived.best8);
  assert.equal(summary.ranking_date, archived.edition);
  assert.equal(summary.rank, 2);
  assert.equal(summary.points, 500);
});

test('only absent archive coverage reaches the live counted and full results', async () => {
  const absent = resultsApi();
  await absent.fetchPlayerTournamentResults({ ...ranking, ranking_type: undefined }, exactProfileProvider);
  assert.deepEqual(absent.archiveCalls, [{ ...exactScope, playerId: null }]);
  assert.deepEqual(absent.calls, [['4242', 82, false], ['4242', 82, true]]);
  const rejected = resultsApi({ archive: async () => { throw new Error('Rejected archive receipt'); } });
  await assert.rejects(rejected.fetchPlayerTournamentResults(ranking, exactProfileProvider, '72'), /Rejected archive receipt/);
  await assert.rejects(rejected.fetchPlayerRankingSnapshot(ranking, exactProfileProvider, '72'), /Rejected archive receipt/);
  assert.deepEqual(rejected.calls, []);
  const legitimateEmpty = resultsApi({ archive: async () => ({ ...archived, points: 0, bestCount: 0, allCount: 0, best8: [], allResults: [] }) });
  assert.equal((await legitimateEmpty.fetchPlayerTournamentResults(ranking, exactProfileProvider)).all.length, 0);
  assert.deepEqual(legitimateEmpty.calls, []);
});

test('season trophies count only dated wins in that year and preserve the full trophy cabinet', () => {
  const h = resultsApi();
  const event = (name, date) => ({ name, date, results: [] });
  const groups = [
    { tier: 'Gold', count: 2, events: [event('Old gold', '30/12/2025'), event('Gold', '2026-06-21')] },
    { tier: 'Major', count: 4, events: [event('Major', '15/11/2026'), event('Old major', '15/11/2025'), event('Missing date', ''), event('Invalid date', '31/02/2026')] },
    { tier: 'Super Gold', count: 1, events: [event('Super Gold', '2026-09-20T00:00:00Z')] },
    { tier: 'Bronze', count: 1, events: [event('Future bronze', '02/01/2027')] },
  ];
  const before = JSON.stringify(groups);
  const season = h.seasonTrophies(groups, 2026);
  assert.deepEqual(Array.from(season, group => [group.tier, group.count]), [['Major', 1], ['Super Gold', 1], ['Gold', 1]]);
  assert.equal(JSON.stringify(groups), before);
  assert.equal(h.seasonTrophies(groups, 2024).length, 0);
});

test('the trophy season changes at the South African new year', () => {
  const h = resultsApi();
  assert.equal(h.trophySeason(new Date('2026-12-31T21:59:59Z')), 2026);
  assert.equal(h.trophySeason(new Date('2026-12-31T22:00:00Z')), 2027);
});

function appModule(file, modules) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, AbortController,
    require(name) {
      if (name in modules) return modules[name];
      throw new Error(`Unexpected app dependency ${name}`);
    },
  });
  return exports;
}

const nativeTournament = { eventId: '9501', divisionId: '9a000000-0000-4000-8000-000000000001',
  eventName: 'Fixture City Open', divisionName: 'Men Open', eventDate: '2026-09-12', position: '1st', points: 125.5,
  counted: true, source: 'native', tier: 'Gold', eventType: 'tournament' };
const additionalDivision = { ...nativeTournament, divisionId: 'archive:9271', source: 'archive',
  divisionName: 'Open A', counted: false, points: 25 };
const teamLeague = { ...nativeTournament, eventId: '9502', divisionId: 'team:season', eventName: 'Fixture Team League',
  divisionName: 'Season', counted: false, points: 50, eventType: 'team_league' };
const legacyMain = { org: 'SAPA', ranking_id: 15809, ranking_type: 3, age_group_id: 82, rank: 7, points: 125 };

function nativeProfileUi({ params, main = null, covered = main ? [main.category] : [], circuits = [], archived = [],
  rankings = [legacyMain], breakdown } = {}) {
  const rankingMetadata = appModule('src/lib/sapa-main-ranking-edition.ts', {});
  const sapaMain = appModule('src/lib/sapa-main-ranking.ts', {});
  const rpcCalls = [], providerCalls = [], legacyPayloads = [], routes = [];
  const modules = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': Object.fromEntries(['ActivityIndicator', 'Modal', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View'].map(name => [name, name])),
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    'expo-router': { Stack: { Screen: 'Screen' }, useLocalSearchParams: () => ({ id: '7231', ...params }), useRouter: () => ({ push: target => routes.push(target) }) },
    'expo-image': { Image: 'Image' }, 'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0, top: 0 }) },
    '@/theme/tokens': { lightBrand: { premium: '#16251f' } }, '@/theme/sapa': { lightSapaTone: () => ({ text: '#775316' }) },
    '@/lib/supabase': { supabase: { rpc(name, args) {
      rpcCalls.push([name, JSON.parse(JSON.stringify(args))]);
      return Promise.resolve({ data: breakdown ? breakdown(args) : null, error: null });
    } } },
    '@/lib/sapa-main-ranking-edition': rankingMetadata,
    '@/lib/sapa-main-ranking': sapaMain,
    './profile-sections': { profileCard: {} },
  };
  modules['@/lib/native-player-ranking-results'] = appModule('src/lib/native-player-ranking-results.ts', {
    './sapa-main-ranking-edition': rankingMetadata, './sapa-main-ranking-edition.ts': rankingMetadata,
  });
  modules['@/components/players/native-ranking-results'] = appModule('src/components/players/native-ranking-results.tsx', modules);
  const player = { id: '7231', name: 'Fixture Player', rankedin_id: 'R0007231', image_url: null, additional_images: [], rankings };
  Object.assign(modules, {
    '@/components/messaging/entry-buttons': { PlayerMessageButton: 'PlayerMessageButton' },
    '@/lib/analytics': { trackEvent() {} },
    '@/lib/players': { fetchPublicPlayer: async () => player, publicRank: rank => `#${rank}`, playerPoints: String,
      instagramUrl: () => null, sapaMainRanking: value => sapaMain.resolveSapaMainRanking(value)?.row ?? null },
    '@/lib/player-results': { fetchPlayerRankingSnapshot: async ranking => { providerCalls.push('snapshot'); return ranking; }, trophySeason: () => 2026 },
    '@/lib/rankings': { fetchNativeSapaPlayerRankings: async () => ({ standing: main, covered }), fetchNativeCircuitPlayerStandings: async () => circuits,
      projectCircuitPlayerRankings: (rows, standings) => ({ legacy: rows.filter(row => !archived.includes(row)), archived, standings: standings || [] }) },
    '@/hooks/use-foreground-clock': { useForegroundClock: () => 1 },
    '@/lib/matches': { fetchPlayerMatches: async () => ({ upcoming: [], past: [] }) },
    '@/lib/player-native-matches': {}, '@/lib/site': { siteUrl: value => value },
    '@/components/players/local-follow-button': { LocalFollowButton: 'LocalFollowButton' },
    '@/components/players/player-follower-count': { PlayerFollowerCount: 'PlayerFollowerCount' },
    '@/components/players/profile-sections': { PlayerOverview: 'PlayerOverview', PlayerForm: 'PlayerForm', PlayerMatchCard: 'PlayerMatchCard' },
    '@/components/players/player-tournament-results': { PlayerTournamentResults: ({ player }) => {
      providerCalls.push('results'); legacyPayloads.push(player.rankings); return React.createElement('Text', null, 'Saved ranking results');
    } },
    '@/components/players/player-trophy-shelf': { PlayerTrophyShelf: 'PlayerTrophyShelf' },
    '@/hooks/use-player-trophies': { usePlayerTrophies: value => { if (value) providerCalls.push('trophies'); return {}; } },
    '@/lib/player-fip-link': { fetchMyFipLink: async () => null },
    '@/lib/player-hub': { localPlayerCountryFlag: () => '' },
  });
  const Screen = appModule('src/app/players/[id].tsx', modules).default;
  return { Screen, rpcCalls, providerCalls, legacyPayloads, routes };
}

function viewText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(viewText).join(' ');
  return node?.children ? viewText(node.children) : '';
}

function rankingControl(renderer, label) {
  return renderer.root.findAllByType('Pressable').find(node => node.children.some(child => child.props?.children === label));
}

test('the native player profile keeps the exact selected SAPA edition while showing counted, full and trophy results', async () => {
  const fixture = nativeProfileUi({ params: { section: 'results', rankingCategory: 'men', rankingRevision: '4' },
    main: { category: 'men', revision: 8, edition: '2026-11-20', row: { rank: 7, points: 175 } },
    breakdown: args => ({ category: args.p_category, editionRevision: args.p_edition_revision, revision: 2, version: 1, edition: '2026-11-01',
      playerId: args.p_player_id, rank: 10, points: 125.5, rows: [nativeTournament, additionalDivision, teamLeague] }),
  });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(fixture.Screen)); });
    assert.deepEqual(fixture.rpcCalls, [['get_public_native_ranking_breakdown', { p_category: 'men', p_edition_revision: 4, p_player_id: '7231' }]]);
    let text = viewText(renderer.toJSON());
    assert.match(text, /Published by 4M · 2026-11-01/);
    assert.ok(text.includes(new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 3 }).format(125.5)));
    assert.match(text, /Best 8/);
    assert.match(text, /Fixture City Open/);
    assert.doesNotMatch(text, /Fixture Team League|Open A/);
    const eventLink = renderer.root.findAllByType('Pressable').find(node => node.props.accessibilityRole === 'link' && node.props.accessibilityHint === 'Opens the event results');
    await act(async () => eventLink.props.onPress());
    assert.deepEqual(JSON.parse(JSON.stringify(fixture.routes)), [{ pathname: '/events/[id]', params: { id: '9501', tab: 'Results', division: nativeTournament.divisionId } }]);
    await act(async () => rankingControl(renderer, 'All results').props.onPress());
    text = viewText(renderer.toJSON());
    assert.match(text, /Fixture Team League/);
    assert.match(text, /Open A/);
    assert.match(text, /Counts toward ranking/);
    await act(async () => rankingControl(renderer, 'Trophies').props.onPress());
    assert.match(viewText(renderer.toJSON()), /1 Gold win/);
    assert.doesNotMatch(viewText(renderer.toJSON()), /[23] Gold wins/);
    await act(async () => rankingControl(renderer, 'Rankings').props.onPress());
    const publishedStanding = renderer.root.findAllByType('Pressable').find(node => node.props.accessibilityLabel === 'View ranking results for SAPA Main · Men');
    await act(async () => publishedStanding.props.onPress());
    assert.deepEqual(fixture.rpcCalls.at(-1), ['get_public_native_ranking_breakdown', { p_category: 'men', p_edition_revision: 8, p_player_id: '7231' }]);
    assert.deepEqual(fixture.providerCalls, []);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('a published 4M circuit without a breakdown stays native until a genuine legacy choice is opened', async () => {
  const fixture = nativeProfileUi({ params: { section: 'results', rankingCategory: 'broll-men', rankingRevision: '6' },
    circuits: [{ category: 'broll-men', organisation: 'Broll Pro Tour', label: 'Men', revision: 6, edition: '2026-11-01', row: { rank: 2, points: 200 } }],
  });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(fixture.Screen)); });
    assert.deepEqual(fixture.rpcCalls, [['get_public_native_ranking_breakdown', { p_category: 'broll-men', p_edition_revision: 6, p_player_id: '7231' }]]);
    assert.match(viewText(renderer.toJSON()), /A results breakdown hasn’t been published for this edition/);
    assert.deepEqual(fixture.providerCalls, []);
    await act(async () => rankingControl(renderer, 'Saved ranking history').props.onPress());
    assert.match(viewText(renderer.toJSON()), /Saved ranking results/);
    assert.ok(fixture.providerCalls.includes('results'));
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('native SAPA excludes both covered Main rows and covered circuits from an explicit legacy history choice', async () => {
  const otherMain = { ...legacyMain, ranking_type: 4, age_group_id: 83, age_group: 'Women Open' };
  const coveredCircuit = { org: 'Broll Pro Tour', ranking_id: 16317, ranking_type: 3, age_group_id: 82 };
  const uncoveredCircuit = { org: 'SA Grand Tour', ranking_id: 16482, ranking_type: 3, age_group_id: 6 };
  const fixture = nativeProfileUi({ params: { section: 'results', rankingCategory: 'men', rankingRevision: '4' },
    main: { category: 'men', revision: 4, edition: '2026-11-20', row: { rank: 7, points: 175 } }, covered: ['men', 'women'],
    circuits: [{ category: 'broll-men', organisation: 'Broll Pro Tour', label: 'Men', revision: 6, edition: '2026-11-01', row: { rank: 2, points: 200 } }],
    rankings: [legacyMain, otherMain, coveredCircuit, uncoveredCircuit], archived: [coveredCircuit],
  });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(fixture.Screen)); });
    assert.match(viewText(renderer.toJSON()), /A results breakdown hasn’t been published for this edition/);
    assert.deepEqual(fixture.providerCalls, []);
    await act(async () => rankingControl(renderer, 'Saved ranking history').props.onPress());
    assert.deepEqual(JSON.parse(JSON.stringify(fixture.legacyPayloads.at(-1))), [uncoveredCircuit]);
    assert.ok(fixture.providerCalls.includes('results'));
    assert.ok(!fixture.providerCalls.includes('snapshot'));
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('an installed 4M board entry awaiting an edition revision never opens the legacy provider', async () => {
  const fixture = nativeProfileUi({ params: { section: 'results', rankingCategory: 'women' },
    main: { category: 'women', edition: '2026-11-01', row: { rank: 1, points: 50 } },
  });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(fixture.Screen)); });
    assert.match(viewText(renderer.toJSON()), /Published by 4M · 2026-11-01/);
    assert.match(viewText(renderer.toJSON()), /A results breakdown hasn’t been published/);
    assert.deepEqual(fixture.rpcCalls, []);
    assert.deepEqual(fixture.providerCalls, []);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('the published leaderboard opens the exact native results edition and legacy rows keep their details sheet', async () => {
  const routes = [];
  const { LocalRankings } = appModule('src/components/rankings/local-rankings.tsx', {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': {
      ...Object.fromEntries(['ActivityIndicator', 'Modal', 'Pressable', 'ScrollView', 'TextInput', 'View'].map(name => [name, name])),
      FlatList: ({ data, renderItem }) => React.createElement('FlatList', null, data.map(item => React.createElement(React.Fragment, { key: item.id }, renderItem({ item })))),
    },
    'expo-image': { Image: 'Image' }, 'expo-router': { useRouter: () => ({ push: route => routes.push(route) }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '@/lib/analytics': { trackEvent() {} }, '@/hooks/use-analytics-search': { useAnalyticsSearch() {} },
    '@/components/events/website-ui': { EventText: 'Text', EventIcon: 'EventIcon', Fade: 'Fade', WebsiteHeader: 'WebsiteHeader' },
    '@/components/rankings/ranking-details': { RankingDetails: 'LegacyRankingDetails' },
    '@/lib/federation-branding': { fetchPublishedFederationBranding: async () => assert.fail('embedded rankings do not load federation branding') },
    '@/lib/supabase': { supabase: {} },
    '@/lib/rankings': { attachRankingProfiles: rows => rows, fetchRankingProfiles: async () => [],
      categoriesFor: () => [{ type: 3, age: 82, label: 'Men' }, { type: 4, age: 83, label: 'Women' }], organisations: [],
      fetchRankingBoard: async (_organisation, category) => category.type === 3
        ? { category: 'men', revision: 4, source: '4m', rows: [{ id: '4m:7231', localPlayerId: '7231', name: 'Native player' }] }
        : { source: 'rankedin', rows: [{ id: 'legacy:42', name: 'Legacy player' }] },
    },
    '@/lib/website/ranking-tiers': { rankingTiers: [] }, '@/hooks/use-tab-scene-padding': { useTabScenePadding: () => 0 },
    '@/components/rankings/local-ranking-row': { LocalRankingRow: ({ player, onPress }) => React.createElement('Pressable', { onPress }, React.createElement('Text', null, player.name)) },
    '@/components/players/local-follow-button': { LocalFollowButton: 'LocalFollowButton' }, '@/theme/tokens': {},
  });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(LocalRankings, { embedded: true })); });
    await act(async () => rankingControl(renderer, 'Native player').props.onPress());
    assert.deepEqual(JSON.parse(JSON.stringify(routes)), [{ pathname: '/players/[id]', params: {
      id: '7231', section: 'results', rankingCategory: 'men', rankingRevision: '4',
    } }]);
    await act(async () => renderer.update(React.createElement(LocalRankings, { embedded: true, gender: 'women' })));
    await act(async () => rankingControl(renderer, 'Legacy player').props.onPress());
    assert.equal(renderer.root.findByType('LegacyRankingDetails').props.player.id, 'legacy:42');
    assert.equal(routes.length, 1);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});
