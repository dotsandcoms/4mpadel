const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const compile = file => ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const source = compile('src/lib/matches.ts');
function decoder(file) {
 const module = { exports: {} };
 vm.runInNewContext(compile(file), { module, exports: module.exports, Date, Intl, URL });
 return module.exports;
}
const decoders = {
 './player-match-archive': decoder('src/lib/player-match-archive.ts'),
 './player-completed-matches': decoder('src/lib/player-completed-matches.ts'),
 './player-upcoming-fixtures': decoder('src/lib/player-upcoming-fixtures.ts'),
 './tournament-handovers': decoder('src/lib/tournament-handovers.ts'),
};
const old = { Info: { EventName: 'Pretoria Major', Date: '14/08/2026', Challenger: { Name: 'A' }, Challenged: { Name: 'B' } }, Score: { Score: [{ Score1: 2, Score2: 1 }], IsSummary: true } };
function setup(row, live = {}) {
 const module = { exports: {} }; const calls = [], rpcCalls = [];
 const query = { select(){return this}, eq(){return this}, async maybeSingle(){return {data:row}} };
 const supabase = { from: () => query, rpc: (name, args) => {
  rpcCalls.push([name, args]);
  return Promise.resolve(live.rpc?.(name, args) ?? { error: { code: 'PGRST202' } });
 } };
 vm.runInNewContext(source, { module, exports: module.exports,
 require: name => decoders[name] || (name === './public-event-source' ? { rankedInPublicEventsEnabled: live.rankedInPublicEventsEnabled !== false }
  : name.includes('supabase') ? { supabase } : { LIVE_AFTER_MS: 0 }),
 Date, URL, AbortController, setTimeout, clearTimeout,
 fetch: async (url, options) => { calls.push(url); if (url.includes('playerprofileinfo')) await live.releaseProfile;
 if(live.fail)throw Error('offline');
 let data = url.includes('playerprofileinfo') ? (live.profile || {Id:123,Statistics:{CareerWinLossDoubles:'0-1',CareerWinLossSingles:'0-0'}}) : url.includes('getlayoutinfo') ? {AnonymousToken:'test-token'} : live.respond ? live.respond(new URL(url)) : url.includes('takehistory=true') ? live.past : live.upcoming;
 if(url.includes('GetPlayerMatches'))assert.equal(options.headers['x-anonymous-token'], 'test-token');
 return {ok:true,json:async()=>data}; } });
 return {api:module.exports,calls,rpcCalls,rpc:supabase.rpc};
}
function cache(age, overrides={}) {const stamp=new Date(Date.now()-age).toISOString();return {past_matches:[old], upcoming_matches:[], past_matches_updated_at:stamp,upcoming_matches_updated_at:stamp,...overrides};}
test('fresh complete cache verifies career totals without requesting matches',async()=>{const h=setup(cache(0));const result=await h.api.fetchPlayerMatches('R1');assert.equal(result.past.length,1);assert.equal(result.career.played,1);assert.equal(h.calls.length,1);});
test('expired cache fetches live results with anonymous token',async()=>{const newer={...old,Info:{...old.Info,EventName:'New result'}};const h=setup(cache(360000),{past:{Payload:[newer]},upcoming:{Payload:[]}});const result=await h.api.fetchPlayerMatches('R1');assert.equal(result.past[0].Info.EventName,'New result');assert.equal(h.calls.length,4);});
test('offline and placeholder responses retain repaired saved results',async()=>{for(const live of [{fail:true},{past:{Payload:[{Info:{EventName:'EventName'}}]},upcoming:{Payload:[]}}]){const h=setup(cache(360000),live);assert.equal((await h.api.fetchPlayerMatches('R1')).past[0].Score.Score[0].Score1,2);}});
test('an older database without any history RPC keeps the legacy app history', async () => {
 const h = setup(cache(0));
 const result = await h.api.fetchPublicPlayerMatchLists('9007199254740995', 'R900000001');
 assert.equal(result.past[0].Info.EventName, old.Info.EventName);
 assert.equal(result.career.played, 1);
 assert.deepEqual(h.rpcCalls.map(([name]) => name).sort(), [
  'get_public_player_archived_tournament_results', 'get_public_player_competition_results',
  'get_public_player_completed_matches', 'get_public_player_rankedin_match_history',
 ].sort());
 assert(!h.calls.some(url => url.includes('takehistory=true')));
});
test('fresh upcoming cache cannot hide expired history',async()=>{const h=setup(cache(0,{past_matches_updated_at:'2020-01-01'}),{past:{Payload:[old]}});await h.api.fetchPlayerMatches('R1');assert(h.calls.some(u=>u.includes('takehistory=true')));assert(!h.calls.some(u=>u.includes('takehistory=false')));});
test('missing or invalid timestamps require live refresh',async()=>{for(const stamp of [null,'bad']){const h=setup(cache(0,{past_matches_updated_at:stamp,updated_at:null}),{past:{Payload:[old]}});await h.api.fetchPlayerMatches('R1');assert(h.calls.some(u=>u.includes('takehistory=true')));}});
test('incomplete live fixture cannot discard published score',async()=>{const h=setup(cache(360000),{past:{Payload:[{...old,Score:{Score:[]}}]},upcoming:{Payload:[]}});assert.equal((await h.api.fetchPlayerMatches('R1')).past[0].Score.Score[0].Score1,2);});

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

