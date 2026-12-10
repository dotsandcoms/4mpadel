import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import puppeteer from 'puppeteer';
import { buildPublicTournamentRehearsal } from '../scripts/build-public-tournament-rehearsal.mjs';

const project = 'cefmzkwabdqqoagxhekc';
const backend = `https://${project}.supabase.co`;
const anonKey = 'sb_publishable_compiled_rehearsal_fixture_only';
const run = 'compiled-public';
const start = '2026-12-08';
const eventId = 899123456;
const slug = `paid-rehearsal-${run}-${start}`;
const publicPath = `/native-draws/${slug}`;
const calendarFields = 'id,slug,event_name,venue,start_date,end_date,sapa_status,is_manual,is_visible,event_status,cancelled_at,registration_access,registration_closes_at,sanction_status,allow_payments,allow_payments_after_close,payment_method,weekly_payment_policy,rankedin_id,rankedin_url,is_league,is_weekly,is_quick_event,series_id,paystack_subaccount_checkout';
const drawId = '10000000-0000-4000-8000-000000000001';
const divisionId = '10000000-0000-4000-8000-000000000002';
const matchId = '10000000-0000-4000-8000-000000000003';
const calendar = {
    id: eventId, slug, event_name: 'Fictional paid tournament rehearsal', venue: 'Fictional paid rehearsal courts',
    start_date: start, end_date: start, sapa_status: 'Gold', is_manual: true, is_visible: true,
    event_status: 'finished', cancelled_at: null, registration_access: 'public', sanction_status: 'approved',
    registration_closes_at: '2026-12-08T05:00:00.000Z', allow_payments: true, allow_payments_after_close: false,
    payment_method: 'platform', weekly_payment_policy: 'pay_now', paystack_subaccount_checkout: false,
    rankedin_id: null, rankedin_url: null, is_league: false, is_weekly: false, is_quick_event: false, series_id: null,
};
const tableRows = {
    draws: [{
        id: drawId, division_id: divisionId, draw_kind: 'main', format: 'knockout', status: 'completed',
        tournament_divisions: { name: 'Men Open' }, scoring_rules: {
            ranking_points: { placements: { '1st': 9999 }, source_url: 'https://rankings.example.test/outside-rehearsal' },
        },
    }],
    draw_entries: [
        { id: 'pair-one', draw_id: drawId, player_one_id: 1201000001, player_two_id: 1201000002, player_one_name: 'Avery Fixture', player_two_name: 'Bailey Fixture', seed_number: 1 },
        { id: 'pair-two', draw_id: drawId, player_one_id: 1201000003, player_two_id: 1201000004, player_one_name: 'Casey Fixture', player_two_name: 'Drew Fixture', seed_number: 2 },
    ],
    draw_matches: [{
        id: matchId, draw_id: drawId, stage: 'knockout', round_number: 1, round_label: 'Final', bracket_position: 1,
        status: 'completed', result_type: 'played', result_summary: [2, 0], entry_one_id: 'pair-one', entry_two_id: 'pair-two',
        winner_entry_id: 'pair-one', loser_entry_id: 'pair-two', court_name: 'Fictional Court 3',
        scheduled_start: '2026-12-08T08:30:00Z', scheduled_end: '2026-12-08T09:15:00Z',
    }],
    draw_match_sets: [
        { id: 'set-one', match_id: matchId, set_number: 1, entry_one_games: 6, entry_two_games: 2 },
        { id: 'set-two', match_id: matchId, set_number: 2, entry_one_games: 6, entry_two_games: 4 },
    ],
    draw_groups: [], draw_standings: [], native_draw_announcements: [],
};
const venueDrawId = '10000000-0000-4000-8000-000000000004';
const venueDivisionId = '10000000-0000-4000-8000-000000000005';
const venueMatchId = '10000000-0000-4000-8000-000000000006';
const venueRows = {
    draws: [...tableRows.draws, { ...tableRows.draws[0], id: venueDrawId, division_id: venueDivisionId, tournament_divisions: { name: 'Mixed Open' } }],
    draw_entries: [
        ...tableRows.draw_entries,
        { id: 'mixed-one', draw_id: venueDrawId, player_one_name: 'Zoë Fictional', player_two_name: 'Elliot Fictional' },
        { id: 'mixed-two', draw_id: venueDrawId, player_one_name: 'Finn Fictional', player_two_name: 'Gale Fictional' },
    ],
    draw_matches: [
        ...tableRows.draw_matches,
        { ...tableRows.draw_matches[0], id: venueMatchId, draw_id: venueDrawId, entry_one_id: 'mixed-one', entry_two_id: 'mixed-two',
            status: 'walkover', winner_entry_id: 'mixed-one', loser_entry_id: 'mixed-two', result_type: 'walkover',
            result_summary: null, court_name: 'Fictional Court 10' },
    ],
};
const points = { divisions: [{ name: 'Men Open', rows: [
    { position: 'Winner', players: ['Avery Fixture'], points: 1000 },
    { position: 'Winner', players: ['Bailey Fixture'], points: 1000 },
    { position: 'Runner-up', players: ['Casey Fixture'], points: 600 },
    { position: 'Runner-up', players: ['Drew Fixture'], points: 600 },
    { position: 'Semifinal', players: ['Elliot Fixture'], points: 360 },
    { position: 'Semifinal', players: ['Finn Fixture'], points: 360 },
    { position: 'Semifinal', players: ['Gale Fixture'], points: 360 },
    { position: 'Semifinal', players: ['Hayden Fixture'], points: 360 },
] }] };
const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

