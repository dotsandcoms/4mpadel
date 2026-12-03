const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
function load(file, env = {}) { const mod={exports:{}}; vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:mod,exports:mod.exports,require:()=>({}),...env});return mod.exports; }
const hub=load('src/lib/player-hub.ts');
const local=(id,category,rank)=>hub.localHubPlayer({id:String(id),name:`Player ${id}`,category,rank_label:String(rank),image_url:null,points:100,home_club:'Club'});

function followLayoutComponents() {
 const modules = {
  'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable' },
  '@/theme/tokens': { lightBrand: {} },
  '@/components/home-action': { HomeAction: 'HomeAction' },
  '@/components/home-feed': { FeedPortrait: 'FeedPortrait' },
  './home-action.types': { homeIcons: { followed: { ios: 'heart.fill' }, following: { ios: 'heart' } } },
  '@expo/ui/swift-ui': Object.fromEntries(['Host', 'Button', 'HStack', 'VStack', 'Image', 'Text'].map(name => [name, name])),
  '@expo/ui/swift-ui/modifiers': new Proxy({}, { get: (_, name) => name === 'shapes' ? new Proxy({}, { get: (_, shape) => () => ({ shape }) }) : value => ({ name, value }) }),
 };
 const read = file => {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: name => modules[name] });
  return mod.exports;
 };
 const action = read('src/components/players/player-follow-action.tsx');
 modules['@/components/players/player-follow-action'] = action;
 return { ...action, ...read('src/components/rankings/local-ranking-row.tsx'), ...read('src/components/home-action.ios.tsx') };
}
test('follow controls keep the same frame while loading, following, saving and returning to Follow', () => {
 const { PlayerFollowAction, HomeAction } = followLayoutComponents();
 let pressed = 0;
 const frames = [];
 for (const state of [{ pending: true, pendingLabel: 'Loading…' }, {}, { following: true }, { following: true, pending: true }, {}]) {
  const action = PlayerFollowAction({ name: 'Test Player', following: false, onPress: () => pressed++, ...state });
  frames.push(JSON.stringify(action.props.style));
  const control = action.props.children;
  assert.equal(control.props.disabled, !!state.pending);
  assert.match(control.props.accessibilityLabel, /Test Player/);
  const native = HomeAction(control.props);
  assert.equal(native.props.matchContents, false, 'follow labels must not trigger a delayed intrinsic width measurement');
  assert.equal(native.props.style.width, '100%');
  if (!state.pending) control.props.onPress();
 }
 assert.equal(new Set(frames).size, 1);
 assert.equal(pressed, 3);
});
test('ranking rows reserve the follow space before a player profile becomes available', () => {
 const { LocalRankingRow, PlayerFollowAction } = followLayoutComponents();
 const player = { id: 'r1', name: 'Test Player', rank: 1, points: 1200, change: 0 };
 for (const iconOnlyFollow of [false, true]) {
  let opened = 0;
  const initial = LocalRankingRow({ player, rankingLabel: 'SAPA', onPress: () => opened++, iconOnlyFollow });
  const action = PlayerFollowAction({ name: player.name, following: true, iconOnly: iconOnlyFollow, onPress() {} });
  const loaded = LocalRankingRow({ player: { ...player, profile: { id: '407' } }, rankingLabel: 'SAPA', onPress() {}, follow: action, iconOnlyFollow });
  const slot = tree => tree.props.children.at(-1);
  assert.equal(JSON.stringify(slot(initial).props.style), JSON.stringify(slot(loaded).props.style));
  assert.equal(slot(initial).props.style.width, action.props.style.width);
  initial.props.children[0].props.onPress(); assert.equal(opened, 1);
 }
});