test('saved fixtures refresh exact handovers without removing independent league and saved result rows', async () => {
 const tournament = '76543';
 const movedUrl = 'https://www.rankedin.com/en/tournament/76543/cup';
 const leagueUrl = 'https://www.rankedin.com/en/teamleague/76543/league';
 const tomorrow = new Date(Date.now() + 86400000).toISOString();
 const yesterday = new Date(Date.now() - 86400000).toISOString();
 const scheduled = [
  { ChallengeId: 190, Info: { EventName: 'Moved upcoming', Date: tomorrow, EventUrl: movedUrl } },
  { ChallengeId: 191, EventUrl: movedUrl, Info: { EventName: 'Moved elapsed', Date: yesterday, TournamentId: tournament } },
  { ChallengeId: 192, Info: { EventName: 'Unaffected league', Date: tomorrow, EventUrl: leagueUrl, TeamLeagueId: tournament } },
 ];
 let released = false;
 const h = setup(cache(0, { upcoming_matches: scheduled }), {
  rpc(name, args) {
   assert.equal(name, 'get_public_event_competition_handovers');
   assert.deepEqual([...args.p_provider_ids], [tournament]);
   return { data: released ? { [tournament]: { status: 'moved', eventId: '519', slug: 'moved-4m' } } : {} };
  },
 });
 const names = rows => Array.from(rows, row => row.Info.EventName);
 const before = await h.api.fetchPlayerMatches('R1');
 assert.deepEqual(names(before.upcoming), ['Moved upcoming', 'Unaffected league']);
 assert.ok(names(before.past).includes('Moved elapsed'));
 const beforeRequests = [...h.calls];
 released = true;
 const after = await h.api.fetchPlayerMatches('R1');
 assert.deepEqual(names(after.upcoming), ['Unaffected league']);
 assert.deepEqual(names(after.past), [old.Info.EventName]);
 assert.deepEqual(h.calls, beforeRequests);
 assert.equal(h.rpcCalls.length, 2);
});

const fixture=(id,player=123,onFirst=true)=>({Id:id,Date:'0001-01-01T00:00:00',Challenger:{Name:'A',Player2Name:'B',Player1Id:onFirst?player:456},Challenged:{Name:'C',Player2Name:'D',Player2Id:onFirst?789:player},MatchResult:{IsPlayed:true,IsFirstParticipantWinner:true,Score:{FirstParticipantScore:2,SecondParticipantScore:1,DetailedScoring:[]}}});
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

const legacyId = 'R000123456';
const exactPlayerId = '9007199254740993';
const localMatch = {
 id: '80000000-0000-4000-8000-000000000042', eventId: '42', eventName: '4M Open',
 divisionName: 'Open', roundLabel: 'Final', playedAt: '2026-11-01T15:00:00+02:00',
 teamOne: ['A', 'B'], teamTwo: ['C', 'D'], playerTeam: 2, winnerTeam: 1, retired: false,
 sets: [[6, 3], [6, 4]], resultSummary: [2, 0],
};
const archiveReceipt = {
 source: 'archive', coverage: 'complete-provider-feed', playerId: exactPlayerId, rankedinId: legacyId,
 snapshotId: '90000000-0000-4000-8000-000000000042', updatedAt: '2026-11-02T10:30:00+02:00',
 total: 1, matches: [{ ...old, ChallengeId: '170', Info: { ...old.Info, EventName: 'Saved Pretoria final' } }],
 career: {played: 1, wins: 0, losses: 1},
};

