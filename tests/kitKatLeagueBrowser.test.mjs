import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { fetchArchivePage, pilotTargets } from '../scripts/lib/rankedin-history-worker.mjs';
import { teamLeagueFixture } from './fixtures/teamLeagueSeason.mjs';

const calendarEvent = {
    id: 365, slug: 'kit-kat-elite-padel-league', event_name: 'Kit Kat Elite Padel League',
    is_league: true, is_manual: false, is_visible: true, event_status: 'active',
    rankedin_id: '940', rankedin_url: 'https://www.rankedin.com/en/teamleague/940/kit-kat-elite-padel-league',
    start_date: '2026-04-14', end_date: '2026-06-30', registration_access: 'public', sanction_status: 'approved',
};

test('the public KitKat page serves saved standings, rosters and game scores from 4M', async t => {
    const [task] = pilotTargets('team-league-publication:940:12616');
    const result = await fetchArchivePage(task, teamLeagueFixture().source);
    const publication = result.records[0].data.publication;
    const fixture = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
        import { HelmetProvider } from 'react-helmet-async';
        import EventDetails from './src/pages/EventDetails.jsx';
        import KitKatLeague from './src/pages/KitKatLeague.jsx';
        createRoot(document.getElementById('root')).render(<HelmetProvider>
            <MemoryRouter initialEntries={[window.path]}>
                <Link to="/calendar/other-team-league?tab=results">Open another league</Link>
                <Link to="/calendar/${calendarEvent.slug}">Open KitKat Calendar event</Link>
                <Routes>
                    <Route path="/calendar/:slug" element={<EventDetails />} />
                    <Route path="/tournaments/kit-kat-league" element={<KitKatLeague />} />
                </Routes>
            </MemoryRouter>
        </HelmetProvider>);
    ` }, bundle: true, write: false, jsx: 'automatic', define: { 'import.meta.env': '{}' },
    loader: { '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty', '.css': 'empty' },
    plugins: [{ name: 'kitkat-archive-fixture', setup(builder) {
        const mocks = {
            '../supabaseClient': `export const isSupabaseConfigured=()=>true;
            export const supabase={
                auth:{getSession:async()=>({data:{session:null}}),getUser:async()=>({data:{user:null}}),
                    onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
                storage:{from:()=>({getPublicUrl:()=>({data:{}})})},
                rpc:async(name,args)=>{window.calls.push([name,args]);return {data:name==='get_public_team_league_season'?window.receipt:null}},
                from(table){
                    let event=window.calendarEvent;
                    const query={ select(){return query},order(){return query},in(){return query},or(){return query},
                        eq(key,value){if(table==='calendar' && key==='slug' && value==='other-team-league'){
                            event={...event,id:366,slug:value,event_name:'Another Team League',rankedin_id:'941',rankedin_url:'https://www.rankedin.com/en/teamleague/941/other-team-league'};
                        } return query;},
                        is(){return query},not(){return query},limit(){return query},abortSignal(){return query},
                        async range(){return {data:[]}}, async maybeSingle(){return {data:table==='calendar'?event:null}},
                        then(resolve){return Promise.resolve({data:[]}).then(resolve)},
                    };
                    return query;
                }
            };`,
            '../hooks/useRankedin': `const called = (name,value) => async (...ids) => {
                window.calls.push([name,...ids]);return typeof value==='function'?value(...ids):value;
            };
            const methods = new Map(Object.entries({
                getTeamLeagueTeams: called('provider-roster',window.season.teams),
                getTeamLeagueStandings: called('provider-board',window.season.board),
                getTeamMatchResults: called('provider-games',id=>window.season.games[id]),
            }));
            const source=new Proxy({}, {get(_,name) {
                if (!methods.has(name)) methods.set(name, called('provider-'+name, []));
                return methods.get(name);
            }});
            export const useRankedin=()=>source;`,
            '../components/Navbar': 'export default ()=>null;',
            '../components/PlayerModal': 'export default ()=>null;',
            'framer-motion': `import {createElement} from 'react';
                export const AnimatePresence=({children})=>children;
                export const motion=new Proxy({}, {get:(_,tag)=>({initial,animate,exit,transition,variants,whileHover,whileTap,...props})=>createElement(tag,props)});`,
        };
        builder.onResolve({ filter: /(?:\/supabaseClient|\/useRankedin|\/Navbar|\/PlayerModal|^framer-motion)$/ },
            args => ({ path: args.path, namespace: 'kitkat-fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'kitkat-fixture' }, args => ({ contents: mocks[args.path], resolveDir: process.cwd() }));
    } }] });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const rpc = ['get_public_team_league_season', { p_league: 940, p_pool: 12616 }];
    const providerCalls = page => page.evaluate(() => window.calls.filter(([name]) => name.startsWith('provider-')));

    async function open(page, path, receipt) {
        await page.setRequestInterception(true);
        page.on('request', request => request.url() === 'http://kitkat.fixture.invalid/'
            ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
        await page.goto('http://kitkat.fixture.invalid/');
        await page.evaluate((season, saved, route, event) => {
            window.path = route;
            window.calls = [];
            window.season = season;
            window.receipt = saved ? { source: 'archive', ...season } : null;
            window.calendarEvent = event;
        }, publication, receipt, path, calendarEvent);
        await page.addScriptTag({ content: fixture.outputFiles[0].text });
    }

    for (const saved of [true, false]) {
        await t.test(saved ? 'verified saved season' : 'a missing season preserves the public fallback', async () => {
            const page = await browser.newPage();
            try {
                await open(page, '/tournaments/kit-kat-league', saved);
                const clickTab = name => page.evaluate(name => {
                    [...document.querySelectorAll('button')].find(button => button.textContent.trim().toLowerCase().startsWith(name)).click();
                }, name);
                await page.waitForFunction(() => document.body.textContent.includes('Fixture Team 0'), { polling: 50 });
                await clickTab('standings');
                await page.waitForFunction(() => document.body.textContent.includes('Fixture Team 7'), { polling: 50 });
                await clickTab('fixtures');
                await page.waitForFunction(() => document.body.textContent.includes('Fixture Courts'), { polling: 50 });
                await page.evaluate(() => [...document.querySelectorAll('h4')].find(node => node.textContent.includes('Fixture Team')).click());
                await page.waitForFunction(() => document.body.textContent.includes('Match Breakdown') && document.body.textContent.includes('6-4'), { polling: 50 });
                const calls = await page.evaluate(() => window.calls);
                assert.deepEqual(calls[0], rpc);
                assert.deepEqual(calls.slice(1).map(([name]) => name), saved ? [] : ['provider-roster', 'provider-board', 'provider-games']);
            } finally { await page.close(); }
        });
    }

    await t.test('Calendar gives the archived league its competition links without starting provider reads', async () => {
        const page = await browser.newPage();
        try {
            await open(page, `/calendar/${calendarEvent.slug}`, true);
            const link = await page.waitForSelector('a[href="/tournaments/kit-kat-league?tab=fixtures"]');
            assert.equal(await link.evaluate(node => node.textContent.trim()), 'Fixtures');
            await link.click();
            await page.waitForFunction(() => document.body.textContent.includes('Fixture Courts'));
            assert.deepEqual(await providerCalls(page), []);
        } finally { await page.close(); }
    });

    await t.test('a saved Calendar results deep link opens the archived standings', async () => {
        const page = await browser.newPage();
        try {
            await open(page, '/calendar/365?tab=results', true);
            await page.waitForFunction(() => document.body.textContent.includes('Fixture Team 7'));
            assert.equal(await page.$eval('button[aria-current="page"]', node => node.textContent.trim()), 'Standings');
            assert.deepEqual(await providerCalls(page), []);
        } finally { await page.close(); }
    });

    await t.test('a missing Calendar archive leaves the event and its existing fallback available', async () => {
        const page = await browser.newPage();
        try {
            await open(page, `/calendar/${calendarEvent.slug}?tab=results`, false);
            await page.waitForFunction(() => window.calls.some(([name]) => name === 'provider-getTournamentStandings'));
            assert.equal(await page.$('a[href="/tournaments/kit-kat-league?tab=standings"]'), null);
            assert.equal(await page.$eval('h1', node => node.textContent.trim()), calendarEvent.event_name);
        } finally { await page.close(); }
    });

    await t.test('navigating between leagues keeps the competition view scoped to each event', async () => {
        const page = await browser.newPage();
        try {
            await open(page, `/calendar/${calendarEvent.slug}`, true);
            await page.waitForSelector('a[href="/tournaments/kit-kat-league?tab=fixtures"]');
            await page.click('a[href="/calendar/other-team-league?tab=results"]');
            await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Another Team League'
                && document.querySelector('button[aria-current="page"]')?.textContent.trim() === 'Results');
            assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'get_public_team_league_season')), [rpc]);
            await page.click(`a[href="/calendar/${calendarEvent.slug}"]`);
            await page.waitForSelector('a[href="/tournaments/kit-kat-league?tab=fixtures"]');
            assert.equal(await page.$eval('button[aria-current="page"]', node => node.textContent.trim()), 'Overview');
        } finally { await page.close(); }
    });
});
