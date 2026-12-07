const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const source = ts.transpileModule(fs.readFileSync('src/lib/matches.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const archiveModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/player-match-archive.ts', 'utf8'), {
 compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: archiveModule, exports: archiveModule.exports });
const handoverModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/tournament-handovers.ts', 'utf8'), {
 compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: handoverModule, exports: handoverModule.exports });
const nativeModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/player-upcoming-fixtures.ts', 'utf8'), {
 compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: nativeModule, exports: nativeModule.exports, require: name => name.startsWith('./tournament-handovers') ? handoverModule.exports : {} });
function loadLibrary(file, dependencies = {}) {
 const module = { exports: {} };
 const code = ts.transpileModule(fs.readFileSync(`src/lib/${file}.ts`, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
 }).outputText;
 vm.runInNewContext(code, { module, exports: module.exports, require: name => dependencies[name] });
 return module.exports;
}
const draws = loadLibrary('event-draws', { './club-league-publication': loadLibrary('club-league-publication') });
const calendarParticipation = loadLibrary('calendar-participation');
const participation = loadLibrary('player-participation-archive');
const old = { Info: { EventName: 'Pretoria Major', Date: '14/08/2026', Challenger: { Name: 'A' }, Challenged: { Name: 'B' } }, Score: { Score: [{ Score1: 2, Score2: 1 }], IsSummary: true } };
function setup(row, live = {}) {
 const module = { exports: {} }; const calls = [], archiveCalls = [], fixtureCalls = [], handoverCalls = [], calendarCalls = [];
 const query = { select(){return this}, eq(){return this}, async maybeSingle(){return {data:row}} };
 const from = table => {
  if (table !== 'calendar') return query;
  let providerIds;
  return {
   select() { return this; },
   in(key, values) { assert.equal(key, 'rankedin_id'); providerIds = Array.from(values); return this; },
   async eq(key, value) {
    assert.equal(key, 'is_visible'); assert.equal(value, true);
    calendarCalls.push(providerIds);
    return { data: providerIds.flatMap(id => live.calendar?.[id] ?? []) };
   },
  };
 };
 vm.runInNewContext(source, { module, exports: module.exports, require: name => name.includes('supabase') ? {supabase:{from,
  rpc:async (name, args) => {
   if (name === 'get_public_player_upcoming_fixtures') { fixtureCalls.push(args.p_player_id); return live.fixtureResponse ?? { data: null, error: { code: 'PGRST202' } }; }
   if (name === 'get_public_event_competition_handovers' || name === 'get_public_event_competition_handover') {
    handoverCalls.push([name, args]);
    return live.handoverResponse?.(name, args) ?? { data: null, error: { code: 'PGRST202' } };
   }
   archiveCalls.push([name, args]);
   if (name === 'get_public_player_rankedin_participation') return live.participationResponse?.(args) ?? { data: null };
   return { data: name === 'get_rankedin_event_publication' ? live.eventArchives?.[args.p_rankedin_id] : live.archive };
  }} }
  : name === './player-match-archive' ? archiveModule.exports : name === './player-upcoming-fixtures' ? nativeModule.exports
  : name === './calendar-participation' ? calendarParticipation : name === './player-participation-archive' ? participation
  : name === './tournament-handovers' ? handoverModule.exports : name === './event-draws' ? draws : {LIVE_AFTER_MS:0}, Date, URL, AbortController, setTimeout, clearTimeout,
 fetch: async (url, options) => { calls.push(url); if(live.fail)throw Error('offline');
 let data = url.includes('playerprofileinfo') ? (await live.profileResponse || live.profile || {Id:123,Statistics:{CareerWinLossDoubles:'0-1',CareerWinLossSingles:'0-0'}}) : url.includes('getlayoutinfo') ? {AnonymousToken:'test-token'} : live.respond ? live.respond(new URL(url)) : url.includes('takehistory=true') ? live.past : live.upcoming;
 if(url.includes('GetPlayerMatches'))assert.equal(options.headers['x-anonymous-token'], 'test-token');
 return {ok:true,json:async()=>data}; } });
 return {api:module.exports,calls,archiveCalls,fixtureCalls,handoverCalls,calendarCalls};
}
function cache(age, overrides={}) {const stamp=new Date(Date.now()-age).toISOString();return {past_matches:[old], upcoming_matches:[], past_matches_updated_at:stamp,upcoming_matches_updated_at:stamp,...overrides};}

test('completed 4M results lead their exact duplicates and preserve distinct older matches', () => {
 const { mergePlayerCompletedMatches, matchKey } = setup(null).api;
 const native = { ...old, MatchId: 'exact-result', Info: { ...old.Info, Date: '01/09/2026', NativeEventId: '612', NativeResultId: 'exact-result' } };
 const duplicate = { ...old, MatchId: 'exact-result' };
 const other = { ...old, MatchId: 'different-result' };
 assert.deepEqual(Array.from(mergePlayerCompletedMatches([native], [duplicate, other])), [native, other]);
 assert.equal(matchKey(native, 3), matchKey(native, 0));
});