test('reopening the FIP Players shortcut restores Discover and clears the previous directory filters', () => {
 const values = [], dependencies = []; let effects = [], effectIndex = 0, cursor = 0, mounted = false, focus = [];
 let params = { view: 'Discover', source: 'pro', query: '', gender: 'all' };
 const router = { replace() {} };
 const state = { locals: [], fipLinks: [], ids: [], isFollowing: () => false, pro: { rankings: { data: null }, follows: [], userId: null } };
 const modules = {
  react: {
   useState(initial) { const i = cursor++; if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial; return [values[i], value => { values[i] = typeof value === 'function' ? value(values[i]) : value; }]; },
   useRef(initial) { const i = cursor++; if (!(i in values)) values[i] = { current: initial }; return values[i]; },
   useMemo: fn => fn(), useCallback: fn => fn,
   useEffect(fn, deps) { const i = effectIndex++; if (!dependencies[i] || deps.some((value, j) => value !== dependencies[i][j])) effects.push(fn); dependencies[i] = deps; },
  },
  'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  'react-native': { ...Object.fromEntries(['View', 'Text', 'TextInput', 'Pressable', 'FlatList', 'Modal', 'ActivityIndicator'].map(name => [name, name])), Platform: { OS: 'ios' } },
  'expo-router': { useRouter: () => router, useLocalSearchParams: () => params, useFocusEffect: fn => focus.push(fn) },
  'expo-router/react-navigation': { useRoute: () => ({ params }) },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0 }) },
  '@/hooks/use-player-hub': { usePlayerHub: () => state },
  '@/hooks/use-tab-scene-padding': { useTabScenePadding: () => 0 },
  '@/hooks/use-analytics-search': { useAnalyticsSearch() {} },
  '@/lib/analytics': { trackEvent() {} }, '@/lib/player-hub': hub,
  '@/theme/tokens': { lightBrand: {} },
 };
 const exports = {};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/components/players/player-hub.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText,
  { exports, require: name => modules[name] || new Proxy({}, { get: (_, key) => key }), setTimeout, clearTimeout });
 function render() {
  cursor = 0; effectIndex = 0; focus = []; effects = []; const tree = exports.default();
  effects.forEach(fn => fn());
  if (!mounted) { mounted = true; focus.forEach(fn => fn()); }
  return tree;
 }
 function find(tree, label) {
  if (!tree || typeof tree !== 'object') return;
  if (Array.isArray(tree)) return tree.map(child => find(child, label)).find(Boolean);
  if (tree.props?.label === label || tree.props?.accessibilityLabel === label) return tree;
  return find(tree.props?.children, label);
 }
 render();
 let tree = render();
 assert.equal(find(tree, 'Player directory').props.value, 'pro');
 find(tree, 'Players view').props.onChange('Rankings'); tree = render();
 find(tree, 'Player directory').props.onChange('4m'); tree = render();
 find(tree, 'Player category').props.onChange('women');
 find(tree, 'Search players').props.onChangeText('Sam');
 find(tree, 'Players view').props.onChange('Following'); tree = render();
 assert.equal(find(tree, 'Players view').props.value, 'Following');
 assert.equal(find(tree, 'Player directory').props.value, '4m');
 // Returning from a profile preserves the current filters.
 focus.forEach(fn => fn()); tree = render();
 assert.equal(find(tree, 'Players view').props.value, 'Following');
 assert.equal(find(tree, 'Player directory').props.value, '4m');
 // An explicit shortcut navigation delivers fresh route params with the same values.
 params = { ...params }; render(); tree = render();
 assert.equal(find(tree, 'Players view').props.value, 'Discover');
 assert.equal(find(tree, 'Player directory').props.value, 'pro');
 assert.equal(find(tree, 'Player category').props.value, 'all');
 assert.equal(find(tree, 'Search players').props.value, '');
});