async function serveCompiledPage(directory) {
    const html = await readFile(join(directory, 'tournament-rehearsal.html'));
    const server = createServer(async (request, response) => {
        const { pathname } = new URL(request.url, 'http://localhost');
        try {
            if (request.headers['sec-fetch-dest'] === 'document') {
                // Exercise the application's path guard even on a host that serves a fallback document.
                response.writeHead(200, { 'content-type': contentType['.html'] }).end(html);
            } else if (/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(pathname) && contentType[extname(pathname)]) {
                const data = await readFile(join(directory, pathname.slice(1)));
                response.writeHead(200, { 'content-type': contentType[extname(pathname)] }).end(data);
            } else {
                response.writeHead(404).end();
            }
        } catch {
            response.writeHead(404).end();
        }
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

const containsText = (page, selector, text) => page.waitForFunction((target, expected) =>
    document.querySelector(target)?.textContent.includes(expected), { timeout: 5000 }, selector, text);

async function withInterceptedPage(browser, origin, scenario, assertions) {
    const page = await browser.newPage();
    const calls = [], blocked = [], pageErrors = [], sockets = [];
    try {
        page.on('pageerror', error => pageErrors.push(error.message));
        const network = await page.createCDPSession();
        await network.send('Network.enable');
        network.on('Network.webSocketCreated', socket => sockets.push(socket.url));
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        await page.evaluateOnNewDocument(reference => {
            // A previously used local browser session must not alter the public request credentials.
            if (location.protocol !== 'http:') return;
            localStorage.setItem(`sb-${reference}-auth-token`, JSON.stringify({
                access_token: 'existing-admin-session-marker', refresh_token: 'fixture-refresh-token',
                expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: { id: 'fixture-admin-session' },
            }));
        }, project);
        if (scenario.fastRefresh) await page.evaluateOnNewDocument(() => {
            const setInterval = window.setInterval.bind(window);
            window.setInterval = (callback, delay, ...args) => setInterval(callback, delay === 15000 ? 400 : delay, ...args);
        });
        await page.setRequestInterception(true);
        page.on('request', async request => {
            const url = new URL(request.url());
            if (url.origin === origin) return request.continue();
            if (url.origin !== backend || !url.pathname.startsWith('/rest/v1/')) {
                blocked.push(url.href);
                return request.abort();
            }
            const method = request.method();
            const headers = {
                'access-control-allow-origin': origin,
                'access-control-allow-methods': 'GET,POST,OPTIONS',
                'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*',
            };
            if (method === 'OPTIONS') return request.respond({ status: 204, headers });
            const resource = url.pathname.slice('/rest/v1/'.length);
            calls.push({ resource, method, query: url.searchParams, headers: request.headers(), body: request.postData() });
            if (resource === 'calendar' && scenario.redirect && !url.searchParams.has('redirected')) {
                return request.respond({ status: 302, headers: { ...headers, location: `${backend}/rest/v1/calendar?redirected=1` } });
            }
            const payload = resource === 'calendar' ? scenario.calendar ?? [calendar]
                : resource === 'rpc/get_event_points_sheet' ? (Object.hasOwn(scenario, 'points') ? scenario.points : points)
                    : scenario.tables?.[resource] ?? tableRows[resource];
            if (payload === undefined || (resource.startsWith('rpc/') ? method !== 'POST' : method !== 'GET')) {
                blocked.push(`${method} ${url.href}`);
                return request.respond({ status: 404, headers });
            }
            return request.respond({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(payload) });
        });
        await page.goto(`${origin}${scenario.path || publicPath}`, { waitUntil: 'domcontentloaded' });
        await assertions(page, calls);
        assert.deepEqual(pageErrors, []);
        assert.deepEqual(blocked, []);
        assert.deepEqual(sockets, []);
        for (const call of calls) {
            assert.equal(call.headers.apikey, anonKey);
            assert.equal(call.headers.authorization, `Bearer ${anonKey}`);
        }
    } finally {
        await page.close();
    }
}

test('compiled public rehearsal is anonymous and restricted to its exact tournament', { timeout: 120000 }, async t => {
    const temporary = await mkdtemp(join(tmpdir(), 'fourm-public-tournament-browser-'));
    t.after(() => rm(temporary, { recursive: true, force: true }));
    const built = await buildPublicTournamentRehearsal([run, start, String(eventId), '--project', project], {
        VITE_SUPABASE_URL: backend,
        VITE_SUPABASE_ANON_KEY: anonKey,
    }, { outputDir: join(temporary, 'dist') });
    assert.equal(built.path, publicPath);
    const hosting = JSON.parse(await readFile(join(built.directory, 'vercel.json'), 'utf8'));
    assert.deepEqual(hosting.rewrites.map(route => route.source), [publicPath, '/calendar/' + slug]);
    const csp = hosting.headers[0].headers.find(header => header.key === 'Content-Security-Policy').value;
    assert.ok(csp.includes('connect-src ' + backend));
    assert.doesNotMatch(csp, /wss:|paystack|rankedin/);
    const server = await serveCompiledPage(built.directory);
    t.after(() => server.close());
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-background-networking',
        '--disable-component-update', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    t.after(() => browser.close());

    await t.test('shows the exact bracket, court booking, final score and signed-out points on a phone', async () => {
        await withInterceptedPage(browser, server.origin, {}, async (page, calls) => {
            await containsText(page, 'h1', calendar.event_name);
            await containsText(page, 'body', 'Fictional Staging rehearsal');
            await page.click('#tournament-tab-draws');
            await containsText(page, '#tournament-panel-draws', 'Avery Fixture');
            assert.equal(await page.$eval('#tournament-tab-draws', tab => tab.getAttribute('aria-selected')), 'true');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

            assert.equal(calls.filter(call => call.resource === 'calendar').length, 1);
            const calendarQuery = calls.find(call => call.resource === 'calendar').query;
            assert.equal(calendarQuery.get('id'), `eq.${eventId}`);
            assert.equal(calendarQuery.get('slug'), `eq.${slug}`);
            assert.equal(calendarQuery.get('select'), calendarFields);
            for (const resource of ['draws', 'native_draw_announcements']) {
                const queries = calls.filter(call => call.resource === resource);
                assert.ok(queries.length > 0);
                assert.ok(queries.every(call => call.query.get('event_id') === `eq.${eventId}`));
            }
            assert.equal(calls.find(call => call.resource === 'draws').query.get('status'), 'in.(published,in_progress,completed)');
            const entries = calls.find(call => call.resource === 'draw_entries').query;
            assert.equal(entries.get('draw_id'), `in.(${drawId})`);
            assert.equal(entries.get('select'), 'id,draw_id,player_one_id,player_two_id,player_one_name,player_two_name,team_name,seed_number');
            assert.equal(await page.$('button[title^="View Avery Fixture"]'), null);
            assert.ok(!calls.some(call => call.resource === 'rpc/get_event_points_sheet'));
            assert.equal(calls.find(call => call.resource === 'draw_match_sets').query.get('match_id'), `in.(${matchId})`);

            await page.click('#tournament-tab-order-of-play');
            await containsText(page, '#tournament-panel-order-of-play', 'Fictional Court 3');
            await containsText(page, '#tournament-panel-order-of-play', '10:30');
            await page.click('#tournament-tab-results');
            await containsText(page, '#tournament-panel-results', 'Final results');
            await page.click('.pt-result-matches:not(.pt-awarded-points) summary');
            const score = await page.$$eval('.pt-result-matches:not(.pt-awarded-points) .pt-score-numbers',
                rows => rows.map(row => Array.from(row.children, cell => cell.textContent)));
            assert.deepEqual(score, [['6', '6', '2'], ['2', '4', '0']]);

            await containsText(page, 'table[aria-label], table', 'Avery Fixture');
            assert.equal(await page.$('a[href*="rankings.example.test"]'), null);
            assert.equal(await page.$('button[title^="View Avery Fixture"]'), null);
            await page.waitForFunction(() => [...document.querySelectorAll('table tbody tr')].some(row => row.textContent.includes('Hayden Fixture')));
            const officialAwards = await page.$$eval('table tbody tr', rows => rows.map(row => [...row.cells].map(cell => cell.textContent))
                .filter(([name]) => / Fixture$/.test(name)));
            assert.deepEqual(officialAwards, points.divisions[0].rows.map(row => [row.players[0], row.position, new Intl.NumberFormat('en-ZA').format(row.points)]));
            const awards = calls.filter(call => call.resource === 'rpc/get_event_points_sheet');
            assert.equal(awards.length, 1);
            assert.deepEqual(JSON.parse(awards[0].body), { p_event: eventId });
            assert.equal(new URL(page.url()).pathname, publicPath);
        });
    });

    await t.test('rejects unrelated and admin page paths before any lookup', async () => {
        for (const path of ['/native-draws/unrelated', '/calendar/unrelated', `/admin-preview/tournaments?event=${eventId}`]) {
            await withInterceptedPage(browser, server.origin, { path }, async (page, calls) => {
                await containsText(page, 'body', 'Tournament rehearsal unavailable');
                assert.deepEqual(calls, []);
            });
        }
    });

    await t.test('searches public player names and opens a court grid with published results', async () => {
        await withInterceptedPage(browser, server.origin, { tables: venueRows }, async (page, calls) => {
            const schedule = '#tournament-panel-order-of-play';
            const search = schedule + ' > .pt-schedule > .pt-schedule-toolbar input';
            const open = schedule + ' > .pt-schedule > .pt-schedule-toolbar .pt-venue-toggle';
            const dialog = '.pt-venue-dialog:modal';
            await containsText(page, schedule, 'Fictional Court 10');
            assert.equal(await page.$eval(schedule + ' .pt-schedule-outcome', outcome => outcome.textContent), 'Final score');
            assert.equal(await page.$eval(schedule + ' .pt-schedule-no-play', outcome => outcome.textContent), 'Walkover');
            await page.type(search, 'zoe');
            await containsText(page, schedule + ' .pt-section-line', '1 match');
            assert.equal(await page.$(schedule + ' button.pt-match[aria-label*="Avery"]'), null);
            await page.select(schedule + ' .pt-schedule-toolbar select', divisionId);
            await containsText(page, schedule + ' .pt-empty', 'No matches found for that player.');
            await page.select(schedule + ' .pt-schedule-toolbar select', 'all');

            await page.click(open);
            await page.waitForSelector(dialog);
            assert.equal(await page.$eval(dialog + ' input', input => input.value), 'zoe');
            assert.equal(await page.$eval(dialog, element => {
                const bounds = element.getBoundingClientRect();
                return element.contains(document.activeElement) && bounds.width === innerWidth && bounds.height === innerHeight;
            }), true);
            await page.click(dialog + ' input');
            await page.$eval(dialog + ' input', input => input.select());
            await page.keyboard.press('Backspace');
            await page.waitForFunction(selector => document.querySelectorAll(selector + ' thead th').length === 3, { timeout: 5000 }, dialog);
            const displayed = await page.$eval(dialog + ' table', table => ({
                courts: [...table.rows[0].cells].map(cell => cell.textContent),
                time: table.rows[1].cells[0].textContent,
                score: [...table.rows[1].cells[1].querySelectorAll('.pt-score-numbers')].map(row => [...row.children].map(cell => cell.textContent)),
                walkover: table.rows[1].cells[2].querySelector('.pt-schedule-no-play')?.textContent,
            }));
            assert.deepEqual(displayed, {
                courts: ['SAST', 'Fictional Court 3', 'Fictional Court 10'],
                time: '10:30',
                score: [['6', '6', '2'], ['2', '4', '0']],
                walkover: 'Walkover',
            });
            await page.click(dialog + ' button.pt-match[aria-label*="Walkover"]');
            await page.waitForSelector('.pt-match-detail');
            await page.keyboard.press('Escape');
            await page.waitForSelector('.pt-match-detail', { hidden: true });
            assert.ok(await page.$(dialog));
            await page.keyboard.press('Escape');
            await page.waitForSelector(dialog, { hidden: true });
            assert.equal(await page.$eval(open, button => button === document.activeElement), true);
            assert.equal(await page.$eval(search, input => input.value), '');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.equal(calls.filter(call => call.resource === 'draw_matches').length, 1);
        });
    });

    await t.test('opens the exact Calendar alias in the same guarded tournament', async () => {
        const path = `/calendar/${slug}`;
        await withInterceptedPage(browser, server.origin, { path }, async (page, calls) => {
            await containsText(page, '#tournament-panel-order-of-play', 'Fictional Court 3');
            const lookup = calls.filter(call => call.resource === 'calendar');
            assert.equal(lookup.length, 1);
            assert.equal(lookup[0].query.get('id'), `eq.${eventId}`);
            assert.equal(lookup[0].query.get('slug'), `eq.${slug}`);
            assert.equal(new URL(page.url()).pathname, path);
        });
    });

    await t.test('shows pending official points when publication has not been approved', async () => {
        await withInterceptedPage(browser, server.origin, { points: null }, async (page, calls) => {
            await containsText(page, '#tournament-panel-order-of-play', 'Fictional Court 3');
            await page.click('#tournament-tab-results');
            await containsText(page, '#tournament-panel-results', 'Points are not published yet.');
            assert.equal(calls.filter(call => call.resource === 'rpc/get_event_points_sheet').length, 1);
            assert.equal(await page.$('a[href*="rankings.example.test"]'), null);
        });
    });

    await t.test('hidden, cancelled, restricted, and mismatched Calendar responses reveal no tournament data', async () => {
        const scenarios = [
            { fields: { is_visible: false } }, { fields: { event_status: 'cancelled' } },
            { fields: { cancelled_at: '2026-12-07T12:00:00Z' } }, { fields: { registration_access: 'code' } },
            { fields: { registration_closes_at: null } },
            { fields: { registration_closes_at: '2199-01-01T00:00:00Z' } },
            { fields: { allow_payments_after_close: true } },
            { fields: { paystack_subaccount_checkout: true } },
            { fields: { rankedin_id: 'external' } },
            { fields: { sanction_status: 'pending' } }, { fields: { id: eventId + 1 } },
            { fields: { slug: 'private-unrelated-event' }, redirect: true },
        ];
        for (const { fields, redirect } of scenarios) {
            await withInterceptedPage(browser, server.origin, { calendar: [{ ...calendar, ...fields }], redirect }, async (page, calls) => {
                await containsText(page, 'body', 'Tournament rehearsal unavailable');
                assert.deepEqual(calls.map(call => call.resource), ['calendar']);
                assert.equal(calls[0].query.has('redirected'), false);
                assert.equal(await page.$('[role="tablist"]'), null);
                assert.doesNotMatch(await page.$eval('body', body => body.textContent), /Fictional paid tournament rehearsal|Avery Fixture|1000/);
            });
        }
    });
});

test('the public build only accepts the isolated project and a valid fictional identity', async () => {
    const env = { VITE_SUPABASE_URL: backend, VITE_SUPABASE_ANON_KEY: anonKey };
    for (const [badRun, badDate, badEvent, badProject] of [
        ['abc/other', start, eventId, project], [run, '2026-02-30', eventId, project],
        [run, start, 569, project], [run, start, eventId, 'uzglrpbixubfijvjbtgz'],
    ]) {
        await assert.rejects(buildPublicTournamentRehearsal([badRun, badDate, String(badEvent), '--project', badProject], env), /Usage/);
    }
    await assert.rejects(buildPublicTournamentRehearsal([run, start, String(eventId), '--project', project], {
        ...env, VITE_SUPABASE_URL: 'https://uzglrpbixubfijvjbtgz.supabase.co',
    }), /exactly match/);
});


test('the organiser spectator link follows saved scores and only reads the fictional Staging event', { timeout: 120000 }, async t => {
    const temporary = await mkdtemp(join(tmpdir(), 'fourm-organiser-spectator-'));
    t.after(() => rm(temporary, { recursive: true, force: true }));
    const built = await buildPublicTournamentRehearsal(['--organiser-review', '--project', project], {
        VITE_SUPABASE_URL: backend, VITE_SUPABASE_ANON_KEY: anonKey,
    }, { outputDir: join(temporary, 'dist') });
    const fixtureSlug = 'free-rehearsal-organiser-review-2026-12-11';
    const fixturePath = `/native-draws/${fixtureSlug}`;
    assert.equal(built.path, fixturePath);
    const server = await serveCompiledPage(built.directory);
    t.after(() => server.close());
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-background-networking',
        '--disable-component-update', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    t.after(() => browser.close());
    const event = {
        id: 900120911, slug: fixtureSlug, event_name: 'Fictional Organiser Review Open', venue: 'Fictional Review Courts',
        start_date: '2026-12-09', end_date: '2026-12-09', sapa_status: 'Gold', is_manual: true, is_visible: true,
        event_status: 'active', cancelled_at: null, rankedin_id: null, rankedin_url: null,
    };
    const finishedMatch = tableRows.draw_matches[0];
    const tables = { ...tableRows, draw_matches: [{ ...finishedMatch, status: 'scheduled', result_type: null,
        winner_entry_id: null, loser_entry_id: null, result_summary: null }], draw_match_sets: [] };
    await withInterceptedPage(browser, server.origin, {
        path: `${fixturePath}?tab=order-of-play`, fastRefresh: true, calendar: [event], tables,
    }, async (page, calls) => {
        await containsText(page, '#tournament-panel-order-of-play', 'Fictional Court 3');
        assert.deepEqual(await page.$$eval('.pt-score-numbers strong', scores => scores.map(score => score.textContent)), ['–', '–']);
        Object.assign(tables, { draw_matches: tableRows.draw_matches, draw_match_sets: tableRows.draw_match_sets });
        await page.waitForFunction(() => [...document.querySelectorAll('.pt-score-numbers strong')]
            .map(score => score.textContent).join(',') === '2,0', { timeout: 8000 });
        await page.click('#tournament-tab-draws');
        await containsText(page, '#tournament-panel-draws', 'Avery Fixture');
        assert.equal(calls[0].query.get('id'), 'eq.900120911');
        assert.equal(calls[0].query.get('slug'), `eq.${fixtureSlug}`);
        assert.doesNotMatch(calls[0].query.get('select'), /payment|registration/);
        assert.ok(calls.filter(call => call.resource === 'draw_matches').length > 1);
    });
    await withInterceptedPage(browser, server.origin, { path: fixturePath, calendar: [{ ...event, is_visible: false }] }, async (page, calls) => {
        await containsText(page, 'body', 'Tournament rehearsal unavailable');
        assert.deepEqual(calls.map(call => call.resource), ['calendar']);
    });
});

test('the two-day organiser spectator link shows both playing days and requires a free fixture', { timeout: 120000 }, async t => {
    const temporary = await mkdtemp(join(tmpdir(), 'fourm-round-planning-spectator-'));
    t.after(() => rm(temporary, { recursive: true, force: true }));
    const firstDay = '2026-12-09';
    const lastDay = '2026-12-10';
    const fixtureId = 900120912;
    const fixtureSlug = 'free-rehearsal-round-planning-2026-12-09';
    const fixturePath = '/native-draws/' + fixtureSlug;
    const calendarPath = '/calendar/' + fixtureSlug;
    const built = await buildPublicTournamentRehearsal([
        '--free-organiser-rehearsal', 'round-planning', firstDay, lastDay, String(fixtureId), '--project', project,
    ], { VITE_SUPABASE_URL: backend, VITE_SUPABASE_ANON_KEY: anonKey }, { outputDir: join(temporary, 'dist') });
    assert.equal(built.path, fixturePath);
    const hosting = JSON.parse(await readFile(join(built.directory, 'vercel.json'), 'utf8'));
    assert.deepEqual(hosting.rewrites.map(route => route.source), [fixturePath, calendarPath]);
    const server = await serveCompiledPage(built.directory);
    t.after(() => server.close());
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-background-networking',
        '--disable-component-update', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    t.after(() => browser.close());

    const rehearsal = {
        ...calendar, id: fixtureId, slug: fixtureSlug, event_name: 'Fictional Organiser Rehearsal', venue: 'Fictional Review Courts',
        start_date: firstDay, end_date: lastDay, event_status: 'active', allow_payments: false, entry_fee: 0,
    };
    const fixtures = venueRows.draw_matches.map((match, index) => ({
        ...match, status: 'scheduled', result_type: null, result_summary: null, winner_entry_id: null, loser_entry_id: null,
        scheduled_start: index === 0 ? firstDay + 'T06:00:00Z' : lastDay + 'T08:30:00Z',
        scheduled_end: index === 0 ? firstDay + 'T07:00:00Z' : lastDay + 'T09:30:00Z',
    }));
    const tables = { ...venueRows, draws: venueRows.draws.map(draw => ({ ...draw, status: 'published' })),
        draw_matches: fixtures, draw_match_sets: [] };

    await t.test('shows the exact public timetable across both days', async () => {
        await withInterceptedPage(browser, server.origin, {
            path: fixturePath + '?tab=order-of-play&day=' + firstDay, calendar: [rehearsal], tables,
        }, async (page, calls) => {
            const schedule = '#tournament-panel-order-of-play';
            await containsText(page, 'h1', rehearsal.event_name);
            await containsText(page, '.pt-event-meta', '9 Dec 2026 – 10 Dec 2026');
            await containsText(page, schedule + ' .pt-courts', 'Fictional Court 3');
            assert.equal(await page.$eval(schedule + ' .pt-court-fixture > time', time => time.textContent), '08:00');
            await page.$$eval('[aria-label="Play day"] button', buttons => {
                buttons.find(button => button.textContent.includes('10 Dec')).click();
            });
            await containsText(page, schedule + ' .pt-courts', 'Fictional Court 10');
            assert.equal(await page.$eval(schedule + ' .pt-court-fixture > time', time => time.textContent), '10:30');
            assert.equal(new URL(page.url()).searchParams.get('day'), lastDay);
            assert.equal(calls[0].query.get('id'), 'eq.' + fixtureId);
            assert.equal(calls[0].query.get('slug'), 'eq.' + fixtureSlug);
            assert.equal(calls[0].query.get('select'), calendarFields + ',entry_fee');
            const draws = calls.filter(call => call.resource === 'draws');
            assert.ok(draws.length > 0);
            assert.ok(draws.every(call => call.query.get('event_id') === 'eq.' + fixtureId));
        });
    });

    for (const [description, fields] of [
        ['payments enabled', { allow_payments: true }],
        ['a nonzero entry fee', { entry_fee: 100 }],
        ['a mismatched end date', { end_date: firstDay }],
    ]) {
        await t.test('refuses a matching route with ' + description, async () => {
            await withInterceptedPage(browser, server.origin, {
                path: calendarPath, calendar: [{ ...rehearsal, ...fields }], tables,
            }, async (page, calls) => {
                await containsText(page, 'h1', 'Tournament rehearsal unavailable');
                assert.deepEqual(calls.map(call => call.resource), ['calendar']);
                assert.equal(await page.$('[role="tablist"]'), null);
            });
        });
    }
});