test('public match lists use a string 4M ID and read local results without a provider profile', async () => {
 const h = setup(null, { rpc: (name, args) => {
  assert.equal(name, 'get_public_player_competition_results');
  assert.equal(args.p_player_id, exactPlayerId);
  return { data: { playerId: exactPlayerId, matches: [localMatch] } };
 } });
 const previews = [];
 const result = await h.api.fetchPublicPlayerMatchLists(exactPlayerId, undefined, { onSavedMatches: rows => previews.push(rows) });
 assert.equal(h.calls.length, 0);
 assert.equal(result.career, undefined);
 assert.equal(result.past[0].Info.NativeResultId, localMatch.id);
 assert.equal(h.api.isMatchWinner(result.past[0]), false);
 assert.equal(previews[0].past[0].Info.NativeResultId, localMatch.id);
});

test('verified historical archive takes precedence over provider history and retains career totals', async () => {
 const cached = cache(360000, {upcoming_matches: []});
 const h = setup(cached, {
  profile: {Id: 123, Statistics: {CareerWinLossDoubles: '8-2'}},
  upcoming: {Payload: [{ ...old, Info: {...old.Info, Date: '01/01/2099'} }]},
  rpc: (name, args) => {
   if (name === 'get_public_player_rankedin_match_history') {
    assert.equal(args.p_player_id, exactPlayerId);
    assert.equal(args.p_rankedin_id, legacyId);
    return { data: archiveReceipt };
   }
   return {data: { playerId: exactPlayerId, matches: [localMatch] }};
  },
 });
 const result = await h.api.fetchPublicPlayerMatchLists(exactPlayerId, legacyId);
 assert.deepEqual(Array.from(result.past, row => row.Info.EventName), ['4M Open', 'Saved Pretoria final']);
 assert.equal(result.upcoming.length, 1);
 assert.deepEqual(result.career, archiveReceipt.career);
 assert(h.calls.some(url => url.includes('takehistory=false')));
 assert(!h.calls.some(url => url.includes('takehistory=true') || url.includes('ParticipatedEvents')));
});

test('saved-only profiles and Home matches use exact 4M fixtures and verified results without contacting RankedIn', async () => {
 const fixture = {
  id: '32000000-0000-4000-8000-000000000001', eventId: '520', eventName: '4M Upcoming', kind: 'tournament',
  startsAt: '2099-04-09T09:00:00+02:00', status: 'scheduled',
  teamOne: ['Opponent A', 'Opponent B'], teamTwo: ['Fixture Player', 'Partner'], playerTeam: 2,
 };
 const h = setup(null, { rankedInPublicEventsEnabled: false, rpc: (name, args) => {
  assert.equal(args.p_player_id, exactPlayerId);
  if (name === 'get_public_player_upcoming_fixtures') return { data: { playerId: exactPlayerId, fixtures: [fixture] } };
  if (name === 'get_public_player_rankedin_match_history') return { data: archiveReceipt };
  assert.equal(name, 'get_public_player_competition_results');
  return { data: { playerId: exactPlayerId, matches: [localMatch] } };
 } });
 assert.equal((await h.api.fetchPlayerMatches(legacyId)).past.length, 0);
 const result = await h.api.fetchPublicPlayerMatchLists(exactPlayerId, legacyId);
 assert.deepEqual(Array.from(result.past, row => row.Info.EventName), ['4M Open', 'Saved Pretoria final']);
 assert.equal(result.upcoming[0].Info.Challenger.Name, 'Fixture Player');
 assert.equal(result.upcoming[0].Info.NativeEventId, fixture.eventId);
 assert.equal(result.upcoming[0].Info.NativeFixtureId, fixture.id);
 assert.equal((await h.api.fetchUpcomingNativePlayerMatches(exactPlayerId))[0].Info.EventName, '4M Upcoming');
 assert.equal(h.calls.length, 0);
});

test('incomplete archive falls back to existing provider history and career totals', async () => {
 const h = setup(cache(360000), {
  upcoming: {Payload: []}, past: {Payload: [old]},
  rpc: (name) => name === 'get_public_player_rankedin_match_history'
    ? { data: {...archiveReceipt, coverage: 'partial'} } : { error: { code: 'PGRST202' } },
 });
 const result = await h.api.fetchPublicPlayerMatchLists(exactPlayerId, legacyId);
 assert.equal(result.past[0].Info.EventName, old.Info.EventName);
 assert.equal(result.career.played, 1);
 assert(h.calls.some(url => url.includes('takehistory=true')));
 assert(h.rpcCalls.some(([name]) => name === 'get_public_player_completed_matches'));
});

