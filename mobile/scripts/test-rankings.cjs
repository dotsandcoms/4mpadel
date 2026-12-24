const test=require('node:test');const assert=require('node:assert/strict');const ts=require('typescript');const fs=require('node:fs');const vm=require('node:vm');
const compile = path => ts.transpileModule(fs.readFileSync(path, 'utf8'), {
 compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function loadMens40() {
 const module = { exports: {} };
 vm.runInNewContext(compile('src/lib/website/mens-40-rankings.ts'), { module, exports: module.exports });
 return module.exports;
}
function load(cache,live,calendar={data:[]},rpc){
 const local = loadMens40();
 const main = { exports: {} };
 vm.runInNewContext(compile('src/lib/sapa-main-ranking.ts'), { module: main, exports: main.exports });
 const module = { exports: {} };
 const query = { select(){return this}, eq(){return this}, async maybeSingle(){return {data:cache}} };
 const supabase = { from: table => table==='calendar' ? {select:async()=>calendar} : query, rpc: rpc ?? (async () => ({ error:{code:'PGRST202'} })) };
 vm.runInNewContext(compile('src/lib/rankings.ts'), {
  module, exports: module.exports, require: path => path === './website/mens-40-rankings' ? local : path === './sapa-main-ranking' ? main.exports : { supabase },
  fetch:live, AbortController, setTimeout, clearTimeout, Date,
 });
 return module.exports;
}
const fixture={Payload:[{Name:'One Player',Standing:19,StandingDiff:-2,Participant:{Id:1234},ParticipantPoints:{Points:2692}}]};
test('empty fresh cache does not hide live standings',async()=>{let calls=0;const api=load({payload:{Payload:[]},updated_at:new Date().toISOString()},async()=>{calls++;return{ok:true,json:async()=>fixture}});const rows=await api.fetchRankings(15809,api.categoriesFor(15809)[0]);assert.equal(calls,1);assert.equal(rows[0].rank,19);assert.equal(rows[0].change,-2);assert.equal(rows[0].participantId,'1234');});
test('malformed service response is an error, not an empty league',async()=>{const api=load(null,async()=>({ok:true,json:async()=>({error:'Unavailable'})}));await assert.rejects(api.fetchRankings(15809,api.categoriesFor(15809)[0]),/temporarily unavailable/);});
test('verified Grand Tour age groups differ from national main categories',()=>{const api=load(null,null);assert.equal(api.categoriesFor(16482)[0].age,2);assert.equal(api.categoriesFor(16482)[4].age,6);assert.equal(api.categoriesFor(15809)[1].age,83);assert.equal(api.categoriesFor(15809)[1].type,4);});

test('SAPA search includes the entire table, full names and exact linked profile names across refreshes', async () => {
 const base = Array.from({length:1044}, (_, i) => ({
  name:'Competitor ' + i, participantId:String(i+1), rank:i+1, points:2000-i,
 }));
 const player = {playerId:'55',rankedinId:'R555',participantId:'2045',name:'Zareef Minty',rank:1045,points:12};
 let rows = [...base, player], calls = 0;
 const api = load(null, async () => { throw Error('Unexpected provider lookup'); }, undefined, async (routine, args) => {
  assert.equal(routine, 'get_public_sapa_main_standings');
  assert.equal(args.p_category,'men');
  assert.equal(args.p_player_ids,undefined);
  calls++;
  return { data:{ category:'men',edition:'2026-12-21',publication:'calculated',rows } };
 });
 const read = () => api.fetchRankings(15809, api.categoriesFor(15809)[0]);
 const first = await read();
 assert.equal(api.searchRankings(first,'  mInTy ')[0].rank,1045);
 rows = [{...player, rank:129, points:512}];
 const refreshed = await read();
 assert.equal(calls,2);
 const [hit] = api.searchRankings(refreshed, 'Minty   Zareef');
 assert.equal(hit.rank,129);
 assert.equal(hit.points,512);
 assert.equal(hit.changeKnown,false);
 assert.equal(hit.participantId,'2045');
 const attached = api.attachRankingProfiles([{...hit,name:'Zareef'}], [{id:55,name:'Zareef Minty'}]);
 assert.equal(api.searchRankings(attached,'minty')[0].name,'Zareef Minty');
 const alias = api.attachRankingProfiles([hit], [{id:55,name:'Zareef Míntie'}]);
 assert.equal(api.searchRankings(alias,'mintie')[0].playerId,'55');
 assert.equal(api.searchRankings(alias,'minty')[0].playerId,'55');
 assert.equal(api.attachRankingProfiles([{...hit,playerId:undefined}], [{id:12,rankedin_id:'R555',name:hit.name}])[0].profile,undefined);
});

test('the mounted rankings list keeps the search and updates an open detail when points change', async () => {
 const React = require('react'), { act, create } = require('react-test-renderer');
 const api = load(null,null);
 let tick, mounted, offline = false;
 let player = {id:'4m:55',name:'Zareef Minty',rank:1045,points:12};
 const modules = {
  react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
  'expo-router': { useFocusEffect: callback => React.useEffect(callback,[callback]) },
  'react-native': Object.fromEntries(['View','Pressable','FlatList','Modal','ActivityIndicator','ScrollView'].map(key=>[key,key])),
  'react-native-safe-area-context': {useSafeAreaInsets:()=>({top:0,bottom:0})},
  '@/components/events/website-ui': {EventText:'Text',EventIcon:'Icon'},
  '@/components/rankings/ranking-details': {RankingDetails:'Details'},
  '@/components/rankings/local-ranking-row': {LocalRankingRow:'Row'},
  '@/hooks/use-tab-scene-padding': {useTabScenePadding:()=>0},
  '@/hooks/use-analytics-search': {useAnalyticsSearch(){}},
  '@/lib/website/mens-40-rankings': loadMens40(),
  '@/lib/foreground-task': {startForegroundTask(fn, interval) {
   assert.equal(interval,60000); tick=fn; void fn(); return () => {tick=null;};
  }},
  '@/lib/rankings': {...api,fetchRankingProfiles:async()=>[],fetchRankings:async()=>{
   if(offline) throw Error('offline');
   return [{id:'different',name:'Another Player',rank:1,points:900},player];
  }},
 };
 const exports = {};
 const fileName='src/components/rankings/local-rankings.tsx';
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(fileName,'utf8'), {
  fileName,compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022},
 }).outputText,{exports,require:name=>modules[name]||{}});
 const prior = globalThis.IS_REACT_ACT_ENVIRONMENT;
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 try {
  await act(async()=>{mounted=create(React.createElement(exports.LocalRankings,{embedded:true,query:'minty'}));});
  const list=()=>mounted.root.findByType('FlatList').props;
  assert.equal(list().data.length,1);
  assert.equal(list().data[0].points,12);
  await act(async()=>list().renderItem({item:list().data[0]}).props.onPress());
  player={...player,points:512,rank:129};
  await act(async()=>tick());
  assert.equal(list().data[0].rank,129);
  assert.equal(mounted.root.findByType('Details').props.player.points,512);
  offline=true;
  await act(async()=>tick());
  assert.equal(list().data[0].points,512);
  offline=false; player={...player,points:450};
  await act(async()=>list().onRefresh());
  assert.equal(list().data[0].points,450);
 } finally {
  await act(async()=>mounted?.unmount());
  globalThis.IS_REACT_ACT_ENVIRONMENT=prior;
 }
 assert.equal(tick,null);
});