test('fresh complete cache verifies career totals without requesting matches',async()=>{const h=setup(cache(0));const result=await h.api.fetchPlayerMatches('R1');assert.equal(result.past.length,1);assert.equal(result.career.played,1);assert.equal(h.calls.length,1);});
test('expired cache fetches live results with anonymous token',async()=>{const newer={...old,Info:{...old.Info,EventName:'New result'}};const h=setup(cache(360000),{past:{Payload:[newer]},upcoming:{Payload:[]}});const result=await h.api.fetchPlayerMatches('R1');assert.equal(result.past[0].Info.EventName,'New result');assert.equal(h.calls.length,4);});
test('offline and placeholder responses retain repaired saved results',async()=>{for(const live of [{fail:true},{past:{Payload:[{Info:{EventName:'EventName'}}]},upcoming:{Payload:[]}}]){const h=setup(cache(360000),live);assert.equal((await h.api.fetchPlayerMatches('R1')).past[0].Score.Score[0].Score1,2);}});
test('fresh upcoming cache cannot hide expired history',async()=>{const h=setup(cache(0,{past_matches_updated_at:'2020-01-01'}),{past:{Payload:[old]}});await h.api.fetchPlayerMatches('R1');assert(h.calls.some(u=>u.includes('takehistory=true')));assert(!h.calls.some(u=>u.includes('takehistory=false')));});
test('missing or invalid timestamps require live refresh',async()=>{for(const stamp of [null,'bad']){const h=setup(cache(0,{past_matches_updated_at:stamp,updated_at:null}),{past:{Payload:[old]}});await h.api.fetchPlayerMatches('R1');assert(h.calls.some(u=>u.includes('takehistory=true')));}});
test('incomplete live fixture cannot discard published score',async()=>{const h=setup(cache(360000),{past:{Payload:[{...old,Score:{Score:[]}}]},upcoming:{Payload:[]}});assert.equal((await h.api.fetchPlayerMatches('R1')).past[0].Score.Score[0].Score1,2);});

test('native profile statistics and saved past matches can load from an exact archive while RankedIn is offline', async () => {
 const playerId = 12, rankedinId = 'R000000012';
 const archiveMatch = { ...old, ChallengeId: 41, Info: { ...old.Info, EventName: 'Verified historical result', IsWinner: true } };
 const h = setup(cache(360000), {fail:true,archive:{source:'archive',coverage:'complete-provider-feed',playerId,rankedinId,
  snapshotId:'00000000-0000-4000-8000-000000000001',updatedAt:'2026-12-01T12:00:00Z',total:1,
  career:{played:1,wins:1,losses:0},matches:[archiveMatch]}});
 const result = await h.api.fetchPlayerMatches(rankedinId,{localPlayerId:playerId});
 assert.deepEqual(JSON.parse(JSON.stringify(result.past)),[archiveMatch]);
 assert.equal(result.career.wins,1);
 assert.deepEqual(JSON.parse(JSON.stringify(h.archiveCalls)),[['get_public_player_rankedin_match_history',
  {p_player_id:playerId,p_rankedin_id:rankedinId,p_offset:0,p_limit:100}]]);
 assert(!h.calls.some(url=>url.includes('takehistory=true')||url.includes('ParticipatedEvents')));
});

test('all history pages load even when a fresh shared cache contains only 15 matches', async () => {
 const history=Array.from({length:56},(_,index)=>({...old,ChallengeId:index+1,Info:{...old.Info,EventName:`Tournament ${index}`,Date:`${String(index%28+1).padStart(2,'0')}/01/2026`}}));
 const h=setup(cache(0,{past_matches:history.slice(0,15)}),{
  profile:{Id:123,Statistics:{CareerWinLossDoubles:'35-21',CareerWinLossSingles:'0-0'}},
  respond:url=>{assert.equal(url.pathname,'/v1/player/GetPlayerMatchesAsync');const skip=Number(url.searchParams.get('skip'));return {Payload:history.slice(skip,skip+40),HasMore:skip===0};}
 });
 const [first,second]=await Promise.all([h.api.fetchPlayerMatches('R1'),h.api.fetchPlayerMatches('R1')]);
 assert.equal(first.past.length,56);assert.equal(first.career.played,56);assert.equal(first,second);
 assert.equal(first.past.filter(m=>m.Info.Date.includes('/01/2026')).length,56);
 assert.deepEqual(h.calls.filter(url=>url.includes('GetPlayerMatches')).map(url=>Number(new URL(url).searchParams.get('skip'))),[0,40]);
 const count=h.calls.length;await h.api.fetchPlayerMatches('R1');assert.equal(h.calls.length,count);
});

