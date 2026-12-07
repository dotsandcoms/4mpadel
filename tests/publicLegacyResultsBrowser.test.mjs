import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { fetchArchivePage, pilotTargets } from '../scripts/lib/rankedin-history-worker.mjs';
import { teamLeagueFixture } from './fixtures/teamLeagueSeason.mjs';

const baseUrl = 'https://api.rankedin.com/v1/tournament/';
const matchesUrl = id => baseUrl + `GetMatchesSectionAsync?Id=${id}&LanguageCode=en&IsReadonly=true`;
const classesUrl = id => baseUrl + `GetClassesAndDrawNamesAsync/?tournamentId=${id}`;
const bracketUrl = baseUrl + 'GetDrawsForStageAndStrengthAsync?tournamentClassId=21&drawStrength=0&drawStage=1&isReadonly=true&language=en';
const event = { id: 121, slug: 'history-fixture', rankedin_id: '8877', event_name: '4M Historical Fixture', is_visible: true };
const matches = { AreMatchesPublished: true, Matches: [{
    Id: 100, TournamentClassName: 'Open', Challenger: { Id: 12, Name: 'Sam Fixture' }, Challenged: { Id: 13, Name: 'Lebo Fixture' },
    MatchResult: { IsPlayed: true, Score: { IsFirstParticipantWinner: true, FirstParticipantScore: 2, SecondParticipantScore: 0 } },
}] };
const classes = [{ Id: 21, Name: 'Open', IsPublished: true, TournamentDraws: [{ Id: 22, Name: 'Main', Stage: 1, Strength: 0 }] }];