test('reviewed and award-only players need no provider ID, and failures cannot silently replace a table', async () => {
 const player = {playerId:'41',name:'Local Player',rank:1,points:0,change:1};
 let board = {category:'women',edition:'2026-12-21',publication:'reviewed',revision:3,rows:[player]};
 const api = load(null,null,undefined,async () => ({ data:board }));
 const read = () => api.fetchRankings(15809, api.categoriesFor(15809)[1]);
 const [row] = await read();
 assert.equal(row.id,'4m:41'); assert.equal(row.points,0); assert.equal(row.change,1);
 assert.equal(row.participantId,'');
 const valid = board;
 for (const bad of [null,{...valid,category:'men'},{...valid,rows:[player,player]},
  {...valid,rows:[{...player,points:-1}]},{...valid,rows:[{...player,playerId:undefined}]}]) {
   board = bad;
   await assert.rejects(read(),/unavailable/);
 }
});

test('reviewed breakdowns must match the requested player, category, edition and total', async () => {
 const result = {eventName:'Cup',eventDate:'2026-12-21',points:500,counted:true};
 const api = load(null,null,undefined,async () => ({
  data:{playerId:'41',category:'men',editionRevision:3,points:500,rows:[result,{...result,points:2,counted:false}]},
 }));
 const rows = await api.fetchReviewedResults('41','men',3,500);
 assert.equal(rows.counted.length,1);
 assert.equal(rows.all.length,2);
 await assert.rejects(api.fetchReviewedResults('41','men',4,500),/unavailable/);
 await assert.rejects(api.fetchReviewedResults('42','men',3,500),/unavailable/);
 await assert.rejects(api.fetchReviewedResults('41','women',3,500),/unavailable/);
 await assert.rejects(api.fetchReviewedResults('41','men',3,12),/unavailable/);
});

