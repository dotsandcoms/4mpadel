const test=require('node:test');const assert=require('node:assert/strict');const ts=require('typescript');const fs=require('node:fs');const vm=require('node:vm');
function source(path) {
 return ts.transpileModule(fs.readFileSync(path, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
 }).outputText;
}
const editionModule = {};
vm.runInNewContext(source('src/lib/sapa-main-ranking-edition.ts'), { exports: editionModule, Date });
const sapaMain = {};
vm.runInNewContext(source('src/lib/sapa-main-ranking.ts'), { exports: sapaMain });
function load(cache, live, calendar = { data: [] }, rpc = async () => ({ error: { code: 'PGRST202' } }), archive = async () => null) {
 const module = { exports: {} };
 const query = { select() { return this; }, eq() { return this; }, async maybeSingle() { return { data: cache }; } };
 const modules = {
  './sapa-main-ranking-edition': editionModule,
  './sapa-main-ranking': sapaMain,
  './player-ranking-results-archive': { readArchivedPlayerRankingResults: (_client, scope) => archive(scope) },
  '@/lib/supabase': { supabase: { rpc, from: table => table === 'calendar' ? { select: async () => calendar } : query } },
 };
 vm.runInNewContext(source('src/lib/rankings.ts'), {
  module, exports: module.exports, require: name => modules[name],
  fetch: live, AbortController, setTimeout, clearTimeout, Date,
 });
 return module.exports;
}
const fixture={Payload:[{Name:'One Player',Standing:19,StandingDiff:-2,Participant:{Id:1234},ParticipantPoints:{Points:2692}}]};
test('empty fresh cache does not hide live standings',async()=>{let calls=0;const api=load({payload:{Payload:[]},updated_at:new Date().toISOString()},async()=>{calls++;return{ok:true,json:async()=>fixture}});const rows=await api.fetchRankings(15809,api.categoriesFor(15809)[0]);assert.equal(calls,1);assert.equal(rows[0].rank,19);assert.equal(rows[0].change,-2);assert.equal(rows[0].participantId,'1234');});
test('malformed service response is an error, not an empty league',async()=>{const api=load(null,async()=>({ok:true,json:async()=>({error:'Unavailable'})}));await assert.rejects(api.fetchRankings(15809,api.categoriesFor(15809)[0]),/temporarily unavailable/);});
test('verified Grand Tour age groups differ from national main categories',()=>{const api=load(null,null);assert.equal(api.categoriesFor(16482)[0].age,2);assert.equal(api.categoriesFor(16482)[4].age,6);assert.equal(api.categoriesFor(15809)[1].age,83);assert.equal(api.categoriesFor(15809)[1].type,4);});

test('photos and follow actions use exact ranking identities without replacing national rank, points or movement',()=>{
 const api=load(null,null);
 const [row]=api.attachRankingProfiles([{id:'leaderboard',rankedinId:'R000336892',name:'Charl Vos',rank:18,points:3381,change:-1,changeKnown:true}],
  [{id:'wrong',name:'Charl Vos',rankedin_id:'Rother'}, {id:'right',name:'Charl Vos',rankedin_id:'R000336892',rankings:[{org:'SA Grand Tour',points:180,rank:9}]}]);
 assert.equal(row.profile.id,'right'); assert.equal(row.rank,18); assert.equal(row.points,3381); assert.equal(row.change,-1);
 const players=[{id:'unknown',rankedinId:'Runlinked',name:'Same Name'},{id:'legacy',name:'Same Name'}];
 const matches=api.attachRankingProfiles(players,[{id:'1',name:'Same Name',rankedin_id:'Rother'},{id:'2',name:'Same Name',rankedin_id:'Ranother'}]);
 assert.ok(matches.every(player=>!player.profile));
});