test('legacy Results use exact Calendar and shared cache data before requesting provider material', async t => {
    const bundle = await build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
            import TournamentDraw from './src/pages/TournamentDraw.jsx';

            function KitKatDestination() {
                const { pathname, search } = useLocation();
                return <p>{pathname + search}</p>;
            }

            const { event, cache = {}, provider = {}, archive = {}, path = '/results/history-fixture', draws = [] } = window.scenario;
            window.providerCalls = [];
            window.archiveCalls = [];
            window.fetch = async input => {
                const url = String(input);
                window.providerCalls.push(url);
                if (!(url in provider)) throw new Error('Unexpected provider request ' + url);
                return { ok: true, json: async () => provider[url] };
            };
            window.fixtureClient = { async rpc(name, args) {
                window.archiveCalls.push([name, args]);
                return { data: archive[args.p_section ?? name] || null };
            }, from(table) {
                let rows = {
                    calendar: event ? [event] : [],
                    federations: [{ slug: 'sapa', rankedin_events_org_id: 287 }],
                    rankedin_cache: Object.entries(cache).map(([url, payload]) => ({ url, payload, updated_at: new Date().toISOString() })),
                    draws,
                }[table] ?? [];
                const query = {
                    select: () => query,
                    eq(column, value) { rows = rows.filter(row => String(row[column]) === String(value)); return query; },
                    ilike: () => query,
                    or: () => query,
                    in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
                    async maybeSingle() { return { data: rows[0] }; },
                    then(resolve, reject) { return Promise.resolve({ data: rows }).then(resolve, reject); },
                };
                return query;
            } };
            createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[path]}><Routes>
                <Route path="/results/:id" element={<TournamentDraw />} />
                <Route path="/draws/:id" element={<TournamentDraw />} />
                <Route path="/tournaments/kit-kat-league" element={<KitKatDestination />} />
            </Routes></MemoryRouter>);
        ` },
        bundle: true, write: false, outdir: 'fixture', jsx: 'automatic',
        plugins: [{ name: 'offline-legacy-results', setup(builder) {
            const sources = {
                '../supabaseClient': 'export const supabase = new Proxy({}, { get: (_, key) => window.fixtureClient[key] });',
                './supabaseClient': 'export const supabase = new Proxy({}, { get: (_, key) => window.fixtureClient[key] });',
                '@burkcorp/reactmath': 'export const SEOHead = () => null;',
                'framer-motion': `
                    import { createElement } from 'react';
                    const staticTag = tag => ({ initial, animate, exit, transition, layoutId, ...props }) => createElement(tag, props);
                    export const motion = { div: staticTag('div'), h1: staticTag('h1') };
                    export const AnimatePresence = ({ children }) => children;
                `,
                './NativeTournamentDraw': 'export default ({ event }) => <div>Native 4M draw {event.id}</div>;',
                '../components/KnockoutBracket': 'export default ({ matches, allMatches }) => <div>{matches[0].name}: {allMatches.length} match rows</div>;',
            };
            builder.onResolve({ filter: /(?:supabaseClient|@burkcorp\/reactmath|framer-motion|NativeTournamentDraw|KnockoutBracket)$/ }, args =>
                ({ path: args.path, namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args =>
                ({ contents: sources[args.path], loader: 'jsx', resolveDir: process.cwd() }));
        } }],
    });
    const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const requests = page => page.evaluate(() => window.providerCalls);
    const textPresent = (page, text) => page.waitForFunction(value => document.body.textContent.includes(value), { polling: 'mutation' }, text);
    async function withPage(scenario, assertions) {
        const page = await browser.newPage();
        try {
            await page.setRequestInterception(true);
            page.on('request', request => request.resourceType() === 'image'
                ? request.respond({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" />' })
                : request.abort());
            await page.setContent('<div id="root"></div>');
            await page.evaluate(fixture => { window.scenario = fixture; }, scenario);
            await page.addScriptTag({ content: script });
            await assertions(page);
        } finally {
            await page.close();
        }
    }

    await t.test('renders the exact cached match list and delays the class and bracket reads until requested', () => withPage({
        event,
        cache: { [matchesUrl('8877')]: matches },
        provider: { [classesUrl('8877')]: classes, [bracketUrl]: [{ name: 'Saved main draw' }] },
    }, async page => {
        await textPresent(page, 'Sam Fixture');
        await textPresent(page, event.event_name);
        assert.deepEqual(await requests(page), []);
        await (await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Bracket'))).evaluate(button => button.click());
        await textPresent(page, 'Saved main draw: 1 match rows');
        assert.deepEqual(await requests(page), [classesUrl('8877'), bracketUrl]);
    }));

    await t.test('keeps the match provider fallback when only a different tournament is cached', () => withPage({
        event,
        cache: { [matchesUrl('9999')]: { ...matches, Matches: [{ Id: 200, Challenger: { Name: 'Another tournament' } }] } },
        provider: { [matchesUrl('8877')]: matches },
    }, async page => {
        await textPresent(page, 'Sam Fixture');
        assert.deepEqual(await requests(page), [matchesUrl('8877')]);
        assert.doesNotMatch(await page.$eval('main', main => main.textContent), /Another tournament/);
    }));

    await t.test('keeps the explicit Nationals publication gate even when match rows are cached', () => withPage({
        event: { ...event, rankedin_id: '75314' },
        cache: { [matchesUrl('75314')]: matches },
        provider: { [classesUrl('75314')]: [{ ...classes[0], IsPublished: false, ShowDraws: true }] },
    }, async page => {
        await page.waitForFunction(() => document.querySelector('main .container')?.textContent.trim() === 'Draw not available'
            && window.providerCalls.length > 0);
        assert.deepEqual(await requests(page), [classesUrl('75314')]);
        assert.doesNotMatch(await page.$eval('main', main => main.textContent), /Sam Fixture/);
    }));

    await t.test('renders strict historical results from both exact, explicitly published cache snapshots', () => withPage({
        event: { ...event, rankedin_id: '75314' },
        cache: { [classesUrl('75314')]: classes, [matchesUrl('75314')]: matches },
    }, async page => {
        await textPresent(page, 'Sam Fixture');
        assert.deepEqual(await requests(page), []);
    }));

    await t.test('serves archived Nationals results and each bracket section while the provider is offline', () => {
        const section = (name, payload) => ({ source: 'archive', providerId: '75314', eventId: 121, section: name,
            updatedAt: '2026-12-01T08:00:00Z', payload });
        return withPage({ event: { ...event, rankedin_id: '75314' }, archive: {
            summary: section('summary', { classes, winners: [], hasResults: true }),
            matches: section('matches', matches.Matches),
            draw: section('draw', [
                { name: 'Main bracket', BaseType: 'Elimination', Elimination: { PlacesStartPos: 1, PlacesEndPos: 4 } },
                { name: 'Placement bracket', BaseType: 'Elimination', Elimination: { PlacesStartPos: 5, PlacesEndPos: 8 } },
            ]),
        } }, async page => {
            await textPresent(page, 'Sam Fixture');
            await (await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Bracket'))).evaluate(button => button.click());
            await textPresent(page, 'Main bracket: 1 match rows');
            const menu = await page.waitForFunction(() => [...document.querySelectorAll('select')].find(select => select.options[1]?.textContent === 'Places 5–8'));
            await menu.evaluate(select => { select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true })); });
            await textPresent(page, 'Placement bracket: 1 match rows');
            assert.deepEqual(await requests(page), []);
            assert.deepEqual(await page.evaluate(() => window.archiveCalls), [
                ['get_rankedin_event_publication', { p_event: 121, p_rankedin_id: '75314', p_section: 'summary' }],
                ['get_rankedin_event_publication', { p_event: 121, p_rankedin_id: '75314', p_section: 'matches' }],
                ['get_rankedin_event_publication', { p_event: 121, p_rankedin_id: '75314', p_section: 'draw', p_class_id: '21', p_stage: 1, p_strength: 0 }],
            ]);
        });
    });

    await t.test('preserves the provider title fallback for a numeric legacy link without a Calendar record', () => {
        const catalogue = 'https://api.rankedin.com/v1/Organization/GetOrganisationEventsAsync?organisationId=287&IsFinished=true&Language=en&skip=0&take=100';
        return withPage({ path: '/results/8877', cache: { [matchesUrl('8877')]: matches },
            provider: { [catalogue]: { payload: [{ eventId: 8877, eventName: 'Unlinked Fixture' }] } },
        }, async page => {
            await textPresent(page, 'Unlinked Fixture');
            await textPresent(page, 'Sam Fixture');
            assert.deepEqual(await requests(page), [catalogue]);
        });
    });

    await t.test('routes a linked 4M publication to its exact native event first', () => withPage({
        event: { ...event, is_manual: true },
        draws: [{ event_id: 121, status: 'completed' }, { event_id: 777, status: 'draft' }],
    }, async page => {
        await textPresent(page, 'Native 4M draw 121');
        assert.deepEqual(await requests(page), []);
    }));

    await t.test('KitKat bookmarks reach the verified 4M standings or fixtures without tournament traffic', async () => {
        const [task] = pilotTargets('team-league-publication:940:12616');
        const result = await fetchArchivePage(task, teamLeagueFixture().source);
        const archive = { get_public_team_league_season: { source: 'archive', ...result.records[0].data.publication } };
        const league = { ...event, slug: 'kit-kat-elite-padel-league', rankedin_id: null,
            rankedin_url: '/en/teamleague/940/kit-kat-elite-padel-league', is_manual: false, is_league: true };
        for (const [path, tab] of [['/results/940', 'standings'], [`/draws/${league.slug}`, 'fixtures']]) {
            await withPage({ event: league, path, archive }, async page => {
                await textPresent(page, `/tournaments/kit-kat-league?tab=${tab}`);
                assert.deepEqual(await requests(page), []);
                assert.deepEqual(await page.evaluate(() => window.archiveCalls), [
                    ['get_public_team_league_season', { p_league: 940, p_pool: 12616 }],
                ]);
            });
        }
        await withPage({ event: league, path: '/results/940' }, async page => {
            await textPresent(page, 'This tournament could not be found.');
            assert.deepEqual(await requests(page), []);
        });
    });
});
