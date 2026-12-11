const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
function load(file, modules = {}, globals = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: name => modules[name] || {}, Date, Intl, setTimeout, clearTimeout, AbortController, ...globals });
  return mod.exports;
}
const sapa = load('src/lib/sapa-main-ranking.ts');
const now = new Date('2026-11-16T08:00:00Z');
const event = { id: 1, event_name: 'SAPA Cup', is_manual: true, sapa_status: 'Gold', start_date: '2026-11-13', end_date: '2026-11-15', registration_closes_at: '2026-11-16T07:00:00Z' };
const ranking = (rank, points) => [{ ranking_id: 15809, age_group_id: 82, age_group: 'Men-Main', ranking_type: 3, match_type: 'Men-Doubles', rank, points }];
function setup({ row = event, profiles = [], divisions = [], entries = [], nativeDraws = [], provider = {}, rpcData = null, rpcError = null, archivePayloads = {}, env = {} } = {}) {
  const calls = [];
  const archive = load('src/lib/rankedin-event-archive.ts');
  const draws = load('src/lib/event-draws.ts', { './rankedin-event-archive': archive });
  const teams = load('src/lib/event-teams.ts', { './sapa-main-ranking': sapa, './website/player-ranking-selection': {} });
  const rankings = load('src/lib/rankings.ts', {}, { process: { env } });
  const publicEvents = load('src/lib/public-event-source.ts', {}, { process: { env } });
  const api = load('src/lib/event-documents.ts', {
    './supabase': { supabase: { from(table) {
      assert.equal(table, 'draws');
      return { select: columns => {
        assert.equal(columns, 'id, status');
        return { eq: (field, eventId) => {
          assert.equal(field, 'event_id');
          return { in: (status, statuses) => {
            assert.equal(status, 'status');
            calls.push(['draws', eventId]);
            return { data: nativeDraws.filter(draw => statuses.includes(draw.status)) };
          } };
        } };
      } };
    }, rpc: async (name, args) => { calls.push([name, args]);
      if (name === 'get_event_points_sheet') return { data: rpcData, error: rpcError };
      const section = name === 'get_rankedin_event_roster' ? 'roster' : args.p_section;
      return { data: Object.hasOwn(archivePayloads, section) ? {
        source: 'archive', eventId: args.p_event, providerId: args.p_rankedin_id, section,
        updatedAt: '2026-11-15T14:00:00Z', payload: archivePayloads[section],
      } : null }; } } },
    './events': { fetchEvent: async () => row, fetchEventPlayerRankings: async () => { calls.push('profiles'); return profiles; }, fetchDivisions: async () => divisions, fetchPublicEntries: async () => entries },
    './event-teams': teams, './event-draws': draws, './rankedin-event-archive': archive, './sapa-main-ranking': sapa, './rankings': rankings,
    './public-event-source': publicEvents,
  }, { fetch: async url => { calls.push(url); const match = Object.entries(provider).find(([key]) => url.includes(key)); if (!match) throw Error('Unexpected URL: ' + url); return { ok: true, json: async () => match[1] }; } });
  return { ...api, calls };
}
test('player-list availability requires a SAPA tier, a verified elapsed deadline and a non-cancelled event', () => {
  const api = setup();
  assert.equal(api.canDownloadPlayerList(event, now), true);
  assert.equal(api.canDownloadPlayerList({ ...event, registration_closes_at: now.toISOString() }, now), true);
  for (const row of [{ ...event, sapa_status: 'None' }, { ...event, sapa_status: null }, { ...event, event_status: 'cancelled' }, { ...event, registration_closes_at: 'invalid' }, { ...event, registration_closes_at: null }, { ...event, registration_closes_at: '2026-11-17T08:00:00Z' }, { ...event, registration_opens_at: '2026-11-18T08:00:00Z' }]) assert.equal(api.canDownloadPlayerList(row, now), false);
});
test('generation rechecks reopened registration before reading players or producing a PDF', async () => {
  const api = setup({ row: { ...event, registration_closes_at: '2026-11-20T10:00:00Z' } });
  await assert.rejects(api.fetchEventEntrySheet(1, now), /after registrations close/);
  assert.equal(api.calls.length, 0);
});
test('manual sheets deduplicate mirrored partners by division and never include withdrawn entries or private fields', async () => {
  const api = setup({ divisions: [{ id: 'd1', name: 'Men Open' }],
    profiles: [{ id: 1, name: 'A & B', gender: 'male', rankings: ranking(1, 1000), email: 'private@test.invalid' }, { id: 2, name: 'Second Player', gender: 'male', rankings: ranking(3, 700) }],
    entries: [{ id: 'e1', division_id: 'd1', full_name: 'A & B', partner_name: 'Second Player', email_hash: 'one', partner_email_hash: 'two' }, { id: 'e2', division_id: 'd1', full_name: 'Second Player', partner_name: 'A & B', email_hash: 'two', partner_email_hash: 'one' }, { id: 'e3', division_id: 'd1', full_name: 'Withdrawn', status: 'withdrawn' }],
  });
  const sheet = await api.fetchEventEntrySheet(1, now);
  assert.equal(sheet.registrationClosesAt, event.registration_closes_at);
  assert.equal(sheet.divisions[0].teams.length, 1); assert.equal(sheet.divisions[0].teams[0].total, 1700);
  assert.equal(sheet.divisions[0].teams[0].players[0].rank, 1);
  assert.ok(!JSON.stringify(sheet).includes('private@test.invalid')); assert.ok(!JSON.stringify(sheet).includes('email_hash'));
});
test('entry sheets never borrow SAPA points from duplicate names or a mismatched provider ID', () => {
  const api = setup(), profiles = [{ id: 1, name: 'Same', rankedin_id: 'R1', rankings: ranking(1, 1000) }, { id: 2, name: 'Same', rankedin_id: 'R2', rankings: ranking(2, 900) }];
  assert.equal(api.sheetPlayer('Same', profiles).points, null);
  assert.equal(api.sheetPlayer('Same', profiles, { rankedinId: 'R3' }).points, null);
  assert.equal(api.sheetPlayer('Same', profiles, { rankedinId: 'R2' }).points, 900);
  const rows = api.rankedinEntryTeams({ Participants: [{ Participant: { FirstPlayer: { Name: 'Same', RankedinId: 'R1' }, SecondPlayer: { Name: 'Unknown', RankedinId: 'R4' } } }, { Participant: { HasCancelation: true, FirstPlayer: { Name: 'Cancelled' } } }] }, profiles);
  assert.equal(rows.length, 1); assert.equal(rows[0].total, null);
});
test('external points must be explicitly published, active SAPA awards, and retain true zero points', () => {
  const api = setup();
  const row = { Player1Name: 'One', Player2Name: 'Two', Standing: 3, StandingRangeTo: 4, RankingPoint: { RankingId: 15809, IsActive: true, Points: 936 } };
  const rows = api.rankedinPointsRows({ Data: [row, { ...row, RankingPoint: { ...row.RankingPoint, Points: 0 } }, { ...row, RankingPoint: { ...row.RankingPoint, RankingId: 16482 } }, { ...row, RankingPoint: { ...row.RankingPoint, IsActive: false } }, { ...row, RankingPoint: null }] }, 15809);
  assert.equal(rows.length, 2); assert.equal(rows[0].points, 936); assert.equal(rows[0].position, '3-4'); assert.equal(rows[1].points, 0);
});
test('unfinished RankedIn tournaments never expose a points-updated sheet', async () => {
  const api = setup({ provider: { GetStandingsAsync: { IsFinished: false, Classes: [{ Id: 4, Name: 'Open' }], Rankings: [{ Id: 15809 }] } } });
  assert.equal(await api.fetchEventPointsSheet({ ...event, is_manual: false, rankedin_id: '76235' }), null);
  assert.equal(api.calls.length, 2);
  assert.equal(api.calls[0][0], 'get_rankedin_event_publication');
});
test('completed RankedIn tournaments use the SAPA ranking ID and report points per player', async () => {
  const api = setup({ nativeDraws: [{ id: 'draft', status: 'draft' }], provider: { GetStandingsAsync: { IsFinished: true, Classes: [{ Id: 4, Name: 'Open' }], Rankings: [{ Id: 16482 }, { Id: 15809 }] }, GetResultsAsync: { Data: [{ Player1Name: 'One', Player2Name: 'Two', Standing: 1, RankingPoint: { RankingId: 15809, IsActive: true, Points: 2600 } }] } } });
  const sheet = await api.fetchEventPointsSheet({ ...event, rankedin_id: '76235' });
  assert.equal(sheet.divisions[0].rows[0].points, 2600); assert.equal(sheet.divisions[0].rows[0].players.length, 2);
  assert.deepEqual(api.calls[0], ['draws', event.id]);
  assert.ok(api.calls[3].includes('rankingId=15809'));
});
test('native points use the public final-awards projection and reject failed loads', async () => {
  const api = setup({ rpcData: { updatedAt: now.toISOString(), divisions: [{ name: 'Open', rows: [{ position: 'Winner', players: ['One'], points: 1000 }] }] } });
  assert.equal((await api.fetchEventPointsSheet(event)).divisions[0].rows[0].points, 1000);
  assert.equal(api.calls[0][0], 'get_event_points_sheet');
  await assert.rejects(setup({ rpcError: Error('Unavailable') }).fetchEventPointsSheet(event), /could not load/);
});
test('a completed 4M draw with a retained RankedIn link publishes only native points', async () => {
  const linked = { ...event, rankedin_url: 'https://www.rankedin.com/en/tournament/76235/final' };
  const api = setup({
    nativeDraws: [{ id: '4m', status: 'completed' }],
    rpcData: { updatedAt: now.toISOString(), divisions: [{ name: '4M Open', rows: [{ position: 'Winner', players: ['One'], points: 1000 }] }] },
  });
  assert.equal((await api.fetchEventPointsSheet(linked)).divisions[0].rows[0].points, 1000);
  assert.deepEqual(api.calls.map(call => call[0]), ['draws', 'get_event_points_sheet']);
});

