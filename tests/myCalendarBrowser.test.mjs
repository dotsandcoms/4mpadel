import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const providerPoster = 'https://api.rankedin.com/provider-poster.png';
const providerOnlyPoster = 'https://rankedin-poster.azurefd.net/provider-only.png';
const events = [
    { id: 101, slug: 'saved', event_name: 'Booked for Player One', is_spotlight: true,
        image: providerPoster, custom_image_url: '/poster.gif' },
    { id: 102, slug: 'partners', event_name: 'Partner Tournament', image_url: providerOnlyPoster },
    { id: 103, slug: 'unrelated', event_name: 'Public Only Tournament' },
    { id: 104, slug: 'account-two', event_name: 'Player Two Tournament' },
    { id: 105, slug: 'saved-past', event_name: 'Archived Tournament', start_date: '2024-11-01', end_date: '2024-11-02' },
    { id: 106, slug: 'same-name', event_name: 'Archived Tournament', start_date: '2024-11-01', end_date: '2024-11-02' },
].map(event => ({ start_date: '2099-05-01', end_date: '2099-05-02', ...event,
    calendar_id_text: String(event.id), is_manual: true, is_visible: true, sapa_status: 'Silver', image_url: event.image_url || '/poster.gif' }));

test('My Calendar scopes saved events, registrations and a verified past match to the signed-in account', async t => {
    const buildCalendar = env => build({
        stdin: { contents: `
            import React from 'react'; import { createRoot } from 'react-dom/client';
            import { BrowserRouter } from 'react-router-dom'; import Calendar from './src/pages/Calendar.jsx';
            createRoot(document.getElementById('root')).render(<BrowserRouter><Calendar /></BrowserRouter>);`,
            resolveDir: process.cwd(), loader: 'jsx' },
        bundle: true, write: false, loader: { '.png': 'dataurl', '.jpeg': 'dataurl', '.css': 'empty' },
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': JSON.stringify(env) },
        plugins: [{ name: 'isolated-calendar', setup(build) {
            build.onResolve({ filter: /(^@burkcorp\/reactmath$|components\/Navbar$|supabaseClient$|useRankedin$)/ },
                args => ({ path: args.path, namespace: 'fixture' }));
            build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
                if (path === '@burkcorp/reactmath') return { contents: 'export const SEOHead = () => null;' };
                if (path.endsWith('Navbar')) return { contents: 'export default () => null;' };
                if (path.endsWith('useRankedin')) return { contents: 'export function useRankedin() { throw new Error("Provider must not load"); }' };
                return { contents: `
                  const events = ${JSON.stringify(events)};
                  const first = { id: 'first', email: 'first@example.invalid' };
                  const second = { id: 'second', email: 'second@example.invalid' };
                  let actor = first;
                  const listeners = new Set();
                  window.changeCalendarAccount = label => {
                    actor = label === 'second' ? second : label === 'first' ? first : null;
                    for (const listener of listeners) listener(actor ? 'SIGNED_IN' : 'SIGNED_OUT', actor ? { user: actor } : null);
                  };
                  window.personalCalls = [];
                  export const supabase = {
                    auth: {
                      getSession: async () => ({ data: { session: actor && { user: actor } } }),
                      onAuthStateChange(listener) {
                        listeners.add(listener);
                        return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
                      },
                    },
                    async rpc(name, args) {
                      window.personalCalls.push([name, args.p_player_id]);
                      const linked = actor?.id === 'second' && args.p_player_id === '42';
                      if (name !== 'get_public_player_archived_tournament_results' || !linked || args.p_rankedin_id !== 'R000000042') {
                        return { error: { code: 'PGRST202' } };
                      }
                      return { data: {
                        source: 'archive', coverage: 'published-tournament-results', playerId: '42',
                        rankedinId: 'R000000042', revision: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', total: 1,
                        matches: [{ MatchId: '55', Info: { EventName: 'Archived Tournament', ArchivedCalendarEventId: '105' },
                          Score: { IsSummary: false, Score: [{ Score1: 6, Score2: 2 }] } }],
                      } };
                    },
                    from(table) {
                      const byTable = {
                        calendar: events,
                        player_schedule_events: actor?.id === 'first' ? [
                          { event_id: 101, event_id_text: '101', user_email: first.email },
                        ] : [],
                        event_registrations: actor?.id === 'first'
                          ? [{ event_id: 102, event_id_text: '102', partner_email: first.email, status: 'registered' }]
                          : actor?.id === 'second'
                            ? [{ event_id: 104, event_id_text: '104', email: second.email, status: 'registered' }] : [],
                        players: actor?.id === 'second'
                          ? [{ player_id_text: '42', email: second.email, rankedin_id: 'R000000042' }] : [],
                      };
                      let rows = byTable[table] ?? [];
                      const query = {
                        select: () => query, order: () => query, neq: () => query, or: () => query,
                        update(data) { if (table !== 'players' || !data.last_login) throw new Error('Unexpected write'); return query; },
                        eq: () => query,
                        ilike(field, pattern) { window.personalCalls.push([table, field, pattern]); return query; },
                        in(field, values) {
                          rows = rows.filter(row => values.some(value => String(value) === String(row[field])));
                          return query;
                        },
                        range(start, end) { return Promise.resolve({ data: rows.slice(start, end + 1) }); },
                        maybeSingle: async () => ({ data: rows[0] ?? null }),
                        then(resolve) { return Promise.resolve({ data: rows }).then(resolve); },
                      };
                      return query;
                    },
                  };` };
            });
        } }],
    });

    const [bundle, cutoverBundle] = await Promise.all([
        buildCalendar({}), buildCalendar({ VITE_PUBLIC_RANKEDIN_EVENTS: 'false' }),
    ]);
    const server = createServer((request, response) => {
        if (request.url === '/fixture.js' || request.url === '/cutover.js') {
            response.setHeader('Content-Type', 'application/javascript');
            const selectedBundle = request.url === '/cutover.js' ? cutoverBundle : bundle;
            response.end(selectedBundle.outputFiles[0].contents);
        } else if (request.url === '/poster.gif') {
            response.setHeader('Content-Type', 'image/gif');
            response.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
        } else {
            const entry = request.url === '/calendar?legacy' ? 'fixture.js' : 'cutover.js';
            response.end(`<div id="root"></div><script src="/${entry}"></script>`);
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const origin = 'http://127.0.0.1:' + server.address().port;
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    const providerCalls = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.setRequestInterception(true);
    page.on('request', request => {
        if (request.url().startsWith(origin)) return request.continue();
        if (/rankedin/i.test(new URL(request.url()).hostname)) providerCalls.push(request.url());
        return request.abort();
    });
    try {
        await page.goto(origin + '/calendar?legacy');
        await page.waitForSelector(`img[src="${providerPoster}"]`);
        await page.waitForSelector(`img[src="${providerOnlyPoster}"]`);
        assert.ok(providerCalls.includes(providerPoster));
        assert.ok(providerCalls.includes(providerOnlyPoster));

        providerCalls.length = 0;
        await page.goto(origin + '/calendar');
        await page.waitForSelector('img[alt="Booked for Player One"][src="/poster.gif"]');
        const clickMyCalendar = () => page.evaluate(() => {
            const button = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'My Calendar');
            if (!button) return false;
            button.click();
            return true;
        });
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'My Calendar'));
        assert.equal(await clickMyCalendar(), true);
        const links = selector => page.$$eval(selector, anchors => anchors.map(anchor => anchor.getAttribute('href')));
        await page.waitForSelector('a[href="/calendar/saved"]');
        await page.waitForSelector('a[href="/calendar/partners"] img[src^="/images/events/silver_bg.jpg"]');
        await page.waitForSelector('a[href="/calendar/saved"] img[src="/poster.gif"]');
        assert.deepEqual(await links('a[href="/calendar/unrelated"], a[href="/calendar/account-two"]'), []);
        assert.ok(!(await page.evaluate(() => window.personalCalls)).some(([name]) => name.startsWith('get_public_')));

        await page.evaluate(() => window.changeCalendarAccount('second'));
        await page.waitForSelector('a[href="/calendar/account-two"]');
        assert.deepEqual(await links('a[href="/calendar/saved"], a[href="/calendar/partners"]'), []);

        const clickButton = label => page.evaluate(text => {
            const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === text);
            if (!button) return false;
            button.click();
            return true;
        }, label);
        assert.equal(await clickButton('Filters'), true);
        await page.waitForSelector('#calendar-timing');
        await page.select('#calendar-timing', 'Past');
        assert.equal(await clickButton('Show Results'), true);
        await page.waitForSelector('a[href="/calendar/saved-past"]');
        assert.deepEqual(await links('a[href="/calendar/same-name"]'), []);

        await page.evaluate(() => window.changeCalendarAccount('none'));
        await page.waitForFunction(() => document.body.innerText.includes('Sign in to view My Calendar.'));
        assert.deepEqual(await links('a[href="/calendar/account-two"], a[href="/calendar/saved-past"]'), []);
        assert.deepEqual(providerCalls, []);
        assert.deepEqual(errors, []);
    } finally {
        await page.close();
    }
});