test('following upcoming fixtures does not download each followed player’s career history', async () => {
 const h=setup(cache(360000),{upcoming:{Payload:[{...old,Info:{...old.Info,Date:'01/01/2099'}}],HasMore:false}});
 const result=await h.api.fetchPlayerMatches('R1',{requireUpcoming:true,includeHistory:false});
 assert.equal(result.upcoming.length,1);assert.equal(result.past.length,0);
 assert(!h.calls.some(url=>url.includes('takehistory=true')||url.includes('ParticipatedEvents')||url.includes('tournament/')));
});

const fixture=(id,player=123,onFirst=true)=>({Id:id,Date:'0001-01-01T00:00:00',Challenger:{Name:'A',Player2Name:'B',Player1Id:onFirst?player:456},Challenged:{Name:'C',Player2Name:'D',Player2Id:onFirst?789:player},MatchResult:{IsPlayed:true,IsFirstParticipantWinner:true,Score:{FirstParticipantScore:2,SecondParticipantScore:1,DetailedScoring:[]}}});

const participationEvent = (providerId, fields = {}) => ({
 providerId: String(providerId), kind: 'tournament', name: `Archived Open ${providerId}`,
 startDate: '2026-01-10', endDate: '2026-01-11', ...fields,
});
const participationPage = (events, fields = {}) => ({
 source: 'archive', coverage: 'complete-provider-feed', playerId: '12', rankedinId: 'R000000012', providerPlayerId: '123',
 snapshotId: '00000000-0000-4000-8000-000000000012', projectionId: 'a'.repeat(32), updatedAt: '2026-12-01T12:00:00Z',
 total: events.length, events, ...fields,
});

test('archived participation joins verified event results while all RankedIn requests fail', async () => {
 const archived = { source: 'archive', section: 'matches', eventId: '9223372036854775807', providerId: '75314', updatedAt: '2026-12-01T12:00:00Z',
  payload: [fixture('51', '123', false), fixture('52', 999), { ...fixture('53'), ShowResult: false }, { ...fixture('54'), Cancellation: true }],
 };
 const h = setup(cache(0, { past_matches: [] }), {
  fail: true,
  participationResponse: () => ({ data: participationPage([
   participationEvent('75314', { calendarId: '9223372036854775807' }),
   participationEvent('75315'),
   participationEvent('75314', { kind: 'teamleague' }),
   participationEvent('75317'),
  ]) }),
  eventArchives: { '75314': archived },
  handoverResponse: () => ({ data: { '75317': { status: 'moved', eventId: '912', slug: null } } }),
 });
 const { past } = await h.api.fetchPlayerMatches('R000000012', { localPlayerId: '12' });
 assert.deepEqual(Array.from(past, match => match.ChallengeId), ['51']);
 assert.equal(past[0].Info.TournamentId, '75314');
 assert.equal(past[0].Info.Date, '10/01/2026 00:00');
 assert.equal(past[0].Info.IsWinner, false);
 assert.equal(past[0].Score.Score[0].Score1, 2);
 assert.deepEqual(h.calls.filter(url => url.includes('GetMatchesSection')).map(url => new URL(url).searchParams.get('Id')), ['75315']);
 assert(!h.calls.some(url => url.includes('ParticipatedEvents')));
 assert.equal(h.calendarCalls.length, 0);
});

test('verified tournament scores reach the native Matches preview while the provider profile is unresolved', async () => {
 let finishProfile;
 const profileResponse = new Promise(resolve => { finishProfile = resolve; });
 const profile = { Id: 123, Statistics: { CareerWinLossDoubles: '2-0' } };
 const providerMatch = { ...old, ChallengeId: 51, Score: { Score: [{ Score1: 0, Score2: 2 }], IsSummary: true } };
 const leagueMatch = { ...old, MatchId: 51, Info: { ...old.Info, EventName: 'Provider League', TeamLeagueId: 11 } };
 const future = { ...old, ChallengeId: 52, Info: { ...old.Info, EventName: 'Upcoming RankedIn Open', Date: '01/01/2099' } };
 const h = setup(cache(360000, { past_matches: [] }), {
  profileResponse, past: { Payload: [providerMatch, leagueMatch] }, upcoming: { Payload: [future] },
  participationResponse: () => ({ data: participationPage([participationEvent('75314', { calendarId: '42' })]) }),
  eventArchives: { '75314': { source: 'archive', section: 'matches', eventId: '42', providerId: '75314', updatedAt: '2026-12-01T12:00:00Z', payload: [fixture('51')] } },
 });
 const previews = [];
 const cancelled = [];
 const controller = new AbortController();
 const pending = h.api.fetchPlayerMatches('R000000012', { localPlayerId: '12', onArchivedHistory: rows => previews.push(rows) });
 const departed = h.api.fetchPlayerMatches('R000000012', { localPlayerId: '12', signal: controller.signal, onArchivedHistory: rows => cancelled.push(rows) });
 try {
  controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(previews.length, 1);
  assert.deepEqual(Array.from(previews[0].past, match => match.ChallengeId), ['51']);
  assert.equal(previews[0].past[0].Score.Score[0].Score1, 2);
  assert.deepEqual(cancelled, []);
  assert.equal(h.calls.length, 1);
  assert(h.calls[0].includes('playerprofileinfoasync'));
 } finally {
  finishProfile(profile);
 }
 const final = await pending;
 assert.equal((await departed).past.length, 0);
 assert.deepEqual(Array.from(final.past, match => match.Info.EventName).sort(), ['Archived Open 75314', 'Provider League']);
 assert.equal(final.past.find(match => match.ChallengeId === '51').Score.Score[0].Score1, 2);
 assert.deepEqual(Array.from(final.upcoming, match => match.ChallengeId), [52]);
 assert.equal(h.archiveCalls.filter(([name]) => name === 'get_public_player_rankedin_participation').length, 1);
 assert.equal(h.archiveCalls.filter(([name]) => name === 'get_rankedin_event_publication').length, 1);
 assert.equal(h.calls.filter(url => url.includes('takehistory=true')).length, 1);
 assert(!h.calls.some(url => url.includes('ParticipatedEvents') || url.includes('GetMatchesSection')));
});