test('unknown or unchanged ranking movement is distinct from a real move',()=>{
 const api=load(null,null);
 const rows=api.normalizeRankings([
  {Name:'Unknown',Standing:1},{Name:'Unchanged',Standing:2,StandingDiff:0},
  {Name:'Up',Standing:3,StandingDiff:3},{Name:'Down',Standing:4,StandingDiff:-1},
 ]);
 assert.equal(rows[0].changeKnown,false);assert.equal(rows[1].changeKnown,true);assert.equal(rows[1].change,0);
 assert.equal(rows[2].change,3);assert.equal(rows[3].change,-1);
});

const makeRow = i => ({ providerId: `R${String(i).padStart(9, '0')}`, participantId: String(2000 + i),
 name: `Published player ${i}`, rank: i === 2 ? 1 : i, points: 2000 - i, change: i === 1 ? 0 : null });
const makeEdition = (category, rows) => ({ category, edition: '2026-11-30',
 verifiedAt: '2026-12-02T08:00:00Z', sourceCount: rows.length, rows });

test('SAPA reads the complete stored edition, preserving ties, points and known zero movement', async () => {
 const publicRows = Array.from({ length: 1001 }, (_, i) => makeRow(i + 1));
 const calls = [];
 const api = load(null, async () => assert.fail('unexpected provider lookup'), undefined, async (name, args) => {
  calls.push([name, { ...args }]);
  if (name === 'get_public_native_sapa_main_ranking_edition') return { data: null, error: null };
  return { data: makeEdition('men', publicRows), error: null };
 });
 const board = await api.fetchRankings(15809, api.categoriesFor(15809)[0]);
 assert.deepEqual(calls, ['get_public_native_sapa_main_ranking_edition', 'get_public_sapa_main_ranking_edition']
  .map(name => [name, { p_category: 'men', p_take: 10000 }]));
 assert.equal(board.length, 1001);
 assert.deepEqual(Array.from(board.slice(0, 2), row => [row.rank, row.change, row.changeKnown]), [[1, 0, true], [1, 0, false]]);
 assert.equal(board[1000].edition, '2026-11-30');
 assert.equal(board[1000].participantId, '3001');
 const exact = await api.resolveResultIdentity({ ranking_id: 15809, ranking_type: 3, age_group_id: 82 }, 'r000001001');
 assert.equal(exact.participant, '3001');
});

test('SAPA respects authoritative empty and rejects foreign or failed editions without live fallback', async () => {
 let liveReads = 0;
 const live = async () => { liveReads++; return { ok: true, json: async () => fixture }; };
 for (const value of [
  { data: null, error: null },
  { data: makeEdition('men', [makeRow(1)]), error: null }, // Requested women.
  { data: null, error: { code: '42501' } },
 ]) {
  const api = load(null, live, undefined, async name => name === 'get_public_native_sapa_main_ranking_edition' ? { data: null, error: null } : value);
  const request = api.fetchRankings(15809, api.categoriesFor(15809)[1]);
  if (value.error || value.data) await assert.rejects(request, /verified SAPA Main rankings|Invalid SAPA Main ranking edition/);
  else assert.equal((await request).length, 0);
 }
 assert.equal(liveReads, 0);
});

test('the exact missing-RPC error keeps installed compatibility and other organisations keep their own source', async () => {
 const urls = [], rpcCalls = [];
 const api = load(null, async url => {
  urls.push(url);
  return { ok: true, json: async () => fixture };
 }, undefined, async (name, args) => {
  rpcCalls.push([name, args.p_category]);
  if (args.p_category === 'broll-men') return { data: null, error: null };
  return { data: null, error: { code: '42883', message: `function public.${name}(text, integer) does not exist` } };
 });
 await api.fetchRankings(15809, api.categoriesFor(15809)[1]);
 await api.fetchRankings(16317, api.categoriesFor(16317)[0]);
 await api.fetchRankings(16482, api.categoriesFor(16482)[4]);
 assert.deepEqual(rpcCalls, [
  ['get_public_native_sapa_main_ranking_edition', 'women'],
  ['get_public_sapa_main_ranking_edition', 'women'],
  ['get_public_native_circuit_ranking_edition', 'broll-men'],
  ['get_public_native_circuit_ranking_edition', 'grand-tour-men-55'],
 ]);
 assert.match(urls[0], /rankingId=15809&rankingType=4&ageGroup=83/);
 assert.match(urls[1], /rankingId=16317&rankingType=3&ageGroup=82/);
 assert.match(urls[2], /rankingId=16482&rankingType=3&ageGroup=6/);
});

