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
  { id: 510, rankedin_id: '75136', slug: 'saved', event_name: 'Saved Nationals', event_status: 'completed', is_visible: true,
    start_date: '2024-11-01', end_date: '2024-11-02', sapa_status: 'Gold',
    image_url: 'https://rankedin-prod-cdn-adavg8d3dwfegkbd.z01.azurefd.net/images/upload/tournament/75136.png' },
  { id: 511, rankedin_url: 'https://www.rankedin.com/en/tournament/751367/other', slug: 'other', event_status: 'completed' },
  { id: 512, rankedin_id: '76100', slug: 'legacy', event_name: 'Unarchived Historic Cup', event_status: 'completed', is_visible: true },
  { id: 523, rankedin_id: '76206', slug: 'legacy-upcoming', event_name: 'Unarchived Upcoming Cup', event_status: 'active',
    is_visible: true, start_date: '2099-12-10', end_date: '2099-12-12', registration_closes_at: '2099-12-08T08:00:00Z',
    sponsor_logos: ['https://www.rankedin.com/provider-sponsor.png'], poster_image_url: 'https://www.rankedin.com/provider-poster.png',
    media_gallery_urls: ['https://www.rankedin.com/provider-gallery.png', '/images/stored-gallery.gif'] },
  { id: 524, rankedin_id: '76207', rankedin_url: 'https://www.rankedin.com/en/tournament/76208/other',
    slug: 'conflicting-provider-reference', event_name: 'Conflicting Display Cup', is_visible: true, event_status: 'completed' },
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
  { id: 522, rankedin_id: '76205', slug: 'mixed-archive', event_name: '4M Registered Archived Cup',
    event_status: 'completed', is_manual: true, is_visible: true, start_date: '2024-11-01', end_date: '2024-11-02' },
];
const archiveWinner = { CategoryName: 'Men Open', Winner: { Name: 'Verified Archived Champions' } };
const archivePoints = { rankingId: 15809, divisions: [{ name: 'Men Open', rows: [
  { players: ['Verified Archived Champions'], position: '1', points: 650 },
] }] };
const archiveRoster = [{ classId: '18', name: 'Men Open', teams: [
  { entryId: '88', position: 1, players: [{ name: 'Archived Entry One', rankedinId: 'R000000088' }, { name: 'Archived Entry Two' }] },
] }];
const nativeDraws = [
  { id: 'native-final', event_id: 515, status: 'completed' },
  { id: 'native-open-draw', event_id: 516, status: 'published' },
  { id: 'native-private-draw', event_id: 517, status: 'completed' },
  { id: 'unpublished-draw', event_id: 518, status: 'draft' },
  { id: 'mixed-unpublished-draw', event_id: 522, status: 'draft' },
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
  const bundle = env => build({
    stdin: { contents: `import React from 'react'; import { createRoot } from 'react-dom/client';
      import { BrowserRouter, Routes, Route } from 'react-router-dom'; import TournamentDraw from './src/pages/TournamentDraw.jsx';
      import EventDetails from './src/pages/EventDetails.jsx'; import { HelmetProvider } from 'react-helmet-async';
      import { MotionGlobalConfig } from 'framer-motion';
      MotionGlobalConfig.skipAnimations = true;
      createRoot(document.getElementById('root')).render(<HelmetProvider><BrowserRouter><Routes>
        <Route path="/draws/:id" element={<TournamentDraw />} />
        <Route path="/results/:id" element={<TournamentDraw />} />
        <Route path="/native-draws/:id" element={<TournamentDraw />} />
        <Route path="/calendar/:slug" element={<EventDetails />} />
      </Routes></BrowserRouter></HelmetProvider>);`, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': JSON.stringify(env) },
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
          export default ({event,allowRankedin}) => <h2 data-allow-rankedin={String(allowRankedin)}>Native 4M event {event.id}</h2>;`, loader: 'jsx', resolveDir: process.cwd() };
        if (path.endsWith('useRankedin')) return { contents: `
          window.providerCalls = [];
          const call = (entry, data) => async () => { window.providerCalls.push(entry); return data; };
          const calls = { getTournamentClasses: call('classes', ${JSON.stringify(classes)}),
            getTournamentMatches: call('matches', []), getTournamentDetails: call('details', { eventName: 'Legacy provider view' }),
            getDrawsForClass: call('draw', []), getTournamentStandings: call('standings', null),
            getTournamentInfo: call('info', null), getTournamentWinners: call('winners', []),
            getTournamentPlayerTabs: call('player tabs', []), getTournamentParticipants: call('participants', []),
            getPlayerMatches: call('profile matches', []), getPlayerEventsAsync: call('profile events', []),
            getOrganisationRankings: call('organisation rankings', []), loading: false, error: null };
          export const useRankedin = () => calls;` };
        return { contents: `
          const events = ${JSON.stringify(events)};
          const nativeDraws = ${JSON.stringify(nativeDraws)};
          const archiveProviderIds = { 510:'75136', 513:'75137', 522:'76205' };
          const tables = {
            calendar: events, draws: nativeDraws,
            players_public: [
              { id: 880, name: 'Archived Entry One', rankedin_id: 'R000000088', image_url: 'https://www.rankedin.com/remote-avatar.png',
                additional_images: ['https://www.rankedin.com/provider-player-gallery.png'],
                rankings: [{ org: 'SAPA Saved Circuit Fixture', age_group: 'Men-Main', age_group_id: 82, ranking_participant_id: '8800', rank: 8, points: 210 }] },
              { name: 'Archived Entry Two', image_url: '/images/local-player.gif' },
            ],
            tournament_divisions: [{ id: 'mixed-local-men-open', event_id: 522, name: 'Men Open', is_active: true }],
            event_registrations_public: [
              { id: 'paid-archive-entry', event_id: 522, division_id: 'mixed-local-men-open', full_name: 'Archived Entry One', payment_status: 'paid' },
              { id: 'paid-local-entry', event_id: 522, division_id: 'mixed-local-men-open', full_name: 'Native Paid Player', payment_status: 'paid' },
            ],
          };
          const sections = { classes: ${JSON.stringify(classes)}, draw: ${JSON.stringify(draw)}, matches: ${JSON.stringify(matches)},
            summary: ${JSON.stringify({ classes, winners: [archiveWinner], hasResults: true })}, points: ${JSON.stringify(archivePoints)} };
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
              let rows = tables[table] || [];
              const query = { select: () => query,
                eq(key, value) { rows = rows.filter(row => String(row[key]) === String(value)); return query; },
                in(key, values) { rows = rows.filter(row => values.includes(row[key])); return query; },
                ilike(key, pattern) { rows = rows.filter(row => row[key]?.includes(pattern.replaceAll('%', ''))); return query; },
                neq: () => query, not: () => query, or: () => query, is: () => query, gte: () => query, lt: () => query,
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
              if (name === 'resolve_calendar_slug_alias') return { data: args.p_slug === 'old-saved-slug' ? 510 : null };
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
              if (name === 'get_rankedin_event_roster') {
                window.archiveCalls.push([name, args]);
                return { data: args.p_event !== 513 && archiveProviderIds[args.p_event] === args.p_rankedin_id ? {
                  source: 'archive', section: 'roster', eventId: args.p_event, providerId: args.p_rankedin_id,
                  updatedAt: '2026-11-01T08:00:00Z', payload: ${JSON.stringify(archiveRoster)},
                } : null };
              }
              if (name !== 'get_rankedin_event_publication') return { data: null };
              window.archiveCalls.push([name, args]);
              if ([512, 518, 523].includes(args.p_event)) return { error: { code: 'PGRST202' } };
              const providerId = archiveProviderIds[args.p_event];
              if (providerId !== args.p_rankedin_id) throw new Error('Incorrect archive identity');
              if (args.p_event === 513 && args.p_section === 'points') return { data: null };
              const payload = args.p_strength === 2 ? null : sections[args.p_section];
              return { data: { source:'archive', eventId:args.p_event, providerId, section:args.p_section,
                updatedAt:'2026-11-01T08:00:00Z', payload } };
            }
          };` };
      });
    } }],
  });
  const [js, localJs] = await Promise.all([bundle({}), bundle({ VITE_PUBLIC_RANKEDIN_EVENTS: 'false' })]);
  const server = createServer((request, response) => {
    if (['/fixture.js', '/local-fixture.js'].includes(request.url)) {
      response.setHeader('Content-Type', 'application/javascript');
      response.end((request.url === '/local-fixture.js' ? localJs : js).outputFiles[0].contents);
    } else if (request.url.startsWith('/images/')) {
      response.setHeader('Content-Type', 'image/gif');
      response.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    } else {
      response.setHeader('Content-Type', 'text/html');
      const script = request.headers.cookie?.includes('localEvents=1') ? 'local-fixture' : 'fixture';
      response.end(`<div id="root"></div><script src="/${script}.js"></script>`);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  try {
    const unexpected = [];
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (request.url().startsWith(origin)) return request.continue();
      if (new URL(request.url()).hostname === 'flagcdn.com') return request.respond({ status: 200 });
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

    const clickTab = async label => {
      await page.evaluate(text => {
        [...document.querySelectorAll('button[aria-pressed]')].find(button => button.textContent.trim() === text).click();
      }, label);
      await page.waitForFunction(text => [...document.querySelectorAll('button[aria-pressed="true"]')]
        .some(button => button.textContent.trim() === text), {}, label);
    };
    const expandMenOpen = async () => {
      await page.waitForFunction(() => [...document.querySelectorAll('h3')].some(heading => heading.textContent.trim() === 'Men Open'));
      await page.evaluate(() => [...document.querySelectorAll('h3')].find(heading => heading.textContent.trim() === 'Men Open').click());
    };
    await page.goto(origin + '/calendar/saved');
    await contains('Saved Nationals');
    await page.waitForFunction(() => window.archiveCalls.some(([, args]) => args.p_section === 'points'));
    await clickTab('Draws');
    await contains('Tournament Draws');
    assert.ok(await page.$('a[href="/draws/saved"]'));
    await clickTab('Players');
    await expandMenOpen();
    await page.waitForSelector('button[title="View Archived Entry One profile"]');
    await page.waitForSelector('button[title="View Archived Entry Two profile"] img[src="/images/local-player.gif"]');
    assert.equal(await page.$('button[title="View Archived Entry One profile"] img'), null);
    await clickTab('Results');
    await contains('Champions');
    await contains('Verified Archived Champions');
    assert.ok(await page.$('a[href="/results/saved"]'));
    assert.deepEqual(await page.$$eval('[aria-labelledby="published-points-heading"] tbody tr',
      rows => rows.map(row => Array.from(row.cells, cell => cell.textContent))), [['Verified Archived Champions', '1', '650']]);
    assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
    assert.deepEqual(await page.evaluate(() => window.archiveCalls.map(([name, args]) => args.p_section ?? name)),
      ['summary', 'get_rankedin_event_roster', 'points']);
    assert.deepEqual(unexpected.filter(url => /rankedin/i.test(new URL(url).hostname)), []);

    await page.goto(origin + '/calendar/saved-url');
    await contains('URL archive');
    await page.waitForFunction(() => window.archiveCalls.some(([, args]) => args.p_section === 'points'));
    await clickTab('Draws');
    await contains('Tournament Draws');
    await clickTab('Results');
    await contains('Champions');
    assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
    assert.equal(await page.$('[aria-labelledby="published-points-heading"]'), null);

    await page.goto(origin + '/calendar/mixed-archive');
    await contains('4M Registered Archived Cup');
    await page.waitForFunction(() => window.archiveCalls.some(([, args]) => args.p_section === 'points'));
    await clickTab('Players');
    await expandMenOpen();
    for (const name of ['Archived Entry One', 'Native Paid Player']) {
      const selector = `button[title="View ${name} profile"]`;
      await page.waitForSelector(selector);
      assert.match(await page.$eval(selector, button => button.textContent), /Paid & Confirmed/);
    }
    assert.deepEqual(await page.evaluate(() => window.providerCalls), []);

    await page.goto(origin + '/calendar/legacy');
    await page.waitForFunction(() => window.providerCalls.includes('standings') && window.providerCalls.includes('player tabs'));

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

    unexpected.length = 0;
    await page.setCookie({ name: 'localEvents', value: '1', url: origin });
    const noProvider = async () => {
      assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
      assert.deepEqual(unexpected.filter(url => /rankedin/i.test(new URL(url).hostname)), []);
    };
    const noArchive = 'This event has no verified competition archive in 4M.';
    await page.goto(origin + '/calendar/legacy');
    await contains('Unarchived Historic Cup');
    await contains(noArchive);
    await clickTab('Draws');
    await contains('Draw not available');
    await clickTab('Results');
    await contains('Results unavailable');
    await contains(noArchive);
    await noProvider();

    await page.goto(origin + '/calendar/legacy-upcoming');
    await contains(noArchive);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(button =>
      /^(Register|Register Now|Add Division)$/.test(button.textContent.trim()))), false);
    await clickTab('Media');
    await page.waitForSelector('img[src="/images/stored-gallery.gif"]');
    await noProvider();

    for (const path of ['/results/legacy', '/draws/same-number-league', '/draws/legacy-with-4m-draft']) {
      await page.goto(origin + path);
      await contains(noArchive);
      assert.ok(await page.$('a[href^="/calendar/"]'));
      await noProvider();
    }

    for (const path of ['/results/hidden', '/draws/78361', '/results/78362', '/draws/76207']) {
      await page.goto(origin + path);
      await contains('This tournament could not be found');
      assert.deepEqual(await page.evaluate(() => window.archiveCalls), []);
      await noProvider();
    }

    for (const path of ['/draws/75136', '/draws/old-saved-slug']) {
      await page.goto(origin + path);
      await contains('Verified pool');
      await noProvider();
    }
    await page.goto(origin + '/calendar/75136?tab=results#saved-view');
    await contains('Saved Nationals');
    await page.waitForFunction(() => window.location.pathname === '/calendar/saved');
    assert.equal(new URL(page.url()).search + new URL(page.url()).hash, '?tab=results#saved-view');
    await contains('Verified Archived Champions');
    await clickTab('Players');
    await expandMenOpen();
    await page.click('button[title="View Archived Entry One profile"]');
    const profileTab = async label => {
      const readButton = label => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === label);
      const button = await page.waitForFunction(readButton, {}, label);
      await button.asElement().evaluate(element => element.click());
      await button.dispose();
      await page.waitForFunction(label => [...document.querySelectorAll('button')].some(button =>
        button.textContent.trim() === label && button.classList.contains('bg-padel-green')), {}, label);
    };
    await profileTab('Matches');
    await contains('No saved past matches found in 4M.');
    await profileTab('Rankings');
    await contains('SAPA Saved Circuit Fixture');
    await noProvider();

    await page.goto(origin + '/calendar/78360?tab=draws');
    await contains('Moved 4M Open');
    await page.waitForFunction(() => window.location.pathname === '/calendar/moved-4m');
    await noProvider();

    for (const [path, target] of [['/results/78360', 'moved-4m'], ['/draws/76201', 'native-awarded']]) {
      await page.goto(origin + path);
      await page.waitForSelector('[data-allow-rankedin="false"]');
      assert.equal(new URL(page.url()).pathname, '/native-draws/' + target);
      await noProvider();
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    throw new Error(JSON.stringify(await page.evaluate(() => ({
      url: location.href, text: document.body.innerText.slice(0, 900), archiveCalls: window.archiveCalls, providerCalls: window.providerCalls,
    }))) + ' ' + errors.join(' ') + '\n' + error.stack, { cause: error });
  } finally {
    await page.close();
  }
});