test('a valid empty participation receipt skips live participation and keeps direct matches', async () => {
 const direct = { ...old, ChallengeId: '51' };
 const h = setup(cache(0, { past_matches: [] }), {
  profile: { Id: 123, Statistics: { CareerWinLossDoubles: '2-0' } },
  past: { Payload: [direct] },
  participationResponse: () => ({ data: participationPage([]) }),
 });
 const { past } = await h.api.fetchPlayerMatches('R000000012', { localPlayerId: '12' });
 assert.deepEqual(Array.from(past), [direct]);
 assert(h.archiveCalls.some(([name]) => name === 'get_public_player_rankedin_participation'));
 assert(!h.calls.some(url => url.includes('ParticipatedEvents') || url.includes('GetMatchesSection')));
});

test('complete direct history returns while the optional participation archive is still pending', async () => {
 let finishParticipation;
 const delayedParticipation = new Promise(resolve => { finishParticipation = resolve; });
 const direct = { ...old, ChallengeId: '51' };
 const h = setup(cache(0, { past_matches: [] }), {
  past: { Payload: [direct] },
  participationResponse: () => delayedParticipation,
 });
 try {
  const pending = h.api.fetchPlayerMatches('R000000012', { localPlayerId: '12' });
  const result = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve(null)))]);
  assert(result, 'Direct history should finish before the pending participation archive');
  assert.deepEqual(Array.from(result.past), [direct]);
  assert(!h.calls.some(url => url.includes('ParticipatedEvents') || url.includes('GetMatchesSection')));
 } finally {
  finishParticipation({ data: null });
 }
});

test('participation reader verifies each page against the same player, snapshot and public projection', async () => {
 const playerId = '9223372036854775807';
 const first = Array.from({ length: 100 }, (_, index) => participationEvent(index + 1));
 const last = participationEvent('101');
 const offsets = [];
 const controller = new AbortController();
 let override;
 const client = { rpc(name, args) {
  assert.equal(name, 'get_public_player_rankedin_participation');
  assert.equal(args.p_player_id, playerId);
  assert.equal(args.p_rankedin_id, 'R000000012');
  assert.equal(args.p_limit, 100);
  offsets.push(args.p_offset);
  return { abortSignal(signal) {
   assert.equal(signal, controller.signal);
   return Promise.resolve({ data: participationPage(args.p_offset ? [last] : first, {
    playerId, total: 101, ...(args.p_offset && override),
   }) });
  } };
 } };
 const read = () => participation.readArchivedPlayerParticipation(client, playerId, ' r000000012 ', controller.signal);
 const saved = await read();
 assert.deepEqual(offsets, [0, 100]);
 assert.equal(saved.total, 101);
 assert.equal(saved.events.at(-1).providerId, '101');
 for (override of [{ playerId: '13' }, { providerPlayerId: '124' }, { projectionId: 'b'.repeat(32) },
  { snapshotId: '00000000-0000-4000-8000-000000000013' }, { events: [first[0]] }, { events: [] }]) {
  assert.equal(await read(), null);
 }
 controller.abort();
 offsets.length = 0;
 assert.equal(await read(), null);
 assert.deepEqual(offsets, []);
});

