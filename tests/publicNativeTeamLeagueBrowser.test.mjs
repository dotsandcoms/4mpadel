import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('a published 4M league shows its captain, fixtures, set scores and competition points on mobile', async t => {
    const fixture = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicNativeTeamLeague from './src/components/PublicNativeTeamLeague.jsx';
        import { readPublicNativeTeamLeague } from './src/utils/publicNativeTeamLeague.js';
        function Page({season}) {
            const [tab,setTab]=useState('teams');
            return <><nav>{['teams','fixtures','standings'].map(key=><button key={key} onClick={()=>setTab(key)}>{key}</button>)}</nav>
                <PublicNativeTeamLeague season={season} tab={'league-'+tab} /></>;
        }
        readPublicNativeTeamLeague({rpc:async()=>({data:window.data})}, 65)
            .then(season=>createRoot(document.getElementById('root')).render(<Page season={season}/>));
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const leagueTeams = ['Aces', 'Bulls', 'Cobras', 'Wolves'].map((name, index) => ({
        id: 'fixture-team-' + index, name, captainId: String(index * 2 + 1),
        players: [1, 2].map(player => ({ id: String(index * 2 + player), name: name + ' Player ' + player })),
    }));
    const [home, away, third, fourth] = leagueTeams;
    const fixtureFor = (id, round, one, two, games = []) => ({
        id, round, homeTeamId: one.id, awayTeamId: two.id, startsAt: '2026-11-19T16:30:00Z', court: 'Show Court', games,
    });
    const season = {
        eventId: '65', revision: 12, state: 'published', teams: leagueTeams,
        rules: { gamesPerFixture: 1, winPoints: 3, drawPoints: 1, lossPoints: 0 },
        fixtures: [
            fixtureFor('game-1', 1, home, away, [{ homePlayerIds: ['1','2'], awayPlayerIds: ['3','4'], sets: [[6, 2], [7, 6]] }]),
            fixtureFor('game-2', 1, third, fourth),
            fixtureFor('game-3', 2, home, third),
        ],
    };
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true, hasTouch: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>');
    await page.evaluate(data => { window.data = data; }, season);
    await page.addScriptTag({ content: fixture.outputFiles[0].text });
    const waitText = text => page.waitForFunction(value => document.body.textContent.includes(value), { polling: 50 }, text);
    const selectTab = tab => page.evaluate(value => [...document.querySelectorAll('nav button')].find(button => button.textContent === value).click(), tab);
    await waitText('Aces Player 1');
    assert.match(await page.$eval('li', node => node.textContent), /Aces Player 1Captain/);
    await selectTab('fixtures');
    await waitText('18:30 SAST');
    await page.$eval('summary', node => node.click());
    await waitText('6–2 · 7–6');
    assert.equal(await page.$eval('details', node => node.open), true);
    await page.select('select', '2');
    await waitText('AcesvsCobras');
    await selectTab('standings');
    await waitText('League standings');
    const row = await page.$eval('tbody tr:first-child', node => [...node.cells].map(cell => cell.textContent));
    assert.deepEqual(row, ['1', 'Aces', '1', '1', '0', '0', '3']);
});
