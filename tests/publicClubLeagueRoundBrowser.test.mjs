import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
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

test('a Club League player submits and corrects the exact score, with public Results updated separately', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicClubLeagueRound from './src/components/PublicClubLeagueRound.jsx';
        import { readPublicNativeClubLeague } from './mobile/src/lib/club-league-publication.ts';

        const id = window.raw.rounds[1].pools[0].fixtures[0].id;
        const original = structuredClone(window.raw);
        let submission = null, actor = 'player-one', priorEvent = false;
        window.calls = [];
        const client = {
            auth: { getSession: async () => ({ data: { session: actor ? { user: { id: actor } } : null } }) },
            rpc: async (name, args) => {
                if (args.p_event !== '615') throw Error('Wrong event identity');
                if (name === 'get_public_native_club_league') return { data: window.raw };
                window.calls.push({ name, args, actor });
                if (['get_my_native_club_score_confirmations', 'get_my_native_club_time_proposals'].includes(name)) return { error: { code: 'PGRST202' } };
                if (name === 'get_my_native_club_score_submissions') {
                    if (actor === 'older-backend') return { error: { code: 'PGRST202' } };
                    if (actor !== 'player-one') return { data: { eventId: '615', round: null, fixtures: [] } };
                    if (priorEvent) return { data: { eventId: '999', round: 2, fixtures: [{ fixtureId: id, submission }] } };
                    return { data: { eventId: '615', round: 2, fixtures: [{ fixtureId: id, submission }] } };
                }
                if (name !== 'save_my_native_club_score_submission' || actor !== 'player-one' || args.p_fixture !== id) throw Error('Wrong score');
                if (window.stale) { window.stale = false; return { error: { code: '40001' } }; }
                if (args.p_expected_revision !== (submission?.revision ?? 0)) throw Error('Wrong revision');
                submission = { id: '00000000-0000-4000-8000-000000000901', fixtureId: id, revision: args.p_expected_revision + 1,
                    status: 'pending', sets: args.p_sets };
                return { data: submission };
            },
        };

        function Page({ initial }) {
            const [season, setSeason] = useState(initial);
            const [as, setAs] = useState(actor);
            const [tab, setTab] = useState('draws');
            const [selectedRoundId, setRound] = useState(null);
            window.switchActor = next => { actor = next; setAs(next); };
            window.showResults = () => setTab('results');
            window.setForeignReceipt = value => { priorEvent = value; };
            window.publishResult = async () => {
                const pool = window.raw.rounds[1].pools[0];
                pool.fixtures[0] = { ...pool.fixtures[0], status: 'played', sets: submission.sets.map(([home, away]) => ({ home, away })) };
                pool.standings = pool.standings.map((row, index) => ({ ...row, wins: 1 - index, losses: index, played: 1,
                    setsFor: 2 - index, setsAgainst: 1 + index, gamesFor: 10 + (1 - index), gamesAgainst: 10 + index }));
                window.raw.revision++;
                submission = { ...submission, status: 'approved', revision: submission.revision + 1 };
                setSeason(await readPublicNativeClubLeague(client, '615'));
            };
            window.showCompletedUnplayed = async () => {
                const revision = window.raw.revision + 1;
                window.raw = { ...structuredClone(original), revision };
                window.raw.rounds[1].state = 'completed';
                submission = { ...submission, status: 'declined' };
                window.switchActor('player-one');
                setTab('draws');
                setSeason(await readPublicNativeClubLeague(client, '615'));
            };
            return <PublicClubLeagueRound round={season} tab={tab} selectedRoundId={selectedRoundId}
                matchId={selectedRoundId === null ? id : null} actorId={as} client={client} onSelectRound={setRound} />;
        }
        readPublicNativeClubLeague(client, '615').then(initial => createRoot(document.getElementById('app')).render(<Page initial={initial}/>));
    ` }, jsx: 'automatic', bundle: true, write: false });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main>');
    if (process.env.FOURM_CLUB_SCORE_CSS) await page.addStyleTag({ path: process.env.FOURM_CLUB_SCORE_CSS });
    await page.evaluate(data => { window.raw = data; }, fixtures.nativeReceipt);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const button = text => page.evaluate(value => {
        const match = [...document.querySelectorAll('button')].find(element => element.textContent.trim() === value);
        if (!match) throw new Error(`Missing button ${value}`);
        match.click();
    }, text);
    const waitText = text => page.waitForFunction(value => document.body.textContent.includes(value), {}, text);
    await waitText('Submit score');
    assert.match(await page.$eval('li[aria-current="true"]', element => element.textContent), /North vs East/);
    await button('Submit score');
    await page.waitForSelector('dialog[open] input');
    assert.deepEqual(await page.$$eval('dialog fieldset:first-of-type input', inputs => inputs.map(input => input.getAttribute('aria-label'))),
        ['Set 1, home score for North', 'Set 1, away score for East']);
    await button('Send score');
    await waitText('Enter both scores for each set played.');
    if (process.env.FOURM_CLUB_SCORE_SCREENSHOTS) await page.screenshot({
        path: path.join(process.env.FOURM_CLUB_SCORE_SCREENSHOTS, 'player-score-form.png'), fullPage: true,
    });
    for (const [index, value] of ['6', '4', '4', '6', '1002', '1000'].entries()) {
        const inputs = await page.$$('dialog input');
        await inputs[index].type(value);
    }
    await button('Send score');
    await waitText('Awaiting confirmation');
    assert.equal(await page.$('dialog[open]'), null);
    assert.match(await page.$eval('li[aria-current="true"]', element => element.textContent), /No result published/);
    assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.args.p_sets)?.args), {
        p_event: '615', p_fixture: fixtures.nativeReceipt.rounds[1].pools[0].fixtures[0].id, p_expected_revision: 0,
        p_sets: [[6, 4], [4, 6], [1002, 1000]],
    });

    await button('Update score');
    await page.waitForSelector('dialog[open] input');
    assert.deepEqual(await page.$$eval('dialog input', inputs => inputs.map(input => input.value)), ['6', '4', '4', '6', '1002', '1000']);
    await page.evaluate(() => { window.stale = true; });
    await button('Send score');
    await waitText('This fixture or submission changed.');
    await button('Reload score');
    await waitText('Awaiting confirmation');

    await button('Update score');
    await page.waitForSelector('dialog[open]');
    await page.evaluate(() => window.switchActor('visitor'));
    await page.waitForSelector('dialog[open]', { hidden: true });
    assert.doesNotMatch(await page.$eval('#app', element => element.textContent), /Awaiting confirmation|Update score/);
    await page.evaluate(() => { window.setForeignReceipt(true); window.switchActor('player-one'); });
    await waitText('Your score submissions could not be loaded.');
    await page.evaluate(() => { window.setForeignReceipt(false); });
    await button('Retry');
    await waitText('Update score');

    await page.select('select[aria-label="Club League round"]', '1');
    await waitText('Atlantic Pool');
    assert.doesNotMatch(await page.$eval('#app', element => element.textContent), /Awaiting confirmation|Update score|Submit score/);
    await page.select('select[aria-label="Club League round"]', '2');
    await waitText('Update score');
    await page.evaluate(() => window.publishResult());
    await waitText('Score published');
    await page.evaluate(() => window.showResults());
    await page.waitForSelector('table[aria-label="Championship Pool standings"]');
    assert.match(await page.$eval('#app', element => element.textContent), /6–4 · 4–6 · 1002–1000/);
    assert.doesNotMatch(await page.$eval('#app', element => element.textContent), /Update score|Submit score/);

    await page.evaluate(() => window.switchActor('older-backend'));
    await page.waitForFunction(() => window.calls.some(call => call.actor === 'older-backend'));
    assert.match(await page.$eval('#app', element => element.textContent), /6–4 · 4–6 · 1002–1000/);
    assert.doesNotMatch(await page.$eval('#app', element => element.textContent), /Score published|could not be loaded/);

    await page.evaluate(() => window.showCompletedUnplayed());
    await waitText('Returned by the organiser');
    assert.match(await page.$eval('#app', element => element.textContent), /No result published/);
    assert.doesNotMatch(await page.$eval('#app', element => element.textContent), /Update score|Submit score/);
});

test('an opponent reviews the exact report and waits for the public result before displaying it', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicClubLeagueRound from './src/components/PublicClubLeagueRound.jsx';
        import { readPublicNativeClubLeague } from './mobile/src/lib/club-league-publication.ts';
        import { isConfirmedClubScorePublished } from './mobile/src/lib/club-league-score-submissions.ts';

        const id = window.raw.rounds[1].pools[0].fixtures[0].id;
        const first = { id: '00000000-0000-4000-8000-000000000901', fixtureId: id, revision: 2, sets: [[6,1],[6,2]] };
        const second = { id: '00000000-0000-4000-8000-000000000902', fixtureId: id, revision: 9, sets: [[1,6],[2,6]] };
        const otherFixture = { id: '00000000-0000-4000-8000-000000000903',
            fixtureId: window.raw.rounds[0].pools[0].fixtures[0].id, revision: 1, sets: [[7,5],[7,6]] };
        let actor = 'opponent', verified, reported;
        window.calls = [];
        const client = {
            auth: { getSession: async () => ({ data: { session: actor ? { user: { id: actor } } : null } }) },
            rpc: async (name, args) => {
                if (args.p_event !== '615') throw Error('Wrong event identity');
                window.calls.push({ name, args, actor });
                if (name === 'get_public_native_club_league') {
                    if (window.dropPublicRead) { window.dropPublicRead = false; return { data: null }; }
                    return { data: structuredClone(window.raw) };
                }
                if (name === 'get_my_native_club_score_submissions') {
                    const own = actor === 'opponent';
                    return { data: { eventId: '615', round: own ? 2 : null, fixtures: own ? [{ fixtureId: id, submission: null }] : [] } };
                }
                if (name === 'get_my_native_club_score_confirmations') {
                    const canConfirm = actor === 'opponent';
                    return { data: { eventId: '615', round: canConfirm ? 2 : null,
                        submissions: canConfirm && !reported ? [first, second, otherFixture] : [] } };
                }
                if (name === 'get_my_native_club_time_proposals') return { error: { code: 'PGRST202' } };
                if (name !== 'confirm_my_native_club_score_submission' || actor !== 'opponent' || args.p_fixture !== id
                    || args.p_submission !== second.id || args.p_expected_revision !== second.revision) throw Error('Wrong confirmation');
                if (window.stale) {
                    window.stale = false;
                    second.revision++;
                    second.sets = [[3,6],[4,6]];
                    return { error: { code: '40001' } };
                }
                reported = { eventId: '615', round: 2, seasonRevision: 5,
                    submission: { ...second, revision: second.revision + 1, status: 'approved' } };
                return { data: reported };
            },
        };
        function Page({ initial }) {
            const [season, setSeason] = useState(initial);
            const [viewer, setViewer] = useState(actor);
            const [round, setRound] = useState(null);
            const [tab, setTab] = useState('draws');
            const [needsRefresh, setNeedsRefresh] = useState(false);
            window.switchActor = next => { actor = next; setViewer(next); };
            window.silentActorChange = next => { actor = next; };
            window.showResults = () => setTab('results');
            async function refresh(confirmation) {
                verified = confirmation ?? verified;
                setNeedsRefresh(false);
                window.publicRefresh = (window.publicRefresh ?? 0) + 1;
                const saved = await readPublicNativeClubLeague(client, '615');
                if (saved && (!verified || isConfirmedClubScorePublished(saved, verified))) setSeason(saved);
                else if (confirmation) setNeedsRefresh(true);
            }
            window.deliverOfficial = () => {
                const pool = window.raw.rounds[1].pools[0], result = reported.submission.sets;
                pool.fixtures[0] = { ...pool.fixtures[0], status: 'played', sets: result.map(([home, away]) => ({ home, away })) };
                const games = [0, 1].map(side => result.reduce((sum, set) => sum + set[side], 0));
                pool.standings = pool.standings.map((row, side) => ({ ...row, wins: Number(side === 1),
                    losses: Number(side === 0), played: 1, position: 2 - side, setsFor: 2 * side, setsAgainst: 2 * (1 - side),
                    gamesFor: games[side], gamesAgainst: games[1 - side] }));
                window.raw.revision = reported.seasonRevision;
            };
            return <PublicClubLeagueRound round={season} tab={tab} selectedRoundId={round}
                matchId={round === null ? id : null} actorId={viewer} client={client}
                onSelectRound={setRound} onRefreshPublic={refresh} publicRefreshFailed={needsRefresh} />;
        }
        readPublicNativeClubLeague(client, '615').then(initial => createRoot(document.getElementById('app')).render(<Page initial={initial}/>));
    ` }, jsx: 'automatic', bundle: true, write: false });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 780, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main>');
    if (process.env.FOURM_CLUB_SCORE_CSS) await page.addStyleTag({ path: process.env.FOURM_CLUB_SCORE_CSS });
    await page.evaluate(data => { window.raw = data; }, fixtures.nativeReceipt);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const review = 'button[aria-label="Review reported score for North vs East"]';
    const waitText = (text, scope = '#app') => page.waitForFunction((value, selector) => document.querySelector(selector)?.textContent.includes(value), {}, text, scope);
    const calls = () => page.evaluate(() => window.calls.filter(row => row.name === 'confirm_my_native_club_score_submission'));
    const activate = (selector, label) => page.evaluate((scope, text) => {
        const element = [...document.querySelectorAll(scope)].find(button => button.textContent.trim() === text);
        if (!element) throw Error('Missing action ' + text);
        element.click();
    }, selector, label);
    const confirm = () => activate('dialog[open] button', 'Confirm and publish score');
    async function startReview() {
        await page.waitForSelector(review);
        await page.click(review);
        await page.waitForSelector('dialog[open]');
    }

    await startReview();
    await waitText('Confirming publishes this score in Results and updates the standings.', 'dialog[open]');
    assert.equal(await page.$eval('dialog button[type="submit"]', element => element.disabled), true);
    assert.equal(await page.$$('dialog input[type="radio"]').then(nodes => nodes.length), 2);
    assert.deepEqual(await calls(), []);
    const options = await page.$$('dialog input[type="radio"]');
    await options[1].click();
    await page.waitForSelector('dialog table');
    assert.deepEqual(await page.$$eval('dialog thead th', cells => cells.map(cell => cell.innerText.trim().replace(/\s+/g, ' '))),
        ['Set', 'Home North', 'Away East']);
    assert.deepEqual(await page.$$eval('dialog tbody tr:first-child > *', cells => cells.map(cell => cell.textContent)), ['1', '1', '6']);
    if (process.env.FOURM_CLUB_SCORE_CSS) {
        const readable = await page.$$eval('dialog :is(th,td)', cells => {
            const heading = getComputedStyle(document.querySelector('dialog h3')).color;
            return cells.every(cell => getComputedStyle(cell).color === heading);
        });
        assert.equal(readable, true, 'Report scores and names must use the same dark text as the dialog heading.');
    }
    if (process.env.FOURM_CLUB_SCORE_SCREENSHOTS) await page.screenshot({
        path: path.join(process.env.FOURM_CLUB_SCORE_SCREENSHOTS, 'confirm-club-score-phone.png'), fullPage: true,
    });
    await page.evaluate(() => window.silentActorChange('visitor'));
    await confirm();
    await waitText('Your account changed.', 'dialog[open]');
    assert.deepEqual(await calls(), []);
    await page.evaluate(() => window.switchActor('visitor'));
    await page.waitForSelector('dialog[open]', { hidden: true });
    assert.equal(await page.$(review), null);
    assert.deepEqual(await calls(), []);

    await page.evaluate(() => window.switchActor('opponent'));
    await page.waitForSelector(review);
    await page.select('select[aria-label="Club League round"]', '1');
    await waitText('Atlantic Pool');
    assert.equal(await page.$(review), null);
    await page.select('select[aria-label="Club League round"]', '2');
    await startReview();
    await (await page.$$('dialog input[type="radio"]'))[1].click();
    await page.evaluate(() => { window.stale = true; });
    await confirm();
    await waitText('This fixture or submission changed.', 'dialog[open]');
    await activate('dialog[open] button', 'Reload scores');
    await page.waitForSelector('dialog[open]', { hidden: true });

    await startReview();
    await (await page.$$('dialog input[type="radio"]'))[1].click();
    await waitText('3', 'dialog tbody');
    await page.evaluate(() => { window.dropPublicRead = true; });
    await confirm();
    await waitText('Score confirmed. Refresh to see the published result.');
    assert.equal(await page.$(review), null);
    assert.match(await page.$eval('#app', element => element.textContent), /No result published/);
    assert.doesNotMatch(await page.$eval('#app', element => element.textContent), /3–6 · 4–6/);
    assert.deepEqual((await calls()).map(item => item.args), [9,10].map(revision => ({
        p_event: '615', p_fixture: fixtures.nativeReceipt.rounds[1].pools[0].fixtures[0].id,
        p_submission: '00000000-0000-4000-8000-000000000902', p_expected_revision: revision,
    })));
    assert.equal(await page.evaluate(() => window.publicRefresh), 2);
    await activate('button', 'Refresh result');
    await page.waitForFunction(() => window.publicRefresh === 3 && document.body.textContent.includes('Refresh result'));
    assert.match(await page.$eval('#app', element => element.textContent), /No result published/);
    assert.equal((await calls()).length, 2);

    await page.evaluate(() => window.deliverOfficial());
    await activate('button', 'Refresh result');
    await waitText('3–6 · 4–6');
    await page.evaluate(() => window.showResults());
    await page.waitForSelector('table[aria-label="Championship Pool standings"]');
    assert.equal(await page.$eval('tbody th', cell => cell.textContent), 'East');
    assert.equal(await page.$(review), null);
    assert.equal((await calls()).length, 2);
});