test('a published 4M draw supersedes cached archived points and waits for its own awards', async () => {
  const linked = { ...event, rankedin_id: '76235' };
  const nativeDraws = [];
  const api = setup({ nativeDraws, archivePayloads: {
    points: { rankingId: 15809, divisions: [{ name: 'Legacy Open', rows: [{ position: 'Winner', players: ['One'], points: 2000 }] }] },
  } });
  assert.equal((await api.fetchEventPointsSheet(linked)).divisions[0].rows[0].points, 2000);
  nativeDraws.push({ id: '4m', status: 'published' });
  assert.equal(await api.fetchEventPointsSheet(linked), null);
  assert.deepEqual(api.calls.map(call => call[0]), ['draws', 'get_rankedin_event_publication', 'draws', 'get_event_points_sheet']);
});

test('with live rankings disabled, event points retain native awards and verified archives without falling back to RankedIn', async () => {
  const env = { EXPO_PUBLIC_RANKEDIN_RANKINGS: 'false' };
  const linked = { ...event, rankedin_id: '76235', event_status: 'completed', is_manual: false };
  const divisions = [{ name: 'Open', rows: [{ position: '1', players: ['One'], points: 2000 }] }];
  const missingArchive = setup({ env });
  assert.equal(await missingArchive.fetchEventPointsSheet(linked), null);
  assert.deepEqual(missingArchive.calls.map(call => call[0]), ['get_rankedin_event_publication']);
  const archived = setup({ env, archivePayloads: { points: { rankingId: 15809, divisions } } });
  assert.equal((await archived.fetchEventPointsSheet(linked)).divisions[0].rows[0].points, 2000);
  assert.deepEqual(archived.calls.map(call => call[0]), ['get_rankedin_event_publication']);
  const native = setup({ env, nativeDraws: [{ id: 'current', status: 'completed' }], rpcData: { updatedAt: now.toISOString(), divisions } });
  assert.equal((await native.fetchEventPointsSheet({ ...linked, is_manual: true })).divisions[0].rows[0].points, 2000);
  assert.deepEqual(native.calls.map(call => call[0]), ['draws', 'get_event_points_sheet']);
});

