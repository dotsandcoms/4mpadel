const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function loadModule(file, dependencies = {}) {
  const moduleValue = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(`src/lib/${file}.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module: moduleValue, exports: moduleValue.exports, URL, Date, Promise, require: name => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency ${name}`);
    return dependencies[name];
  } });
  return moduleValue.exports;
}
const visibility = loadModule('public-event-competition');
const drawStatus = loadModule('event-draws', {
  './public-event-competition': visibility,
  './club-league-publication': loadModule('club-league-publication'),
});
const { rankedinEventId, eventDrawSource, loadEventDrawStatus, readArchivedEventRoster, eventDrawPath } = drawStatus;

const hybrid = { id: 470, slug: 'sa-nationals-2026-age-groups', is_manual: true, rankedin_id: '75153' };
const published = [{ Id: 177841, IsPublished: true, ShowDraws: true, TournamentDraws: [{ Id: 644956 }] }];
const unpublished = [{ Id: 177841, IsPublished: false, ShowDraws: false, TournamentDraws: [] }];
test('hidden and cancelled tournaments bypass 4M and provider draw reads', async () => {
  const denied = () => assert.fail('The private event attempted to read public competition data');
  const client = { from: denied, rpc: denied, functions: { invoke: denied } };
  const { fetchTournamentDrawChoices, fetchTournamentDraw } = loadModule('tournament-draw-data', {
    './supabase': { supabase: client }, './event-draws': drawStatus, './public-event-competition': visibility, './tournament-draw': {},
  });
  for (const flags of [{ is_visible: false }, { event_status: 'CANCELED' }, { event_status: 'draft' },
    { cancelled_at: '2026-12-02' }, { registration_access: 'code' }, { sanction_status: 'pending' }]) {
    const event = { ...hybrid, ...flags };
    assert.equal(eventDrawSource(event), 'none');
    assert.equal((await loadEventDrawStatus(client, event, 'rankedin')).hasDraw, false);
    assert.equal(await readArchivedEventRoster(client, { ...event, is_manual: false }), null);
    for (const source of ['native', 'rankedin']) {
      assert.equal((await fetchTournamentDrawChoices(event, source)).length, 0);
      await assert.rejects(fetchTournamentDraw(event, source, { id: 'fixture-draw' }, []), /tournament draw is unavailable/);
    }
  }
});
test('an exact archived summary enables draws and results with no legacy cache reads', async () => {
  const event = { ...hybrid, is_manual: false };
  const client = { from() { assert.fail('Legacy cache queried'); }, async rpc(name, args) {
    assert.equal(name, 'get_rankedin_event_publication');
    assert.equal(args.p_event, event.id);
    assert.equal(args.p_rankedin_id, event.rankedin_id);
    assert.equal(args.p_section, 'summary');
    return { data: { source: 'archive', eventId: event.id, providerId: event.rankedin_id, section: 'summary',
      updatedAt: '2026-11-18T10:20:00Z', payload: { classes: published, winners: [], hasResults: true } } };
  } };
  const status = await loadEventDrawStatus(client, event);
  assert.equal(status.source, 'rankedin');
  assert.equal(status.isFinished, true);
  assert.equal(status.hasDraw, true);
  assert.equal(status.hasResults, true);
});

test('an archived division choice keeps its bracket off the legacy cache and gateway', async () => {
  const event = { ...hybrid, is_manual: false };
  const parser = loadModule('tournament-draw');
  const local = require('./fixtures/tournament-draw.json');
  const calls = [];
  let bracketAvailable = true;
  const legacy = () => assert.fail('An archived choice attempted a legacy provider read');
  const client = { from: legacy, functions: { invoke: legacy }, async rpc(name, args) {
    calls.push([name, { ...args }]);
    if (args.p_section === 'draw' && !bracketAvailable) return { error: { message: 'Archive read unavailable' } };
    return { data: { source: 'archive', eventId: event.id, providerId: event.rankedin_id, section: args.p_section,
      updatedAt: '2026-11-18T10:20:00Z', payload: args.p_section === 'classes' ? local.classes : local.draw } };
  } };
  const { fetchTournamentDrawChoices, fetchTournamentDraw } = loadModule('tournament-draw-data', {
    './supabase': { supabase: client }, './event-draws': drawStatus, './public-event-competition': visibility, './tournament-draw': parser,
  });
  const [choice] = await fetchTournamentDrawChoices(event, 'rankedin');
  assert.equal(choice.archived, true);
  assert.equal((await fetchTournamentDraw(event, 'rankedin', choice, [])).sections.length, 4);
  bracketAvailable = false;
  await assert.rejects(fetchTournamentDraw(event, 'rankedin', choice, []), /saved division draw could not load/);
  assert.deepEqual(calls, [
    ['get_rankedin_event_publication', { p_event: event.id, p_rankedin_id: event.rankedin_id, p_section: 'classes' }],
    ...Array.from({ length: 2 }, () => ['get_rankedin_event_publication', { p_event: event.id, p_rankedin_id: event.rankedin_id,
      p_section: 'draw', p_class_id: choice.classId, p_stage: choice.stage, p_strength: choice.strength }]),
  ]);
});