test('placeholder history falls back to every participated event and individual team results', async () => {
 const events=Array.from({length:7},(_,index)=>({Id:index+1,Name:`Event ${index+1}`,StartDate:'2026-01-10T09:00:00'}));
 const h=setup(cache(0,{past_matches:[]}),{
  profile:{Id:123,Statistics:{CareerWinLossDoubles:'7-1'}},
  respond:url=>{
   if(url.pathname.includes('GetPlayerMatches'))return {Payload:[{Info:{EventName:'EventName'}}],HasMore:true};
   if(url.pathname.includes('ParticipatedEvents'))return {Payload:events,TotalCount:7};
   if(url.pathname.includes('GetTournamentTeamsMatches'))return [{Matches:{Matches:[fixture(70),fixture(71,123,false),fixture(72,999)]}}];
   const id=Number(url.searchParams.get('Id'));
   return {Matches:id===7?[{Id:700,Challenger:{Player1Url:'/en/team/T1/north'},Challenged:{Player1Url:'/en/team/T2/south'}}]:[fixture(id),{...fixture(100+id),MatchResult:{IsPlayed:false}},fixture(200+id,999)]};
  }
 });
 const result=await h.api.fetchPlayerMatches('R1');
 assert.equal(result.past.length,8);assert.equal(result.past.filter(h.api.isMatchWinner).length,7);
 assert(result.past.some(match=>match.Info.EventName==='Event 1'));
 assert(result.past.every(match=>match.Info.Date==='10/01/2026 09:00'));
 assert.equal(result.past[0].Score.IsSummary,true);
 assert.equal(result.past[0].Score.Score[0].Score1,2);
 assert.equal(h.calls.filter(url=>url.includes('GetMatchesSection')).length,7);
});

test('tournament history uses the exact 4M archive, skips handed-over events, and keeps external results', async () => {
 const tournaments = [
  { Id: 75314, Type: 4, Name: 'Archived Nationals', StartDate: '2026-01-10' },
  { Id: 75315, Type: 4, Name: 'Moved Open', StartDate: '2026-01-10' },
  { Id: 75316, Type: 4, Name: 'Archive scope mismatch', StartDate: '2026-01-10' },
  { Id: 75317, Type: 3, Name: 'External team league', StartDate: '2026-01-10' },
 ];
 const archived = {
  source: 'archive', section: 'matches', eventId: 12, providerId: '75314', updatedAt: '2026-12-01T12:00:00Z',
  payload: [fixture('51', '123', false), fixture('52', 999), { ...fixture('53'), ShowResult: false }],
 };
 const h = setup(cache(0, { past_matches: [] }), {
  calendar: { 75314: [{ id: 12, rankedin_id: '75314' }], 75316: [{ id: 16, rankedin_id: '75316' }] },
  eventArchives: { 75314: archived, 75316: { ...archived, providerId: '75316' } },
  handoverResponse: () => ({ data: { 75315: { status: 'moved', eventId: '15', slug: 'moved-open' } } }),
  respond(url) {
   if (url.pathname.includes('GetPlayerMatches')) return { Payload: [{ Info: { EventName: 'EventName' } }] };
   if (url.pathname.includes('ParticipatedEvents')) return { Payload: tournaments };
   const id = Number(url.searchParams.get('Id'));
   assert.ok(id === 75316 || id === 75317, `Unexpected provider result lookup for ${id}`);
   return { Matches: [fixture(id)] };
  },
 });
 const { past } = await h.api.fetchPlayerMatches('R1');
 assert.deepEqual(Array.from(past, match => String(match.ChallengeId)).sort(), ['51', '75316', '75317']);
 assert.equal(past.find(match => match.ChallengeId === '51').Info.IsWinner, false);
 assert.deepEqual(h.calendarCalls, [['75314', '75316']]);
 assert.deepEqual(h.archiveCalls.map(([name, request]) => [name, request.p_event, request.p_rankedin_id, request.p_section]), [
  ['get_rankedin_event_publication', 12, '75314', 'matches'], ['get_rankedin_event_publication', 16, '75316', 'matches'],
 ]);
 assert.equal(h.calls.filter(url => url.includes('GetMatchesSection')).length, 2);
});

test('a repeated paginated page cannot loop indefinitely and saved history survives', async () => {
 const h=setup(cache(360000),{profile:{Id:123},respond:url=>url.pathname.includes('GetPlayerMatches')?{Payload:[old],HasMore:true}:undefined});
 assert.equal((await h.api.fetchPlayerMatches('R1')).past.length,1);
 assert.equal(h.calls.filter(url=>url.includes('takehistory=true')).length,2);
});