test('ranking updates require a known nonzero rank change, regardless of points changes',()=>{
 for(const player of [{},{rankChange:null},{rankChange:0,pointsChange:0},{rankChange:NaN},{pointsChange:Infinity},{rankChange:0,pointsChange:40},{pointsChange:-20}])assert.equal(hub.hasRankingUpdate(player),false);
 for(const player of [{rankChange:3},{rankChange:-2},{rankChange:2,pointsChange:0}])assert.equal(hub.hasRankingUpdate(player),true);
});
test('local ranking updates exclude unchanged standings and apply follows and gender before the limit',()=>{
 const rows=Array.from({length:8},(_,i)=>({...local(i+1,'Men',i+1),rankChange:i===0?0:i===1?null:i}));
 rows.push({...local(99,'Women',1),rankChange:20});
 rows.push({...local(100,'Men','Unranked'),rankChange:30});
 const followed=p=>['1','2','3','4','5','6','7'].includes(p.id);
 assert.deepEqual(Array.from(hub.localRankingUpdates(rows,'men',followed),p=>p.id),['7','6','5','4']);
 assert.deepEqual(Array.from(hub.localRankingUpdates(rows,'women',null),p=>p.id),['99']);
 assert.equal(hub.localRankingUpdates(rows,'women',followed).length,0);
 assert.equal(hub.localRankingUpdates(rows.slice(0,2),null,null).length,0);
});
test('local and pro numeric IDs remain distinct in a mixed follow list',()=>{
 const a=local(1,'Men',1),b=hub.proHubPlayer({id:1,name:'Pro',category:'men',rank:1,points:5});
 assert.notEqual(a.key,b.key);assert.equal(new Map([a,b].map(p=>[p.key,p])).size,2);
});
test('top 20 respects gender and official rank instead of cross-category points',()=>{
 const rows=Array.from({length:30},(_,i)=>local(i+1,'Men',30-i)); rows.push(local(99,'Women',1));rows.push(local(100,'Men','Unranked'));
 const top=hub.topLocalPlayers(rows,'men');assert.equal(top.length,20);assert.equal(top[0].rank,1);assert.equal(top[19].rank,20);
 assert.equal(hub.topLocalPlayers(rows,'women')[0].id,'99');
});
test('gender classification does not treat women as men; search ignores accents',()=>{
 const women=local(1,"Women's Open",1);women.name='Delfina Bréa';assert.equal(women.gender,'women');
 assert.equal(hub.filterHubPlayers([women],'brea','all','women').length,1);
 assert.equal(hub.filterHubPlayers([women],'','pro','women').length,0);
});
test('search proxy authenticates, paginates beyond 50 and caches identical reads',async()=>{
 let handler,user={id:'u1'},calls=0,lastUrl;
 load('supabase/functions/player-search/index.ts',{Deno:{env:{get:k=>k},serve:fn=>handler=fn},require:()=>({createClient:()=>({auth:{getUser:async()=>({data:{user}})}})}),Response,URL,AbortSignal,Map,Date,fetch:async url=>{calls++;lastUrl=String(url);return new Response(JSON.stringify({data:[{id:1422,name:'Alonso Villavicencio',category:'men',ranking:459,points:50}],meta:{last_page:3,total:120}}));}});
 const req=body=>({method:'POST',headers:new Headers(),json:async()=>body});
 let res=await handler(req({query:'Alonso',page:2,category:'men'}));assert.equal(res.status,200);let body=await res.json();assert.equal(body.players[0].rank,459);assert.equal(body.hasMore,true);assert.match(lastUrl,/page=2/);assert.match(lastUrl,/name=Alonso/);
 res=await handler(req({query:'Alonso',page:2,category:'men'}));assert.equal(res.status,200);assert.equal(calls,1);
 user=null;assert.equal((await handler(req({query:'Alonso'}))).status,401);
 user={id:'u2'};assert.equal((await handler(req({page:-1}))).status,400);
 assert.equal((await handler(req({id:'https://evil.example'}))).status,400);
});
test('player detail accepts the provider’s direct player response',async()=>{
 let handler;
 load('supabase/functions/player-search/index.ts',{Deno:{env:{get:k=>k},serve:fn=>handler=fn},require:()=>({createClient:()=>({auth:{getUser:async()=>({data:{user:{id:'detail-user'}}})}})}),Response,URL,AbortSignal,Map,Date,fetch:async url=>{
   assert.match(String(url),/\/api\/players\/398$/);
   return Response.json({id:398,name:'Alejandra Alonso De Villa',category:'women',ranking:14,points:4000});
 }});
 const res=await handler({method:'POST',headers:new Headers(),json:async()=>({id:398})});
 assert.equal(res.status,200);
 const body=await res.json();assert.equal(body.players[0].name,'Alejandra Alonso De Villa');assert.equal(body.hasMore,false);
});

