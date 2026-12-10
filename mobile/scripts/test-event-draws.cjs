const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(name, modules = {}, globals = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(`src/lib/${name}.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: name => modules[name] || {}, Date, Promise, Intl, ...globals });
  return mod.exports;
}
const archive = load('rankedin-event-archive');
const draws = load('event-draws', { './rankedin-event-archive': archive });
const { rankedinEventId, eventDrawSource, loadEventDrawStatus, eventDrawPath } = draws;

const hybrid = { id: 470, slug: 'sa-nationals-2026-age-groups', is_manual: true, rankedin_id: '75153' };
const published = [{ Id: 177841, IsPublished: true, ShowDraws: true, TournamentDraws: [{ Id: 644956 }] }];
const unpublished = [{ Id: 177841, IsPublished: false, ShowDraws: false, TournamentDraws: [] }];
function clientFor(rows) {
  const calls = [];
  const client = { from(table) {
    calls.push(table);
    const filters = [];
    const query = {
      select() { return query; },
      order() { return query; },
      eq(key, value) { filters.push(row => row[key] === value); return query; },
      in(key, values) { filters.push(row => values.includes(row[key])); return query; },
      maybeSingle() { return Promise.resolve(rows[table] ?? { data: null, error: null }); },
      then(resolve, reject) {
        const result = rows[table] ?? { data: [], error: null };
        const data = Array.isArray(result.data) ? result.data.filter(row => filters.every(filter => filter(row))) : result.data;
        return Promise.resolve({ ...result, data }).then(resolve, reject);
      },
    };
    return query;
  } };
  return { client, calls };
}
test('event metadata identifies the legacy fallback and supports explicit 4M links', () => {
  assert.equal(eventDrawSource(hybrid), 'rankedin');
  assert.equal(eventDrawSource({ id: 2, is_manual: true }), 'native');
  assert.equal(eventDrawSource({ id: 3 }), 'none');
});
test('URL-linked and explicit native notification draws select the correct source', () => {
  assert.equal(rankedinEventId({ id: 1, rankedin_url: 'https://www.rankedin.com/en/tournament/75153/nationals' }), '75153');
  assert.equal(rankedinEventId({ id: 1, rankedin_url: 'https://example.com/en/tournament/75153' }), null);
  assert.equal(eventDrawSource(hybrid, true), 'native');
});
test('a legacy-only event uses newly published classes without querying native draws', async () => {
  const { client, calls } = clientFor({
    rankedin_results_cache: { data: { has_draw: false, last_synced_at: '2026-10-08T07:16:34Z' } },
    rankedin_cache: { data: { payload: published, updated_at: '2026-10-08T07:24:05Z' } },
  });
  const status = await loadEventDrawStatus(client, { ...hybrid, is_manual: false });
  assert.equal(status.source, 'rankedin');
  assert.equal(status.hasDraw, true);
  assert.deepEqual(calls, ['rankedin_results_cache', 'rankedin_cache']);
});
test('empty classes and a cache read failure preserve a known published draw and results', async () => {
  for (const row of [{ data: { payload: [], updated_at: '2026-10-08T08:00:00Z' } }, { error: new Error('offline') }]) {
    const { client } = clientFor({ rankedin_results_cache: { data: { has_draw: true, has_results: true } }, rankedin_cache: row });
    const status = await loadEventDrawStatus(client, hybrid);
    assert.equal(status.hasDraw, true);
    assert.equal(status.hasResults, true);
  }
});
test('new populated unpublished classes withdraw the draw, but an older snapshot cannot hide a newer draw', async () => {
  for (const [time, expected] of [['2026-10-08T08:00:00Z', false], ['2026-10-08T06:00:00Z', true]]) {
    const { client } = clientFor({
      rankedin_results_cache: { data: { has_draw: true, last_synced_at: '2026-10-08T07:00:00Z' } },
      rankedin_cache: { data: { payload: unpublished, updated_at: time } },
    });
    assert.equal((await loadEventDrawStatus(client, hybrid)).hasDraw, expected);
  }
});
test('classes alone can expose a published draw when the results summary is missing', async () => {
  const { client } = clientFor({ rankedin_cache: { data: { payload: published, updated_at: '2026-10-08T08:00:00Z' } } });
  const status = await loadEventDrawStatus(client, hybrid);
  assert.equal(status.hasDraw, true);
  assert.equal(status.hasResults, false);
});
test('native draws retain published-only reads and match state', async () => {
  const { client, calls } = clientFor({ draws: { data: [{ id: 'native', event_id: 3, status: 'completed' }] }, draw_matches: { count: 1 } });
  const status = await loadEventDrawStatus(client, { id: 3, is_manual: true });
  assert.equal(status.hasDraw, true);
  assert.equal(status.hasResults, true);
  assert.equal(status.isFinished, true);
  assert.equal(status.isLive, true);
  assert.deepEqual(calls, ['draws', 'draw_matches']);
});
test('a published 4M draw opens the native path even with an old RankedIn link', async () => {
  const { client, calls } = clientFor({
    draws: { data: [{ id: 'published', event_id: hybrid.id, status: 'completed', division_id: 'open',
      tournament_divisions: { name: 'Open' } }] },
    draw_matches: { count: 1 },
    rankedin_cache: { data: { payload: unpublished } },
  });
  const status = await loadEventDrawStatus(client, hybrid);
  assert.equal(status.source, 'native');
  assert.equal(status.hasDraw, true);
  assert.equal(status.hasResults, true);
  assert.equal(eventDrawPath(hybrid, status.source, true), '/native-draws/sa-nationals-2026-age-groups');
  const { fetchTournamentDrawChoices } = load('tournament-draw-data', {
    './supabase': { supabase: client }, './event-draws': draws,
  });
  const choices = await fetchTournamentDrawChoices(hybrid, status.source);
  assert.equal(choices.length, 1);
  assert.equal(choices[0].id, 'published');
  assert.equal(choices[0].name, 'Open');
  assert.deepEqual(calls, ['draws', 'draw_matches', 'draws']);
});

test('native drafts and a published draw from another event cannot replace verified legacy choices', async () => {
  const { client, calls } = clientFor({
    draws: { data: [
      { id: 'draft', event_id: hybrid.id, status: 'draft' },
      { id: 'unrelated', event_id: hybrid.id + 1, status: 'published' },
    ] },
    rankedin_cache: { data: { payload: published } },
  });
  const status = await loadEventDrawStatus(client, hybrid);
  assert.equal(status.source, 'rankedin');
  assert.equal(status.hasDraw, true);
  assert.deepEqual(calls, ['draws', 'rankedin_results_cache', 'rankedin_cache']);
  const selectedNative = await loadEventDrawStatus(client, hybrid, true);
  assert.equal(selectedNative.source, 'native');
  assert.equal(selectedNative.hasDraw, false);
});

test('a draft or private event cannot expose a draw from any source', async () => {
  for (const patch of [{ event_status: ' DRAFT ' }, { is_visible: false }, { registration_access: 'code' },
    { registration_access: 'private' }, { sanction_status: 'pending' }, { cancelled_at: '2026-11-02T08:00:00Z' }]) {
    const { client, calls } = clientFor({});
    const status = await loadEventDrawStatus(client, { ...hybrid, ...patch }, true);
    assert.equal(status.source, 'none');
    assert.equal(status.hasDraw, false);
    assert.equal(status.hasResults, false);
    assert.deepEqual(calls, []);
  }
});

test('draw and result links preserve the selected source for hybrid tournaments', () => {
  assert.equal(eventDrawPath(hybrid, 'rankedin'), '/draws/sa-nationals-2026-age-groups');
  assert.equal(eventDrawPath(hybrid, 'rankedin', true), '/results/sa-nationals-2026-age-groups');
  assert.equal(eventDrawPath(hybrid, 'native'), '/native-draws/sa-nationals-2026-age-groups');
});


test('verified mobile draws use exact archive receipts without cache or gateway calls', async () => {
  const event = { id: 501, rankedin_id: '75153', is_manual: false, event_status: 'completed' };
  const calls = [];
  let selected = [{ BaseType: 'Elimination' }];
  let responseError = null;
  const client = {
    rpc(name, args) {
      calls.push([name, args.p_section, args.p_event, args.p_rankedin_id, args.p_class_id, args.p_stage, args.p_strength]);
      const payload = { summary: { classes: published, winners: [], hasResults: true }, classes: published, draw: selected }[args.p_section];
      return { data: { source: 'archive', eventId: event.id, providerId: '75153', section: args.p_section,
        updatedAt: '2026-11-01T12:00:00Z', payload }, error: responseError };
    },
    from() { throw new Error('Unexpected cache read'); },
    functions: { invoke() { throw new Error('Unexpected provider gateway request'); } },
  };
  const data = load('tournament-draw-data', {
    './supabase': { supabase: client }, './rankedin-event-archive': archive, './event-draws': draws,
    './tournament-draw': {
      publishedDrawChoices: rows => rows.map(row => ({ id: row.TournamentDraws[0].Id, classId: String(row.Id), stage: 0, strength: 1 })),
      rankedinDrawSections: payload => payload,
    },
  });
  assert.equal((await loadEventDrawStatus(client, event)).hasResults, true);
  const [choice] = await data.fetchTournamentDrawChoices(event, 'rankedin');
  assert.equal(choice.archived, true);
  assert.equal((await data.fetchTournamentDraw(event, 'rankedin', choice, [])).sections[0].BaseType, 'Elimination');
  selected = null;
  await assert.rejects(data.fetchTournamentDraw(event, 'rankedin', choice, []), /archived division draw is unavailable/);
  responseError = { code: 'PGRST202' };
  await assert.rejects(data.fetchTournamentDraw(event, 'rankedin', choice, []), /archived division draw is unavailable/);
  await assert.rejects(data.fetchTournamentDrawChoices(event, 'rankedin', undefined, { archiveOnly: true }), /archived draw list is unavailable/);
  assert.deepEqual(calls, [
    ['get_rankedin_event_publication', 'summary', 501, '75153', undefined, undefined, undefined],
    ['get_rankedin_event_publication', 'classes', 501, '75153', undefined, undefined, undefined],
    ...Array.from({ length: 3 }, () => ['get_rankedin_event_publication', 'draw', 501, '75153', '177841', 0, 1]),
    ['get_rankedin_event_publication', 'classes', 501, '75153', undefined, undefined, undefined],
  ]);
});

test('the native event switch does not use a legacy draw gateway or cache, even if an archive is unavailable', async () => {
  const flag = load('public-event-source', {}, { process: { env: { EXPO_PUBLIC_RANKEDIN_EVENTS: 'false' } } });
  const currentDraws = load('event-draws', { './rankedin-event-archive': archive, './public-event-source': flag });
  const event = { id: 501, rankedin_id: '75153', is_manual: false, event_status: 'completed' };
  const calls = [];
  const client = {
    rpc(name, args) {
      assert.equal(name, 'get_rankedin_event_publication');
      assert.equal(args.p_event, event.id);
      calls.push(args.p_section);
      return { data: null };
    },
    from() { assert.fail('The event tried to read an unverified legacy cache.'); },
    functions: { invoke() { assert.fail('The event tried to refresh RankedIn.'); } },
  };
  const data = load('tournament-draw-data', {
    './supabase': { supabase: client }, './rankedin-event-archive': archive,
    './event-draws': currentDraws, './public-event-source': flag,
  });
  const status = await currentDraws.loadEventDrawStatus(client, event);
  assert.equal(status.source, 'none');
  assert.equal(status.legacyUnavailable, true);
  assert.equal((await data.fetchTournamentDrawChoices(event, 'rankedin')).length, 0);
  assert.equal((await data.fetchTournamentDraw(event, 'rankedin', { classId: '177841', stage: 0, strength: 0 }, [])).sections.length, 0);
  assert.deepEqual(calls, ['summary', 'classes', 'draw']);
});

test('saved-only events skip RankedIn poster and CDN URLs and keep 4M artwork', () => {
  const flag = load('public-event-source', {}, { URL, process: { env: { EXPO_PUBLIC_RANKEDIN_EVENTS: 'false' } } });
  const provider = 'https://www.rankedin.com/tournament/poster.jpg';
  const cdn = '//rankedin-prod-cdn-assets.z01.azurefd.net/images/poster.png';
  const preserved = 'https://4mpadel.co.za/media/poster.jpg';
  assert.equal(flag.publicEventAsset(provider, cdn, preserved), preserved);
  assert.equal(flag.publicEventAsset(provider, cdn), null);
  const sharedWeb = load('public-event-source');
  assert.equal(sharedWeb.rankedInPublicEventsEnabled, true);
  assert.equal(sharedWeb.publicEventAsset(provider, preserved), provider);
});


test('4M-only tournament, ranking and directory readers retain profile identities and strip provider photos', async () => {
  const provider = 'https://players.rankedin.com/portrait.jpg';
  const cdn = 'https://rankedin-cdn.azurefd.net/portrait.jpg';
  const local = '/players/media/fourm.jpg';
  const rows = [{ id: '7', name: 'Fixture player', rankedin_id: 'R000000007', image_url: cdn,
    additional_images: [provider, 'https://4mpadel.co.za/player.jpg'] }, { id: '8', name: 'Another player', image_url: local }];
  const query = { select() { return this; }, order() { return this; }, eq() { return this; },
    async range() { return { data: rows }; }, async maybeSingle() { return { data: rows[0] }; } };
  const supabase = { from(table) { assert.equal(table, 'players_public'); return query; } };
  for (const flag of ['false', undefined]) {
    const env = { URL, process: { env: { EXPO_PUBLIC_RANKEDIN_EVENTS: flag } } };
    const modules = { './public-event-source': load('public-event-source', {}, env), './supabase': { supabase }, '@/lib/supabase': { supabase },
      './sapa-main-ranking': { rankingRows: () => [], withSapaMainRanking: row => row } };
    const events = load('events', modules, env), rankings = load('rankings', modules, env), players = load('players', modules, env);
    for (const profiles of await Promise.all([events.fetchEventPlayerRankings(), rankings.fetchRankingProfiles(), players.fetchDirectory()])) {
      assert.equal(profiles[0].rankedin_id, 'R000000007');
      assert.equal(profiles[0].image_url, flag === 'false' ? null : cdn);
      assert.equal(profiles[1].image_url, local);
    }
    const profile = await players.fetchPublicPlayer('7');
    assert.deepEqual(Array.from(profile.additional_images), flag === 'false' ? ['https://4mpadel.co.za/player.jpg'] : [provider, 'https://4mpadel.co.za/player.jpg']);
    assert.equal(rows[0].image_url, cdn);
  }
});
