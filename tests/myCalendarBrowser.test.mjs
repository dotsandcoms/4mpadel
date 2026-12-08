import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const events = [
    { id: 101, slug: 'saved', event_name: 'Booked for Player One' },
    { id: 102, slug: 'partners', event_name: 'Partner Tournament' },
    { id: 103, slug: 'unrelated', event_name: 'Public Only Tournament' },
    { id: 104, slug: 'account-two', event_name: 'Player Two Tournament' },
].map(event => ({ ...event, calendar_id_text: String(event.id), is_manual: true, is_visible: true,
    start_date: '2099-05-01', end_date: '2099-05-02', sapa_status: 'Silver', image_url: '/poster.gif' }));

test('My Calendar opens for an unlinked account and only shows its saved and registered 4M events', async t => {
    const bundle = await build({
        stdin: { contents: `
            import React from 'react'; import { createRoot } from 'react-dom/client';
            import { BrowserRouter } from 'react-router-dom'; import Calendar from './src/pages/Calendar.jsx';
            createRoot(document.getElementById('root')).render(<BrowserRouter><Calendar /></BrowserRouter>);`,
            resolveDir: process.cwd(), loader: 'jsx' },
        bundle: true, write: false, loader: { '.png': 'dataurl', '.jpeg': 'dataurl', '.css': 'empty' },
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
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
                    rpc() { throw new Error('No linked profile should be queried for an optional reader'); },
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
                        players: [],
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

    const server = createServer((request, response) => {
        if (request.url === '/fixture.js') {
            response.setHeader('Content-Type', 'application/javascript');
            response.end(bundle.outputFiles[0].contents);
        } else if (request.url === '/poster.gif') {
            response.setHeader('Content-Type', 'image/gif');
            response.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
        } else {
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
    const providerCalls = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.setRequestInterception(true);
    page.on('request', request => {
        if (request.url().startsWith(origin)) return request.continue();
        if (/rankedin/i.test(new URL(request.url()).hostname)) providerCalls.push(request.url());
        return request.abort();
    });
    try {
        await page.goto(origin + '/calendar');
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
        await page.waitForSelector('a[href="/calendar/partners"]');
        assert.deepEqual(await links('a[href="/calendar/unrelated"], a[href="/calendar/account-two"]'), []);

        await page.evaluate(() => window.changeCalendarAccount('second'));
        await page.waitForSelector('a[href="/calendar/account-two"]');
        assert.deepEqual(await links('a[href="/calendar/saved"], a[href="/calendar/partners"]'), []);

        await page.evaluate(() => window.changeCalendarAccount('none'));
        await page.waitForFunction(() => document.body.innerText.includes('Sign in to view My Calendar.'));
        assert.deepEqual(await links('a[href="/calendar/account-two"]'), []);
        assert.deepEqual(providerCalls, []);
        assert.deepEqual(errors, []);
    } finally {
        await page.close();
    }
});