test('individual score determines the winner when a team result flag disagrees', async () => {
 const match=fixture(1);match.MatchResult.Score={FirstParticipantScore:0,SecondParticipantScore:2,IsFirstParticipantWinner:false,DetailedScoring:[{FirstParticipantScore:5,SecondParticipantScore:7},{FirstParticipantScore:3,SecondParticipantScore:6}]};
 const h=setup(cache(0,{past_matches:[]}),{respond:url=>url.pathname.includes('GetPlayerMatches')?{Payload:[{Info:{EventName:'EventName'}}]}:url.pathname.includes('ParticipatedEvents')?{Payload:[{Id:1,Name:'Team event',StartDate:'2026-05-15'}],TotalCount:1}:{Matches:[match]}});
 const {past}=await h.api.fetchPlayerMatches('R1');
 assert.equal(past.length,1);assert.equal(h.api.isMatchWinner(past[0]),false);assert.equal(past[0].Info.Challenger.IsWinner,false);assert.equal(past[0].Info.Challenged.IsWinner,true);assert.equal(past[0].Score.IsSummary,false);
});

test('participated event pagination follows TotalCount even when RankedIn returns a short page', async () => {
 const h=setup(cache(0,{past_matches:[]}),{profile:{Id:123,Statistics:{CareerWinLossDoubles:'2-0'}},respond:url=>{
  if(url.pathname.includes('GetPlayerMatches'))return {Payload:[{Info:{EventName:'EventName'}}]};
  if(url.pathname.includes('ParticipatedEvents')){const id=Number(url.searchParams.get('skip'))+1;return {Payload:[{Id:id,Name:`Event ${id}`,StartDate:'2026-01-10'}],TotalCount:2};}
  return {Matches:[fixture(Number(url.searchParams.get('Id')))]};
 }});
 assert.equal((await h.api.fetchPlayerMatches('R1')).past.length,2);
 assert.deepEqual(h.calls.filter(url=>url.includes('ParticipatedEvents')).map(url=>new URL(url).searchParams.get('skip')),['0','1']);
});

test('profile career totals use published records and exclude upcoming fixtures', async () => {
 const code=ts.transpileModule(fs.readFileSync('src/lib/profile.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const module={exports:{}};
 const query={select(){return this},ilike(){return this},eq(){return this},order(){return this},limit:async()=>({data:[]}),maybeSingle:async()=>({data:{id:1,rankedin_id:'R1'}})};
 vm.runInNewContext(code,{module,exports:module.exports,Date,require:name=>name.includes('sapa-main-ranking')?(()=>{const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/sapa-main-ranking.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:m,exports:m.exports});return m.exports;})():name.includes('matches')?{fetchPlayerMatches:async()=>({upcoming:[old],past:[old],career:{played:56,wins:35,losses:21}}),isMatchWinner:()=>false}:name.includes('supabase')?{supabase:{from:()=>query}}:{}});
 const {stats}=await module.exports.fetchProfileBundle('player@example.com');
 assert.equal(stats.matchCount,56);assert.equal(stats.played,56);assert.equal(stats.wins,35);assert.equal(stats.losses,21);assert.equal(stats.winRatio,62.5);
});

const nativeFixture = {
 id: '00000000-0000-4000-8000-000000000123', kind: 'tournament', eventId: '912',
 providerEventId: '750', eventName: 'National Open', divisionName: "Men's Open", roundLabel: 'Round of 32',
 startsAt: '2099-01-01T11:00:00+02:00', status: 'scheduled', court: 'Court 3',
 teamOne: ['Alex', 'Pat'], teamTwo: ['Eli', 'Sam'], playerTeam: 2,
};
test('an unlinked player gets their exact verified 4M fixture with no provider request', async () => {
 const h = setup(null, { fixtureResponse: { data: { playerId: '12', fixtures: [nativeFixture] } } });
 const result = await h.api.fetchPlayerMatches(null, { localPlayerId: 12, includeHistory: false, requireUpcoming: true });
 assert.deepEqual(h.fixtureCalls, ['12']);
 assert.deepEqual(h.calls, []);
 assert.equal(result.nativeUpcomingAvailable, true);
 const [fixture] = result.upcoming;
 assert.equal(fixture.Info.NativeEventId, '912');
 assert.equal(fixture.Info.NativeFixtureId, nativeFixture.id);
 assert.equal(fixture.Info.NativeDivisionName, "Men's Open");
 assert.equal(fixture.Info.Challenger.Name, 'Eli');
 assert.equal(fixture.Info.Challenged.Name, 'Alex');
});

test('published native schedules keep provider history and distinct externally managed fixtures', async () => {
 const provider = { Info: {
  EventName: 'External Event', TournamentId: 751, Date: '02/01/2099 11:00',
  Challenger: { Name: 'Alex' }, Challenger1: { Name: 'Pat' }, Challenged: { Name: 'Eli' }, Challenged1: { Name: 'Sam' },
 } };
 const staleDuplicate = { Info: { ...provider.Info, TournamentId: 750, Date: '01/01/2099 10:00' } };
 const row = cache(0, { upcoming_matches: [staleDuplicate, provider] });
 const h = setup(row, { fixtureResponse: { data: { playerId: '12', fixtures: [nativeFixture] } } });
 const result = await h.api.fetchPlayerMatches('R000000012', { localPlayerId: '12' });
 assert.deepEqual(h.fixtureCalls, ['12']);
 assert.equal(result.upcoming.length, 2);
 assert.equal(result.upcoming[0].Info.NativeFixtureId, nativeFixture.id);
 assert.equal(result.upcoming[1], provider);
 assert.equal(result.past[0], old);
});

