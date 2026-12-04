import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const eventId = '9007199254740993';
const providerId = '81001';
const localEvent = { id: Number(eventId), event_id_text: eventId, event_name: '4M Moved Championship',
    start_date: '2099-02-10', end_date: '2099-02-11', is_manual: true, is_league: false, is_visible: true, sapa_status: 'Major' };
const retired = { id: Number(providerId), eventId: Number(providerId), providerType: 4, providerUrl: `/en/tournament/${providerId}/old`,
    start_date: '2099-02-10', event_name: 'Old RankedIn Championship', state: 1 };
const external = { ...retired, providerType: 3, providerUrl: `/en/teamleague/${providerId}/winter-league`,
    event_name: 'External Winter League' };
const destination = `https://www.rankedin.com${external.providerUrl}`;

test('website My Calendar uses exact 4M participation and keeps external events', async t => {
    const bundle = await build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import { createRoot } from 'react-dom/client';
            import { BrowserRouter, Route, Routes } from 'react-router-dom';
            import Calendar from './src/pages/Calendar.jsx';

            const { event, rankedinId, retired, external } = window.fixture;
            const email = 'member@example.invalid';
            const session = { user: { id: 'fixture-member', email } };
            window.providerReads = [];
            window.rpcReads = [];
            window.bookmarks = [];
            window.readProvider = async id => {
                window.providerReads.push(id);
                return new Promise(resolve => { window.resolveProvider = () => resolve([retired, external]); });
            };
            window.fixtureClient = {
                auth: {
                    getSession: async () => ({ data: { session } }),
                    onAuthStateChange(callback) {
                        queueMicrotask(() => callback('INITIAL_SESSION', session));
                        return { data: { subscription: { unsubscribe() {} } } };
                    },
                },
                async rpc(name, args) {
                    window.rpcReads.push([name, args ?? null]);
                    if (name === 'get_public_player_rankedin_participation') return { error: { code: 'PGRST202' } };
                    if (name === 'get_my_calendar_participation') {
                        return { data: { events: [{ eventId: event.event_id_text, kind: 'tournament', status: 'registered' }] } };
                    }
                    if (name === 'get_public_event_competition_handovers') {
                        return { data: { [retired.id]: { status: 'moved', eventId: event.event_id_text, slug: null } } };
                    }
                    throw Error('Unexpected RPC ' + name);
                },
                from(table) {
                    let rows = { calendar: [event], players: [{ id: 5, email, rankedin_id: rankedinId }],
                        player_schedule_events: window.bookmarks }[table] ?? [];
                    const query = {
                        select: () => query, order: () => query, neq: () => query, ilike: () => query,
                        update: () => query, abortSignal: () => query, range: () => query,
                        eq(column, value) { rows = rows.filter(row => String(row[column]) === String(value)); return query; },
                        in(column, values) {
                            rows = rows.filter(row => values.map(String).includes(String(row[column === 'id' ? 'event_id_text' : column] ?? row[column])));
                            return query;
                        },
                        or(value) { if (table === 'calendar' && value.includes('rankedin_id.in.')) rows = []; return query; },
                        insert(row) { window.bookmarks.push(row); return query; },
                        async maybeSingle() { return { data: rows[0] ?? null }; },
                        then(resolve, reject) { return Promise.resolve({ data: rows }).then(resolve, reject); },
                    };
                    return query;
                },
            };
            createRoot(document.getElementById('root')).render(<BrowserRouter><Routes>
                <Route path="/calendar/:id" element={<output>Opened exact event</output>} />
                <Route path="/calendar" element={<Calendar />} />
            </Routes></BrowserRouter>);
        ` },
        outfile: 'fixture.js', bundle: true, write: false, jsx: 'automatic', define: { 'import.meta.env': '{}' },
        loader: { '.png': 'dataurl', '.jpeg': 'dataurl' },
        plugins: [{ name: 'calendar-page-fixture', setup(plugin) {
            const modules = {
                supabaseClient: 'export const supabase = new Proxy({}, { get: (_, key) => window.fixtureClient[key] });',
                useRankedin: 'const hooks = { getPlayerEventsAsync: (...args) => window.readProvider(...args) }; export const useRankedin = () => hooks;',
                Navbar: 'export default () => null;',
                MembersOnlyContext: 'export const useMembersOnly = () => ({ promptMembersOnly() {} });',
                'framer-motion': `import { createElement } from 'react';
                    export const AnimatePresence = ({ children }) => children;
                    export const motion = new Proxy({}, { get(cache, tag) {
                        return cache[tag] ||= ({ initial, animate, exit, transition, layout, layoutId, ...props }) => createElement(tag, props);
                    } });`,
            };
            plugin.onResolve({ filter: /(?:supabaseClient|useRankedin|Navbar|MembersOnlyContext|framer-motion)$/ },
                ({ path }) => ({ path: path.split('/').at(-1), namespace: 'fixture' }));
            plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: modules[path], resolveDir: process.cwd() }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const localLink = `a[href="/calendar/${eventId}"]`;
    const click = (page, label) => page.evaluate(label => {
        const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === label || node.firstElementChild?.nextElementSibling?.textContent === label);
        if (!button) throw Error(`Missing button ${label}`);
        button.click();
    }, label);
    async function withCalendar(rankedInId, inspect) {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(5000);
        try {
            await page.setRequestInterception(true);
            const url = 'http://fixture.invalid/calendar?tab=my-calendar';
            page.on('request', request => request.url() === url && request.isNavigationRequest()
                ? request.respond({ contentType: 'text/html', body: '<div id="root"></div>' }) : request.abort());
            await page.goto(url);
            await page.evaluate(fixture => { window.fixture = fixture; }, { event: localEvent, rankedinId: rankedInId, retired, external });
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await page.waitForSelector(localLink);
            await inspect(page);
            assert.deepEqual(errors, []);
        } catch (error) {
            if (errors.length) throw new AggregateError([error, ...errors.map(message => new Error(message))], errors.join('\n'));
            throw error;
        } finally { await page.close(); }
    }

    await t.test('shows the moved registration before RankedIn responds and keeps a same-numbered external league', () => withCalendar('R000000023', async page => {
        assert.match(await page.$eval(localLink, link => link.textContent), /4M Moved Championship/);
        assert.deepEqual(await page.evaluate(() => window.providerReads), ['R000000023']);
        assert.doesNotMatch(await page.$eval('main', main => main.textContent), /Old RankedIn Championship/);
        await click(page, 'Filters');
        const type = await page.waitForFunction(() => [...document.querySelectorAll('select')]
            .find(select => [...select.options].some(option => option.value === 'League')));
        await type.asElement().select('All');
        await click(page, 'Show Results');
        await page.evaluate(() => window.resolveProvider());
        const leagueLink = `a[href="${destination}"]`;
        await page.waitForSelector(leagueLink);
        assert.match(await page.$eval(leagueLink, link => link.textContent), /External Winter League/);
        assert.equal(await page.$(`${leagueLink} button`), null);
        assert.equal(await page.$$eval(localLink, links => links.length), 1);
        assert.doesNotMatch(await page.$eval('main', main => main.textContent), /Old RankedIn Championship/);
        assert.deepEqual(await page.evaluate(() => window.rpcReads), [
            ['get_public_player_rankedin_participation', { p_player_id: '5', p_rankedin_id: 'R000000023', p_offset: 0, p_limit: 100 }],
            ['get_my_calendar_participation', null], ['get_public_event_competition_handovers', { p_provider_ids: [providerId] }],
        ]);
    }));

    await t.test('shows My Calendar and opens the exact 4M event for an unlinked member', () => withCalendar(null, async page => {
        assert.ok(await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim() === 'My Calendar')));
        assert.deepEqual(await page.evaluate(() => window.providerReads), []);
        assert.deepEqual(await page.evaluate(() => window.rpcReads), [['get_my_calendar_participation', null]]);
        await page.click(`${localLink} button[aria-label="Add to My Schedule"]`);
        await page.waitForSelector(`${localLink} button[aria-label="Remove from My Schedule"]`);
        assert.deepEqual(await page.evaluate(() => window.bookmarks), [{ user_email: 'member@example.invalid', event_id: eventId }]);
        await page.$eval(localLink, link => link.click());
        await page.waitForSelector('output');
        assert.equal(new URL(page.url()).pathname, `/calendar/${eventId}`);
    }));
});
