const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
function load(file, modules) {
 const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  fileName: file,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
 }).outputText;
 const exports = {}; vm.runInNewContext(source, { exports, require: name => name === './sapa-main-ranking' ? load('src/lib/sapa-main-ranking.ts', {}) : modules[name], URL }); return exports;
}
const players = load('src/lib/players.ts', { '@/lib/supabase': { supabase: {} } });
const preferences = load('src/lib/player-preferences.ts', {});
test('court side and playing hand labels match the profile selections', () => {
 assert.equal(preferences.courtSideLabel('either'), 'Either');
 assert.equal(preferences.courtSideLabel('left'), 'Left');
 assert.equal(preferences.playingHandLabel('right'), 'Right-handed');
 assert.equal(preferences.playingHandLabel('left'), 'Left-handed');
 assert.equal(preferences.playingHandLabel(null), null);
});

function signupPreferences({ updateError = null, updatedRow = { id: 42 } } = {}) {
 const requests = [], updates = [], storage = new Map();
 const api = load('src/lib/profile.ts', {
  '@/lib/player-preferences': preferences,
  './profile-details': load('src/lib/profile-details.ts', { './supabase': { supabase: {} } }),
  '@/lib/sponsors': {}, './matches': {}, '@/theme/tokens': {},
  '@/lib/welcome-email': { queueWelcomeEmail: async () => requests.push(['welcome']) },
  './signup-source': { resolveSignupSource: () => 'mobile', collectSignupDevice: () => 'ios' },
  './profile-draft-storage': { saveDraftText: async (key, value) => storage.set(key, value), loadDraftText: async key => storage.get(key) ?? null, clearDraftText: async key => storage.delete(key) },
  './supabase': { supabase: {
   rpc: async (name, payload) => { requests.push([name, payload]); return { error: null }; },
   auth: { getUser: async () => ({ data: { user: { user_metadata: {} } } }) },
   from(table) {
    assert.equal(table, 'players');
    const q = { update(value) { updates.push(value); return q; }, eq(key, value) { assert.equal(key, 'email'); assert.equal(value, 'player@example.com'); return q; }, select() { return q; }, maybeSingle: async () => ({ data: updatedRow, error: updateError }) };
    return q;
   },
  } },
 });
 const draft = { dateOfBirth: '2000-02-29', playtomicLevel: '3.25', playtomicProofPath:'1/a.jpg', firstName: 'Test', lastName: 'Player', email: 'player@example.com', contactNumber: '0123456789', gender: 'Male', nationality: 'South Africa', idNumber: 'test', region: 'Gauteng', category: 'Men', clubId: '', customClub: '', bio: 'Padel player', instagramLink: '', sponsors: '', racketBrand: 'Adidas', customRacketBrand: '' };
 return { api, draft, requests, updates };
}
test('an earlier registration draft retains playing preferences for later profile completion', async () => {
 const h = signupPreferences();
 const draft = { ...h.draft, courtSide: 'either', playingHand: 'left' };
 await h.api.saveProfileDraft(draft);
 const restored = await h.api.loadProfileDraft(draft.email);
 assert.equal(restored.courtSide, 'either');
 assert.equal(restored.playingHand, 'left');
 assert.equal(h.api.draftHasDeferredDetails({ playingHand: 'left' }), true);
 assert.equal(h.api.draftHasDeferredDetails({ firstName: 'Test', lastName: 'Player' }), false);
 await assert.rejects(h.api.createPlayerProfile(restored), /ID or passport/);
 assert.equal(h.requests.length, 0);
 await h.api.createPlayerProfile(restored, 'P000001');
 assert.equal(h.requests[0][0], 'create_player_profile_with_details');
 assert.equal(h.requests[0][1].p_date_of_birth, '2000-02-29');
 assert.deepEqual(Object.keys(h.requests[0][1].p_profile).sort(), ['p_contact', 'p_email', 'p_id_number', 'p_name']);
 assert.deepEqual(h.updates, []);
 assert.equal(h.requests[1][0], 'welcome');
});