test('wrong-player and denied native schedules never leak another player’s fixture or erase provider data', async () => {
 const row = cache(0);
 for (const fixtureResponse of [{ data: { playerId: '13', fixtures: [nativeFixture] } }, { data: null, error: { code: '42501' } }]) {
  const h = setup(row, { fixtureResponse });
  const previews = [];
  const result = await h.api.fetchPlayerMatches('R000000012', { localPlayerId: 12, onNativeUpcoming: preview => previews.push(preview) });
  assert.deepEqual(previews, []);
  assert.equal(result.nativeUpcomingAvailable, undefined);
  assert.equal(result.upcomingIncomplete, true);
  assert.equal(result.past[0], old);
  await assert.rejects(h.api.fetchPlayerMatches(null, { localPlayerId: 12 }), /published match schedule/);
 }
});

test('profile career can read provider history without fetching the same native schedule twice', async () => {
 const h = setup(cache(0), { fixtureResponse: { data: { playerId: '12', fixtures: [nativeFixture] } } });
 const result = await h.api.fetchPlayerMatches('R000000012', { localPlayerId: 12, includeNativeUpcoming: false });
 assert.deepEqual(h.fixtureCalls, []);
 assert.equal(result.past[0], old);
});

const providerMatch = (name, reference, date = '01/01/2099 11:00') => ({
 Info: { EventName: name, EventUrl: `https://www.rankedin.com/en/${reference}`, Date: date },
});

test('a fresh verified empty fixture cache does not require a RankedIn profile read', async () => {
 const h = setup(cache(0, { upcoming_matches_updated_at: null, updated_at: new Date().toISOString() }));
 const result = await h.api.fetchPlayerMatches('R000000012', { includeHistory: false, requireUpcoming: true });
 assert.equal(result.upcoming.length, 0);
 assert.equal(result.past.length, 0);
 assert.deepEqual(h.calls, []);
});

test('a full shared cache page can still load an uncovered legacy fixture', async () => {
 const all = Array.from({ length: 21 }, (_, index) => ({
  ...providerMatch(`External Fixture ${index + 1}`, 'tournament/751/external'), MatchId: index + 1,
 }));
 const cached = cache(0, { upcoming_matches: all.slice(0, 20) });
 const h = setup(cached, {
  respond: url => {
   assert.equal(url.searchParams.get('takehistory'), 'false');
   const skip = Number(url.searchParams.get('skip'));
   return { Payload: all.slice(skip, skip + 20), HasMore: skip === 0 };
  },
 });
 const result = await h.api.fetchPlayerMatches('R000000012', { includeHistory: false, requireUpcoming: true });
 assert.equal(result.upcoming.length, 21);
 assert.equal(result.upcoming.at(-1).MatchId, 21);
 assert.equal(h.calls.filter(url => url.includes('playerprofileinfo')).length, 1);
 assert.deepEqual(h.calls.filter(url => url.includes('GetPlayerMatches')).map(url => Number(new URL(url).searchParams.get('skip'))), [0, 20]);
 const offline = setup(cached, { fail: true });
 const saved = await offline.api.fetchPlayerMatches('R000000012', { includeHistory: false, requireUpcoming: true });
 assert.deepEqual(Array.from(saved.upcoming, item => item.MatchId), cached.upcoming_matches.map(item => item.MatchId));
});

test('a partly invalid cache refreshes the legacy fixture list instead of treating it as complete', async () => {
 const saved = providerMatch('Cached result', 'tournament/751/external');
 const recovered = providerMatch('Another legacy fixture', 'tournament/752/external');
 const h = setup(cache(0, { upcoming_matches: [saved, { Info: { EventName: 'EventName' } }] }), {
  upcoming: { Payload: [saved, recovered], HasMore: false },
 });
 const result = await h.api.fetchPlayerMatches('R000000012', { includeHistory: false, requireUpcoming: true });
 assert.deepEqual(Array.from(result.upcoming, item => item.Info.EventName), ['Cached result', 'Another legacy fixture']);
 assert.equal(h.calls.filter(url => url.includes('playerprofileinfo')).length, 1);
});

