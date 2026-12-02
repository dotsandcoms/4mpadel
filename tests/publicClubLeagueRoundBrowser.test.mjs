import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import fixtures from '../mobile/scripts/fixtures/club-league-round.cjs';

test('the archived Club League shows exact pool players, fixture evidence and standings on a narrow screen', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
        import TournamentDraw from './src/pages/TournamentDraw.jsx';
        import PublicClubLeagueRound from './src/components/PublicClubLeagueRound.jsx';
        import { clubLeagueCalendarScope, readPublicClubLeagueRound } from './mobile/src/lib/club-league-publication.ts';

        function Page({round}) {
            const location = useLocation();
            const [tab, setTab] = useState(new URLSearchParams(location.search).get('tab') === 'fixtures' ? 'draws' : 'players');
            const [pool, setPool] = useState(null);
            return <><span data-route={location.pathname + location.search} /><nav>{['players', 'draws', 'results'].map(id => <button key={id} onClick={() => setTab(id)}>{id}</button>)}</nav>
                <PublicClubLeagueRound round={round} tab={tab} selectedPoolId={pool} onSelectPool={setPool}/></>;
        }
        const { calendarEvent, receipt } = window.fixture;
        const scope = clubLeagueCalendarScope(calendarEvent);
        const client = { rpc: async (name,args) => { window.call = { name,args }; return { data: receipt }; } };
        readPublicClubLeagueRound(client,scope).then(round => createRoot(document.getElementById('app')).render(
            <MemoryRouter initialEntries={['/draws/fixture-club-league']}><Routes>
                <Route path="/draws/:id" element={<TournamentDraw/>}/>
                <Route path="/calendar/:id" element={<Page round={round}/>}/>
            </Routes></MemoryRouter>));
    ` }, jsx: 'automatic', bundle: true, write: false, plugins: [{
        name: 'club-league-draw-route-fixture',
        setup(builder) {
            builder.onResolve({ filter: /^(?:@burkcorp\/reactmath|.*\/(?:supabaseClient|useRankedin|KnockoutBracket|NativeTournamentDraw))$/ }, args =>
                ({ path: args.path, namespace: 'route-fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'route-fixture' }, args => {
                if (args.path.endsWith('/supabaseClient')) return { contents: `
                    export const supabase = { from(table) {
                        if (table !== 'calendar') throw Error('Unexpected tournament table');
                        return { select() { return this }, eq(column, value) {
                            if (column !== 'slug' || value !== window.fixture.calendarEvent.slug) throw Error('Wrong event scope');
                            return this;
                        }, maybeSingle: async () => ({ data: window.fixture.calendarEvent }) };
                    } };
                ` };
                if (args.path.endsWith('/useRankedin')) return { contents: "export const useRankedin = () => { throw Error('Wrong tournament proxy'); };" };
                if (args.path === '@burkcorp/reactmath') return { contents: 'export const SEOHead = () => null;' };
                return { contents: "export default () => { throw Error('Wrong tournament screen'); };" };
            });
        },
    }] });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main>');
    await page.evaluate(data => { window.fixture = data; }, fixtures);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const waitText = text => page.waitForFunction(value => document.body.textContent.includes(value), {}, text);
    const text = () => page.$eval('#app', element => element.textContent);
    const open = tab => page.evaluate(value => [...document.querySelectorAll('nav button')].find(button => button.textContent === value).click(), tab);

    await waitText('6–2 · 7–6');
    assert.equal(await page.$eval('[data-route]', node => node.dataset.route), '/calendar/fixture-club-league?tab=fixtures');
    assert.deepEqual(await page.evaluate(() => window.call),
        { name: 'get_public_club_league_round', args: { p_event: '614', p_league: '8821' } });
    await waitText('Result 2–1');
    assert.match(await text(), /25 October · Show Court/);
    assert.match(await text(), /Date not published/);
    assert.match(await text(), /No result published/);

    await open('results');
    await page.waitForSelector('table[aria-label="Atlantic Pool standings"]');
    assert.match(await text(), /No ranking points are linked to this round/);
    assert.doesNotMatch(await text(), /No result published/);
    assert.equal(await page.$eval('tbody th', row => row.textContent), 'North');

    await page.select('select[aria-label="Club League pool"]', '12');
    await page.waitForSelector('table[aria-label="Inland Pool standings"]');
    assert.equal(await page.$eval('tbody th', row => row.textContent), 'East');
    assert.match(await text(), /No match results were published for this pool/);
    assert.doesNotMatch(await text(), /North|Result 2–1/);
    await open('players');
    await waitText('East Player');
    assert.equal(await page.$eval('select[aria-label="Club League pool"]', node => node.value), '12');
});


test('native Club League keeps its round and pool across tabs and opens the exact linked fixture', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicClubLeagueRound from './src/components/PublicClubLeagueRound.jsx';
        import { readPublicNativeClubLeague } from './mobile/src/lib/club-league-publication.ts';

        function Page({season}) {
            const [tab, setTab] = useState('draws');
            const [link, setLink] = useState({ matchId: window.linked });
            return <><nav>{['players', 'draws', 'results'].map(id => <button key={id} onClick={() => setTab(id)}>{id}</button>)}</nav>
                <PublicClubLeagueRound key={tab} round={season} tab={tab} {...link}
                    onSelectRound={selectedRoundId => setLink({ selectedRoundId })}
                    onSelectPool={(selectedPoolId, number) => setLink({ selectedRoundId: String(number), selectedPoolId })} /></>;
        }
        readPublicNativeClubLeague({rpc: async (_name, args) => {
            if (args.p_event !== '615') throw Error('Wrong event identity');
            return { data: window.nativeReceipt };
        }}, '615').then(season => createRoot(document.getElementById('app')).render(<Page season={season}/>));
    ` }, jsx: 'automatic', bundle: true, write: false });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main>');
    await page.evaluate(nativeReceipt => {
        window.nativeReceipt = nativeReceipt;
        window.linked = nativeReceipt.rounds[0].pools[1].fixtures[0].id;
    }, fixtures.nativeReceipt);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const waitText = text => page.waitForFunction(value => document.body.textContent.includes(value), {}, text);
    const text = () => page.$eval('#app', element => element.textContent);
    const open = tab => page.evaluate(value => [...document.querySelectorAll('nav button')].find(button => button.textContent === value).click(), tab);
    const round = 'select[aria-label="Club League round"]', pool = 'select[aria-label="Club League pool"]';

    await waitText('East vs West');
    assert.equal(await page.$eval(round, select => select.value), '1');
    assert.equal(await page.$eval(pool, select => select.value), fixtures.nativeReceipt.rounds[0].pools[1].id);
    assert.match(await page.$eval('li[aria-current="true"]', row => row.textContent), /East vs West/);
    await open('results');
    await page.waitForSelector('table[aria-label="Inland Pool standings"]');
    assert.deepEqual(await page.$$eval('tbody tr:first-child > *', cells => cells.map(cell => cell.textContent)),
        ['1', 'East', '1', '1', '0', '2–0', '12–4']);
    assert.doesNotMatch(await text(), /ranking points/);

    await page.select(pool, fixtures.nativeReceipt.rounds[0].pools[0].id);
    await open('players');
    await waitText('North Player 1');
    assert.doesNotMatch(await text(), /West Player/);

    await page.select(round, '2');
    await open('draws');
    await waitText('18:30 SAST · Main Court · 90 min');
    assert.match(await text(), /No result published/);
    assert.equal(await page.$('li[aria-current="true"]'), null);
});
