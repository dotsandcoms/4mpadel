import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const classes = [{
  Id: 18, IsPublished: true, Name: 'Men Open',
  TournamentDraws: [{ Id: 22, Stage: 0, Strength: 2, Name: 'Unstored choice' }, { Id: 21, Stage: 0, Strength: 0, Name: 'Knockout' }],
}];
const events = [
  { id: 510, rankedin_id: '75136', slug: 'saved', event_name: 'Saved Nationals', event_status: 'completed', is_visible: true },
  { id: 511, rankedin_url: 'https://www.rankedin.com/en/tournament/751367/other', slug: 'other', event_status: 'completed' },
  { id: 512, rankedin_id: '76100', slug: 'legacy', event_status: 'completed', is_visible: true },
  { id: 513, rankedin_url: 'https://www.rankedin.com/en/tournament/75137/archived-url', slug: 'saved-url', event_name: 'URL archive', event_status: 'completed' },
  { id: 514, rankedin_id: '76101', slug: 'hidden', event_status: 'completed', is_visible: false },
  { id: 515, rankedin_id: '76201', slug: 'native-awarded', event_name: '4M Awarded Cup', event_status: 'completed',
    is_manual: true, is_visible: true, start_date: '2024-11-01', end_date: '2024-11-02', sapa_status: 'Gold' },
  { id: 516, rankedin_url: 'https://www.rankedin.com/en/tournament/76202/retained', slug: 'native-pending',
    event_name: '4M Pending Cup', event_status: 'active', is_manual: true, is_visible: true,
    start_date: '2024-11-01', end_date: '2024-11-02', sapa_status: 'Gold' },
  { id: 517, rankedin_id: '76203', slug: 'native-private', event_name: '4M Private Cup',
    event_status: 'completed', is_manual: true, is_visible: true, registration_access: 'code', sapa_status: 'Gold' },
  { id: 518, rankedin_id: '76204', slug: 'legacy-with-4m-draft', event_name: 'Legacy With 4M Draft',
    event_status: 'completed', is_manual: true, is_visible: true },
  { id: 519, slug: 'moved-4m', event_name: 'Moved 4M Open', is_manual: true, is_visible: true,
    event_status: 'active', registration_access: 'public', sanction_status: 'approved' },
  { id: 521, slug: 'same-number-league', event_name: 'Independent League', is_league: true, is_visible: true,
    rankedin_id: '78360', rankedin_url: 'https://www.rankedin.com/en/teamleague/78360/same-number-league',
    event_status: 'active', start_date: '2099-11-01', end_date: '2099-11-02' },
];
const nativeDraws = [
  { id: 'native-final', event_id: 515, status: 'completed' },
  { id: 'native-open-draw', event_id: 516, status: 'published' },
  { id: 'native-private-draw', event_id: 517, status: 'completed' },
  { id: 'unpublished-draw', event_id: 518, status: 'draft' },
];
const draw = [
  { BaseType: 'RoundRobin', RoundRobin: { Name: 'Verified pool', Standings: [{ Standing: 1, ParticipantName: 'Archive pair' }] } },
  { BaseType: 'Elimination', Elimination: { PlacesStartPos: 3, PlacesEndPos: 4,
    DrawCells: [{ MatchCell: { MatchId: 91, Round: 0,
      ChallengerParticipant: { Id: 19, Name: 'Archive pair' }, ChallengedParticipant: { Id: 20, Name: 'Other pair' } } }] } },
];
const matches = [{
  Id: 91, TournamentClassName: 'Men Open', Challenger: { Id: 19, Name: 'Archive pair' },
  Challenged: { Id: 20, Name: 'Other pair' }, MatchResult: { IsPlayed: true,
    WinnerParticipantId: 19, HasScore: true, Score: { FirstParticipantScore: 2, SecondParticipantScore: 0 } },
}];

