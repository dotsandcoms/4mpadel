import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const tournamentId = '024b17aa-6887-47b0-b12f-a51378034c7f';
const leagueId = '0b846a45-7028-47e7-acab-251f77e799bf';
const exactPlayerId = '9007199254740995';
const player = { id: Number(exactPlayerId), player_id_text: exactPlayerId, name: 'Synthetic Club Player', email: 'player@fixture.invalid', region: 'Gauteng', rankings: [] };
const tournament = {
    id: tournamentId, kind: 'tournament', eventId: '612', eventName: 'Synthetic Nationals Main',
    divisionName: 'Advanced Doubles', roundLabel: 'Quarterfinal', court: 'Centre Court', startsAt: '2020-12-01T19:15:00Z',
    status: 'live', teamOne: [player.name, 'Player Partner'], teamTwo: ['Opponent One', 'Opponent Two'], playerTeam: 1,
};
const league = {
    ...tournament, id: leagueId, kind: 'league', eventId: '613', eventName: 'Synthetic Team League',
    divisionName: 'Pool A', roundLabel: 'Round 3', court: 'Court Three', startsAt: '2099-12-12T22:45:00Z', status: 'scheduled',
    teamOne: ['Synthetic Club'], teamTwo: ['Visiting Club'],
};
const tournamentHref = `/native-draws/612?tab=order-of-play&match=${tournamentId}`;
const leagueHref = `/calendar/613?tab=fixtures&match=${leagueId}`;
const resultId = '866b177a-194e-4808-99de-1e87abc2ad52';
const completed = { id: resultId, eventId: '9007199254740993', eventName: 'Synthetic Completed Nationals',
    divisionName: 'Premier Doubles', roundLabel: 'Final', playedAt: '2020-12-04T19:15:00Z',
    teamOne: ['Same Display Name', 'Opposing Partner'], teamTwo: ['Same Display Name', '4M Partner'], playerTeam: 2,
    winnerTeam: 1, retired: true, sets: [[6, 0], [4, 1]], resultSummary: [1, 0] };
const resultHref = `/native-draws/${completed.eventId}?tab=results&match=${resultId}`;
const formerProviderMatch = { MatchId: 721, Info: { EventName: 'Former tournament fixture', EventUrl: '/en/tournament/81001', Date: '2099-12-02T17:30:00Z' } };
const externalLeagueMatch = { MatchId: 722, Info: { EventName: 'External league fixture', EventUrl: '/en/teamleague/81001', Date: '2099-12-03T17:30:00Z' } };
const formerPlaceholder = { id: 81002, event_name: 'Former registration placeholder', providerUrl: '/en/tournament/81002', providerType: 4, start_date: '2099-12-02' };
const outsidePlaceholder = { id: 81002, event_name: 'External league registration', providerUrl: '/en/teamleague/81002', providerType: 3, start_date: '2099-12-02' };
const retired = { 81001: { status: 'moved', eventId: '612', slug: 'native-open' }, 81002: { status: 'unavailable' } };
const storedSapa = { org: 'SAPA ranking', age_group: 'Men-Main', match_type: 'Men-Doubles',
    ranking_id: 15809, ranking_type: 3, age_group_id: 82, ranking_participant_id: '70001', rank: 67, points: 520 };
const storedBroll = { ...storedSapa, org: 'Broll Pro Tour', ranking_id: 16317, ranking_participant_id: '70002' };
const storedGrandTour = { ...storedSapa, org: 'SA Grand Tour', age_group: 'Men Over 35', ranking_id: 16482,
    age_group_id: 2, ranking_participant_id: '70003' };
const nativeSapa = { edition: '2026-12-01', revision: 7,
    row: { playerId: exactPlayerId, name: player.name, rank: 2, points: 2600, change: 1 } };