test('native standings retain exact 4M IDs and the date with RankedIn offline, including empty editions', async () => {
 const nativeRow = { playerId: '9007199254740993', name: 'Same name', rank: 2, points: 312.75, change: 0 };
 const withRows = rows => load(null, async () => assert.fail('RankedIn must not be contacted'), undefined, async (name, args) => {
  assert.equal(name, 'get_public_native_sapa_main_ranking_edition');
  assert.equal(args.p_category, 'women');
  return { data: makeEdition('women', rows), error: null };
 });
 const api = withRows([nativeRow]);
 const board = await api.fetchRankingBoard(15809, api.categoriesFor(15809)[1], { aborted: false });
 const [row] = api.attachRankingProfiles(board.rows, [
  { id: '90', name: nativeRow.name, rankedin_id: 'R001' },
  { id: nativeRow.playerId, name: 'Actual linked player' },
 ]);
 assert.equal(row.localPlayerId, nativeRow.playerId);
 assert.equal(row.profile.id, nativeRow.playerId);
 assert.equal(row.rankedinId, undefined);
 assert.equal(row.rank, 2);
 assert.equal(row.points, 312.75);
 assert.equal(row.changeKnown, true);
 const empty = await withRows([]).fetchRankingBoard(15809, api.categoriesFor(15809)[1]);
 assert.equal(empty.edition, board.edition);
 assert.equal(empty.rows.length, 0);
});

test('profile and Home use the exact native standing and retain covered absence', async () => {
 const playerId = '41';
 const edition = '2026-11-30';
 const nativeRow = { playerId, name: 'Exact approved 4M player', rank: 1, points: 900, change: -3 };
 const withRow = row => load(null, async () => assert.fail('RankedIn must not be contacted'), undefined, async (name, args) => {
  assert.equal(name, 'get_public_native_sapa_main_ranking_player');
  assert.equal(args.p_player_id, playerId);
  return { data: { men: null, women: { edition, row } }, error: null };
 });
 const published = await withRow(nativeRow).fetchNativeSapaPlayerStanding({ id: 41 }, { aborted: false });
 assert.equal(published.edition, edition);
 assert.equal(published.row.change, -3);
 const unranked = await withRow(null).fetchNativeSapaPlayerStanding({ id: 41, gender: 'women' });
 assert.equal(unranked.edition, edition);
 assert.equal(unranked.row, null);
 await assert.rejects(withRow({ ...nativeRow, playerId: '104' }).fetchNativeSapaPlayerStanding({ id: 41 }), /Invalid/i);
});

