const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function compile(path) {
 return ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
}
const source = compile('src/lib/rankings.ts');
const sapaMain = {}, edition = {};
vm.runInNewContext(compile('src/lib/sapa-main-ranking.ts'), { exports: sapaMain });
vm.runInNewContext(compile('src/lib/sapa-main-ranking-edition.ts'), { exports: edition, Date });
const targetDate = '2026-11-30';
const main = { ranking_id: 15809, ranking_type: 4, age_group_id: 83, ranking_participant_id: '42',
 ranking_date: `${targetDate}T00:00:00Z`, rank: '2', points: '500', match_type: 'Women-Doubles' };
const player = { rankedin_id: 'R000328907', rank_label: '2', points: 500, gender: 'Women',
 category: 'Men', sapa_main_label: 'SAPA Women-Main', rankings: [main] };
const row = (rank, change, date = targetDate) => ({ RankedinId: player.rankedin_id, Standing: rank, StandingDiff: change,
 Participant: { Id: 42 }, ParticipantPoints: { RankingParticipantId: '42', RankingDate: date, Points: 500.2 } });
function setup(cached, live, fail = false, displayedPlayer = player, receipt = { data: null, error: { code: 'PGRST202' } }) {
  let requests = 0; const urls = [], reads = [];
  const query = { select() { return this; }, eq(key, value) { if (key === 'url') urls.push(value); return this; }, async maybeSingle() { return { data: { payload: { Payload: [cached] }, updated_at: new Date().toISOString() } }; } };
  const mod = { exports: {} };
  const modules = {
    './sapa-main-ranking': sapaMain, './sapa-main-ranking-edition': edition,
    '@/lib/supabase': { supabase: { from: () => query, rpc: async (name, args) => { reads.push([name, { ...args }]); return typeof receipt === 'function' ? receipt(args) : receipt; } } },
  };
  vm.runInNewContext(source, { module: mod, exports: mod.exports, require: name => modules[name], Date, AbortController, setTimeout, clearTimeout,
    fetch: async () => { requests++; if (fail) throw new Error('Offline'); return { ok: true, json: async () => ({ Payload: [live] }) }; } });
  return { run: () => mod.exports.fetchHomeRankingChange(displayedPlayer), requests: () => requests, urls, reads };
}
test('a missing exact RPC keeps the legacy refresh for the same dated Home player', async () => {
 const api = setup(row(2, 5, '2026-11-29'), row(2, -4));
 assert.equal(await api.run(), -4);
 assert.equal(api.requests(), 1);
 assert.equal(api.urls.length, 1);
 assert.match(api.urls[0], /rankingType=4&ageGroup=83/);
});
test('a matching dated legacy cache avoids a live request', async () => {
 const api = setup(row(2, 0), row(2, -4), false, player, { data: null, error: { code: '42883' } });
 assert.equal(await api.run(), 0);
 assert.equal(api.requests(), 0);
});
test('an offline legacy response from the wrong edition or player does not display movement', async () => {
 for (const cached of [row(2, 5, '2026-11-29'), row(1, 5), { ...row(2, 5), Participant: { Id: 17 } }]) {
  const api = setup(cached, null, true);
  assert.equal(await api.run(), null);
  assert.equal(api.requests(), 1);
  assert.ok(api.urls.every(url => url.includes('ageGroup=83')));
 }
});

const own = { providerId: player.rankedin_id, participantId: '42', name: 'Home player', rank: 2, points: 500.2, change: 0 };
const stored = (candidate = own) => ({ data: candidate, error: null });
const exactCall = ['get_public_sapa_main_ranking_player', {
 p_category: 'women', p_edition: targetDate, p_provider_id: player.rankedin_id, p_participant_id: '42',
}];

test('Home uses a single exact row, keeping known zero distinct from unavailable movement', async () => {
 for (const change of [-2, 0, null]) {
  const api = setup(row(2, 10), row(2, 10), false, player, stored({ ...own, change }));
  assert.equal(await api.run(), change);
  assert.deepEqual(api.reads, [exactCall]);
  assert.equal(api.urls.length, 0);
  assert.equal(api.requests(), 0);
 }
});

test('Home rejects foreign or malformed rows and never falls back on a missing edition', async () => {
 for (const receipt of [
  stored({ ...own, participantId: '17' }),
  stored({ ...own, providerId: 'R999' }),
  stored({ ...own, points: 501 }),
  stored({ ...own, rank: 3 }),
  stored({ ...own, change: '2' }),
  stored(null),
  { data: null, error: { code: '42501' } },
 ]) {
  const api = setup(row(2, 10), row(2, 10), false, player, receipt);
  assert.equal(await api.run(), null);
  assert.deepEqual(api.reads, [exactCall]);
  assert.equal(api.urls.length, 0);
  assert.equal(api.requests(), 0);
 }
 const stale = { ...player, rankings: [{ ...main, ranking_date: '2026-11-29' }] };
 const olderEdition = setup(row(2, 10), row(2, 10), false, stale, args =>
  args.p_edition === targetDate ? stored() : stored(null));
 assert.equal(await olderEdition.run(), null);
 assert.equal(olderEdition.reads[0][1].p_edition, '2026-11-29');
 assert.equal(olderEdition.requests(), 0);
});

test('incomplete or inconsistent Home profile evidence makes no ranking request', async () => {
 for (const incomplete of [
  { ...player, rankedin_id: null }, { ...player, rank_label: '3' }, { ...player, points: 501 },
  { ...player, rankings: [] }, { ...player, rankings: [{ ...main, ranking_participant_id: null }] },
  { ...player, rankings: [{ ...main, ranking_date: null }] }, { ...player, rankings: [{ ...main, ranking_date: '2026-11-31' }] },
  { ...player, rankings: [{ ...main, ranking_type: null }] },
 ]) {
  const api = setup(row(2, 10), row(2, 10), false, incomplete);
  assert.equal(await api.run(), null);
  assert.equal(api.reads.length, 0);
  assert.equal(api.urls.length, 0);
  assert.equal(api.requests(), 0);
 }
});