test('missing PadelAPI player is offered from a matching official FIP profile without inventing a rank',async()=>{
 let handler, calls=[];
 load('supabase/functions/player-search/index.ts',{Deno:{env:{get:k=>k},serve:fn=>handler=fn},require:()=>({createClient:()=>({auth:{getUser:async()=>({data:{user:{id:'official-user'}}})}})}),Response,URL,AbortSignal,Map,Date,fetch:async url=>{
   calls.push(String(url));
   if (String(url).includes('padelapi.org')) return Response.json({data:[],meta:{total:0,last_page:1}});
   return new Response('<title>Mark Stillerman Official Profile 2026 | Padel FIP</title><span class="player__number"></span><div role="tabpanel" class="tab__content activeContent" data-trim="premier-padel"><div class="tab__row tab__career"><p class="tab__title">Best Rank</p><span class="tab__value">1232</span></div></div><div role="tabpanel" class="tab__content" data-trim="fip-tour"><div class="tab__row tab__career"><p class="tab__title">Best Rank</p><span class="tab__value">2</span></div></div>',{headers:{'content-type':'text/html'}});
 }});
 const res=await handler({method:'POST',headers:new Headers(),json:async()=>({query:'Mark Stillerman'})});
 const body=await res.json();
 assert.equal(res.status,200);assert.equal(body.players.length,0);
 assert.equal(body.officialProfiles[0].url,'https://www.padelfip.com/player/mark-stillerman/');
 assert.equal(body.officialProfiles[0].name,'Mark Stillerman');
 assert.equal(body.officialProfiles[0].rank,null);
 assert.equal(body.officialProfiles[0].premierBestRank,1232);
 assert.equal(calls.length,2);
});

test('official FIP URL lookup checks the exact host and page title',async()=>{
 let handler, calls=0;
 load('supabase/functions/player-search/index.ts',{Deno:{env:{get:k=>k},serve:fn=>handler=fn},require:()=>({createClient:()=>({auth:{getUser:async()=>({data:{user:{id:'url-user'}}})}})}),Response,URL,AbortSignal,Map,Date,fetch:async()=>{calls++;return new Response('<title>Mark Stillerman Official Profile 2026 | Padel FIP</title>',{headers:{'content-type':'text/html'}});}});
 const req=fipUrl=>({method:'POST',headers:new Headers(),json:async()=>({fipUrl})});
 assert.equal((await handler(req('https://www.padelfip.com.evil.example/player/mark-stillerman/'))).status,400);
 assert.equal(calls,0);
 const response=await handler(req('https://www.padelfip.com/player/mark-stillerman/'));
 assert.equal(response.status,200);
 assert.equal((await response.json()).officialProfile.name,'Mark Stillerman');
});

test('official current FIP rank is separate from Premier Padel career best',async()=>{
 let handler;
 load('supabase/functions/player-search/index.ts',{Deno:{env:{get:k=>k},serve:fn=>handler=fn},require:()=>({createClient:()=>({auth:{getUser:async()=>({data:{user:{id:'rank-user'}}})}})}),Response,URL,AbortSignal,Map,Date,fetch:async()=>new Response('<title>Example Player Official Profile 2026 | Padel FIP</title><span class="player__number">725</span><div role="tabpanel" class="tab__content activeContent" data-trim="premier-padel"><div class="tab__row tab__career"><p class="tab__title">Best Rank</p><span class="tab__value">1232</span></div></div>',{headers:{'content-type':'text/html'}})});
 const response=await handler({method:'POST',headers:new Headers(),json:async()=>({fipUrl:'https://www.padelfip.com/player/example-player/'})});
 const {officialProfile}=await response.json();
 assert.equal(officialProfile.rank,725);
 assert.equal(officialProfile.premierBestRank,1232);
});

test('featured local ranks use national category and stable identity, not profile age-group rank',()=>{
 const players=[{id:'1',name:'Aidan',rankedin_id:'rk1',category:'Men Over 35',rank_label:'1',points:999},{id:'2',name:'Adam',rankedin_id:'rk2',category:'Men',rank_label:'1',points:1000},{id:'3',name:'Unlinked',category:'Men',rank_label:'1'}];
 const rows=hub.rankedLocalPlayers(players,[{rankedinId:'rk1',name:'Aidan',rank:6,points:7672},{rankedinId:'rk2',name:'Adam',rank:1,points:12620}],[]);
 assert.equal(rows[0].rank,6);assert.equal(rows[0].points,7672);assert.equal(rows[2].rank,null);
 assert.equal(hub.topLocalPlayers(rows,'men')[0].id,'2');
 const duplicate=[{id:'3',name:'Same name'},{id:'4',name:'Same name'}];
 assert.ok(hub.rankedLocalPlayers(duplicate,[{name:'Same name',rank:1,points:1}],[]).every(p=>p.rank===null));
});

