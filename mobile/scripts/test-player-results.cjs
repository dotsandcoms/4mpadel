const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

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