const nativeBreakdown = { version: 1, category: 'men', editionRevision: 7, revision: 2, edition: nativeSapa.edition,
    playerId: exactPlayerId, rank: 2, points: 2600, rows: [
        { eventId: '612', divisionId: tournamentId, eventName: 'Fictional tournament award', divisionName: 'Open',
            eventDate: '2026-11-23', position: '1', points: 2600, counted: true, source: 'native', tier: 'Major', eventType: 'tournament' },
    ] };

test('web player surfaces show and refresh exact published 4M fixtures', async t => {
    const bundle = await build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import { createRoot } from 'react-dom/client';
            import { BrowserRouter, Route, Routes } from 'react-router-dom';
            import Hero from './src/components/Hero.jsx';
            import PlayerProfile from './src/pages/PlayerProfile.jsx';
            import PlayerModal from './src/components/PlayerModal.jsx';

            const mode = window.scenario.mode;
            const player = window.scenario.player;
            const session = { user:{ id:'fixture-user', email:player.email } };
            window.nativeReads = [];
            window.providerReads = [];
            window.rankingReads = [];
            window.rankingProviderReads = [];
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, options) => {
                const url = new URL(String(input), window.location.href);
                if (url.hostname !== 'api.rankedin.com' || !url.pathname.toLowerCase().includes('/ranking/')) return originalFetch(input, options);
                const id = url.searchParams.get('id');
                window.rankingProviderReads.push(id);
                if (id !== '70002') throw new Error('Unexpected provider ranking request');
                return new Response(JSON.stringify({ParticipantWithPoints:{Participant:{Id:id},
                    ParticipantPoints:{AgeGroup:82,Points:100,Standing:4},
                    EventPoints:{Payload:[{EventName:'Uncovered circuit result', EventPoint:{Points:100, Standing:4}}]}}}), {status:200});
            };
            window.client = {
                auth: {
                    getSession: async () => ({ data:{ session } }),
                    onAuthStateChange(callback) {
                        queueMicrotask(() => callback('INITIAL_SESSION',session));
                        return { data:{ subscription:{ unsubscribe(){} } } };
                    },
                },
                async rpc(name,args) {
                    if (name === 'get_public_native_sapa_main_ranking_player') {
                        window.rankingReads.push([name,args]);
                        return {data:{men:window.scenario.nativeSapa ?? null,women:null}};
                    }
                    if (name === 'get_public_native_circuit_ranking_player') return {data:null,error:{code:'PGRST202'}};
                    if (name === 'get_public_native_ranking_breakdown') {
                        window.rankingReads.push([name,args]);
                        return {data:window.scenario.nativeBreakdown ?? null};
                    }
                    if (name === 'get_public_player_rankedin_participation') return {data:window.scenario.participationArchive ?? null};
                    if (name === 'get_public_player_rankedin_match_history') return {data:window.scenario.matchArchive ?? null};
                    if (name === 'get_public_event_competition_handovers') {
                        return {data:Object.fromEntries(args.p_provider_ids.flatMap(id => window.handovers?.[id] ? [[id,window.handovers[id]]] : []))};
                    }
                    if (name === 'get_public_player_competition_results') {
                        window.nativeReads.push([name,args]);
                        return { data: { playerId: player.player_id_text, matches: window.completedMatches } };
                    }
                    if (name !== 'get_public_player_upcoming_fixtures') return { data:null };
                    window.nativeReads.push([name,args]);
                    if (window.deferNextSchedule) {
                        window.deferNextSchedule = false;
                        const result = window.schedule;
                        await new Promise(resolve => { window.resolveSchedule = resolve; });
                        return result;
                    }
                    return window.schedule;
                },
                from(table) {
                    const query = new Proxy({}, { get(_target,key) {
                        if (key === 'then') return (resolve,reject) => Promise.resolve({
                            data:table === 'event_registrations' ? window.scenario.registrations ?? [] : [],
                        }).then(resolve,reject);
                        if (key === 'maybeSingle' || key === 'single') return () => Promise.resolve({ data:table === 'players' ? player : null });
                        return () => query;
                    } });
                    return query;
                },
            };
            const app = mode === 'home' ? <Hero/> : mode === 'profile' ? <PlayerProfile/> : <PlayerModal player={player} onClose={()=>{}}/>;
            createRoot(document.getElementById('root')).render(<BrowserRouter><Routes>
                <Route path="/native-draws/:id" element={<output>Opened exact draw</output>}/>
                <Route path="/calendar/:id" element={<output>Opened exact league</output>}/>
                <Route path="*" element={app}/>
            </Routes></BrowserRouter>);
        ` },
        bundle: true, write: false, outfile: 'fixture.js', jsx: 'automatic', define: { 'import.meta.env': '{}' },
        loader: { '.png': 'dataurl', '.jpeg': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
        plugins: [{ name: 'synthetic-player-schedule', setup(builder) {
            builder.onResolve({ filter: /(?:\/supabaseClient|\/useRankedin|\/useClubs|\/useCommerceConfig|\/usePendingPayments|\/Navbar|\/HappeningNowWidget|framer-motion)$/ }, ({ path }) => ({ path, namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'jsx', resolveDir: process.cwd(), contents: {
                supabaseClient: 'export const supabase=new Proxy({}, {get:(_,key)=>window.client[key]});',
                useRankedin: `const provider = method => async (...args) => {
                    window.providerReads.push([method,...args.slice(0,2)]);
                    if (!window.scenario.provider) throw Error('Provider offline');
                    if (method === 'entries') return window.scenario.provider.events;
                    if (method === 'profile') return window.scenario.provider.profile ?? null;
                    if (method === 'matches') {
                        if (!args[1] && window.deferProviderMatches) {
                            window.deferProviderMatches = false;
                            await new Promise(resolve => { window.resolveProviderMatches = resolve; });
                        }
                        return args[1] ? [] : window.scenario.provider.matches;
                    }
                    return null;
                };
                    const source = { getPlayerEventsAsync: provider('entries'), getPlayerMatches: provider('matches'), getPlayerProfile: provider('profile') };
                    export const useRankedin = () => source;`,
                useClubs: 'const clubs = []; export const useClubs = () => ({clubs});',
                useCommerceConfig: 'export const useCommerceConfig = () => ({full:{},temp:{}});',
                usePendingPayments: 'const pendingPayments = []; export const usePendingPayments = () => ({pendingPayments});',
                Navbar: 'export default () => null;',
                HappeningNowWidget: 'export default () => null;',
                'framer-motion': `import { createElement } from 'react';
                    export const AnimatePresence = ({children}) => children;
                    export const useMotionValue = () => ({set(){}});
                    export const useScroll = () => ({ scrollY:0 });
                    export const useSpring = () => 0;
                    export const useTransform = () => 0;
                    export const motion = new Proxy({}, { get(cache,tag) {
                        return cache[tag] ||= ({initial,animate,exit,transition,layout,layoutId,whileHover,whileTap,...props}) => createElement(tag,props);
                    } });`,
            }[path.split('/').pop()] }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const target = 'http://fixture.invalid';
    const wait = (page, selector, value) => page.waitForFunction((selector,value) =>
        [...document.querySelectorAll(selector)].some(node => node.textContent.includes(value)), { polling: 50 }, selector, value);
    const click = (page, label) => page.evaluate(label => {
        const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === label);
        if (!button) throw Error(`Missing button ${label}`);
        button.click();
    }, label);
    const receipt = fixtures => ({ data: { playerId: exactPlayerId, fixtures } });
    const focus = (page, schedule) => page.evaluate(schedule => {
        window.schedule = schedule;
        window.dispatchEvent(new Event('focus'));
    }, schedule);
    const selector = href => `a[href="${href}"]`;

    async function withSurface(mode, linked, assertions, options = {}) {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        try {
            await page.setViewport({ width: options.viewportWidth ?? 1280, height: 900 });
            await page.setRequestInterception(true);
            const url = `${target}${mode === 'profile' ? `/profile?tab=${options.tab ?? 'matches'}` : '/'}`;
            page.on('request', request => request.url() === url
                ? request.respond({ contentType: 'text/html', body: '<main id="root"></main>' }) : request.abort());
            await page.goto(url);
            await page.evaluate((scenario,schedule,completed) => {
                window.scenario = scenario; window.schedule = schedule; window.completedMatches = scenario.completedResults ?? [completed];
                window.handovers = scenario.handovers;
                window.deferProviderMatches = scenario.deferProviderMatches;
                if (scenario.cachedMatch) localStorage.setItem('hero_match_player@fixture.invalid', JSON.stringify({ ts:Date.now(),count:1,match:scenario.cachedMatch }));
            }, { ...options, mode, player: { ...player, gender: 'men', rankings: options.rankings ?? [],
                rankedin_id: linked ? 'R000000034' : null, ...options.profileFields } }, receipt(options.fixtures ?? [tournament, league]), completed);
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await assertions(page);
            assert.deepEqual(errors, []);
            assert.ok((await page.evaluate(() => window.nativeReads)).every(([name,args]) =>
                ['get_public_player_upcoming_fixtures', 'get_public_player_competition_results'].includes(name) && args.p_player_id === exactPlayerId));
        } catch (error) {
            if (errors.length) throw new AggregateError([error, ...errors.map(message => new Error(message))], `${mode} rendered with browser errors`);
            throw error;
        } finally { await page.close(); }
    }

    await t.test('Home keeps native matches when the provider fails and applies the latest published reschedule', () => withSurface('home', true, async page => {
        await wait(page, 'button', 'My Schedule');
        await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent.includes('My Schedule')).click());
        await wait(page, selector(tournamentHref), 'In progress');
        await wait(page, selector(leagueHref), 'Court Three');
        assert.ok((await page.evaluate(() => window.providerReads)).some(([method]) => method === 'matches'));
        await page.evaluate(() => { window.deferNextSchedule = true; window.dispatchEvent(new Event('focus')); });
        await page.waitForFunction(() => Boolean(window.resolveSchedule), { polling: 50 });
        await focus(page, receipt([{ ...league, court: 'Court Eight', startsAt: '2099-12-13T14:30:00Z' }]));
        await wait(page, selector(leagueHref), 'Court Eight');
        await wait(page, selector(leagueHref), '16:30 SAST');
        await page.evaluate(() => window.resolveSchedule());
        await page.waitForNetworkIdle({ idleTime: 100 });
        assert.equal(await page.$(selector(tournamentHref)), null);
        await focus(page, receipt([]));
        await wait(page, 'h3', 'You have no upcoming matches.');
        assert.equal(await page.$(selector(leagueHref)), null);
        assert.equal(await page.evaluate(() => localStorage.getItem('hero_match_player@fixture.invalid')), null);
    }));

    await t.test('My Profile shows active fixtures without a linked RankedIn ID and opens the selected draw', () => withSurface('profile', false, async page => {
        await wait(page, 'main', 'In progress');
        await page.waitForSelector(selector(tournamentHref));
        assert.deepEqual(await page.evaluate(() => window.providerReads), []);
        await page.$eval(selector(tournamentHref), node => node.click());
        await wait(page, 'output', 'Opened exact draw');
        assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, tournamentHref);
    }));

    await t.test('the website profile shows a 4M result with its exact outcome and opens the scored match', () => withSurface('profile', false, async page => {
        await wait(page, 'button', 'Past (1)');
        await click(page, 'Past (1)');
        await wait(page, 'main', 'Synthetic Completed Nationals');
        await wait(page, 'main', 'Defeat');
        await wait(page, 'main', 'Retirement');
        assert.deepEqual(await page.evaluate(() => window.providerReads), []);
        await page.$eval(selector(resultHref), node => node.click());
        await wait(page, 'output', 'Opened exact draw');
        assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, resultHref);
    }));

    await t.test('completed 4M league games open the exact published fixtures on a phone', () => withSurface('profile', false, async page => {
        await wait(page, 'button', 'Past (2)');
        await click(page, 'Past (2)');
        await wait(page, 'main', 'Synthetic Team League Game');
        await wait(page, 'main', 'Synthetic Club League Result');
        const teamResult = `/calendar/613?tab=fixtures&match=${leagueId}`;
        const clubResult = `/calendar/614?tab=results&match=${resultId}`;
        await page.waitForSelector(selector(clubResult));
        assert.deepEqual(await page.evaluate(() => window.providerReads), []);
        await page.$eval(selector(teamResult), node => node.click());
        await wait(page, 'output', 'Opened exact league');
        assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, teamResult);
    }, { viewportWidth: 375, completedResults: [
        { ...completed, id: `${leagueId}:1`, kind: 'team-league', fixtureId: leagueId, eventId: '613', eventName: 'Synthetic Team League Game' },
        { ...completed, kind: 'club-league', fixtureId: resultId, eventId: '614', eventName: 'Synthetic Club League Result' },
    ] }));

    await t.test('My Rankings uses the published 4M edition and refreshes only the selected uncovered category', () => withSurface('profile', true, async page => {
        const action = 'button[aria-label="View SAPA Men-Main results"]';
        await page.waitForSelector(action);
        assert.ok(await page.$('section[aria-label="Published SAPA Main standings"] time[datetime="2026-12-01"]'));
        assert.match(await page.$eval('main', element => element.textContent), /Rank #2/);
        assert.doesNotMatch(await page.$eval('main', element => element.textContent), /Rank #67|520 Points/);
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')]
            .some(button => button.textContent.trim() === 'SAPA ranking (Men-Main)')), false);
        await page.$eval(action, button => button.click());
        await wait(page, 'dialog[open]', 'Fictional tournament award');
        assert.deepEqual(await page.evaluate(() => window.rankingReads), [
            ['get_public_native_sapa_main_ranking_player', { p_player_id: exactPlayerId }],
            ['get_public_native_ranking_breakdown', { p_category: 'men', p_edition_revision: 7, p_player_id: exactPlayerId }],
        ]);
        assert.deepEqual(await page.evaluate(() => window.rankingProviderReads), []);
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog[open]', { hidden: true });
        await click(page, 'Broll Pro Tour (Men-Main)');
        await wait(page, 'main', 'Uncovered circuit result');
        assert.deepEqual(await page.evaluate(() => window.rankingProviderReads), ['70002']);
    }, { tab: 'rankings', rankings: [storedSapa, storedBroll, storedGrandTour], nativeSapa, nativeBreakdown,
        profileFields: { rank_label: '67', points: 520, active_ranking_label: 'Previous SAPA ranking' } }));

    await t.test('My Rankings respects a published edition with no standing for this player', () => withSurface('profile', true, async page => {
        await wait(page, 'section[aria-label="Published SAPA Main standings"]', 'No standing in this edition.');
        assert.equal(await page.$('button[aria-label="View SAPA Men-Main results"]'), null);
        assert.match(await page.$eval('main', element => element.textContent), /Unranked/);
        assert.doesNotMatch(await page.$eval('main', element => element.textContent), /#67|1268/);
        assert.deepEqual(await page.evaluate(() => window.rankingProviderReads), []);
    }, { tab: 'rankings', viewportWidth: 390, rankings: [storedSapa], nativeSapa: { ...nativeSapa, row: null },
        profileFields: { rank_label: '67', points: 520 } }));

    await t.test('My Rankings retains a legacy category when there is no published 4M edition', () => withSurface('profile', true, async page => {
        await wait(page, 'main', 'Uncovered circuit result');
        assert.match(await page.$eval('main', element => element.textContent), /Rank #67/);
        assert.equal(await page.$('section[aria-label="Published SAPA Main standings"]'), null);
        assert.deepEqual(await page.evaluate(() => window.rankingProviderReads), ['70002']);
    }, { tab: 'rankings', rankings: [storedBroll, storedGrandTour], profileFields: { rank_label: '67', points: 520 } }));

    const archiveScope = { source: 'archive', coverage: 'complete-provider-feed', rankedinId: 'R000000034', playerId: exactPlayerId,
        snapshotId: '00000000-0000-4000-8000-000000000001', updatedAt: '2025-01-15T07:00:00Z', total: 1 };
    await t.test('profile history reads saved events and scores when the provider is offline', () => withSurface('profile', true, async page => {
        await wait(page, 'button', 'Past (2)');
        await click(page, 'Past (2)');
        await wait(page, 'main', 'Archived Doubles');
        await wait(page, 'main', 'Synthetic Completed Nationals');
        await page.waitForNetworkIdle({ idleTime: 150 });
        const attempts = await page.evaluate(() => window.providerReads);
        assert.deepEqual(attempts.filter(([method]) => method === 'entries').map(([, id]) => id), ['R000000034']);
        assert.equal(attempts.some(([method, , history]) => method === 'matches' && history), false);
    }, { participationArchive: { ...archiveScope, providerPlayerId: '234', projectionId: 'a'.repeat(32), events: [
        { providerId: '811', kind: 'tournament', name: 'Archived Doubles', startDate: '2025-01-10', endDate: '2025-01-12' },
    ] }, matchArchive: { ...archiveScope, matches: [{ ChallengeId: 812, Info: { EventName: 'Archived Doubles',
        Date: '10/01/2025 09:30', IsWinner: true }, Score: { Score: [{ Score1: 6, Score2: 4 }] } }] } }));

    await t.test('Home keeps 4M scores when RankedIn is offline and rechecks before displaying them from a saved session', () => withSurface('home', true, async page => {
        await wait(page, 'button', 'My Schedule');
        await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent.includes('My Schedule')).click());
        await wait(page, selector(tournamentHref), 'In progress');
        await click(page, 'Past');
        await wait(page, selector(resultHref), 'Defeat');
        await wait(page, selector(resultHref), 'Retirement');
        assert.equal(await page.evaluate(() => localStorage.getItem('hero_past_matches_player@fixture.invalid')), null);
    }));

    await t.test('Home counts verified 4M and archived outcomes without fetching the old record', () => withSurface('home', true, async page => {
        await page.waitForFunction(() => [...document.querySelectorAll('p')].some(node =>
            node.textContent === 'Recent W-L' && node.previousElementSibling?.textContent === '1-1'));
        await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.querySelector('h2')?.textContent === 'My Schedule').click());
        await wait(page, selector(tournamentHref), 'In progress');
        await click(page, 'Past');
        await wait(page, selector(resultHref), 'Defeat');
        await page.$eval(selector(resultHref), row =>
            row.parentElement.parentElement.querySelector('button > svg.lucide-chevron-right').parentElement.click());
        await wait(page, 'main', 'Archived Doubles');
        await click(page, 'Upcoming');
        await page.evaluate(() => [...document.querySelectorAll('button > span')].find(node => node.textContent.trim() === 'Events').parentElement.click());
        await wait(page, '[role="button"]', 'Verified 4M Entry');
        await wait(page, 'button', 'Manage Entry');
        const attempts = await page.evaluate(() => window.providerReads);
        assert.equal(attempts.some(([method]) => method === 'profile'), false);
        assert.equal(attempts.some(([method, , history]) => method === 'matches' && history), false);
    }, {
        matchArchive: { ...archiveScope, total: 2, matches: [
            { ChallengeId: 812, Info: { EventName: 'Archived Doubles', Date: '10/01/2019 09:30', IsWinner: true } },
            { ChallengeId: 813, Info: { EventName: 'Incomplete Result', Date: '09/01/2019 09:30' } },
        ] },
        provider: { matches: [], events: [], profile: { Statistics: { WinLossDoublesCurrentYear: '88-77' } } },
        registrations: [{ email: player.email, status: 'confirmed', payment_status: 'paid', calendar: {
            id: 614, slug: 'verified-4m-entry', event_name: 'Verified 4M Entry', is_manual: true, allow_payments: true,
            start_date: '2099-12-14', end_date: '2099-12-15',
        } }],
    }));

    await t.test('Home still displays the provider record when official history is unavailable', () => withSurface('home', true, async page => {
        await page.waitForFunction(() => [...document.querySelectorAll('p')].some(node =>
            node.textContent === 'W-L this year' && node.previousElementSibling?.textContent === '8-7'));
        assert.ok((await page.evaluate(() => window.providerReads)).some(([method]) => method === 'profile'));
    }, { completedResults: [], provider: { matches: [], events: [], profile: { Statistics: { WinLossDoublesCurrentYear: '8-7' } } } }));

    await t.test('Home ignores a saved provider fixture and removes the retired tournament after revalidation', () => withSurface('home', true, async page => {
        await wait(page, 'button', 'My Schedule');
        await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent.includes('My Schedule')).click());
        await page.waitForFunction(() => Boolean(window.resolveProviderMatches), { polling: 50 });
        await wait(page, selector(tournamentHref), 'In progress');
        assert.doesNotMatch(await page.$eval('main', node => node.textContent), /Former tournament fixture/);
        await page.evaluate(() => window.resolveProviderMatches());
        await wait(page, 'main', 'External league fixture');
        assert.doesNotMatch(await page.$eval('main', node => node.textContent), /Former tournament fixture/);
    }, { provider: { matches: [formerProviderMatch, externalLeagueMatch], events: [] }, handovers: retired,
        cachedMatch: formerProviderMatch, deferProviderMatches: true }));

    await t.test('the public player card removes stale fixture and registration placeholders before 4M publishes its schedule', () => withSurface('modal', true, async page => {
        await wait(page, 'button', 'Matches');
        await click(page, 'Matches');
        await wait(page, 'main', 'External league fixture');
        await wait(page, 'main', 'External league registration');
        const content = await page.$eval('main', node => node.textContent);
        assert.doesNotMatch(content, /Former tournament fixture|Former registration placeholder/);
    }, { provider: { matches: [formerProviderMatch, externalLeagueMatch], events: [formerPlaceholder, outsidePlaceholder] },
        handovers: retired, fixtures: [] }));

    await t.test('the player card rejects a foreign refresh, retries and shows a verified empty agenda', () => withSurface('modal', false, async page => {
        await wait(page, 'button', 'Matches');
        await click(page, 'Matches');
        await wait(page, 'main', 'Advanced Doubles');
        await wait(page, 'main', '21:15 SAST');
        await page.waitForSelector(selector(leagueHref));
        assert.deepEqual(await page.evaluate(() => window.providerReads), []);
        await click(page, 'Past (1)');
        await wait(page, 'main', '6-0');
        await wait(page, 'main', 'Defeat');
        await page.waitForSelector(selector(resultHref));
        await click(page, 'Upcoming (2)');
        await focus(page, { data: { playerId: '35', fixtures: [tournament] } });
        await wait(page, '[role="status"]', 'The 4M match schedule could not be loaded.');
        assert.equal(await page.$(selector(tournamentHref)), null);
        await page.evaluate(schedule => { window.schedule = schedule; }, receipt([]));
        await click(page, 'Retry');
        await wait(page, 'main', 'No upcoming matches found.');
        assert.equal(await page.$(selector(leagueHref)), null);
    }));
});