test('all seven circuit boards request their exact published scope with RankedIn offline', async () => {
 const { NATIVE_CIRCUIT_RANKINGS, nativeCircuitRankingCategory, nativeSapaSeedCategory } = editionModule;
 const circuitKeys = ['broll-men', 'broll-women', 'grand-tour-men-35', 'grand-tour-men-40', 'grand-tour-men-45', 'grand-tour-men-50', 'grand-tour-men-55'];
 const calls = [];
 const playerId = '9007199254740993';
 const row = { playerId, name: 'Same name', rank: 2, points: 312.75, change: 0 };
 const largeEdition = [row, ...Array.from({ length: 1000 }, (_, index) => ({
  playerId: String(index + 1), name: `Player ${index + 1}`, rank: index + 3, points: 20, change: null,
 }))];
 const api = load(null, async () => assert.fail('RankedIn must not be contacted'), undefined, async (name, args) => {
  calls.push([name, args.p_category, args.p_take]);
  const rows = args.p_category === 'grand-tour-men-55' ? [] : args.p_category === 'broll-men' ? largeEdition : [row];
  return { data: makeEdition(args.p_category, rows), error: null };
 });
 for (const category of circuitKeys) {
  const { rankingId, rankingType, ageGroup } = NATIVE_CIRCUIT_RANKINGS[category];
  assert.equal(nativeCircuitRankingCategory(rankingId, String(rankingType), String(ageGroup)), category);
  const appCategory = api.categoriesFor(rankingId).find(item => item.type === rankingType && item.age === ageGroup);
  assert.ok(appCategory, `App category missing for ${category}`);
  const board = await api.fetchRankingBoard(rankingId, appCategory);
  assert.equal(board.source, '4m');
  assert.equal(board.edition, '2026-11-30');
  assert.equal(nativeSapaSeedCategory(`fourm:${category}`), null);
  if (category === 'grand-tour-men-55') {
   assert.equal(board.rows.length, 0);
   continue;
  }
  if (category === 'broll-men') assert.equal(board.rows.length, 1001);
  const [ranked] = api.attachRankingProfiles(board.rows, [{ id: '32', name: row.name }, { id: playerId, name: 'Exact ID' }]);
  assert.equal(ranked.localPlayerId, playerId);
  assert.equal(ranked.profile.name, 'Exact ID');
  assert.equal(ranked.rank, 2);
  assert.equal(ranked.points, 312.75);
  assert.equal(ranked.changeKnown, true);
  assert.equal(ranked.rankedinId, undefined);
  assert.equal(ranked.participantId, '');
 }
 assert.deepEqual(calls, circuitKeys.map(category => ['get_public_native_circuit_ranking_edition', category, 10000]));
});

test('the app leaderboard opens the exact 4M player results edition for a published circuit row', async () => {
 const date = '2026-11-30', playerId = '9007199254740993';
 const row = { playerId, name: 'Circuit player', rank: 1, points: 312.75, change: 0 };
 const api = load(null, async () => assert.fail('no provider during board navigation'), undefined, async (_name, args) => ({
  data: { ...makeEdition(args.p_category, args.p_category === 'broll-men' ? [row] : []), revision: 12 }, error: null,
 }));
 const values = [], dependencies = [], navigation = [];
 let cursor, effectCursor, effects;
 const elements = (...names) => Object.fromEntries(names.map(name => [name, name]));
 const node = (type, props) => ({ type, props });
 const modules = {
  react: {
   useState(initial) { const index = cursor++; if (!(index in values)) values[index] = initial; return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next; }]; },
   useRef(initial) { const index = cursor++; return values[index] ??= { current: initial }; },
   useMemo: compute => compute(),
   useEffect(effect, deps) {
    const index = effectCursor++;
    if (!dependencies[index] || deps.some((value, i) => dependencies[index][i] !== value)) effects.push(effect);
    dependencies[index] = deps;
   },
  },
  'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
  'react-native': elements('View', 'TextInput', 'Pressable', 'FlatList', 'ScrollView', 'ActivityIndicator', 'Modal'),
  'expo-image': elements('Image'),
  'expo-router': { useRouter: () => ({ push: page => navigation.push(page) }) },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
  '@/lib/analytics': { trackEvent() {} },
  '@/hooks/use-analytics-search': { useAnalyticsSearch() {} },
  '@/hooks/use-tab-scene-padding': { useTabScenePadding: () => 0 },
  '@/components/events/website-ui': { ...elements('EventIcon', 'WebsiteHeader'), EventText: 'Text' },
  '@/components/rankings/local-ranking-row': elements('LocalRankingRow'),
  '@/components/rankings/ranking-details': elements('RankingDetails'),
  '@/components/players/local-follow-button': elements('LocalFollowButton'),
  '@/theme/tokens': {},
  '@/lib/federation-branding': { fetchPublishedFederationBranding: async () => null },
  '@/lib/rankings': { ...api, fetchRankingProfiles: async () => [] },
 };
 const exports = {};
 const file = 'src/components/rankings/local-rankings.tsx';
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
 }).outputText, { exports, AbortController, require: name => modules[name] ?? {} });
 const render = () => {
  cursor = 0; effectCursor = 0; effects = [];
  const tree = exports.LocalRankings({});
  effects.forEach(effect => effect());
  return tree;
 };
 function find(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (Array.isArray(tree)) return tree.map(item => find(item, predicate)).find(Boolean);
  return predicate(tree) ? tree : find(tree.props?.children, predicate);
 }
 const childText = tree => [tree?.props?.children].flat(Infinity).filter(value => typeof value === 'string').join('');
 const flatList = tree => find(tree, element => element.type === 'FlatList');
 let tree = render();
 find(flatList(tree).props.ListHeaderComponent, element => element.props?.accessibilityLabel === 'Select ranking organisation').props.onPress();
 tree = render();
 const chosen = find(tree, element => element.type === 'Pressable'
  && find(element, child => child.type === 'Text' && childText(child) === 'Official Broll Pro Tour Rankings'));
 chosen.props.onPress();
 render();
 await new Promise(resolve => setImmediate(resolve));
 tree = render();
 const list = flatList(tree);
 assert.ok(find(list.props.ListHeaderComponent, element => childText(element) === `Published by 4M · ${date}`));
 const item = list.props.data[0];
 assert.equal(item.points, row.points);
 list.props.renderItem({ item }).props.onPress();
 assert.deepEqual(JSON.parse(JSON.stringify(navigation)), [{ pathname: '/players/[id]', params: {
  id: playerId, section: 'results', rankingCategory: 'broll-men', rankingRevision: '12',
 } }]);
 assert.equal(find(render(), element => element.type === 'RankingDetails'), undefined);
});

