import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const player = { id: 34, name: 'Synthetic Club Player', email: 'calendar@fixture.invalid', rankedin_id: 'R000000034', region: 'Gauteng', rankings: [] };
const makeEvent = (id, slug, name, day, league = false) => ({
    id, slug, event_name: name, start_date: '2099-12-' + day, end_date: '2099-12-' + day,
    is_manual: true, is_league: league, is_visible: true, event_status: 'active',
    sanction_status: 'approved', registration_access: 'public', sapa_status: 'None',
});
const pending = makeEvent(701, 'pending-team-fixture', 'Pending league request', '12', true);
const confirmed = makeEvent(702, 'confirmed-team-fixture', 'Confirmed league roster', '13', true);
const released = makeEvent(703, 'released-draw-fixture', 'Released tournament roster', '14');
const paid = { ...makeEvent(704, 'paid-tournament-fixture', 'Paid tournament entry', '15'), entry_fee: 450, allow_payments: true };
const invitation = makeEvent(705, 'club-invitation-fixture', 'Doubles Club League', '16', true);
const clubRoster = makeEvent(706, 'club-roster-fixture', 'Released Club League', '17', true);
const scenario = {
    player, calendar: [pending, confirmed, released, paid, invitation, clubRoster],
    scheduled: [{ event_id: confirmed.id, calendar: confirmed }, { event_id: paid.id, calendar: paid }],
    registrations: [{ event_id: paid.id, email: player.email, status: 'confirmed', payment_status: 'paid', calendar: paid }],
    participation: [
        { eventId: '701', kind: 'league', status: 'pending', teamName: 'Requested Club' },
        { eventId: '702', kind: 'league', status: 'registered', teamName: 'Confirmed Club' },
        { eventId: '703', kind: 'tournament', status: 'registered', paid: false },
        { eventId: '704', kind: 'tournament', status: 'registered', paid: true },
        { eventId: '705', kind: 'league', status: 'pending', clubStatus: 'invitation_received' },
        { eventId: '706', kind: 'league', status: 'registered', clubStatus: 'rostered' },
    ],
};

const fixtureModules = {
    supabaseClient: 'export const supabase = new Proxy({}, { get: (_, key) => window.fixtureClient[key] });',
    useRankedin: `const fail = source => async () => { window.providerReads.push(source); throw new Error('Provider offline'); };
        const provider = { getPlayerEventsAsync: fail('events'), getPlayerMatches: fail('matches'), getPlayerProfile: fail('profile') };
        export const useRankedin = () => provider;`,
    usePendingPayments: 'const pendingPayments = []; export const usePendingPayments = () => ({pendingPayments});',
    HappeningNowWidget: 'export default () => null;',
    'framer-motion': `import {createElement} from 'react';
        export const AnimatePresence = ({children}) => children;
        export const useMotionValue = () => ({set(){}});
        export const useScroll = () => ({scrollY:0});
        export const useSpring = () => 0;
        export const useTransform = () => 0;
        export const motion = new Proxy({}, { get(cache, tag) {
            return cache[tag] ||= ({initial,animate,exit,transition,layout,layoutId,whileHover,whileTap,...props}) => createElement(tag,props);
        } });`,
};

