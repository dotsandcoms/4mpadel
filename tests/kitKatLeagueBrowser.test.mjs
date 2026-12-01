import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { fetchArchivePage, pilotTargets } from '../scripts/lib/rankedin-history-worker.mjs';
import { teamLeagueFixture } from './fixtures/teamLeagueSeason.mjs';

test('the public KitKat page serves saved standings, rosters and game scores from 4M', async t => {
    const [task] = pilotTargets('team-league-publication:940:12616');
    const result = await fetchArchivePage(task, teamLeagueFixture().source);
    const publication = result.records[0].data.publication;
    const fixture = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import KitKatLeague from './src/pages/KitKatLeague.jsx';
        createRoot(document.getElementById('root')).render(<KitKatLeague />);
    ` }, bundle: true, write: false, jsx: 'automatic', loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    plugins: [{ name: 'kitkat-archive-fixture', setup(builder) {
        const mocks = {
            '../supabaseClient': `export const supabase={
                auth:{getSession:async()=>({data:{session:null}})},
                rpc:async(name,args)=>{window.calls.push([name,args]);return {data:window.receipt}},
                from:()=>({select(){return this},order(){return this},in(){return this},range:async()=>({data:[]})})
            };`,
            '../hooks/useRankedin': `const called = (name,value) => async (...ids) => {
                window.calls.push([name,...ids]);return typeof value==='function'?value(...ids):value;
            };
            const getTeamLeagueTeams=called('provider-roster',window.season.teams);
            const getTeamLeagueStandings=called('provider-board',window.season.board);
            const getTeamMatchResults=called('provider-games',id=>window.season.games[id]);
            export const useRankedin=()=>({getTeamLeagueTeams,getTeamLeagueStandings,getTeamMatchResults});`,
            '../components/Navbar': 'export default ()=>null;',
            '../components/PlayerModal': 'export default ()=>null;',
            'react-router-dom': `import {createElement} from 'react';export const Link=({to,...props})=>createElement('a',{...props,href:to});`,
            'framer-motion': `import {createElement} from 'react';
                export const AnimatePresence=({children})=>children;
                export const motion=new Proxy({}, {get:(_,tag)=>({initial,animate,exit,transition,variants,whileHover,whileTap,...props})=>createElement(tag,props)});`,
        };
        builder.onResolve({ filter: /(?:\/supabaseClient|\/useRankedin|\/Navbar|\/PlayerModal|^react-router-dom|^framer-motion)$/ },
            args => ({ path: args.path, namespace: 'kitkat-fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'kitkat-fixture' }, args => ({ contents: mocks[args.path], resolveDir: process.cwd() }));
    } }] });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const rpc = ['get_public_team_league_season', { p_league: 940, p_pool: 12616 }];

    for (const saved of [true, false]) {
        await t.test(saved ? 'verified saved season' : 'a missing season preserves the public fallback', async () => {
            const page = await browser.newPage();
            try {
                await page.setRequestInterception(true);
                page.on('request', request => {
                    if (request.url().startsWith('https:')) void request.abort();
                    else void request.continue();
                });
                await page.setContent('<main id="root"></main>');
                await page.evaluate((season, saved) => {
                    window.calls = [];
                    window.season = season;
                    window.receipt = saved ? { source: 'archive', ...season } : null;
                }, publication, saved);
                await page.addScriptTag({ content: fixture.outputFiles[0].text });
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
});