test('circuit board errors cannot reopen a legacy leaderboard for a published scope', async () => {
 const rejected = [
  [{ data: null, error: { code: '57014' } }, /Could not read/],
  [{ data: null, error: { code: '42883', message: 'function private.get_public_native_circuit_ranking_edition() does not exist' } }, /Could not read/],
  [{ data: null, error: { code: '42883', message: 'function public.internal_ranking_step(text) does not exist' } }, /Could not read/],
  [{ data: makeEdition('broll-women', []), error: null }, /Invalid circuit ranking edition/],
  [{ data: { ...makeEdition('broll-men', []), sourceCount: 1 }, error: null }, /Invalid circuit ranking edition/],
 ];
 for (const [response, expected] of rejected) {
  let providerCalls = 0;
  const api = load(null, async () => { providerCalls++; return { ok: true, json: async () => fixture }; }, undefined, async () => response);
  await assert.rejects(api.fetchRankingBoard(16317, api.categoriesFor(16317)[0]), expected);
  assert.equal(providerCalls, 0);
 }
 const api = load(null, async () => assert.fail('provider call'), undefined, async () => assert.fail('aborted RPC call'));
 await assert.rejects(api.fetchRankingBoard(16317, api.categoriesFor(16317)[0], { aborted: true }), /cancelled/);
});