test('Spotlight uses exact unique IDs on a verified edition and suppresses unknown movement', () => {
 const row = { rank: 1, name: 'Shared Name', rankedinId: 'R19', edition: '2026-11-30', points: 90, change: 0, changeKnown: false };
 const profile = { id: '223', name: 'Profile display name differs', rankedin_id: 'r19', category: 'Men' };
 const unlinked = { id: '224', name: row.name, category: 'Men' };
 const rows = hub.rankedLocalPlayers([profile, unlinked], [row], []);
 assert.equal(rows[0].rank, 1);
 assert.equal(rows[0].rankChange, null);
 assert.equal(rows[1].rank, null);
 assert.ok(hub.rankedLocalPlayers([profile, { ...unlinked, rankedin_id: 'R19' }], [row], []).every(player => player.rank === null));
 assert.equal(hub.rankedLocalPlayers([profile], [{ ...row, changeKnown: true }], [])[0].rankChange, 0);
});

test('Spotlight joins official 4M standings by exact ID with no provider account', () => {
 const sameName = { name: 'Same name', category: 'Women', rankedin_id: null };
 const native = { localPlayerId: '2', name: 'Same name', rank: 4, points: 200, change: -2,
  changeKnown: true, edition: '2026-11-30' };
 const [different, exact] = hub.rankedLocalPlayers([{ ...sameName, id: '1' }, { ...sameName, id: '2' }], [], [native]);
 assert.equal(different.rank, null);
 assert.equal(exact.rank, 4);
 assert.equal(exact.points, 200);
 assert.equal(exact.rankChange, -2);
});

test('a player listed in both national tables keeps the rank from their profile category',()=>{
 const directory=[
  {id:'403',name:'Debbie van Aswegen',rankedin_id:'R000337233',category:'Ladies Open (Pro/Elite)'},
  {id:'404',name:'Mikayla Plitt',rankedin_id:'R000050565',category:'Ladies Open (Pro/Elite)'},
  {id:'405',name:'Linge Steenkamp',rankedin_id:'R000335193',category:'Ladies Open (Pro/Elite)'},
  {id:'406',name:'Men Player',rankedin_id:'men-id',category:'Men Over 35'},
 ];
 const men=[{rankedinId:'R000050565',name:'Mikayla Plitt',rank:818,points:23.667,change:-9},{rankedinId:'men-id',name:'Men Player',rank:2,points:9000,change:3}];
 const women=[
  {rankedinId:'R000337233',name:'Debbie Van Aswegen',rank:1,points:12860,change:0},
  {rankedinId:'R000050565',name:'Mikayla Plitt',rank:2,points:10444,change:1},
  {rankedinId:'R000335193',name:'Linge Steenkamp',rank:3,points:10228,change:-1},
  {rankedinId:'men-id',name:'Men Player',rank:500,points:10,change:-5},
 ];
 const rows=hub.rankedLocalPlayers(directory,men,women);
 assert.deepEqual(Array.from(hub.topLocalPlayers(rows,'women'),p=>p.rank),[1,2,3]);
 const mikayla=rows.find(p=>p.id==='404');
 assert.equal(mikayla.rank,2);assert.equal(mikayla.points,10444);assert.equal(mikayla.rankChange,1);
 assert.equal(mikayla.gender,'women');assert.equal(mikayla.key,'4m:404');
 assert.equal(rows[3].rank,2);assert.equal(rows[3].points,9000);assert.equal(rows[3].rankChange,3);
});

test('category matching preserves conservative identity and ambiguity checks',()=>{
 const women=[{rankedinId:'women-id',name:'Shared Name',rank:2,points:100,change:1}];
 const men=[{rankedinId:'men-id',name:'Shared Name',rank:500,points:5,change:-2}];
 const profile={id:'1',name:'Shared Name',category:'Ladies Open (Pro/Elite)'};
 assert.equal(hub.rankedLocalPlayers([profile],men,women)[0].rank,2);
 assert.equal(hub.rankedLocalPlayers([{...profile,rankedin_id:'different-id'}],men,women)[0].rank,null);
 assert.equal(hub.rankedLocalPlayers([{...profile,category:null}],men,women)[0].rank,null);
 assert.equal(hub.rankedLocalPlayers([profile],men,[])[0].rank,null);
 assert.equal(hub.rankedLocalPlayers([{...profile,rankedin_id:'women-id'}],men,[...women,...women])[0].rank,null);
 assert.equal(hub.rankedLocalPlayers([{...profile,category:null,rankedin_id:'women-id'}],men,women)[0].rank,2);
 assert.ok(hub.rankedLocalPlayers([profile,{...profile,id:'2'}],men,women).every(p=>p.rank===null));
});

