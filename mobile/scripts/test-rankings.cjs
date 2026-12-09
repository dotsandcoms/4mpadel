const test=require('node:test');const assert=require('node:assert/strict');const ts=require('typescript');const fs=require('node:fs');const vm=require('node:vm');
function load(cache, live, calendar = { data: [] }, rpc, env = {}) {
 const transpile = file => ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
 }).outputText;
 const shared = { exports: {} };
 vm.runInNewContext(transpile('src/lib/sapa-main-ranking-edition.ts'), { exports: shared.exports, Date });
 const module = { exports: {} };
 const query = { select(){ return this; }, eq(){ return this; }, async maybeSingle(){ return { data: cache }; } };
 const supabase = { rpc, from: table => table === 'calendar' ? { select: async () => calendar } : query };
 vm.runInNewContext(transpile('src/lib/rankings.ts'), {
  module, exports: module.exports, require: name => name === '@/lib/supabase' ? { supabase } : shared.exports,
  fetch: live, process: { env }, AbortController, setTimeout, clearTimeout, Date,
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

const rankingEdition = (category, row, other = {}) => ({ category, edition: '2026-12-07',
 verifiedAt: '2026-12-07T09:00:00Z', sourceCount: 1, rows: [row], ...other });

test('published 4M editions hold their exact edition and identity without provider calls', async () => {
 const playerId = '9007199254740993';
 const calls = [];
 const api = load(null, () => assert.fail('An activated edition does not request provider data'), undefined, async (method, input) => {
  calls.push([method, input.p_category, input.p_take]);
  return { data: rankingEdition('men', { playerId, name: 'Exact player', rank: 1, points: 120, change: null }, { revision: 7, publication: 'reviewed' }), error: null };
 });
 const board = await api.fetchRankingBoard(15809, api.categoriesFor(15809)[0]);
 assert.deepEqual(calls, [['get_public_native_sapa_main_ranking_edition', 'men', 10000]]);
 assert.deepEqual([board.source, board.edition, board.category, board.revision], ['4m', '2026-12-07', 'men', 7]);
 const [row] = api.attachRankingProfiles(board.rows, [{ id: '142', name: 'Exact player' }, { id: playerId, name: 'Exact player' }]);
 assert.equal(row.profile.id, playerId);
 assert.equal(row.changeKnown, false);
});

test('only absent editions fall back while the other category stays on the saved verified source', async () => {
 const calls = [];
 const api = load(null, async url => { calls.push(url); return response(fixture); }, undefined, async (method, { p_category }) => {
  if (method.includes('_native_')) {
   const edition = rankingEdition(p_category, { playerId: '42', name: 'Unreviewed', rank: 1, points: 200, change: 0 }, { revision: 8 });
   return { data: edition, error: null };
  }
  if (p_category === 'men') return { data: null, error: null };
  return { data: rankingEdition('women', { providerId: 'R900000001', participantId: '42', name: 'Verified player', rank: 1, points: 100, change: 0 }), error: null };
 });
 const [men, women] = await Promise.all(api.categoriesFor(15809).map(category => api.fetchRankingBoard(15809, category)));
 assert.equal(men.source, 'rankedin');
 assert.equal(women.source, 'verified');
 assert.equal(women.rows[0].participantId, '42');
 assert.equal(women.rows[0].changeKnown, true);
 assert.equal(calls.length, 1);
 assert.match(calls[0], /rankingType=3&ageGroup=82/);
});

test('disabled RankedIn retains published 4M and verified saved standings and never requests missing editions', async () => {
 const calls = [];
 const calendar = { data: [{ event_name: 'Saved tournament', sapa_status: 'Gold' }] };
 const api = load(null, () => assert.fail('RankedIn must stay offline'), calendar, async (method, { p_category }) => {
  calls.push([method, p_category]);
  if (method === 'get_public_native_sapa_main_ranking_edition' && p_category === 'men') {
   return { data: rankingEdition('men', { playerId: '142', name: '4M player', rank: 1, points: 125, change: null }, { revision: 7, publication: 'reviewed' }), error: null };
  }
  if (method === 'get_public_sapa_main_ranking_edition' && p_category === 'women') {
   return { data: rankingEdition('women', { providerId: 'R900000001', participantId: '42', name: 'Saved player', rank: 1, points: 100, change: 0 }), error: null };
  }
  return { data: null, error: null };
 }, { EXPO_PUBLIC_RANKEDIN_RANKINGS: 'false' });

 const [men, women] = api.categoriesFor(15809);
 const [localPlayer] = await api.fetchRankings(15809, men);
 assert.equal(localPlayer.localPlayerId, '142');
 assert.equal((await api.fetchRankingBoard(15809, women)).source, 'verified');
 const emptyCircuit = await api.fetchRankingBoard(16482, api.categoriesFor(16482)[0]);
 assert.equal(emptyCircuit.source, 'unpublished');
 assert.equal(emptyCircuit.edition, null);
 assert.equal(emptyCircuit.rows.length, 0);
 assert.ok(calls.some(([method]) => method === 'get_public_native_circuit_ranking_edition'));
 await assert.rejects(api.fetchPointSnapshot('42', 83, false), /live ranking details/i);
 assert.equal(await api.fetchHomeRankingChange({ rankedin_id: 'R900000001', rank_label: '1', category: 'Women' }), null);
 const trophies = await api.fetchTournamentWins({ rankedinId: 'R900000001', profile: { rankings: [{
  ranking_participant_id: 42, age_group_id: 83,
  details: [{ name: 'Saved tournament', date: '06/12/2026', class: 'Open', place: '1', points: 400 }],
 }] } });
 assert.equal(trophies[0].tier, 'Gold');
 assert.equal(trophies[0].events[0].name, 'Saved tournament');
});