test('the exact native circuit profile replaces covered totals and keeps saved results off RankedIn', async () => {
 const unconfigured = Object.fromEntries(Object.keys(editionModule.NATIVE_CIRCUIT_RANKINGS).map(key => [key, null]));
 const playerId = '9007199254740993';
 const row = { playerId, name: 'Exact person', rank: 2, points: 312.75, change: null };
 const edition = '2026-11-30';
 const data = { ...unconfigured, 'broll-men': { edition, row }, 'grand-tour-men-35': { edition, row: null } };
 const savedWin = { name: 'Old Gold event', date: '02/05/2026', place: '1', class: 'Men', points: 20, eventId: '55' };
 const olderWin = { ...savedWin, name: 'Older Gold event', eventId: '56' };
 const stored = [
  { ranking_id: 16317, ranking_type: 3, age_group_id: 82, rank: 88, points: 80, ranking_participant_id: '321', details: [savedWin] },
  { org: 'SA Grand Tour', age_group: 'Men Over 35', match_type: 'Men-Doubles', rank: 66, points: 60, details: [savedWin] },
  { org: 'SA Grand Tour', age_group: 'Men Over 40', match_type: 'Doubles', rank: 55 },
  { org: 'SAPA', age_group: 'Men-Main', match_type: 'Doubles', rank: 44 },
 ];
 const archiveCalls = [];
 const api = load(null, async () => assert.fail('covered circuit history must never be read live'), { data: [] }, async (name, args) => {
  assert.equal(name, 'get_public_native_circuit_ranking_player');
  assert.equal(args.p_player_id, playerId);
  return { data, error: null };
 }, async scope => { archiveCalls.push({ ...scope }); return { allResults: [olderWin] }; });
 const published = await api.fetchNativeCircuitPlayerStandings(playerId);
 const { standings, legacy, archived } = api.projectCircuitPlayerRankings(stored, published);
 assert.deepEqual(Array.from(standings, entry => [entry.category, entry.edition, entry.row?.points]), [
  ['broll-men', edition, row.points], ['grand-tour-men-35', edition, undefined],
 ]);
 assert.deepEqual(Array.from(legacy), stored.slice(2));
 assert.deepEqual(Array.from(archived), stored.slice(0, 2));
 assert.deepEqual(Array.from(api.projectCircuitPlayerRankings(stored, undefined).legacy), [stored[3]]);
 const trophies = await api.fetchTournamentWins({ rankedinId: 'R000000333', profile: { id: playerId } }, undefined, archived);
 assert.deepEqual(Array.from(trophies[0].events, event => event.name), [olderWin.name, savedWin.name]);
 assert.deepEqual(archiveCalls, [{ providerId: 'R000000333', participantId: '321', organisationId: '16317', ageGroup: 82, rankingType: 3, playerId }]);
});

test('circuit profile refuses foreign identities or partial receipts and supports an older RPC deployment', async () => {
 const key = 'broll-men';
 const allKeys = Object.fromEntries(Object.keys(editionModule.NATIVE_CIRCUIT_RANKINGS).map(scope => [scope, null]));
 const row = { playerId: '52', name: 'Different player', rank: 1, points: 90, change: null };
 for (const data of [
  { ...allKeys, [key]: { edition: '2026-11-30', row } },
  { [key]: null },
  null,
 ]) {
  const api = load(null, null, undefined, async () => ({ data, error: null }));
  await assert.rejects(api.fetchNativeCircuitPlayerStandings('51'), /Invalid circuit ranking player response/);
 }
 const api = load(null, null, undefined, async () => ({ data: null, error: { code: 'PGRST202' } }));
 const published = await api.fetchNativeCircuitPlayerStandings('51');
 assert.deepEqual({ ...published }, allKeys);
 const legacy = { org: 'Broll Pro Tour', age_group: 'Men-Main', match_type: 'Men-Doubles', rank: 55 };
 assert.deepEqual(Array.from(api.projectCircuitPlayerRankings([legacy], published).legacy), [legacy]);
 const scope = editionModule.nativeCircuitRankingCategoryFromStoredRanking;
 assert.equal(scope(legacy), key);
 assert.equal(scope({ ...legacy, match_type: 'Men-Singles' }), null);
 assert.equal(scope({ ...legacy, ranking_id: 15809 }), null);
 assert.equal(scope({ ...legacy, age_group: 'Men Over 35' }), null);
 assert.equal(scope({ org: 'SA Grand Tour', age_group: 'Men Over 40', match_type: 'Women-Doubles' }), null);
});

