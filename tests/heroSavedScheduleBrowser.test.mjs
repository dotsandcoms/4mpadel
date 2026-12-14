import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const origin = 'http://saved-home.fixture.invalid/';
const eventId = '9007199254740995';
const entry = `
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
    import Hero from './src/components/Hero.jsx';

    function Destination() {
        const route = useLocation();
        return <output>{route.pathname}{route.search}</output>;
    }

    localStorage.setItem('hero_events_organiser@example.invalid', JSON.stringify({
        ts: Date.now(), events: [{id:'75314', event_name:'Old cached provider event'}],
    }));
    sessionStorage.setItem('admin_test_login_email', 'other@example.invalid');
    createRoot(document.getElementById('root')).render(<MemoryRouter><Routes>
        <Route path="/" element={<Hero />} />
        <Route path="/calendar/:event" element={<Destination />} />
    </Routes></MemoryRouter>);
`;

const database = `
    export const supabase = {
        auth: {
            onAuthStateChange(callback) {
                queueMicrotask(() => callback('INITIAL_SESSION', {user:{id:'fixture-user',email:'organiser@example.invalid'}}));
                return {data:{subscription:{unsubscribe(){}}}};
            },
        },
        from(table) {
            const query = {};
            for (const method of ['select', 'eq', 'neq', 'or', 'order', 'limit', 'ilike']) query[method] = () => query;
            query.single = query.maybeSingle = async () => ({data:table === 'players' ? {name:'Fixture Player',id:'27'} : null});
            return query;
        },
    };
`;

const provider = `
    const blocked = () => { window.providerCalls++; return Promise.resolve([]); };
    const hooks = {
        getPlayerEventsAsync: blocked, getPlayerMatches: blocked,
        getPlayerProfile: blocked, getOrganisationRankings: blocked,
    };
    export const useRankedin = () => hooks;
`;

const savedSchedule = `
    export const exactCalendarId = value => /^\\d+$/.test(value ?? '') ? value : null;
    export async function loadSavedHomeSchedule(client, viewer) {
        window.viewedAccounts.push(viewer.email);
        return {
            upcomingEvents: [], pastEvents: [],
            upcomingMatches: [{ Info: {
                EventName:'Published 4M Fixture', Date:'2099-12-09T16:30:00Z', Court:'Court 2',
                NativeFixtureId:'fixture-1', NativeEventId:'${eventId}',
                Challenger:{Name:'Fixture Player'}, Challenged:{Name:'4M Opponent'},
            } }],
            pastMatches: [],
        };
    }
`;

test('signed-in Home opens the exact published 4M fixture and skips provider cache and requests', async t => {
    const { outputFiles } = await build({
        stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
        bundle: true, write: false, jsx: 'automatic', format: 'iife', loader: { '.jpeg': 'dataurl' },
        define: { 'import.meta.env': JSON.stringify({ VITE_PUBLIC_RANKEDIN_EVENTS: 'false', VITE_PUBLIC_RANKEDIN_RANKINGS: 'false' }) },
        plugins: [{
            name: 'saved-hero-fixture',
            setup(builder) {
                const stubs = {
                    supabaseClient: database, useRankedin: provider, myCalendar: savedSchedule,
                    usePendingPayments: 'export const usePendingPayments = () => ({pendingPayments:[]});',
                    publicRankingSource: 'export const rankedInPublicRankingsEnabled = false; export const readPublishedHomeRanking = async () => ({});',
                };
                for (const name of ['AuthModal', 'VideoModal', 'HappeningNowWidget']) stubs[name] = 'export default function Stub() { return null; }';
                builder.onResolve({ filter: /\/(supabaseClient|useRankedin|myCalendar|usePendingPayments|publicRankingSource|AuthModal|VideoModal|HappeningNowWidget)(\.jsx?|\.ts)?$/ }, args =>
                    ({ path: args.path.split('/').at(-1).split('.')[0], namespace: 'fixture' }));
                builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: stubs[args.path] }));
            },
        }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    const external = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
        if (request.url() === origin) return void request.respond({ contentType: 'text/html', body: '<div id="root"></div>' });
        if (!request.url().startsWith('data:')) external.push(request.url());
        void request.abort();
    });
    await page.goto(origin);
    await page.evaluate(() => { window.providerCalls = 0; window.viewedAccounts = []; });
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.waitForFunction(() => window.viewedAccounts.length > 0
        && [...document.querySelectorAll('button')].some(button => button.textContent.includes('My Schedule') && button.textContent.includes('1 Match')), { polling: 50 });
    await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent.includes('My Schedule')).click());
    await page.waitForFunction(() => document.body.textContent.includes('Published 4M Fixture') && document.body.textContent.includes('Court 2'), { polling: 50 });

    assert.match(await page.$eval('body', body => body.textContent), /18:30/);
    assert.doesNotMatch(await page.$eval('body', body => body.textContent), /Old cached provider event/);
    assert.deepEqual(await page.evaluate(() => window.viewedAccounts), ['organiser@example.invalid']);
    assert.equal(await page.evaluate(() => window.providerCalls), 0);
    assert.ok(external.every(url => !/rankedin/i.test(url)), external.join(', '));
    assert.deepEqual(errors, []);

    await page.evaluate(() => [...document.querySelectorAll('[role=button]')]
        .find(node => node.textContent.includes('Published 4M Fixture')).click());
    await page.waitForSelector('output');
    assert.equal(await page.$eval('output', node => node.textContent), `/calendar/${eventId}?tab=draws`);
});