test('directory filters combine name, category and club without confusing list positions with rank', () => {
 const rows = [{ id:'1', name:'Brad Elin', category:'Men', home_club:'KCC' }, { id:'2', name:'Brad Other', category:'Men', home_club:'City' }, {id:'3', name:'Sarah', category:'Women', home_club:'KCC'}];
 assert.deepEqual(Array.from(players.filterPlayers(rows, ' BRAD ', 'Men', 'KCC'), x=>x.id), ['1']);
 assert.equal(players.filterPlayers(rows, '', '', '').length, 3);
 assert.equal(players.publicRank(null), 'Unranked'); assert.equal(players.publicRank('Unranked'), 'Unranked'); assert.equal(players.publicRank('0'), 'Unranked'); assert.equal(players.publicRank('5'), '#5');
});
test('profile handles legacy gallery/sponsor formats and absent points', () => {
 assert.deepEqual(Array.from(players.stringList('["A","B"]')), ['A','B']);
 assert.deepEqual(Array.from(players.stringList('A, B')), ['A','B']);
 assert.equal(players.playerPoints(null), '—'); assert.equal(players.playerPoints(0), '0');
});
test('player profile defaults rank and points to the SAPA main doubles ranking', () => {
 const aidan = { category: "Men's Open (Pro/Elite)", points: 1000, rankings: [
  { org: 'SA Grand Tour', age_group: 'Men-Main', match_type: 'Men-Doubles', rank: '1', points: '1000' },
  { org: 'SAPA ranking', ranking_id: 15809, age_group: 'Men-Main', match_type: 'Men-Doubles', rank: '6', points: '7672' },
  { org: 'SAPA ranking', ranking_id: 15809, age_group: 'Men-Over 35', match_type: 'Men-Doubles', rank: '2', points: '400' },
 ] };
 const ranking = players.sapaMainRanking(aidan);
 assert.equal(players.publicRank(ranking.rank), '#6');
 assert.equal(players.playerPoints(ranking.points), Number(7672).toLocaleString('en-ZA'));
 assert.equal(players.sapaMainRanking({ category: "Women's Open", rankings: [
  { org: 'SAPA ranking', age_group: 'Men-Main', rank: '4' },
  { org: 'SAPA ranking', age_group: 'Women-Main', match_type: 'Women-Doubles', rank: '2', points: 1200 },
 ] }).rank, '2');
 assert.equal(players.sapaMainRanking({ category: "Men's Open", rankings: aidan.rankings.slice(0, 1) }), null);
});
const { profileRanking, sapaRankingResults } = load('src/lib/profile-points.ts', {});
test('SAPA ranking details show 4M results once, even without provider history', () => {
 const now = Date.parse('2026-12-24T14:00:00Z');
 const award = { eventId:'8',divisionId:'9',eventName:'Cup',date:'2026-12-23',division:'Open',points:500,position:'1st' };
 const base = {name:'Prior event',date:'20/12/2026',points:12,event_type:'Tournament',class:'Open',place:'5'};
 const provider = {counted:[base],all:[base]};
 const merged = sapaRankingResults(provider, [award,{...award,rankingScope:'mens-40-plus'}],now);
 assert.deepEqual(Array.from(merged.counted,r=>r.points),[500,12]);
 assert.deepEqual(Array.from(merged.all,r=>r.points),[500,12]);
 assert.equal(sapaRankingResults(merged,[award],now).all.length,2);
 assert.equal(sapaRankingResults(null,[award],now).counted[0].name,'Cup');
 const old = sapaRankingResults(null,[{...award,date:'2025-12-22'}],now);
 assert.equal(old.counted.length,0); assert.equal(old.all.length,1);
});
const profilePoints = (...args) => profileRanking(...args)?.points;
test('profile totals count current confirmed awards once and preserve the published baseline', () => {
 const now = Date.parse('2026-12-18T22:30:00Z');
 const award = { eventId: '612', eventName: 'The Invitational', divisionId: 'a', division: 'Intermediate', date: '2026-12-19', position: '1st', points: 300 };
 const base = { points: '12', details: [{ name: 'Finals', date: '05/12/2026', points: 12 }] };
 assert.equal(profilePoints(base, [award, award], now), 312);
 const combined = profileRanking(base, [award, award], now);
 assert.deepEqual(Array.from(combined.details, row => row.name), ['The Invitational', 'Finals']);
 assert.equal(base.details.length, 1);
 assert.equal(profilePoints(null, [award], now), 300);
 assert.equal(profilePoints(null, [], now), undefined);
 assert.equal(profilePoints(base, undefined, now), '12');
 assert.equal(profilePoints(base, [{ ...award, date: '2025-12-19' }], now), '12');
 assert.equal(profilePoints(base, [{ ...award, date: '2026-12-20' }], now), '12');
 const included = { points: 312, details: [...base.details, { name: 'The Invitational ', class: "Men's Intermediate", date: '19/12/2026', points: 300 }] };
 assert.equal(profilePoints(included, [award], now), 312);
 assert.equal(profilePoints({ points: 80, details: Array(8).fill({ points: 10 }) }, [award], now), 370);
 const other = { ...award, divisionId: 'b', division: 'Open', points: 50 };
 assert.equal(profilePoints(base, [award, other], now), 362);
 assert.equal(profilePoints(base, [award, other], Date.parse('2027-01-01T12:00:00Z')), 312);
});
test('public profile uses Career standings in the summary and Rankings while counting each award once', async () => {
 const React = require('react');
 const { create, act } = require('react-test-renderer');
 const native = Object.fromEntries(['ActivityIndicator', 'Modal', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View']
  .map(name => [name, name]));
 const latest = { eventId: '612', eventName: 'The Invitational', divisionId: 'intermediate', division: 'Intermediate', date: '2026-12-19', position: '1st', points: 300, rankingScope: 'sapa-main' };
 const earlier = { ...latest, eventId: '610', eventName: 'Winter Open', date: '2026-12-05', position: '2nd', points: 180 };
 const ageAward = { ...latest, eventId: '611', eventName: 'Masters', divisionId: 'mens-40', division: 'Men’s 40+', date: '2026-12-10', points: 1000, rankingScope: 'mens-40-plus' };
 let awards = [latest, ageAward, earlier];
 let refreshKey = Date.parse('2026-12-19T12:00:00Z');
 const edition = '2026-12-14';
 let reviewed = null;
 let position = { playerId: '42', edition, category: 'men', rank: 116, points: 492 };
 const positions = [];
 const requests = [];
 const player = { id: '42', name: 'Fixture Player', category: "Men's Open", rankings: [
  { org: 'SAPA ranking', ranking_id: 15809, age_group: 'Men-Main', match_type: 'Men-Doubles', rank: '1043', points: '12',
    details: [{ date: '05/12/2026', name: 'Super Finals', points: 12, place: '13' }] },
 ] };
 const modules = {
  react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'react-native': native,
  '@/lib/sapa-main-ranking': load('src/lib/sapa-main-ranking.ts', {}),
  '@/lib/supabase': { supabase: { rpc: async (name, { p_player_id, p_category }) => {
   if (name === 'get_public_native_sapa_main_ranking_player') return { data: reviewed };
   if (name === 'get_public_sapa_profile_position') {
    positions.push([p_player_id, p_category]);
    return { data: await position };
   }
   requests.push([name, p_player_id]);
   return { data: awards };
  } } },
  '@/lib/website/sapa-event-points': load('src/lib/website/sapa-event-points.ts', {}),
  '@/theme/tokens': { lightBrand: { elevated: '#ffffff', edge: '#dddddd' } },
 };
 const awardComponent = load('src/components/players/sapa-event-points.tsx', modules);
 const { default: Screen } = load('src/app/players/[id].tsx', {
  ...modules,
  '@/components/players/sapa-event-points': awardComponent,
  '@/lib/profile-points': { profileRanking },
  '@/lib/profile-matches': { publicHistory: async (_player, show) => show({ upcoming: [], past: [] }) },
  '@/components/players/player-team-badge': { PlayerTeamBadge: 'PlayerTeamBadge' },
  '@/components/messaging/entry-buttons': { PlayerMessageButton: 'PlayerMessageButton' },
  '@/components/players/local-follow-button': { LocalFollowButton: 'LocalFollowButton' },
  '@/components/players/player-follower-count': { PlayerFollowerCount: 'PlayerFollowerCount' },
  '@/components/players/profile-sections': { PlayerOverview: () => React.createElement('Text', null, 'Profile overview') },
  '@/components/players/player-trophy-shelf': { PlayerTrophyShelf: 'PlayerTrophyShelf' },
  'expo-router': { Stack: { Screen: 'StackScreen' }, useRouter: () => ({}), useLocalSearchParams: () => ({ id: player.id }) },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
  '@expo/vector-icons': { Ionicons: 'Ionicons' },
  '@/lib/players': { ...players, fetchPublicPlayer: async () => player },
  '@/lib/player-results': { fetchPlayerRankingSnapshot: async ranking => ({ ...ranking, rank: 900, points: 75 }), trophySeason: () => 2026 },
  '@/hooks/use-foreground-clock': { useForegroundClock: () => refreshKey },
  '@/hooks/use-player-trophies': { usePlayerTrophies: () => [] },
  '@/lib/player-fip-link': { fetchMyFipLink: async () => null },
  '@/lib/player-hub': { localPlayerCountryFlag: () => '' },
 });
 let profile;
 const previousActEnvironment = global.IS_REACT_ACT_ENVIRONMENT;
 global.IS_REACT_ACT_ENVIRONMENT = true;
 try {
  await act(async () => { profile = create(React.createElement(Screen)); });
  const text = () => profile.root.findAllByType('Text').map(node => node.children.join(''));
  const viewAll = () => profile.root.findAllByType('Pressable').find(node =>
   /view all/i.test(node.props.accessibilityLabel || node.findAllByType('Text').map(label => label.children.join('')).join(' ')));
  const overview = text();
  assert.ok(overview.includes('SAPA points'));
  assert.ok(overview.includes('492'));
  assert.ok(overview.includes('#116'));
  assert.ok(!overview.includes('#1043'));
  assert.deepEqual(positions, [['42', 'men']]);
  assert.ok(overview.includes('LATEST SAPA AWARD'));
  assert.ok(overview.includes('300 pts'));
  assert.ok(overview.includes('Intermediate · 1st · 2026-12-19'));
  assert.ok(overview.includes(latest.eventName));
  assert.ok(overview.indexOf(latest.eventName) < overview.indexOf('Profile overview'));
  assert.ok(!overview.includes(earlier.eventName));
  assert.deepEqual(requests, [['sapa_profile_award_history', '42']]);

  await act(async () => viewAll().props.onPress());
  const tabs = () => profile.root.findAllByType('Pressable').filter(node => node.props.accessibilityRole === 'tab');
  const tab = label => tabs().find(node => node.findByType('Text').children[0] === label);
  assert.equal(tab('Rankings').props.accessibilityState.selected, true);
  assert.ok(text().includes('SAPA EVENT POINTS'));
  assert.ok(text().includes(latest.eventName));
  assert.ok(text().includes(earlier.eventName));
  assert.ok(text().includes(ageAward.eventName));
  assert.ok(text().includes('+180 pts'));
  assert.ok(text().includes('492'));
  assert.ok(text().includes('492 pts'));
  assert.equal(text().filter(value => value === '#116').length, 2);
  assert.ok(!viewAll());
  assert.equal(requests.length, 1);

  awards = [latest];
  position = { ...position, rank: 187, points: 312 };
  refreshKey += 300_000;
  await act(async () => tab('Overview').props.onPress());
  assert.ok(text().includes(latest.eventName));
  assert.ok(text().includes('312'));
  assert.ok(text().includes('#187'));
  assert.ok(!text().includes('#1043'));
  assert.ok(!viewAll());
  assert.equal(requests.length, 2);
  await act(async () => tab('Rankings').props.onPress());
  const expand = profile.root.findAllByType('Pressable').find(node => node.props.accessibilityState?.expanded === false);
  await act(async () => expand.props.onPress());
  const expanded = text();
  assert.equal(expanded.filter(value => value === '#187').length, 2);
  assert.ok(expanded.includes('312 pts'));
  assert.ok(expanded.includes('+300 pts'));
  const results = expanded.slice(expanded.indexOf('TOURNAMENT RESULTS') + 1, expanded.indexOf('Done'));
  assert.deepEqual(results, ['The Invitational', '19/12/2026 · Intermediate · Place 1', '+300 PTS',
    'Super Finals', '05/12/2026 · Place 13', '+12 PTS']);
  await act(async () => tab('Gallery').props.onPress());
  assert.ok(text().includes('312'));
  awards = [];
  position = null;
  refreshKey += 300_000;
  await act(async () => tab('Overview').props.onPress());
  assert.ok(text().includes('12'));
  assert.ok(!text().includes('312'));
  assert.ok(!text().includes(latest.eventName));
  assert.ok(text().includes('#1043'));
  let finish;
  position = new Promise(resolve => { finish = resolve; });
  refreshKey += 300_000;
  await act(async () => tab('Gallery').props.onPress());
  reviewed = { men: { edition, row: { playerId: '42', rank: 91, points: 515 } } };
  refreshKey += 300_000;
  await act(async () => tab('Overview').props.onPress());
  await act(async () => finish({ playerId: '42', edition, category: 'men', rank: 187, points: 312 }));
  assert.ok(text().includes('#91'));
  assert.ok(text().includes('515'));
  reviewed.men.row = null;
  refreshKey += 300_000;
  await act(async () => tab('Rankings').props.onPress());
  assert.ok(text().includes('Unranked'));
  assert.ok(!text().includes('#1043'));
  assert.equal(positions.length, 4);
 } finally {
  if (profile) await act(async () => profile.unmount());
  global.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
 }
});
test('directory reads only public columns and loads beyond the Supabase row cap', async () => {
 const ranges = []; const fields = [];
 const api = load('src/lib/players.ts', { '@/lib/supabase': { supabase: { from(table) {
  assert.equal(table,'players_public');
  const q = { select(value) { fields.push(value); return q; }, order() { return q; }, async range(from,to) { ranges.push([from,to]); return {data: from === 0 ? Array.from({length:1000},(_,id)=>({id,name:'Player'})) : [{id:1000,name:'Last player'}]}; }}; return q;
 } } } });
 const rows = await api.fetchDirectory(); assert.equal(rows.length,1001); assert.equal(rows.at(-1).id,'1000'); assert.deepEqual(ranges,[[0,999],[1000,1999]]); assert.ok(fields.every(s=>!s.includes('*') && !s.includes('email') && !s.includes('contact')));
});
test('a failed directory page is surfaced instead of returning an incomplete list', async () => {
 const api = load('src/lib/players.ts', {'@/lib/supabase':{supabase:{from(){const q={select(){return q},order(){return q},range:async()=>({error:new Error('offline')})};return q;}}}});
 await assert.rejects(api.fetchDirectory(),/offline/);
});
test('player website links open the native directory or selected profile', async () => {
 const routes=[], browsers=[];
 const api=load('src/lib/site.ts',{'expo-router':{router:{push:route=>routes.push(route)}},'expo-web-browser':{openBrowserAsync:url=>browsers.push(url),WebBrowserPresentationStyle:{AUTOMATIC:0}}});
 await api.openSitePath('/players'); await api.openSitePath('/players?id=42');
 assert.equal(routes[0],'/players');assert.equal(routes[1].pathname,'/players/[id]');assert.equal(routes[1].params.id,'42');assert.equal(browsers.length,0);
 await api.openSitePath('/players',{forceBrowser:true});assert.equal(browsers.length,1);
});
test('profile loads the selected public ID and normalizes optional detail data', async () => {
 let selected;
 const api=load('src/lib/players.ts',{'@/lib/supabase':{supabase:{from(table){assert.equal(table,'players_public');const q={select(fields){assert.ok(!fields.includes('email'));assert.ok(fields.includes('court_side,playing_hand'));return q},eq(field,id){selected=[field,id];return q},maybeSingle:async()=>({data:{id:42,name:'Player',court_side:'either',playing_hand:'left',rankings:null,sponsors:'A, B',additional_images:'["https://example.com/photo.jpg","javascript:bad"]'}})};return q;}}}});
 const player=await api.fetchPublicPlayer('42'); assert.deepEqual(selected,['id','42']);assert.equal(player.id,'42');assert.equal(player.rankings.length,0);assert.equal(player.sponsors.length,2);assert.equal(player.additional_images.length,1);
 assert.equal(player.court_side,'either');assert.equal(player.playing_hand,'left');
 await assert.rejects(api.fetchPublicPlayer('invalid'),/Player not found/);
});
test('points gains retain signs and missing values are not invented', () => {
 assert.equal(players.pointsGain(234), '+234 PTS');
 assert.equal(players.pointsGain(-12), '-12 PTS');
 assert.equal(players.pointsGain(0), '0 PTS');
 assert.equal(players.pointsGain(null), '—');
});
test('Form accepts published wins and losses and rejects placeholder text', () => {
 assert.deepEqual(Array.from(players.playerForm('W / L W unknown L W L')), ['W','L','W','L','W']);
 assert.equal(players.playerForm(null).length, 0);
});
test('Instagram handles and links resolve only to Instagram profiles', () => {
 assert.equal(players.instagramUrl('@brad.elin'), 'https://www.instagram.com/brad.elin/');
 assert.equal(players.instagramUrl('https://instagram.com/brad/'), 'https://www.instagram.com/brad/');
 assert.equal(players.instagramUrl(null), null);
 assert.equal(players.instagramUrl('https://instagram.com.evil.example/brad'), null);
 assert.equal(players.instagramUrl('javascript:alert(1)'), null);
});

test('4M matches on public and own profiles include unlinked players and survive late history', async () => {
 const match = { id: '00265c32-e2e1-41b5-a709-5cebe91ae108', eventId: '9', eventName: 'Cup',
  divisionName: 'Intermediate', roundLabel: 'Final', playedAt: '2026-12-19T11:00:00Z',
  teamOne: ['A','B'], teamTwo: ['C','D'], playerTeam: 2, winnerTeam: 2, retired: false, sets: [[2,6]], resultSummary: null };
 const reader = load('src/lib/player-completed-matches.ts', {});
 const saved = { MatchId: 15, Info: { EventName: 'Old tournament', Date: '2026-12-05' } };
 let finish, requested = 0;
 const legacy = new Promise(resolve => { finish = resolve; });
 const api = load('src/lib/profile-matches.ts', {
  './player-completed-matches': reader,
  './supabase': { supabase: { rpc: (name, params) => {
   assert.equal(name,'get_public_player_competition_results');
   assert.equal(params.p_player_id,'42');
   return { data: { playerId: '42', matches: [match] } };
  } } },
  './matches': { parseMatchDate: v => new Date(v), fetchPlayerMatches: () => { requested++; return legacy; } },
 });
 let result;
 await api.publicHistory({ id: '42' }, rows => { result = rows; });
 assert.equal(requested, 0);
 assert.equal(result.past.length, 1);
 const row = result.past[0];
 assert.equal(row.Info.NativeRoundLabel,'Final');
 assert.equal(row.Info.IsWinner,true);
 assert.equal(row.Score.Score[0].Score2,6);
 const own = await api.ownHistory(42,Promise.resolve([saved,row]));
 assert.equal(own.length,2);
 assert.equal(own[0].MatchId, match.id);
 assert.equal((await api.ownHistory(42,Promise.reject(Error('Offline'))))[0].MatchId,match.id);
 result = null;
 const both = api.publicHistory({ id: '42', rankedin_id: 'R000000042' }, rows => { result = rows; });
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(result.past[0].MatchId,match.id);
 finish({ upcoming: [], past: [saved] });
 await both;
 assert.deepEqual(Array.from(result.past, m => m.MatchId),[match.id,15]);
});

test('signed-in Home and Profile rebuild a single award from the independent ranking details', async () => {
 const date = new Date(Date.now()+7200000).toISOString().slice(0,10);
 const row = { org:'SAPA',age_group:'Men-Main',points:'12',rank:'1043',details:[{name:'Open',points:12}] };
 const player = { id:42, gender:'Male', rankings:[row], points:312 };
 const q = { select(){return this}, ilike(){return this}, maybeSingle:async () => ({data:player}) };
 let edition = null, position = null, positionReads = 0;
 const home = load('src/lib/home.ts',{
  '@/lib/supabase': {supabase:{from:()=>q,rpc:async (name, args) => {
   if (name === 'get_public_native_sapa_main_ranking_player') return {data: edition};
   if (name === 'get_public_sapa_profile_position') {
    assert.equal(args.p_player_id, '42');
    assert.equal(args.p_category, 'men');
    positionReads++;
    return {data: position};
   }
   return {data: [{date,points:300,eventName:'Cup',eventId:'5',divisionId:'6',position:'1st',division:'Open'}]};
  }}},
  './profile-points': {profileRanking},
  './website/sapa-event-points':load('src/lib/website/sapa-event-points.ts',{}),
 });
 const profile = await home.fetchPlayer('player@example.com',true);
 assert.equal(profile.rank_label,'1043');
 assert.equal(profile.points,312);
 assert.equal(profile.rankings[0].points,312);
 assert.equal(profile.rankings[0].details.length,2);
 assert.equal(row.points,'12');
 const dateOfEdition = '2026-12-20';
 position = { playerId: '42', rank: 187, points: 312, edition: dateOfEdition, category: 'men' };
 player.rankings=JSON.stringify([row]);
 const recalculated = await home.fetchPlayer('player@example.com',true);
 assert.equal(recalculated.rank_label,'187');
 assert.equal(recalculated.rankings[0].rank,187);
 assert.equal(recalculated.rankings[0].details.length,2);
 assert.equal(recalculated.points,312);
 assert.equal(positionReads,2);
 edition = { men: { edition: dateOfEdition, row: { playerId: '42', rank: 400, points: 310 } }, women: null };
 const ranked = await home.fetchPlayer('player@example.com',true);
 assert.equal(ranked.rank_label, '400');
 assert.equal(ranked.points, 310);
 assert.equal(positionReads,2);
 edition.men.row = null;
 assert.equal((await home.fetchPlayer('player@example.com',true)).rank_label,null);
 assert.equal(positionReads,2);
 edition = null;
 position = { ...position, playerId: '43' };
 assert.equal((await home.fetchPlayer('player@example.com',true)).rank_label,'1043');
 player.rankings=[];
 player.points=300;
 const unranked = await home.fetchPlayer('player@example.com',true);
 assert.equal(unranked.points,300);
 assert.equal(unranked.rank_label,null);
 position = { ...position, playerId: '42', rank: 200, points: 300 };
 const newcomer = await home.fetchPlayer('player@example.com',true);
 assert.equal(newcomer.rank_label,'200');
 assert.equal(newcomer.points,300);
 assert.equal(newcomer.sapa_main_label,'SAPA Men-Main');
});

test('native career totals are independent of the capped results list', async () => {
 const { readPlayerNativeCareer } = load('src/lib/player-completed-matches.ts', {});
 const career = { wins: 19, losses: 6, lastFive: ['W', 'L', 'W', 'W', 'W'],
  playedAt: '2026-12-19T20:00:00Z', oldestRecentAt: '2026-12-19T15:00:00Z' };
 const read = (reply) => readPlayerNativeCareer({ rpc(name, args) {
  assert.equal(name, 'get_public_player_competition_results');
  assert.equal(args.p_player_id, '42');
  return { data: { playerId: '42', matches: [], ...reply } };
 } }, 42);
 assert.equal((await read({ career })).wins, 19);
 assert.equal(await read({}), null);
 await assert.rejects(read({ career: { ...career, wins: -1 } }), /Invalid 4M career record/);
});