test('Home offers local suggestions when only Pro players are followed',()=>{
 const suggestions=[local(1,'Men',1),local(2,'Women',2)];
 const result=hub.homePlayerSelection(true,[],suggestions);
 assert.equal(result.showingFollowed,false);
 assert.deepEqual(result.players,suggestions);
});
test('Home preserves matching follows, including unranked players, and Tour discovery',()=>{
 const followed=[local(3,'Men','Unranked')], suggestions=[local(1,'Men',1)];
 const result=hub.homePlayerSelection(true,followed,suggestions);
 assert.equal(result.showingFollowed,true);assert.deepEqual(result.players,followed);
 assert.deepEqual(hub.homePlayerSelection(false,followed,suggestions).players,suggestions);
});

test('a requested FIP link adds a labelled rank to the editable 4M card without hiding the official FIP card',()=>{
 const localPlayer=local(401,'Men',2);
 const fip=hub.proHubPlayer({id:725,name:'Luan Krige',category:'men',rank:725,points:100});
 const link={local_player_id:401,fip_player_id:725,fip_player_name:'Luan Krige',fip_category:'men',fip_rank:725,status:'pending'};
 const result=hub.mergeLinkedPlayers([localPlayer],[fip],[link]);
 assert.equal(result.locals[0].key,'4m:401');
 assert.equal(hub.playerRankLabel(result.locals[0]),'SAPA #2 · FIP #725');
 assert.equal(result.locals[0].fipUnverified,true);
 assert.equal(result.pros.length,1);
 assert.equal(hub.filterHubPlayers(result.locals,'Luan','pro','men').length,1);
});

test('a verified FIP link makes the 4M profile the only card for that player',()=>{
 const localPlayer=local(401,'Men',2);
 const fip=hub.proHubPlayer({id:725,name:'Luan Krige',category:'men',rank:725,points:100});
 const result=hub.mergeLinkedPlayers([localPlayer],[fip],[{local_player_id:401,fip_player_id:725,fip_player_name:'Luan Krige',fip_category:'men',fip_rank:725,status:'verified'}]);
 assert.equal(result.pros.length,0);
 assert.equal(result.locals[0].fipUnverified,false);
});

test('official FIP URL without PadelAPI ID remains a searchable unverified 4M card',()=>{
 const linked=hub.mergeLinkedPlayers([local(401,'Men',2)],[],[{local_player_id:401,fip_player_id:null,fip_profile_url:'https://www.padelfip.com/player/mark-stillerman/',fip_player_name:'Mark Stillerman',fip_category:'men',fip_rank:null,status:'pending'}]);
 assert.equal(linked.locals[0].fipProfileUrl,'https://www.padelfip.com/player/mark-stillerman/');
 assert.equal(linked.locals[0].fipUnverified,true);
 assert.equal(hub.playerRankLabel(linked.locals[0]),'SAPA #2 · FIP rank not listed');
 assert.equal(hub.filterHubPlayers(linked.locals,'Mark','pro','men').length,1);
});

test('local ranking movements belong to the same matched national player and edition',()=>{
 const directory=[{id:'407',name:'Mark',rankedin_id:'R407',category:'Men',rank_label:'50',points:100,image_url:null}];
 const standings=[{rankedinId:'R407',name:'Mark',rank:33,points:1729,change:-4,changeKnown:true}];
 const player=hub.rankedLocalPlayers(directory,standings,[])[0];
 assert.equal(player.rank,33);assert.equal(player.points,1729);assert.equal(player.rankChange,-4);
 assert.equal(hub.rankedLocalPlayers(directory,[{...standings[0],change:0,changeKnown:false}],[])[0].rankChange,null);
 assert.equal(hub.rankedLocalPlayers(directory,[{...standings[0],rankedinId:'R999'}],[])[0].rankChange,null);
});
test('local country flags use declared nationalities and omit ambiguous or invalid values',()=>{
 assert.equal(hub.localPlayerCountryFlag(' South African '),'🇿🇦');assert.equal(hub.localPlayerCountryFlag('RSA'),'🇿🇦');assert.equal(hub.localPlayerCountryFlag('British'),'🇬🇧');
 assert.equal(hub.localPlayerCountryFlag('Argentina'),'🇦🇷');assert.equal(hub.localPlayerCountryFlag('South Africa / Portugal'),'');assert.equal(hub.localPlayerCountryFlag('1234567890'),'');
 assert.equal(hub.playerCountryFlag('SA'),'🇸🇦');
});