test('SAPA Men Over 40 combines saved standings and 4M awards without mixing other rankings or player identities', async () => {
 let rpcCalls = 0;
 let providerCalls = 0;
 const api = load(null, async url => {
  providerCalls++;
  assert.match(url, /rankingId=16482&rankingType=3&ageGroup=3/);
  return { ok: true, json: async () => fixture };
 }, undefined, async (routine, args) => {
  rpcCalls++;
  assert.equal(routine, 'get_public_mens_40_plus_rankings');
  assert.equal(args.p_take, 1000);
  return { data: [
   {playerId:'42',name:'One Player',rank:2,points:1000},
   {rankedinId:'R000123',participantId:'1234',name:'Other Player',rank:3,points:750.5},
  ], error:null };
 });
 const category = api.categoriesFor(15809, true).find(row => row.id === 'mens40');
 assert.equal(api.categoriesFor(15809).length, 2, 'SAPA Main callers still request only Men and Women Main');
 const [local, official] = await api.fetchRankings(15809, category);
 assert.equal(local.playerId, '42');
 assert.equal(local.rank, 2);
 assert.equal(local.points, 1000);
 assert.equal(local.participantId, '');
 assert.equal(official.participantId, '1234');
 assert.equal(official.points, 750.5);
 assert.equal(official.mens40Combined, true);
 assert.equal(providerCalls, 0);
 const namesake = {id: '41', name: 'One Player'};
 assert.equal(api.attachRankingProfiles([local], [namesake])[0].profile, undefined);
 const namedDifferently = {id: 42, name: 'Updated Name'};
 assert.equal(api.attachRankingProfiles([local], [namesake, namedDifferently])[0].profile, namedDifferently);
 const [legacy] = await api.fetchRankings(16482, api.categoriesFor(16482)[1]);
 assert.equal(legacy.participantId, '1234');
 assert.equal(providerCalls, 1);
 assert.equal(rpcCalls, 1);
});

test('an unverified baseline falls back only to exact SAPA Men Over 40 standings', async () => {
 const api = load(null, async url => {
  assert.match(url, /rankingId=15809&rankingType=3&ageGroup=3/);
  return { ok: true, json: async () => fixture };
 }, undefined, async () => ({ data:null, error:null }));
 const category = api.categoriesFor(15809, true).find(row => row.id === 'mens40');
 const [official] = await api.fetchRankings(15809, category);
 assert.equal(official.rank, 19);
 assert.equal(official.mens40, true);
 assert.equal(official.mens40Combined, undefined);
 assert.equal(api.attachRankingProfiles([official], [{id:'12',name:'One Player'}])[0].profile, undefined);
});

test('player details accept native Men Over 40 awards only for the exact SAPA ranking and player', async () => {
 const api = loadMens40();
 const sapa40 = {org:'SAPA Ranking',age_group:'Men Over 40'};
 assert.equal(api.isSapaMens40RankingRow(sapa40), true);
 assert.equal(api.isSapaMens40RankingRow({...sapa40, ranking_id:16482, age_group_id:3}), false);
 assert.equal(api.isSapaMens40RankingRow({...sapa40, ranking_id:15809, age_group_id:82}), false);
 assert.equal(api.isSapaMens40RankingRow({...sapa40, match_type:'Women-Doubles'}), false);
 const data = {playerId:'42',participantId:'1234',rank:2,points:1020.5,details:[
  {date:'2026-12-22',name:'Jhb North Masters',class:'Men’s 40+',place:'1',event_type:'Tournament',points:1000,counted:true},
 ]};
 const snapshot = await api.readMens40RankingPlayer({rpc:async (name,args)=>{
  assert.equal(name, 'get_public_mens_40_plus_player');
  assert.equal(args.p_player_id, '42');
  return {data,error:null};
 }}, '42');
 assert.equal(snapshot.points, 1020.5);
 assert.equal(snapshot.details[0].name, 'Jhb North Masters');
 await assert.rejects(api.readMens40RankingPlayer({rpc:async()=>({data,error:null})}, '41'), /Invalid/);
 assert.equal(await api.readMens40RankingPlayer({rpc:async()=>({data:null,error:null})}, '41'), null);
});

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