const pointPayload = rows => ({ ParticipantWithPoints: { EventPoints: { Payload: rows } } });
const event = (name, points, id, standing=1, type=4) => ({ EventName: name, EventUrl: `/en/tournament/${id}/event`, EventPoint: { Date: '18/10/2026', EventName: `${name} | Class: Men's Open`, Standing: standing, EventType: type, Points: points } });
const response = payload => ({ ok:true, json:async()=>payload });

test('a freshly timestamped six-hour cache cannot hide the current counted edition', async()=>{
  const stale=pointPayload([event('Old edition',12620,1)]);
  const api=load({payload:stale,updated_at:new Date().toISOString()},async()=>response(pointPayload([event('Nationals',2600,75314),event('Remaining counted events',11720,2)])));
  const rows=await api.fetchPoints('201351',82,false);
  assert.equal(rows.reduce((sum,row)=>sum+row.points,0),14320);
  assert.equal(rows[0].name,'Nationals');assert.equal(rows[0].eventId,'75314');
});

test('points share concurrent lookups but every later refresh fetches the provider again', async()=>{
  let calls=0,release;
  const pending=new Promise(resolve=>{release=resolve;});
  const api=load(null,async()=>{calls++;await pending;return response(pointPayload([event('Current',calls,1)]));});
  const a=api.fetchPoints('201351',82,true),b=api.fetchPoints('201351',82,true);
  release();await Promise.all([a,b]);assert.equal(calls,1);
  await api.fetchPoints('201351',82,true);assert.equal(calls,2);
});

test('full history paginates instead of silently losing older wins', async()=>{
  const urls=[];
  const api=load(null,async url=>{urls.push(url);const skip=Number(new URL(url).searchParams.get('skip'));return response(pointPayload(skip===0?Array.from({length:100},(_,i)=>event(`Event ${i}`,10,i+1)):[event('Older winner',100,101)]));});
  const rows=await api.fetchPoints('201351',82,true);
  assert.equal(rows.length,101);assert.equal(rows[100].name,'Older winner');assert.match(urls[1],/skip=100/);
});

test('provider failures and malformed points are reported instead of returning stale cache', async()=>{
  for(const live of [async()=>({ok:false,status:503}),async()=>response({}),async()=>{throw new Error('offline');}]) {
    const api=load({payload:pointPayload([event('Stale',100,1)]),updated_at:new Date().toISOString()},live);
    await assert.rejects(api.fetchPoints('201351',82,false));
  }
});

test('repair rows missing participant IDs recover only the exact player in the same category', async()=>{
  let url;
  const api=load(null,async value=>{url=value;return response({Payload:[
    {Name:'Same Name',RankedinId:'R000000001',Participant:{Id:9}},
    {Name:'Same Name',RankedinId:'R000258011',Participant:{Id:201351}},
  ]});});
  const identity=await api.resolveResultIdentity({ranking_id:15809,ranking_type:3,age_group_id:82},'R000258011');
  assert.equal(identity.participant,'201351');assert.equal(identity.age,82);assert.match(url,/rankingId=15809&rankingType=3&ageGroup=82/);
  await assert.rejects(api.resolveResultIdentity({ranking_id:15809,age_group_id:82},'Rmissing'),/not linked/);
});

test('trophies use full live history, deduplicate cross-organisation wins and prefer a published calendar tier', async()=>{
  const urls=[];
  const calendar={data:[{rankedin_id:74466,event_name:'Cape Town Open',sapa_status:'None'},{rankedin_id:74466,event_name:'Cape Town Open',sapa_status:'Super Gold'}]};
  const api=load(null,async url=>{urls.push(url);return response(pointPayload([
    event('Nationals',2600,75314),event('Cape Town Open',1500,74466),event('Historic Gold',500,3),event('Runner-up',900,4,2),event('League',1,5,1,3),
  ]));},calendar);
  const groups=await api.fetchTournamentWins({rankedinId:'R000258011',profile:{rankings:[
    {org:'SAPA ranking',ranking_participant_id:201351,age_group_id:82,details:[{name:'Stale winner',place:'1'}]},
    {org:'Broll Pro Tour',ranking_participant_id:201436,age_group_id:82},
  ]}});
  assert.equal(urls.length,2);assert.ok(urls.every(url=>url.includes('showAll=true')));
  assert.equal(groups.reduce((sum,g)=>sum+g.count,0),3);
  assert.equal(groups.find(g=>g.tier==='Super Gold').events[0].name,'Cape Town Open');
  assert.equal(groups.find(g=>g.tier==='Gold').count,1);
  assert.equal(groups.flatMap(g=>g.events).find(w=>w.name==='Nationals').results.length,1);
  assert.ok(!groups.flatMap(g=>g.events).some(w=>w.name==='Stale winner'));
});