test('with live events disabled, the archived player list and points are available only from verified records', async () => {
  const env = { EXPO_PUBLIC_RANKEDIN_EVENTS: 'false' };
  const row = { ...event, is_manual: false, rankedin_id: '76235', event_status: 'completed' };
  const missing = setup({ row, env });
  assert.equal(await missing.readSavedEventRoster(row), null);
  await assert.rejects(missing.fetchEventEntrySheet(row.id, now), /No verified player list/);
  assert.equal(await missing.fetchEventPointsSheet(row), null);
  assert.ok(missing.calls.every(call => call === 'profiles' || call[0].startsWith('get_rankedin_event_')));
  const roster = [{ classId: '8', name: 'Saved Open', teams: [{ entryId: '20', position: 1, players: [{ name: 'Saved Player' }] }] }];
  const saved = setup({ row, env, archivePayloads: { roster } });
  assert.equal((await saved.readSavedEventRoster(row)).payload[0].teams[0].players[0].name, 'Saved Player');
  assert.equal((await saved.fetchEventEntrySheet(row.id, now)).divisions[0].teams[0].players[0].name, 'Saved Player');
});

test('Player-list PDF escapes names and uses repeated table headers', () => {
  const pdf = load('src/lib/event-pdf-html.ts');
  const html = pdf.entrySheetHtml({ eventName: '<script>unsafe</script>', generatedAt: now.toISOString(), registrationClosesAt: event.registration_closes_at, dates: 'Nov 2026', divisions: [{ name: 'Men & Women', teams: [{ position: 1, players: [{ name: 'Player <One>', rank: 3, points: 0, country: 'ZA' }], total: null }] }] });
  assert.ok(!html.includes('<script>')); assert.ok(html.includes('&lt;script&gt;')); assert.ok(html.includes('Men &amp; Women')); assert.ok(html.includes('Player &lt;One&gt;'));
  assert.ok(html.includes('<thead>')); assert.ok(html.includes('page-break-inside:avoid')); assert.ok(html.includes('0 points'));
  assert.match(html, /Registration closes: 16 Nov 2026, 09:00 SAST/);
  assert.match(html, /Generated 16 Nov 2026, 10:00 SAST/);
});