test('Home My Schedule keeps exact 4M participation and opens a Club League invitation while RankedIn is down', async t => {
    const bundle = await build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import {createRoot} from 'react-dom/client';
            import {BrowserRouter, Route, Routes} from 'react-router-dom';
            import Hero from './src/components/Hero.jsx';

            const scenario = window.scenario;
            const session = { user:{ id:'fixture-user', email:scenario.player.email } };
            window.providerReads = [];
            window.rpcCalls = [];
            window.tableCalls = [];
            window.fixtureClient = {
                auth: {
                    getSession: async () => ({ data:{session} }),
                    onAuthStateChange(callback) {
                        queueMicrotask(() => callback('INITIAL_SESSION',session));
                        return { data:{ subscription:{unsubscribe(){}} } };
                    },
                },
                async rpc(...args) {
                    window.rpcCalls.push(args);
                    if (args[0] === 'get_my_calendar_participation') return { data:{events:scenario.participation} };
                    if (args[0] === 'get_public_player_upcoming_fixtures') return { data:{playerId:'34',fixtures:[]} };
                    return {data:null};
                },
                from(table) {
                    const steps = [];
                    function read(single = false) {
                        window.tableCalls.push({table, steps:[...steps]});
                        if (steps.some(([verb]) => ['insert','update','delete','upsert'].includes(verb))) throw new Error('Fixture must remain read-only');
                        if (table === 'players' && single) return {data:scenario.player};
                        if (table === 'player_schedule_events') return {data:scenario.scheduled};
                        if (table === 'event_registrations') return {data:scenario.registrations};
                        if (table === 'calendar' && steps.some(([verb, column, value]) => verb === 'eq' && column === 'featured_live' && value === true)) return {data:null};
                        if (table === 'calendar') {
                            const ids = steps.find(([verb,column]) => verb === 'in' && column === 'id')?.[2] || [];
                            return {data:scenario.calendar.filter(row => ids.map(String).includes(String(row.id)))};
                        }
                        return {data:single ? null : []};
                    }
                    const query = new Proxy({}, {get(_target,verb) {
                        if (verb === 'then') return (resolve,reject) => Promise.resolve().then(() => read()).then(resolve,reject);
                        if (verb === 'single' || verb === 'maybeSingle') return () => Promise.resolve().then(() => read(true));
                        return (...args) => { if (verb !== 'abortSignal') steps.push([verb,...args]); return query; };
                    }});
                    return query;
                },
            };
            createRoot(document.getElementById('root')).render(<BrowserRouter><Routes>
                <Route path="/calendar/:slug" element={<output>Opened calendar event</output>}/>
                <Route path="*" element={<Hero/>}/>
            </Routes></BrowserRouter>);
        ` },
        bundle: true, write: false, outfile: 'fixture.js', jsx: 'automatic', define: { 'import.meta.env': '{}' },
        loader: { '.png': 'dataurl', '.jpeg': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
        plugins: [{ name: 'synthetic-home-participation', setup(builder) {
            builder.onResolve({ filter: /(?:\/supabaseClient|\/useRankedin|\/usePendingPayments|\/HappeningNowWidget|framer-motion)$/ },
                ({ path }) => ({ path, namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
                loader: 'jsx', resolveDir: process.cwd(), contents: fixtureModules[path.split('/').pop()],
            }));
        } }],
    });

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    const target = 'http://fixture.invalid/';
    await page.setViewport({ width: 1280, height: 900 });
    await page.setRequestInterception(true);
    page.on('request', request => request.url() === target
        ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
    await page.goto(target);
    await page.evaluate(value => { window.scenario = value; }, scenario);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    try {
        await page.waitForFunction(() => [...document.querySelectorAll('button h2')].some(node => node.textContent.trim() === 'My Schedule'));
        await page.evaluate(() => {
            const toggle = [...document.querySelectorAll('button')].find(button => button.querySelector('h2')?.textContent.trim() === 'My Schedule');
            if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
        });
        await page.waitForFunction(() => [...document.querySelectorAll('button > span')].some(node => node.textContent.trim() === 'Events'));
        await page.evaluate(() => [...document.querySelectorAll('button > span')].find(node => node.textContent.trim() === 'Events').parentElement.click());

        const expected = [
            [pending.event_name, 'Check team request'],
            [confirmed.event_name, 'View team'],
            [released.event_name, 'View event'],
            [paid.event_name, 'Manage Entry'],
            [invitation.event_name, 'Review invitation'],
            [clubRoster.event_name, 'View Club League fixtures'],
        ];
        await page.waitForFunction(names => names.every(name => [...document.querySelectorAll('[role="button"] p')].some(node => node.textContent.trim() === name)),
            {}, expected.map(([name]) => name));
        const cards = await page.evaluate(names => names.map(name => {
            const cards = [...document.querySelectorAll('[role="button"]')].filter(card =>
                [...card.querySelectorAll('p')].some(title => title.textContent.trim() === name));
            return cards.map(card => [...card.querySelectorAll('button')].map(button => button.textContent.trim()));
        }), expected.map(([name]) => name));
        assert.deepEqual(cards, expected.map(([, cta]) => [[cta]]));

        const trace = await page.evaluate(() => ({ rpc:window.rpcCalls, provider:window.providerReads, tables:window.tableCalls }));
        assert.ok(trace.provider.includes('events'));
        const participation = trace.rpc.filter(([name]) => name === 'get_my_calendar_participation');
        assert.ok(participation.length > 0);
        assert.ok(participation.every(call => call.length === 1));
        const calendarReads = trace.tables.filter(({table,steps}) => table === 'calendar'
            && !steps.some(([verb,column]) => verb === 'eq' && column === 'featured_live'));
        assert.ok(calendarReads.length > 0);
        assert.ok(calendarReads.every(({steps}) => steps.some(([verb,column]) => verb === 'in' && column === 'id')));
        const lookedUp = new Set(calendarReads.flatMap(({steps}) => steps
            .filter(([verb,column]) => verb === 'in' && column === 'id').flatMap(([, , ids]) => ids.map(String))));
        assert.deepEqual([...lookedUp].sort(), ['701', '703', '705', '706']);
        assert.match(await page.$eval('#root', node => node.textContent), /Doubles invitation received/);

        await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === 'Review invitation').click());
        await page.waitForFunction(() => document.querySelector('output')?.textContent === 'Opened calendar event');
        const result = new URL(page.url());
        assert.equal(result.pathname + result.search, '/calendar/club-invitation-fixture?section=signup');
        assert.deepEqual(errors, []);
    } catch (error) {
        if (errors.length) throw new AggregateError([error, ...errors.map(message => new Error(message))], 'Home rendered with browser errors');
        throw error;
    }
});
