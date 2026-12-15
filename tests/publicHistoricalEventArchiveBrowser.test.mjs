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

test('public historical bookmarks open verified 4M draws and results without RankedIn', async t => {
  const js = await build({
    stdin: { contents: `import React from 'react'; import { createRoot } from 'react-dom/client';
      import { BrowserRouter, Routes, Route } from 'react-router-dom'; import TournamentDraw from './src/pages/TournamentDraw.jsx';
      createRoot(document.getElementById('root')).render(<BrowserRouter><Routes>
        <Route path="/draws/:id" element={<TournamentDraw />} />
        <Route path="/results/:id" element={<TournamentDraw />} />
        <Route path="/native-draws/:id" element={<TournamentDraw />} />
      </Routes></BrowserRouter>);`, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'isolated-read-fixtures', setup(build) {
      const paths = /(^@burkcorp\/reactmath$|supabaseClient$|useRankedin$|components\/Navbar$|NativeTournamentDraw$)/;
      build.onResolve({ filter: paths }, args => ({ path: args.path, namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
        if (path === '@burkcorp/reactmath') return { contents: 'export const SEOHead = () => null;' };
        if (path.endsWith('Navbar')) return { contents: 'export default function Navbar() { return null; }' };
        if (path.endsWith('NativeTournamentDraw')) return { contents: `import React from 'react';
          export default ({event}) => <h2>Native 4M event {event.id}</h2>;`, loader: 'jsx', resolveDir: process.cwd() };
        if (path.endsWith('useRankedin')) return { contents: `
          window.providerCalls = [];
          const call = (entry, data) => async () => { window.providerCalls.push(entry); return data; };
          const calls = { getTournamentClasses: call('classes', ${JSON.stringify(classes)}),
            getTournamentMatches: call('matches', []), getTournamentDetails: call('details', { eventName: 'Legacy provider view' }),
            getDrawsForClass: call('draw', []), loading: false, error: null };
          export const useRankedin = () => calls;` };
        return { contents: `
          const events = ${JSON.stringify(events)};
          const sections = { classes: ${JSON.stringify(classes)}, draw: ${JSON.stringify(draw)}, matches: ${JSON.stringify(matches)} };
          window.archiveCalls = [];
          export const supabase = {
            from(table) {
              if (table !== 'calendar') throw new Error('Unexpected table ' + table);
              let rows = events;
              const query = { select: () => query,
                eq(key, value) { rows = rows.filter(row => String(row[key]) === String(value)); return query; },
                ilike(key, pattern) { rows = rows.filter(row => row[key]?.includes(pattern.replaceAll('%', ''))); return query; },
                limit: async count => ({ data: rows.slice(0, count) }),
                maybeSingle: async () => ({ data: rows[0] ?? null }),
                then(resolve) { return Promise.resolve({ data: rows }).then(resolve); } };
              return query;
            },
            async rpc(name, args) {
              window.archiveCalls.push([name, args]);
              if (args.p_event === 512) return { error: { code: 'PGRST202' } };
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

    await page.goto(origin + '/results/legacy');
    await contains('Legacy provider view');
    assert.ok((await page.evaluate(() => window.providerCalls)).includes('matches'));

    await page.goto(origin + '/results/hidden');
    await contains('Legacy provider view');
    assert.deepEqual(await page.evaluate(() => window.archiveCalls), []);
  } catch (error) {
    throw new Error(JSON.stringify(await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 900), archiveCalls: window.archiveCalls, providerCalls: window.providerCalls,
    }))) + ' ' + errors.join(' '), { cause: error });
  } finally {
    await page.close();
  }
});
