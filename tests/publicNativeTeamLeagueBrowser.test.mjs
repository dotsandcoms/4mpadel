import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { pooledSeason } from './fixtures/nativeTeamLeaguePools.mjs';

async function browserLeague(t, season, initialTab = 'teams', matchId = null) {
    const fixture = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicNativeTeamLeague from './src/components/PublicNativeTeamLeague.jsx';
        import { readPublicNativeTeamLeague } from './src/utils/publicNativeTeamLeague.js';
        function Page({season}) {
            const [tab,setTab]=useState(window.initialTab);
            return <><nav>{['teams','fixtures','standings'].map(key=><button key={key} onClick={()=>setTab(key)}>{key}</button>)}</nav>
                <PublicNativeTeamLeague season={season} tab={'league-'+tab} matchId={window.matchId} /></>;
        }
        readPublicNativeTeamLeague({rpc:async()=>({data:window.data})}, 65)
            .then(season=>createRoot(document.getElementById('root')).render(<Page season={season}/>));
    ` }, bundle: true, write: false, jsx: 'automatic' });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true, hasTouch: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>');
    await page.evaluate(({ data, initialTab, matchId }) => Object.assign(window, { data, initialTab, matchId }), { data: season, initialTab, matchId });
    await page.addScriptTag({ content: fixture.outputFiles[0].text });
    const waitText = text => page.waitForFunction(value => document.body.textContent.includes(value), { polling: 50 }, text);
    const selectTab = tab => page.evaluate(value => [...document.querySelectorAll('nav button')].find(button => button.textContent === value).click(), tab);
    return { page, waitText, selectTab };
}

test('a published 4M league shows its captain, fixtures, set scores and competition points on mobile', async t => {
    const leagueTeams = ['Aces', 'Bulls', 'Cobras', 'Wolves'].map((name, index) => ({
        id: 'fixture-team-' + index, name, captainId: String(index * 2 + 1),
        players: [1, 2].map(player => ({ id: String(index * 2 + player), name: name + ' Player ' + player })),
    }));
    const [home, away, third, fourth] = leagueTeams;
    const fixtureFor = (id, round, one, two, games = []) => ({
        id, round, homeTeamId: one.id, awayTeamId: two.id, startsAt: '2026-11-19T16:30:00Z', court: 'Show Court', games,
    });
    const season = {
        eventId: '65', revision: 12, state: 'published', pools: [], teams: leagueTeams,
        rules: { gamesPerFixture: 1, winPoints: 3, drawPoints: 1, lossPoints: 0 },
        fixtures: [
            fixtureFor('game-1', 1, home, away, [{ homePlayerIds: ['1','2'], awayPlayerIds: ['3','4'], sets: [[6, 2], [7, 6]] }]),
            fixtureFor('game-2', 1, third, fourth),
            fixtureFor('game-3', 2, home, third),
        ],
    };
    const { page, waitText, selectTab } = await browserLeague(t, season);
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

test('a public pool fixture link opens its own round and keeps standings separate when the pool changes', async t => {
    const match = pooledSeason.fixtures[2];
    const [poolA, poolB] = pooledSeason.pools;
    const { page, waitText, selectTab } = await browserLeague(t, pooledSeason, 'fixtures', match.id);
    const poolSelect = 'select[aria-label="League pool"]';
    await waitText('DovesvsEagles');
    assert.equal(await page.$eval(poolSelect, input => input.value), poolB.id);
    assert.equal(await page.$eval('select:not([aria-label])', input => input.value), '2');
    assert.match(await page.$eval('ul li[aria-current="true"]', row => row.textContent), /DovesvsEagles/);
    assert.doesNotMatch(await page.$eval('main', main => main.textContent), /Aces/);

    await selectTab('standings');
    await page.waitForSelector('table[aria-label="Pool B standings"]');
    const ranking = () => page.$$eval('tbody tr', rows => rows.map(row => [row.cells[0].textContent, row.cells[1].textContent, row.cells[6].textContent]));
    assert.deepEqual((await ranking()).map(([, team, points]) => [team, points]), [['Doves','3'],['Eagles','0'],['Cobras','0']]);
    await page.select(poolSelect, poolA.id);
    await page.waitForSelector('table[aria-label="Pool A standings"]');
    assert.deepEqual(await ranking(), [['1','Aces','3'],['2','Bulls','0']]);

    await selectTab('teams');
    await waitText('Aces player 1');
    assert.doesNotMatch(await page.$eval('main', main => main.textContent), /Doves/);
    await selectTab('fixtures');
    await waitText('AcesvsBulls');
    assert.equal(await page.$eval(poolSelect, input => input.value), poolA.id);
    assert.equal(await page.$('ul li[aria-current="true"]'), null);
});