test('Club League players suggest, counter, and agree match times before an organiser publishes a court booking', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import PublicClubLeagueRound from './src/components/PublicClubLeagueRound.jsx';
        import { readPublicNativeClubLeague } from './mobile/src/lib/club-league-publication.ts';

        const eventId = '615', round = 2;
        const fixture = window.raw.rounds[1].pools[0].fixtures[0];
        let actor = 'home', proposal = null, revision = 0;
        const snapshot = () => proposal && { fixtureId: fixture.id, revision, startsAt: proposal.startsAt, status: proposal.status,
            fromMySide: proposal.actor === actor };
        window.saves = [];
        window.readers = [];
        const client = {
            auth: { getSession: async () => ({ data: { session: actor ? { user: { id: actor } } : null } }) },
            rpc: async (name, args) => {
                if (args.p_event !== eventId) throw new Error('Wrong event');
                if (name === 'get_public_native_club_league') return { data: structuredClone(window.raw) };
                if (name === 'get_my_native_club_score_submissions') {
                    return { data: { eventId, round, fixtures: [{ fixtureId: fixture.id, submission: null }] } };
                }
                if (name === 'get_my_native_club_score_confirmations') return { error: { code: 'PGRST202' } };
                const context = { eventId, round, seasonRevision: window.raw.revision };
                if (name === 'get_my_native_club_time_proposals') {
                    window.readers.push(actor);
                    if (actor === 'old-backend') return { error: { code: 'PGRST202' } };
                    if (actor === 'visitor') return { data: { eventId, round: null, seasonRevision: 0, fixtures: [] } };
                    return { data: { ...context, fixtures: [{ fixtureId: fixture.id, revision, proposal: snapshot() }] } };
                }
                if (name !== 'save_my_native_club_time_proposal' || !['home', 'away'].includes(actor)
                    || args.p_fixture !== fixture.id || args.p_expected_season_revision !== window.raw.revision) throw new Error('Wrong write');
                window.saves.push(args);
                if (args.p_expected_revision !== revision) return { error: { code: '40001' } };
                if (args.p_starts_at?.startsWith('2026-12-31')) return { error: { code: '22023', message: 'Choose a date within this Club League event.' } };
                if (args.p_action === 'agree') {
                    if (actor === proposal.actor || args.p_starts_at !== null) throw new Error('Wrong agreement');
                    proposal.status = 'agreed';
                } else {
                    proposal = { actor, startsAt: args.p_starts_at.replace('.000Z', '.000000Z'), status: 'pending' };
                }
                revision++;
                return { data: { ...context, proposal: snapshot() } };
            },
        };
        function Page({ initial }) {
            const [season, setSeason] = useState(initial);
            const [viewer, setViewer] = useState(actor);
            const [selectedRoundId, setRound] = useState(null);
            window.switchActor = next => { actor = next; setViewer(next); };
            window.replaceProposal = () => { revision++; proposal.startsAt = '2026-12-10T16:30:00Z'; };
            async function refresh() { setSeason(await readPublicNativeClubLeague(client, eventId)); }
            window.book = async () => {
                fixture.startsAt = proposal.startsAt;
                fixture.court = 'Show Court';
                proposal = null;
                revision++;
                window.raw.revision++;
                await refresh();
            };
            return <PublicClubLeagueRound tab="draws" round={season} actorId={viewer} client={client}
                selectedRoundId={selectedRoundId} onSelectRound={setRound} onRefreshPublic={refresh} />;
        }
        readPublicNativeClubLeague(client, eventId).then(initial => createRoot(document.getElementById('app')).render(<Page initial={initial} />));
    ` }, jsx: 'automatic', bundle: true, write: false });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 740, isMobile: true });
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main>');
    if (process.env.FOURM_CLUB_SCORE_CSS) await page.addStyleTag({ path: process.env.FOURM_CLUB_SCORE_CSS });
    await page.evaluate(raw => { window.raw = raw; }, fixtures.nativeReceipt);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const waitText = (value, selector = '#app') =>
        page.waitForFunction((text, scope) => document.querySelector(scope)?.textContent.includes(text), {}, value, selector);
    async function click(label, selector = 'button') {
        await page.evaluate((text, scope) => {
            const button = [...document.querySelectorAll(scope)].find(node => node.textContent.trim() === text);
            if (!button) throw new Error('Missing button ' + text);
            button.focus();
            button.click();
        }, label, selector);
    }
    async function editDate(date, time) {
        await page.evaluate((...values) => {
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            Array.from(document.querySelectorAll('dialog input')).forEach((input, index) => {
                set.call(input, values[index]);
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
            });
        }, date, time);
    }
    const fixtureText = () => page.$eval('ul li', node => node.textContent);

    await waitText('Suggest match time');
    await click('Suggest match time');
    await waitText('Suggest a match time', 'dialog[open]');
    assert.deepEqual(await page.$$eval('dialog input', fields => fields.map(input => input.value)), ['2026-12-08', '18:30']);
    await editDate('2027-01-01', '00:30');
    await click('Send proposed time');
    await waitText('Choose a date within this Club League event.', 'dialog[open]');
    await editDate('2026-12-10', '00:30');
    await click('Send proposed time');
    await waitText('Awaiting opponents');
    assert.match(await fixtureText(), /Main Court/);
    assert.equal(await page.$('dialog[open]'), null);
    assert.equal(await page.$eval(':focus', node => node.textContent.trim()), 'Suggest another time');
    await page.evaluate(() => window.switchActor('away'));
    await waitText('Review proposed time');
    await click('Review proposed time');
    await waitText('00:30 SAST', 'dialog[open]');
    if (process.env.FOURM_CLUB_SCORE_SCREENSHOTS) await page.screenshot({
        path: path.join(process.env.FOURM_CLUB_SCORE_SCREENSHOTS, 'club-time-review.png'),
    });
    await page.evaluate(() => window.replaceProposal());
    await click('Agree to this time');
    await waitText('This match or proposed time changed.', 'dialog[open]');
    await click('Reload match time');
    await waitText('Review proposed time');
    await click('Review proposed time');
    await waitText('18:30 SAST', 'dialog[open]');
    await click('Suggest another time', 'dialog[open] button');
    await editDate('2026-12-10', '19:00');
    await click('Send proposed time');
    await waitText('Awaiting opponents');
    await page.evaluate(() => window.switchActor('home'));
    await waitText('Review proposed time');
    await click('Review proposed time');
    await waitText('19:00 SAST', 'dialog[open]');
    await click('Agree to this time');
    await waitText('Time agreed · court pending');
    assert.match(await fixtureText(), /Main Court/);
    assert.match(await fixtureText(), /Submit score/);

    for (const actor of ['visitor', 'old-backend']) {
        await page.evaluate(value => window.switchActor(value), actor);
        await page.waitForFunction(value => window.readers.includes(value), {}, actor);
        assert.doesNotMatch(await fixtureText(), /proposed time|Time agreed|Awaiting opponents|Suggest/i);
    }
    await page.evaluate(() => window.switchActor('home'));
    await waitText('Time agreed · court pending');
    await page.select('select[aria-label="Club League round"]', '1');
    await waitText('Atlantic Pool');
    assert.doesNotMatch(await fixtureText(), /Time agreed/);
    await page.select('select[aria-label="Club League round"]', '2');
    await waitText('Time agreed · court pending');
    await page.evaluate(() => window.book());
    await waitText('19:00 SAST · Show Court');
    assert.doesNotMatch(await fixtureText(), /Time agreed|Awaiting opponents/);
    const id = fixtures.nativeReceipt.rounds[1].pools[0].fixtures[0].id;
    assert.deepEqual(await page.evaluate(() => window.saves), [
        [0, 'propose', '2026-12-31T22:30:00.000Z'],
        [0, 'propose', '2026-12-09T22:30:00.000Z'],
        [1, 'agree', null],
        [2, 'propose', '2026-12-10T17:00:00.000Z'],
        [3, 'agree', null],
    ].map(([revision, action, startsAt]) => ({
        p_event: '615', p_fixture: id, p_expected_revision: revision, p_expected_season_revision: 4,
        p_action: action, p_starts_at: startsAt,
    })));
});
