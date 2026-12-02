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