test('aborted public profile requests discard late verified history', async () => {
 const controller = new AbortController();
 let respond;
 const pending = new Promise(resolve => { respond = resolve; });
 const h = setup(null, { rpc: () => pending });
 const request = h.api.fetchPublicPlayerMatchLists(exactPlayerId, null, {
  signal: controller.signal, onSavedMatches: () => assert.fail('An old profile received a late result.'),
 });
 controller.abort();
 respond({ data: { playerId: exactPlayerId, matches: [localMatch] } });
 assert.equal((await request).past.length, 0);
});

function loadSignedInProfile(h, player = {}, rankedInPublicEventsEnabled = true) {
 const code = ts.transpileModule(fs.readFileSync('src/lib/profile.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
 }).outputText;
 const module = { exports: {} };
 const query = {
  select(fields) {
   if (fields.startsWith('*')) assert.equal(fields, '*,player_id_text:id::text');
   return this;
  },
  ilike() { return this; },
  eq() { return this; },
  order() { return this; },
  limit: async () => ({ data: [] }),
  maybeSingle: async () => ({
   data: { id: Number(exactPlayerId), player_id_text: exactPlayerId, rankedin_id: legacyId, ...player },
  }),
 };
 const dependencies = {
  './sapa-main-ranking': decoder('src/lib/sapa-main-ranking.ts'),
  './matches': h.api,
  './public-event-source': { rankedInPublicEventsEnabled },
  './player-match-archive': decoders['./player-match-archive'],
  './supabase': { supabase: { from: () => query, rpc: h.rpc } },
 };
 vm.runInNewContext(code, { module, exports: module.exports, Date, require: name => dependencies[name] || {} });
 return module.exports.fetchProfileBundle('player@example.test');
}

test('signed-in profile uses the verified 4M archive with no provider requests', async () => {
 const recentMatch = {
  ...old, ChallengeId: '171', Info: { ...old.Info, Date: '25/10/2026', IsWinner: true },
 };
 const olderMatch = {
  ...archiveReceipt.matches[0], Info: { ...archiveReceipt.matches[0].Info, IsWinner: false },
 };
 const h = setup(cache(0), {
  rpc: (name, args) => {
   assert.equal(name, 'get_public_player_rankedin_match_history');
   assert.equal(args.p_player_id, exactPlayerId);
   assert.equal(args.p_rankedin_id, legacyId);
   return { data: {
    ...archiveReceipt, total: 2, matches: [olderMatch, recentMatch],
    career: { played: 2, wins: 1, losses: 1 },
   } };
  },
 });
 const { stats } = await loadSignedInProfile(h);
 assert.deepEqual([stats.matchCount, stats.played, stats.wins, stats.losses, stats.winRatio], [2, 2, 1, 1, 50]);
 assert.deepEqual([...stats.lastFive], ['L', 'W']);
 assert.equal(h.calls.length, 0);
 assert.equal(h.rpcCalls.length, 1);
});

test('signed-in profile preserves stored form and a confirmed zero-match archive', async () => {
 const h = setup(cache(0), {
  rpc: () => ({ data: { ...archiveReceipt, total: 0, matches: [], career: { played: 0, wins: 0, losses: 0 } } }),
 });
 const { stats } = await loadSignedInProfile(h, { match_form: 'W/L' });
 assert.equal(stats.played, 0);
 assert.equal(stats.winRatio, 0);
 assert.deepEqual([...stats.lastFive], ['W', 'L']);
 assert.equal(h.calls.length, 0);
});

test('signed-in saved-only stats describe available results when full career data is unavailable', async () => {
 const h = setup(null, { rankedInPublicEventsEnabled: false, rpc: (name, args) => {
  assert.equal(args.p_player_id, exactPlayerId);
  return { data: name === 'get_public_player_competition_results' ? { playerId: exactPlayerId, matches: [localMatch] } : null };
 } });
 const { stats } = await loadSignedInProfile(h, {}, false);
 assert.equal(stats.savedCoverage, true);
 assert.equal(stats.played, 1);
 assert.equal(stats.losses, 1);
 assert.equal(h.calls.length, 0);
 assert.ok(!h.rpcCalls.some(([name]) => name === 'get_public_player_upcoming_fixtures'));
});