test('public bookmarks and Event Details use confirmed 4M draws and points and preserve legacy history', async t => {
  const js = await build({
    stdin: { contents: `import React from 'react'; import { createRoot } from 'react-dom/client';
      import { BrowserRouter, Routes, Route } from 'react-router-dom'; import TournamentDraw from './src/pages/TournamentDraw.jsx';
      import EventDetails from './src/pages/EventDetails.jsx'; import { HelmetProvider } from 'react-helmet-async';
      createRoot(document.getElementById('root')).render(<HelmetProvider><BrowserRouter><Routes>
        <Route path="/draws/:id" element={<TournamentDraw />} />
        <Route path="/results/:id" element={<TournamentDraw />} />
        <Route path="/native-draws/:id" element={<TournamentDraw />} />
        <Route path="/calendar/:slug" element={<EventDetails />} />
      </Routes></BrowserRouter></HelmetProvider>);`, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
    plugins: [{ name: 'isolated-read-fixtures', setup(build) {
      const paths = /(^@burkcorp\/reactmath$|supabaseClient$|useRankedin$|components\/Navbar$|NativeTournamentDraw$|web-analytics\.js$|useCommerceConfig$)/;
      build.onResolve({ filter: paths }, args => ({ path: args.path, namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
        if (path === '@burkcorp/reactmath') return { contents: 'export const SEOHead = () => null;' };
        if (path.endsWith('Navbar')) return { contents: 'export default function Navbar() { return null; }' };
        if (path.endsWith('web-analytics.js')) return { contents: 'export const trackWebEvent = () => {}; export const trackWebPaymentConfirmed = () => {}; export const webAnalyticsRoute = () => ({});' };
        if (path.endsWith('useCommerceConfig')) return { contents: 'export const useCommerceConfig = () => ({ config: null });' };
        if (path.endsWith('NativeTournamentDraw')) return { contents: `import React from 'react';
          export default ({event}) => <h2>Native 4M event {event.id}</h2>;`, loader: 'jsx', resolveDir: process.cwd() };
        if (path.endsWith('useRankedin')) return { contents: `
          window.providerCalls = [];
          const call = (entry, data) => async () => { window.providerCalls.push(entry); return data; };
          const calls = { getTournamentClasses: call('classes', ${JSON.stringify(classes)}),
            getTournamentMatches: call('matches', []), getTournamentDetails: call('details', { eventName: 'Legacy provider view' }),
            getDrawsForClass: call('draw', []), getTournamentStandings: call('standings', null),
            getTournamentInfo: call('info', null), getTournamentWinners: call('winners', []),
            getTournamentPlayerTabs: call('player tabs', []), getTournamentParticipants: call('participants', []),
            getOrganisationRankings: call('organisation rankings', []), loading: false, error: null };
          export const useRankedin = () => calls;` };
        return { contents: `
          const events = ${JSON.stringify(events)};
          const nativeDraws = ${JSON.stringify(nativeDraws)};
          const sections = { classes: ${JSON.stringify(classes)}, draw: ${JSON.stringify(draw)}, matches: ${JSON.stringify(matches)} };
          window.archiveCalls = [];
          window.handoverReads = [];
          window.pointsCalls = [];
          window.nativeDrawCalls = [];
          const player = { id: 'fictional-player', email: 'viewer@example.invalid' };
          export const supabase = {
            auth: {
              getSession: async () => ({ data: { session: { user: player } } }),
              getUser: async () => ({ data: { user: player } }),
              onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
            },
            from(table) {
              if (table === 'draws') window.nativeDrawCalls.push(table);
              let rows = table === 'calendar' ? events : table === 'draws' ? nativeDraws : [];
              const query = { select: () => query,
                eq(key, value) { rows = rows.filter(row => String(row[key]) === String(value)); return query; },
                in(key, values) { rows = rows.filter(row => values.includes(row[key])); return query; },
                ilike(key, pattern) { rows = rows.filter(row => row[key]?.includes(pattern.replaceAll('%', ''))); return query; },
                neq: () => query, or: () => query, is: () => query, gte: () => query, lt: () => query,
                order: () => query, range: () => query,
                update(values) {
                  if (table !== 'payments' || values.status !== 'abandoned') throw new Error('Unexpected fixture update');
                  return query;
                },
                limit(count) { rows = rows.slice(0, count); return query; },
                single: async () => ({ data: rows[0] ?? null }),
                maybeSingle: async () => ({ data: rows[0] ?? null }),
                then(resolve) { return Promise.resolve({ data: rows }).then(resolve); } };
              return query;
            },
            async rpc(name, args) {
              if (name === 'get_public_event_competition_handover') {
                window.handoverReads.push(args.p_provider_id);
                return { data: {
                  '78360': { status: 'moved', eventId: '519', slug: 'moved-4m' },
                  '78361': { status: 'unavailable' },
                  '78362': { status: 'moved', eventId: '520', slug: 'gone' },
                }[args.p_provider_id] ?? null };
              }
              if (name === 'get_event_points_sheet') {
                window.pointsCalls.push(args.p_event);
                return { data: args.p_event === 515 ? { divisions: [
                  { name: 'Open', rows: [{ players: ['Fictional Winner'], position: 'Winner', points: 900 }] },
                ] } : null };
              }
              if (name !== 'get_rankedin_event_publication') return { data: null };
              window.archiveCalls.push([name, args]);
              if ([512, 518].includes(args.p_event)) return { error: { code: 'PGRST202' } };
              const providerId = { 510:'75136', 513:'75137' }[args.p_event];
              if (providerId !== args.p_rankedin_id) throw new Error('Incorrect archive identity');
              const payload = args.p_strength === 2 ? null : sections[args.p_section];
              return { data: { source:'archive', eventId:args.p_event, providerId, section:args.p_section,
                updatedAt:'2026-11-01T08:00:00Z', payload } };
            }
          };` };
      });
    } }],
  });
  const server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.setHeader('Content-Type', 'application/javascript');
      response.end(js.outputFiles[0].contents);
    } else if (request.url.startsWith('/images/')) {
      response.setHeader('Content-Type', 'image/gif');
      response.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<div id="root"></div><script src="/fixture.js"></script>');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  try {
    const unexpected = [];
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (request.url().startsWith(origin)) return request.continue();
      unexpected.push(request.url());
      return request.abort();
    });
    const contains = phrase => page.waitForFunction(p => document.body.innerText.includes(p), { timeout: 8000, polling: 50 }, phrase);
    await page.goto(origin + '/draws/75136');
    await contains('Verified pool');
    await page.select('label select', '1');
    await contains('Archive pair');
    const drawChooser = await page.evaluateHandle(() => [...document.querySelectorAll('select')].find(el => [...el.options].some(option => option.value === '22')));
    await drawChooser.asElement().select('22');
    await contains('Draw data not yet available');
    assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
    const calls = await page.evaluate(() => window.archiveCalls);
    assert.ok(calls.every(([name, args]) => name === 'get_rankedin_event_publication' && args.p_event === 510 && args.p_rankedin_id === '75136'));
    assert.ok(calls.some(([, args]) => args.p_section === 'draw' && args.p_class_id === '18' && args.p_stage === 0 && args.p_strength === 2));

    await page.goto(origin + '/results/saved');
    await contains('Archive pair');
    assert.deepEqual(await page.evaluate(() => window.providerCalls), []);

    await page.goto(origin + '/draws/75137');
    await contains('URL archive');
    assert.deepEqual(await page.evaluate(() => window.providerCalls), []);

    await page.goto(origin + '/native-draws/510');
    await contains('Native 4M event 510');
    assert.deepEqual(await page.evaluate(() => [window.providerCalls, window.archiveCalls]), [[], []]);
    assert.deepEqual(unexpected, []);

    await page.goto(origin + '/draws/76201');
    await contains('Native 4M event 515');
    assert.equal(new URL(page.url()).pathname, '/native-draws/native-awarded');
    assert.equal(new URL(page.url()).search, '?tab=draws');
    assert.deepEqual(await page.evaluate(() => [window.providerCalls, window.archiveCalls]), [[], []]);

    await page.goto(origin + '/results/native-pending');
    await contains('Native 4M event 516');
    assert.equal(new URL(page.url()).search, '?tab=results');
    assert.deepEqual(await page.evaluate(() => [window.providerCalls, window.archiveCalls]), [[], []]);

    for (const [path, tab] of [
      ['/draws/78360', 'draws'], ['/results/78360', 'results'], ['/draws/78360?tab=results', 'results'],
    ]) {
      await page.goto(origin + path);
      await contains('Native 4M event 519');
      assert.equal(new URL(page.url()).pathname, '/native-draws/moved-4m');
      assert.equal(new URL(page.url()).search, '?tab=' + tab);
      assert.deepEqual(await page.evaluate(() => [window.handoverReads, window.providerCalls, window.archiveCalls]), [['78360'], [], []]);
    }

    await page.goto(origin + '/calendar/same-number-league');
    await contains('Independent League');
    assert.deepEqual(await page.evaluate(() => window.handoverReads), []);
    await page.goto(origin + '/draws/same-number-league');
    await contains('Legacy provider view');
    assert.deepEqual(await page.evaluate(() => window.handoverReads), []);

    for (const provider of ['78361', '78362']) {
      await page.goto(origin + '/draws/' + provider);
      await contains('This tournament could not be found');
      assert.deepEqual(await page.evaluate(() => [window.handoverReads, window.providerCalls, window.archiveCalls]), [[provider], [], []]);
    }

    await page.goto(origin + '/draws/76203');
    await contains('This tournament could not be found');
    assert.deepEqual(await page.evaluate(() => [window.providerCalls, window.archiveCalls, window.nativeDrawCalls]), [[], [], []]);

    for (const [slug, name, eventId, expected] of [
      ['native-awarded', '4M Awarded Cup', 515, 'Fictional Winner'],
      ['native-pending', '4M Pending Cup', 516, 'Points are not published yet.'],
    ]) {
      await page.goto(origin + '/calendar/' + slug);
      await contains(name);
      await page.waitForFunction(() => window.nativeDrawCalls.length > 0);
      await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Draws').click());
      await contains('Tournament Draws');
      const nativeLink = await page.$eval('a[href*="/native-draws/"]', link => link.getAttribute('href'));
      assert.equal(nativeLink, '/native-draws/' + slug + '?tab=draws');
      await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Results').click());
      await contains(expected);
      const awards = await page.$$eval('[aria-labelledby="published-points-heading"] tbody tr',
        rows => rows.map(row => Array.from(row.cells, cell => cell.textContent)));
      assert.deepEqual(awards, eventId === 515 ? [['Fictional Winner', 'Winner', '900']] : []);
      const resultLink = await page.$eval('a[href*="?tab=results"]', link => link.getAttribute('href'));
      assert.equal(resultLink, '/native-draws/' + slug + '?tab=results');
      assert.deepEqual(await page.evaluate(() => [window.providerCalls, window.archiveCalls, window.pointsCalls]), [[], [], [eventId]]);
    }

    assert.deepEqual(unexpected.filter(url => /rankedin/i.test(new URL(url).hostname)), []);

    await page.goto(origin + '/results/legacy-with-4m-draft');
    await contains('Legacy provider view');
    assert.ok((await page.evaluate(() => window.providerCalls)).includes('matches'));
    assert.deepEqual(await page.evaluate(() => window.nativeDrawCalls), ['draws']);

    await page.goto(origin + '/results/legacy');
    await contains('Legacy provider view');
    assert.ok((await page.evaluate(() => window.providerCalls)).includes('matches'));

    await page.goto(origin + '/results/hidden');
    await contains('Legacy provider view');
    assert.deepEqual(await page.evaluate(() => window.archiveCalls), []);
    assert.deepEqual(errors, []);
  } catch (error) {
    throw new Error(JSON.stringify(await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 900), archiveCalls: window.archiveCalls, providerCalls: window.providerCalls,
    }))) + ' ' + errors.join(' '), { cause: error });
  } finally {
    await page.close();
  }
});