test('follower counts use the aggregate endpoint, including zero and numeric bigint responses', async () => {
 for (const data of [0, 1, 12000, '12000']) {
  const api = load('src/lib/player-hub.ts', { require: () => ({ supabase: { rpc: async (name, args) => {
   assert.equal(name, 'get_player_follower_count'); assert.equal(args.p_player_id, '407'); return { data, error: null };
  } } }) });
  assert.equal(await api.fetchLocalFollowerCount('407'), Number(data));
 }
});
test('follower count failures and invalid responses never become a false zero', async () => {
 for (const data of [null, undefined, '', ' ', -1, 1.2, 'not a count', {}, true, Number.MAX_SAFE_INTEGER + 1]) {
  const api = load('src/lib/player-hub.ts', { require: () => ({ supabase: { rpc: async () => ({ data, error: null }) } }) });
  await assert.rejects(api.fetchLocalFollowerCount('407'), /unavailable/);
 }
 const api = load('src/lib/player-hub.ts', { require: () => ({ supabase: { rpc: async () => ({ error: new Error('offline') }) } }) });
 await assert.rejects(api.fetchLocalFollowerCount('407'), /offline/);
 await assert.rejects(api.fetchLocalFollowerCount('invalid'), /Invalid player/);
});

function followerComponent() {
 const requests = [], values = [];
 let cursor = 0, dependencyKey, cleanup, effect;
 const modules = {
  react: {
   useState(initial) { const i = cursor++; if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial; return [values[i], value => { values[i] = value; }]; },
   useCallback(fn, deps) { const key = JSON.stringify(deps); return { fn, key }; },
  },
  'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' },
  'react-native': { Text: 'Text', Pressable: 'Pressable' }, '@/theme/tokens': { lightBrand: {} },
  '@expo/vector-icons': { Ionicons: 'Ionicons' },
  './player-follow-action': { PlayerFollowAction: 'PlayerFollowAction' },
  'expo-router': { useFocusEffect(callback) { if (callback.key !== dependencyKey) { dependencyKey = callback.key; effect = callback.fn; cleanup?.(); cleanup = effect(); } } },
  '@/lib/player-hub': { fetchLocalFollowerCount: id => new Promise((resolve, reject) => requests.push({ id, resolve, reject })) },
 };
 const exports = {};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/components/players/player-follower-count.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, { exports, require: name => modules[name] });
 return {
  requests,
  render(playerId = '407', refreshKey = 0, onPress) { cursor = 0; return exports.PlayerFollowerCount({ playerId, refreshKey, onPress }); },
  refocus() { cleanup?.(); cleanup = effect(); },
  flush: () => new Promise(resolve => setImmediate(resolve)),
 };
}
test('the profile displays zero, singular and plural counts and refreshes after following or returning', async () => {
 const h = followerComponent();
 assert.equal(h.render().props.accessibilityLabel, 'Loading follower count');
 h.requests[0].resolve(0); await h.flush();
 assert.equal(h.render().props.accessibilityLabel, '0 followers');
 h.render('407', 1); h.requests[1].resolve(1); await h.flush();
 assert.equal(h.render('407', 1).props.accessibilityLabel, '1 follower');
 h.refocus(); h.requests[2].resolve(2); await h.flush();
 assert.equal(h.render('407', 1).props.accessibilityLabel, '2 followers');
});
test('late requests cannot show another player’s count or replace a newer refresh', async () => {
 const h = followerComponent(); h.render('407');
 assert.equal(h.render('408').props.accessibilityLabel, 'Loading follower count');
 h.requests[1].resolve(7); await h.flush(); h.requests[0].resolve(99); await h.flush();
 assert.equal(h.render('408').props.accessibilityLabel, '7 followers');
 h.render('408', 1); h.render('408', 2);
 h.requests[3].resolve(8); await h.flush(); h.requests[2].resolve(6); await h.flush();
 assert.equal(h.render('408', 2).props.accessibilityLabel, '8 followers');
});
test('an unavailable count leaves the profile readable without claiming zero followers', async () => {
 const h = followerComponent(); h.render(); h.requests[0].reject(new Error('offline')); await h.flush();
 assert.equal(h.render().props.accessibilityLabel, 'Follower count unavailable');
});
test('the account follower count exposes an accessible button and opens the list when pressed', async () => {
 const h = followerComponent(); let opened = 0; const onPress = () => opened++;
 h.render('407', 0, onPress); h.requests[0].resolve(2); await h.flush();
 const button = h.render('407', 0, onPress);
 assert.equal(button.type, 'Pressable'); assert.equal(button.props.accessibilityRole, 'button');
 assert.equal(button.props.accessibilityLabel, '2 followers'); button.props.onPress(); assert.equal(opened, 1);
});
test('the follow control refreshes the count after successful follows and unfollows, and preserves it on failure', async () => {
 const values = []; let cursor = 0, mounted = false, changed = 0, fail = false;
 const modules = {
  react: {
   useState(initial) { const i = cursor++; if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial; return [values[i], value => { values[i] = value; }]; },
   useRef(initial) { const i = cursor++; if (!(i in values)) values[i] = { current: initial }; return values[i]; },
   useCallback: fn => fn,
  },
  'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', Alert: { alert() {} } },
  '@expo/vector-icons': { Ionicons: 'Ionicons' },
  './player-follow-action': { PlayerFollowAction: 'PlayerFollowAction' },
  'expo-router': { useRouter: () => ({}), useFocusEffect(fn) { if (!mounted) { mounted = true; fn(); } } },
  '@/lib/supabase': { supabase: { auth: {
   getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }),
   onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  } } },
  '@/lib/player-hub': { fetchLocalFollows: async () => [], setLocalFollow: async () => { if (fail) throw new Error('offline'); } },
 };
 const exports = {};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/components/players/local-follow-button.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, { exports, require: name => modules[name] });
 const render = () => { cursor = 0; return exports.LocalFollowButton({ playerId: '407', name: 'Player', onFollowChange: () => changed++ }).props.children[0]; };
 const flush = () => new Promise(resolve => setImmediate(resolve));
 render(); await flush();
 assert.equal(render().props.following, false);
 render().props.onPress(); await flush();
 assert.equal(render().props.following, true); assert.equal(changed, 1);
 render().props.onPress(); await flush();
 assert.equal(render().props.following, false); assert.equal(changed, 2);
 fail = true; render().props.onPress(); await flush();
 assert.equal(render().props.following, false); assert.equal(changed, 2);
});