function clientFor(rows) {
  const calls = [], filters = [];
  const client = { from(table) {
    calls.push(table);
    const predicates = [];
    const query = { select() { return query; },
      eq(column, value) { predicates.push(row => row[column] === value); filters.push([table, column, value]); return query; },
      in(column, values) { predicates.push(row => values.includes(row[column])); filters.push([table, column, Array.from(values)]); return query; },
      maybeSingle() { return Promise.resolve(rows[table] ?? { data: null, error: null }); },
      then(resolve, reject) {
        const result = rows[table] ?? { data: [], error: null };
        return Promise.resolve(Array.isArray(result.data) ? { ...result, data: result.data.filter(row => predicates.every(predicate => predicate(row))) } : result).then(resolve, reject);
      },
    };
    return query;
  } };
  return { client, calls, filters };
}
test('linked historical draws remain the fallback for 4M registrations', () => {
  assert.equal(eventDrawSource(hybrid), 'rankedin');
  assert.equal(eventDrawSource({ id: 2, is_manual: true }), 'native');
  assert.equal(eventDrawSource({ id: 3 }), 'none');
});
test('only authentic RankedIn links provide an external source identity', () => {
  assert.equal(rankedinEventId({ id: 1, rankedin_url: 'https://www.rankedin.com/en/tournament/75153/nationals' }), '75153');
  assert.equal(rankedinEventId({ id: 1, rankedin_url: 'https://example.com/en/tournament/75153' }), null);
});
test('newly published historical classes override a stale unpublished status when no native draw is public', async () => {
  const { client, calls } = clientFor({
    draws: { data: [{ id: 'private', event_id: hybrid.id, status: 'draft' }, { id: 'foreign', event_id: 999, status: 'published' }] },
    rankedin_results_cache: { data: { has_draw: false, last_synced_at: '2026-10-08T07:16:34Z' } },
    rankedin_cache: { data: { payload: published, updated_at: '2026-10-08T07:24:05Z' } },
  });
  const status = await loadEventDrawStatus(client, hybrid);
  assert.equal(status.source, 'rankedin');
  assert.equal(status.hasDraw, true);
  assert.deepEqual(calls, ['draws', 'rankedin_results_cache', 'rankedin_cache']);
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
test('a published draw for the exact 4M event supplies status before either historical cache is read', async () => {
  const { client, calls, filters } = clientFor({ draws: { data: [{ id: 'native', event_id: hybrid.id, status: 'completed' },
    { id: 'private', event_id: hybrid.id, status: 'draft' }, { id: 'foreign', event_id: 999, status: 'published' }] }, draw_matches: { count: 1 } });
  const status = await loadEventDrawStatus(client, hybrid);
  assert.equal(status.source, 'native');
  assert.equal(status.hasDraw, true);
  assert.equal(status.hasResults, true);
  assert.equal(status.isFinished, true);
  assert.equal(status.isLive, true);
  assert.deepEqual(calls, ['draws', 'draw_matches']);
  assert.deepEqual(filters.slice(0, 3), [['draws', 'event_id', hybrid.id], ['draws', 'status', ['published', 'in_progress', 'completed']], ['draw_matches', 'draw_id', ['native']]]);
});
test('explicit public links retain their native or historical source and imported events stay on the historical source', async () => {
  const { client, calls } = clientFor({ rankedin_results_cache: { data: { has_draw: true } } });
  assert.equal((await loadEventDrawStatus(client, hybrid, 'native')).source, 'native');
  assert.deepEqual(calls, ['draws']);
  calls.length = 0;
  assert.equal((await loadEventDrawStatus(client, hybrid, 'rankedin')).source, 'rankedin');
  assert.deepEqual(calls, ['rankedin_results_cache', 'rankedin_cache']);
  calls.length = 0;
  assert.equal((await loadEventDrawStatus(client, { ...hybrid, is_manual: false })).source, 'rankedin');
  assert.deepEqual(calls, ['rankedin_results_cache', 'rankedin_cache']);
});
test('a detached tournament ignores former cache, archives and old source hints until its own draw is published', async () => {
  const detached = { ...hybrid, rankedin_id: null, rankedin_url: null };
  for (const status of ['draft', 'published', 'completed']) {
    const { client, calls } = clientFor({
      draws: { data: [{ id: 'own', event_id: detached.id, status }, { id: 'unrelated', event_id: 999, status: 'completed' }] },
      draw_matches: { count: status === 'completed' ? 1 : 0 },
      rankedin_results_cache: { data: { has_draw: true, has_results: true, classes: published } },
      rankedin_cache: { data: { payload: published } },
    });
    client.rpc = () => assert.fail('Former provider archive queried');
    const result = await loadEventDrawStatus(client, detached, 'rankedin');
    assert.equal(result.source, 'native');
    assert.equal(result.hasDraw, status !== 'draft');
    assert.equal(result.hasResults, status === 'completed');
    assert.equal(result.isFinished, status === 'completed');
    assert.deepEqual(calls, status === 'draft' ? ['draws'] : ['draws', 'draw_matches']);
  }
});
test('failure to check current native publication does not expose stale provider results', async () => {
  const { client, calls } = clientFor({ draws: { error: new Error('offline') } });
  await assert.rejects(loadEventDrawStatus(client, hybrid), /offline/);
  assert.deepEqual(calls, ['draws']);
});
test('draw and result links preserve the selected source for hybrid tournaments', () => {
  assert.equal(eventDrawPath(hybrid, 'rankedin'), '/draws/sa-nationals-2026-age-groups');
  assert.equal(eventDrawPath(hybrid, 'rankedin', true), '/results/sa-nationals-2026-age-groups');
  assert.equal(eventDrawPath(hybrid, 'native'), '/native-draws/sa-nationals-2026-age-groups');
});

test('a clearly typed Club League skips every generic tournament evidence source', async () => {
  const { calendarEvent } = require('./fixtures/club-league-round.cjs');
  for (const event of [calendarEvent, { ...calendarEvent, is_manual: true, rankedin_id: 'different' }]) {
    assert.equal(rankedinEventId(event), null);
    assert.equal(eventDrawSource(event), 'none');
    const client = { from() { assert.fail('Club League looked up as tournament'); }, rpc() { assert.fail('Tournament archive queried'); } };
    assert.equal((await loadEventDrawStatus(client, event)).source, 'none');
  }
});