test('verified historical mobile PDFs use projected roster and points with no provider request', async () => {
  const row = { ...event, is_manual: false, rankedin_id: '76235', event_status: 'completed' };
  const archivePayloads = {
    roster: [{ classId: '8', name: 'Saved Open', teams: [{ entryId: '20', position: 1,
      players: [{ name: 'Saved Player', rankedinId: 'R000000303' }, { name: 'Unlinked Partner', country: 'ZA' }] }] }],
    points: { rankingId: 15809, divisions: [{ name: 'Saved Open', rows: [{ position: '1', players: ['Saved Player'], points: 0 }] }] },
  };
  const api = setup({ row, archivePayloads, profiles: [
    { id: 11, name: 'Saved Player', rankedin_id: 'R000000303', rankings: ranking(5, 35) },
    { id: 13, name: 'Unlinked Partner', rankedin_id: 'R000000809', rankings: ranking(1, 800) },
  ] });
  const entry = await api.fetchEventEntrySheet(row.id, now);
  assert.equal(entry.divisions[0].name, 'Saved Open');
  assert.equal(entry.divisions[0].teams[0].players[0].points, 35);
  assert.equal(entry.divisions[0].teams[0].players[1].points, null);
  assert.equal((await api.fetchEventPointsSheet(row, true)).divisions[0].rows[0].points, 0);
  assert.deepEqual(api.calls.map(call => typeof call === 'string' ? call : call[0]),
    ['profiles', 'get_rankedin_event_roster', 'get_rankedin_event_publication']);
  const withoutAwards = setup({ row, archivePayloads: { points: null } });
  assert.equal(await withoutAwards.fetchEventPointsSheet(row, true), null);
  assert.equal(withoutAwards.calls.length, 1);
});