test('signed-in profile preserves existing career results when an exact archive is unavailable', async () => {
 for (const reply of [
  { error: { code: 'PGRST202' } },
  { data: null },
  { data: { ...archiveReceipt, playerId: '123' } },
  { data: { ...archiveReceipt, career: undefined } },
 ]) {
  const h = setup(cache(0), {
   profile: { Id: 123, Statistics: { CareerWinLossDoubles: '35-21' } },
   past: { Payload: [old], HasMore: false },
   rpc: () => reply,
  });
  const { stats } = await loadSignedInProfile(h);
  assert.deepEqual([stats.matchCount, stats.played, stats.wins, stats.losses, stats.winRatio], [56, 56, 35, 21, 62.5]);
  assert(h.calls.some(url => url.includes('playerprofileinfo')));
 }
});

const oldTournamentResult = { MatchId: '9007199254740997', Info: { EventName: 'Saved historical results', EventStartDate: '2026-11-03' },
  Score: { Score: [{ Score1: 0, Score2: 2 }], IsSummary: true } };
const tournamentPage = { source: 'archive', coverage: 'published-tournament-results', playerId: exactPlayerId, rankedinId: legacyId,
  total: 1, revision: '0123456789abcdef0123456789abcdef', matches: [oldTournamentResult] };

test('public app result previews show tournament rows promptly and retain them if the provider is offline', async () => {
 let releaseProvider;
 const pending = new Promise(resolve => { releaseProvider = resolve; });
 let previewReady;
 const preview = new Promise(resolve => { previewReady = resolve; });
 const h = setup(null, {
  fail: true, releaseProfile: pending,
  rpc: (name, args) => {
   if (name === 'get_public_player_archived_tournament_results') {
    assert.equal(args.p_player_id, exactPlayerId);
    assert.equal(args.p_rankedin_id, legacyId);
    return { data: tournamentPage };
   }
   if (name === 'get_public_player_competition_results') return { data: { playerId: exactPlayerId, matches: [localMatch] } };
   return { error: { code: 'PGRST202' } };
  },
 });
 const request = h.api.fetchPublicPlayerMatchLists(exactPlayerId, legacyId, { onSavedMatches: list => {
  if (list.past.some(match => match.MatchId === oldTournamentResult.MatchId)) previewReady(list);
 } });
 const beforeProvider = await preview;
 const match = beforeProvider.past.find(row => row.MatchId === oldTournamentResult.MatchId);
 assert.equal(match.Info.ArchivedTournamentResult, true);
 assert.equal(Object.hasOwn(match.Info, 'Date'), false);
 releaseProvider();
 const result = await request;
 assert.deepEqual(Array.from(result.past, row => row.Info.EventName), [oldTournamentResult.Info.EventName, localMatch.eventName]);
 assert.equal(result.career, undefined);
 assert.equal(result.upcoming.length, 0);
});

test('public app merges matching stored results while retaining the provider career and upcoming fixture', async () => {
 const overlap = { MatchId: oldTournamentResult.MatchId, Info: { ...old.Info, Date: '14/08/2026', IsWinner: true }, Score: { Score: [] } };
 const upcoming = { MatchId: '36', Info: { ...old.Info, Date: '01/01/2099' } };
 const h = setup(cache(360000, { past_matches: [] }), {
  profile: { Id:123, Statistics:{ CareerWinLossDoubles:'1-0',CareerWinLossSingles:'0-0' } },
  past: { Payload: [overlap], TotalCount: 1 }, upcoming: { Payload: [upcoming], TotalCount: 1 },
  rpc: name => name === 'get_public_player_archived_tournament_results' ? { data: tournamentPage } : null,
 });
 const result = await h.api.fetchPublicPlayerMatchLists(exactPlayerId, legacyId);
 assert.equal(result.past.filter(match => match.MatchId === overlap.MatchId).length, 1);
 const match = result.past.find(match => match.MatchId === overlap.MatchId);
 assert.equal(match.Info.Date, overlap.Info.Date);
 assert.equal(match.Info.IsWinner, true);
 assert.equal(match.Score.Score[0].Score1, 0);
 assert.equal(match.Score.Score[0].Score2, 2);
 assert.equal(result.career.played, 1);
 assert.equal(result.career.wins, 1);
 assert.equal(result.upcoming[0].MatchId, upcoming.MatchId);
});