test('native fixture preview arrives while RankedIn is pending and final matches honour handover', async () => {
 let finishProfile;
 const profileResponse = new Promise(resolve => { finishProfile = resolve; });
 const moved = providerMatch('Former tournament', 'tournament/750/transferred');
 const other = providerMatch('Still in RankedIn', 'tournament/751/external');
 const h = setup(cache(360000, { upcoming_matches: [moved, other] }), {
  profileResponse, upcoming: { Payload: [moved, other], HasMore: false },
  fixtureResponse: { data: { playerId: '12', fixtures: [nativeFixture] } },
  handoverResponse: () => ({ data: { '750': { status: 'moved', eventId: '912', slug: null } } }),
 });
 const previews = [];
 const pending = h.api.fetchPlayerMatches('R000000012', {
  localPlayerId: 12, includeHistory: false, requireUpcoming: true, onNativeUpcoming: preview => previews.push(preview),
 });
 try {
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(previews.length, 1);
  assert.equal(previews[0].nativeUpcomingAvailable, true);
  assert.deepEqual(Array.from(previews[0].upcoming, row => row.Info.NativeFixtureId), [nativeFixture.id]);
  assert.equal(h.calls.filter(url => url.includes('playerprofileinfo')).length, 1);
  assert.deepEqual(h.handoverCalls, []);
 } finally {
  finishProfile({ Id: 123 });
 }
 const final = await pending;
 assert.deepEqual(Array.from(final.upcoming, row => row.Info.EventName), ['National Open', 'Still in RankedIn']);
});

test('handover rechecks a stable RankedIn cache and retires fixtures before native publication', async () => {
 const moved = providerMatch('Transferred Open', 'tournament/750/transferred');
 const cancelled = providerMatch('Hidden Open', 'tournament/752/hidden');
 const other = providerMatch('External Open', 'tournament/751/external');
 const league = providerMatch('Distinct league', 'teamleague/750/league');
 let receipts = {};
 const h = setup(cache(0, { upcoming_matches: [moved, cancelled, other, league] }), {
  fixtureResponse: { data: { playerId: '12', fixtures: [] } },
  handoverResponse: () => ({ data: receipts }),
 });
 const load = () => h.api.fetchPlayerMatches('R000000012', { localPlayerId: 12, includeHistory: false, requireUpcoming: true });
 const original = await load();
 assert.deepEqual(Array.from(original.upcoming, row => row.Info.EventName), ['Transferred Open', 'Hidden Open', 'External Open', 'Distinct league']);
 receipts = { '750': { status: 'moved', eventId: '912', slug: 'transferred' }, '752': { status: 'unavailable' } };
 const after = await load();
 assert.deepEqual(Array.from(after.upcoming, row => row.Info.EventName), ['External Open', 'Distinct league']);
 assert.equal(after.nativeUpcomingAvailable, true);
 assert.equal(after.upcomingIncomplete, undefined);
 assert.deepEqual(h.calls, []);
 assert.deepEqual(Array.from(h.handoverCalls, ([name,args]) => [name, Array.from(args.p_provider_ids)]), [
  ['get_public_event_competition_handovers', ['750', '752', '751']],
  ['get_public_event_competition_handovers', ['750', '752', '751']],
 ]);
});

test('an elapsed retired fixture cannot become past history while a separately published result stays', async () => {
 const expired = providerMatch('Old advertised fixture', 'tournament/750/transferred', '01/01/2000 11:00');
 const genuinelyPlayed = { ...old, ChallengeId: 973, Info: { ...old.Info, EventName: 'Saved historical result', EventUrl: '/en/tournament/750/transferred' } };
 const other = providerMatch('External Open', 'tournament/751/external');
 const h = setup(cache(0, { past_matches: [genuinelyPlayed], upcoming_matches: [expired, other] }), {
  handoverResponse: () => ({ data: { '750': { status: 'moved', eventId: '912', slug: null } } }),
 });
 const result = await h.api.fetchPlayerMatches('R000000012', { localPlayerId: 12, includeNativeUpcoming: false });
 assert.deepEqual(Array.from(result.past, row => row.Info.EventName), ['Saved historical result']);
 assert.deepEqual(Array.from(result.upcoming, row => row.Info.EventName), ['External Open']);
 assert.deepEqual(h.fixtureCalls, []);
});

test('temporarily unverified provider tournaments never mask the exact native booking or similar league', async () => {
 const retired = providerMatch('Former Court', 'tournament/750/transferred');
 const league = providerMatch('Distinct league', 'teamleague/750/league');
 const h = setup(cache(0, { upcoming_matches: [retired, league] }), {
  fixtureResponse: { data: { playerId: '12', fixtures: [nativeFixture] } },
  handoverResponse: () => ({ error: { code: '503' } }),
 });
 const result = await h.api.fetchPlayerMatches('R000000012', { localPlayerId: 12, requireUpcoming: true });
 assert.deepEqual(Array.from(result.upcoming, row => row.Info.EventName), ['National Open', 'Distinct league']);
 assert.equal(result.upcoming[0].Info.NativeEventId, '912');
 assert.equal(result.upcomingIncomplete, true);
});
