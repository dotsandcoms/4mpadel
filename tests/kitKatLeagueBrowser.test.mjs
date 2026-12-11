import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { kitKatCalendarEvent, kitKatLeaguePublication } from './fixtures/kitKatLeaguePublication.mjs';

const archive = kitKatLeaguePublication();
const rpc = ['get_public_team_league_season', { p_league: 940, p_pool: 12616 }];

function publicBundle(eventsEnabled) {
    const mocks = {
        '../supabaseClient': `export const isSupabaseConfigured = () => true;
            export const supabase = {
                auth: { getSession: async () => ({ data: { session: null } }), getUser: async () => ({ data: { user: null } }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
                storage: { from: () => ({ getPublicUrl: () => ({ data: {} }) }) },
                async rpc(name, args) {
                    window.calls.push([name, args]);
                    return { data: name === 'get_public_team_league_season' ? window.receipt : null };
                },
                from(table) {
                    let events = table === 'calendar' ? window.events : [];
                    const query = { select() { return query; }, order() { return query; }, in() { return query; }, or() { return query; },
                        eq(key, value) { events = events.filter(event => String(event[key]) === String(value)); return query; },
                        ilike(key, value) { events = events.filter(event => String(event[key]).toLowerCase().includes(value.replaceAll('%', '').toLowerCase())); return query; },
                        is() { return query; }, not() { return query; }, limit() { return query; }, abortSignal() { return query; },
                        async range() { return { data: [] }; }, async maybeSingle() { return { data: events[0] ?? null }; },
                        then(resolve) { return Promise.resolve({ data: events }).then(resolve); },
                    };
                    return query;
                },
            };`,
        '../hooks/useRankedin': `const called = (name, value) => async (...ids) => {
            window.calls.push([name, ...ids]);
            return typeof value === 'function' ? value(...ids) : value;
        };
        const methods = new Map(Object.entries({
            getTeamLeagueTeams: called('provider-roster', window.season.teams),
            getTeamLeagueStandings: called('provider-board', window.season.board),
            getTeamMatchResults: called('provider-games', id => window.season.games[id]),
            loading: false, error: null,
        }));
        const source = new Proxy({}, { get(_,name) {
            if (!methods.has(name)) methods.set(name, called('provider-' + name, []));
            return methods.get(name);
        }});
        export const useRankedin = () => source;`,
        '../components/Navbar': 'export default () => null;',
        '../components/PlayerModal': 'export default () => null;',
        '@burkcorp/reactmath': 'export const SEOHead = () => null;',
        'framer-motion': `import { createElement } from 'react';
            export const AnimatePresence = ({ children }) => children;
            export const motion = new Proxy({}, { get: (_, tag) => ({
                initial, animate, exit, transition, variants, whileHover, whileTap, whileInView, viewport, layout, layoutId, ...props
            }) => createElement(tag, props) });`,
    };
    return build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
            import { HelmetProvider } from 'react-helmet-async';
            import EventDetails from './src/pages/EventDetails.jsx';
            import TournamentDraw from './src/pages/TournamentDraw.jsx';
            import KitKatLeague from './src/pages/KitKatLeague.jsx';
            function CurrentLocation() {
                const { pathname, search } = useLocation();
                return <output data-current-path={pathname + search} />;
            }
            createRoot(document.getElementById('root')).render(<HelmetProvider>
                <MemoryRouter initialEntries={[window.path]}>
                    <CurrentLocation />
                    <Routes>
                        <Route path="/calendar/:slug" element={<EventDetails />} />
                        <Route path="/draws/:id" element={<TournamentDraw />} />
                        <Route path="/results/:id" element={<TournamentDraw />} />
                        <Route path="/tournaments/kit-kat-league" element={<KitKatLeague />} />
                    </Routes>
                </MemoryRouter>
            </HelmetProvider>);
        ` },
        bundle: true, write: false, jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': JSON.stringify(eventsEnabled ? {} : { VITE_PUBLIC_RANKEDIN_EVENTS: 'false' }) },
        loader: { '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty', '.css': 'empty' },
        plugins: [{ name: 'kitkat-archive-fixture', setup(builder) {
            builder.onResolve({ filter: /(?:\/supabaseClient|\/useRankedin|\/Navbar|\/PlayerModal|^framer-motion|^@burkcorp\/reactmath)$/ },
                args => ({ path: args.path.endsWith('/supabaseClient') ? '../supabaseClient' : args.path, namespace: 'kitkat-fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'kitkat-fixture' }, args => ({ contents: mocks[args.path], resolveDir: process.cwd() }));
        } }],
    });
}

test('Kit Kat reads saved competition data and preserves the configured fallback', async t => {
    const [defaultBundle, offlineBundle] = await Promise.all([publicBundle(true), publicBundle(false)]);
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function withPage(bundle, path, receipt, run, events = [kitKatCalendarEvent]) {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        try {
            await page.setRequestInterception(true);
            page.on('request', request => request.url() === 'http://kitkat.fixture.invalid/'
                ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
            await page.goto('http://kitkat.fixture.invalid/');
            await page.evaluate((season, saved, route, visibleEvents) => {
                window.path = route;
                window.calls = [];
                window.season = season;
                window.receipt = saved;
                window.events = visibleEvents;
            }, archive, receipt, path, events);
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await run(page);
        } finally {
            await page.close();
        }
    }

    const text = (page, snippet) => page.waitForFunction(value => document.body.textContent.includes(value), {}, snippet);
    const providerCalls = page => page.evaluate(() => window.calls.filter(([name]) => name.startsWith('provider-')));
    const archiveCalls = page => page.evaluate(() => window.calls.filter(([name]) => name === 'get_public_team_league_season'));
    const clickTab = (page, label) => page.evaluate(value => {
        [...document.querySelectorAll('button')].find(button => button.textContent.trim() === value).click();
    }, label);
    const openFixture = async page => {
        await text(page, 'Fixture Courts');
        await page.evaluate(() => [...document.querySelectorAll('h4')].find(node => node.textContent.includes('Fixture Team')).click());
        await text(page, 'Match Breakdown');
        await text(page, '6-4');
    };

    await t.test('archive-only Teams, Standings and Fixtures expand four games without provider reads', () =>
        withPage(offlineBundle, '/tournaments/kit-kat-league', archive, async page => {
            await text(page, 'Fixture Team 0');
            await clickTab(page, 'Standings');
            await text(page, 'Fixture Team 7');
            await clickTab(page, 'Fixtures');
            await openFixture(page);
            assert.equal(await page.$eval('[data-current-path]', node => node.dataset.currentPath), '/tournaments/kit-kat-league?tab=fixtures');
            assert.deepEqual(await archiveCalls(page), [rpc]);
            assert.deepEqual(await providerCalls(page), []);
        }));

    await t.test('archive-only rejects an incomplete edition and explains missing data', () =>
        withPage(offlineBundle, '/tournaments/kit-kat-league?tab=fixtures', { ...archive, teams: archive.teams.slice(1) }, async page => {
            await text(page, 'The verified Kit Kat season is unavailable in 4M.');
            assert.equal(await page.$eval('button[aria-current="page"]', node => node.textContent.trim()), 'Fixtures');
            assert.deepEqual(await archiveCalls(page), [rpc]);
            assert.deepEqual(await providerCalls(page), []);
        }));

    await t.test('the default build retains roster, board and lazy game fallback on an archive miss', () =>
        withPage(defaultBundle, '/tournaments/kit-kat-league?tab=fixtures', null, async page => {
            await openFixture(page);
            assert.deepEqual((await providerCalls(page)).map(([name]) => name), ['provider-roster', 'provider-board', 'provider-games']);
            assert.deepEqual(await archiveCalls(page), [rpc]);
        }));

    await t.test('the default build also prefers the verified edition to provider calls', () =>
        withPage(defaultBundle, '/tournaments/kit-kat-league?tab=fixtures', archive, async page => {
            await openFixture(page);
            assert.deepEqual(await archiveCalls(page), [rpc]);
            assert.deepEqual(await providerCalls(page), []);
        }));

    await t.test('the archived Calendar event links to Teams, Fixtures and Standings', () =>
        withPage(offlineBundle, '/calendar/' + kitKatCalendarEvent.slug, archive, async page => {
            const link = await page.waitForSelector('a[href="/tournaments/kit-kat-league?tab=fixtures"]');
            assert.equal(await link.evaluate(node => node.textContent.trim()), 'Fixtures');
            await link.click();
            await openFixture(page);
            assert.deepEqual(await providerCalls(page), []);
        }));

    for (const path of ['/calendar/365?tab=results', '/results/940']) {
        await t.test(path + ' opens the same verified standings', () =>
            withPage(offlineBundle, path, archive, async page => {
                await text(page, 'Fixture Team 7');
                assert.equal(await page.$eval('button[aria-current="page"]', node => node.textContent.trim()), 'Standings');
                assert.deepEqual(await providerCalls(page), []);
            }));
    }

    await t.test('a same-number tournament does not get Kit Kat scores', () =>
        withPage(offlineBundle, '/results/same-number', archive, async page => {
            await text(page, 'This event has no verified competition archive in 4M.');
            assert.deepEqual(await archiveCalls(page), []);
            assert.deepEqual(await providerCalls(page), []);
        }, [{ ...kitKatCalendarEvent, id: 366, slug: 'same-number', is_league: false,
            rankedin_url: 'https://www.rankedin.com/en/tournament/940/same-number' }]));
});