test('trophies prefer archived full histories and suppress league wins', async () => {
 const scopes = [];
 const profile = { id: '72', rankings: [{ org: 'SAPA ranking', ranking_participant_id: '4242', age_group_id: 82 }] };
 const saved = { allResults: [
  { date: '17/11/2026', name: 'Archived Gold', class: 'Open', place: '1', event_type: 'tournament', points: 500, eventId: '331' },
  { date: '18/11/2026', name: 'Team Cup', class: 'Group A', place: '1', event_type: 'team league', points: 200, eventId: '332' },
 ] };
 const api = load(null, async () => assert.fail('unexpected live history'), undefined, undefined, async scope => {
  scopes.push({ ...scope });
  return saved;
 });
 const groups = await api.fetchTournamentWins({ rankedinId: 'R000000123', profile });
 assert.equal(groups.length, 1);
 assert.equal(groups[0].tier, 'Gold');
 assert.equal(groups[0].events[0].name, 'Archived Gold');
 assert.equal(groups[0].events[0].results[0].eventId, '331');
 assert.deepEqual(scopes, [{ providerId: 'R000000123', participantId: '4242', organisationId: '15809', ageGroup: 82, rankingType: 3, playerId: '72' }]);
 const official = await api.fetchTournamentWins({ rankedinId: 'R000000123' }, {
  ranking_id: 15809, ranking_type: 3, age_group_id: 82, ranking_participant_id: '4242',
 });
 assert.equal(official[0].count, 1);
 assert.equal(scopes[1].playerId, null);
});

test('legacy saved trophy rows without an event type remain readable', async () => {
 const api = load(null, async () => assert.fail('unexpected live history'));
 const groups = await api.fetchTournamentWins({ profile: { rankings: [
  { details: [{ name: 'Legacy Bronze', date: '01/10/2025', place: '1', class: 'Open', points: 100 }] },
 ] } });
 assert.equal(groups[0].tier, 'Bronze');
 assert.equal(groups[0].count, 1);
});

test('calendar failure cannot turn known trophies into misleading Other trophies', async()=>{
  const api=load(null,async()=>response(pointPayload([event('Nationals',2600,75314)])),{data:null,error:new Error('Calendar unavailable')});
  await assert.rejects(api.fetchTournamentWins({profile:{rankings:[{ranking_participant_id:201351,age_group_id:82}]}}),/Calendar unavailable/);
});

test('ranking snapshots retain provider totals and reject another participant or age group',async()=>{
  const payload=pointPayload([event('A counted contribution',500,1)]);
  payload.ParticipantWithPoints.Participant={Id:201351};
  payload.ParticipantWithPoints.ParticipantPoints={AgeGroup:82,Points:14320,Standing:1};
  const api=load(null,async()=>response(payload));
  const snapshot=await api.fetchPointSnapshot('201351',82,false);
  assert.equal(snapshot.points,14320);assert.equal(snapshot.rank,1);assert.equal(snapshot.results.length,1);
  await assert.rejects(api.fetchPointSnapshot('999',82,false),/different ranking participant/);
  await assert.rejects(api.fetchPointSnapshot('201351',83,false),/different age group/);
});