test('Discovery shuffles the full Men, Women and FIP pools before limiting cards',()=>{
 const men=Array.from({length:50},(_,i)=>local(i+1,'Men',i+1)),women=Array.from({length:50},(_,i)=>local(i+101,'Women',i+1));
 const pros=Array.from({length:50},(_,i)=>hub.proHubPlayer({id:i+1,name:'FIP '+i,category:i%2?'women':'men',rank:i+1,points:500-i}));
 const all=[...men,...women,...pros],before=JSON.stringify(all);
 for(const [source,gender]of [['4m','men'],['4m','women'],['pro','all'],['pro','women']]){
  const first=hub.discoveryPlayers(all,source,gender,123),again=hub.discoveryPlayers([...all].reverse(),source,gender,123),other=hub.discoveryPlayers(all,source,gender,987);
  assert.equal(first.length,20);assert.equal(new Set(first.map(p=>p.key)).size,20);assert(first.every(p=>p.source===source&&(gender==='all'||p.gender===gender)));
  assert.deepEqual(Array.from(first,p=>p.key),Array.from(again,p=>p.key));assert.notDeepEqual(Array.from(first,p=>p.key),Array.from(other,p=>p.key));assert(first.some(p=>p.rank>20));
 }
 assert.equal(JSON.stringify(all),before);assert.deepEqual(Array.from(hub.topLocalPlayers(all,'men'),p=>p.rank),Array.from({length:20},(_,i)=>i+1));
});
