import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const publicEvent = { is_visible: true, is_league: false, sanction_status: 'approved', registration_access: 'public', sapa_status: 'Gold' };
const calendar = [
    { ...publicEvent, id: 11, slug: '4m-past', event_name: '4M Published Cup', start_date: '2024-02-14', end_date: '2024-02-15', event_status: 'completed', is_manual: true, featured_result: true },
    { ...publicEvent, id: 12, slug: 'saved-past', event_name: 'Verified Archived Open', start_date: '2024-01-11', end_date: '2024-01-12', event_status: 'completed', rankedin_id: '75136', featured_result: true, featured_live: true,
        poster_image_url: 'https://api.rankedin.com/fixture-poster.jpg' },
    { ...publicEvent, id: 13, slug: 'unarchived-past', event_name: 'Unarchived Tournament', start_date: '2024-04-12', end_date: '2024-04-13', event_status: 'completed', rankedin_id: '75138', featured_result: true },
    { ...publicEvent, id: 14, slug: '4m-live', event_name: '4M Published Live', start_date: '2099-03-12', event_status: 'active', is_manual: true, featured_event: true, featured_live: true },
    { ...publicEvent, id: 15, slug: 'legacy-upcoming', event_name: 'Unarchived Featured Open', start_date: '2099-04-12', event_status: 'active', rankedin_id: '75600', featured_event: true, featured_live: true },
    { ...publicEvent, id: 16, slug: 'hidden-event', event_name: 'Hidden Cup', start_date: '2024-05-12', end_date: '2024-05-13', event_status: 'completed', rankedin_id: '75142', featured_result: true, is_visible: false },
];
const publishedClasses = [{ Name: 'Men Open', IsPublished: true, HasResults: true, TournamentDraws: [{ Id: 55 }] }];
const archivedWinners = [{ CategoryName: 'Men Open', Winner: { Name: 'Verified Archive One / Verified Archive Two' } }];
const draws = [
    { event_id: 11, id: 'saved-final', division_id: 'men-open', draw_kind: 'main', format: 'knockout', status: 'completed', tournament_divisions: { name: 'Men Open', sort_order: 1 } },
    { event_id: 14, id: 'live-bracket', division_id: 'men-live', draw_kind: 'main', format: 'knockout', status: 'published' },
    { event_id: 15, id: 'unpublished-draft', division_id: 'legacy-draft', draw_kind: 'main', format: 'knockout', status: 'draft' },
];

test('FeaturedSections keeps the default provider path and can read only 4M publications', async t => {
    const makeBundle = eventsEnabled => build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter, useLocation } from 'react-router-dom';
            import { MotionGlobalConfig } from 'framer-motion';
            import FeaturedSections from './src/components/FeaturedSections.jsx';
            MotionGlobalConfig.skipAnimations = true;
            function App() { const { pathname, search } = useLocation(); return <><output>{pathname + search}</output><FeaturedSections /></>; }
            createRoot(document.getElementById('root')).render(<MemoryRouter><App /></MemoryRouter>);
        ` },
        bundle: true, write: false, jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': JSON.stringify(eventsEnabled ? {} : {
            VITE_PUBLIC_RANKEDIN_EVENTS: 'false', VITE_PUBLIC_RANKEDIN_RANKINGS: 'false',
        }) },
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.css': 'empty' },
        plugins: [{ name: 'homepage-fictional-reads', setup(builder) {
            builder.onResolve({ filter: /(?:useRankedin|supabaseClient|CommunityCtaBanner|VideoModal|calendarEvents)$/ }, args =>
                ({ path: args.path, namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
                if (path.endsWith('CommunityCtaBanner') || path.endsWith('VideoModal')) return { contents: 'export default () => null;' };
                if (path.endsWith('calendarEvents')) return { contents: 'export const fetchEventEntryCounts = async () => ({});' };
                if (path.endsWith('useRankedin')) return { contents: `
                    window.providerCalls = [];
                    const call = (method, payload) => async (...args) => { window.providerCalls.push([method,...args]); return payload; };
                    const provider = {
                        getTournamentClasses: call('classes', ${JSON.stringify(publishedClasses)}),
                        getTournamentStandings: call('standings', { IsFinished: true }),
                        getTournamentWinners: call('winners', ${JSON.stringify(archivedWinners)}),
                        getRecentTournaments: call('recent', [{ eventId: '75500', eventName: 'Legacy fallback Open', start_date: '2024-03-01' }]),
                    };
                    export const useRankedin = () => provider;
                ` };
                return { contents: `
                    const events = ${JSON.stringify(calendar)}.filter(event => {
                        if (window.scenario === 'single' && event.id !== 14) return false;
                        return true;
                    });
                    const tables = {
                        calendar: events, draws: ${JSON.stringify(draws)},
                        draw_matches: [{ draw_id: 'saved-final', round_number: 2, bracket_position: 1, status: 'completed', stage: 'knockout',
                            winner_to_match_id: null, entry_one_id: 'winner', entry_two_id: 'runner', winner_entry_id: 'winner' }],
                        draw_entries: [
                            { draw_id: 'saved-final', id: 'winner', player_one_name: 'Native Winner One', player_two_name: 'Native Winner Two' },
                            { draw_id: 'saved-final', id: 'runner', player_one_name: 'Native Runner One', player_two_name: 'Native Runner Two' }
                        ],
                        rankedin_results_cache: [{ event_id: 13, rankedin_id: '75138', has_results: true,
                            winners: [{ CategoryName: 'Men Open', Winner: { Name: 'Unverified Cached Winner' }, resultSource: 'rankedin-standings' }] }],
                    };
                    window.databaseReads = [];
                    const project = {
                        from(table) {
                            window.databaseReads.push(table);
                            let rows = [...(tables[table] || [])];
                            const query = {
                                select: () => query,
                                eq(key,value) { rows=rows.filter(row=>row[key]===value); return query; },
                                neq(key,value) { rows=rows.filter(row=>row[key]!==value); return query; },
                                in(key,values) { rows=rows.filter(row=>values.includes(row[key])); return query; },
                                is(key,value) { rows=rows.filter(row=>(row[key]??null)===value); return query; },
                                gte(key,value) { rows=rows.filter(row=>row[key]>=value); return query; },
                                or(expression) {
                                    if (expression.startsWith('featured_result')) rows=rows.filter(row=>row.featured_result || row.show_in_recent_results);
                                    if (expression.startsWith('featured_event')) rows=rows.filter(row=>row.featured_event || row.is_spotlight);
                                    return query;
                                },
                                order(key, { ascending = true } = {}) { rows.sort((a,b)=>String(a[key]).localeCompare(String(b[key]))*(ascending ? 1 : -1)); return query; },
                                limit(amount) { rows=rows.slice(0,amount); return query; },
                                then(resolve) { return Promise.resolve({ data:rows }).then(resolve); },
                            };
                            return query;
                        },
                        async rpc(name,args) {
                            window.databaseReads.push(name);
                            if (name==='get_public_event_competition_handovers') return { data:{} };
                            if (name==='get_public_event_competition_handover') return { data:null };
                            if (name==='get_rankedin_event_publication' && args.p_event===12 && args.p_rankedin_id==='75136') {
                                const classes=${JSON.stringify(publishedClasses)};
                                return { data:{ source:'archive', eventId:12, providerId:'75136', section:args.p_section,
                                    updatedAt:'2024-01-15T00:00:00Z', payload:args.p_section==='classes' ? classes
                                        : { classes, winners:${JSON.stringify(archivedWinners)}, hasResults:true } } };
                            }
                            return { data:null };
                        },
                    };
                    export const supabase = project;
                ` };
            });
        } }],
    });
    const [legacy, local] = await Promise.all([makeBundle(true), makeBundle(false)]);
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function browse(bundle, scenario, verify) {
        const page = await browser.newPage();
        page.setDefaultTimeout(7000);
        const external = [];
        try {
            await page.setRequestInterception(true);
            page.on('request', request => {
                external.push(request.url());
                return request.abort();
            });
            await page.setContent('<div id="root"></div>');
            await page.evaluate(value => { window.scenario=value; }, scenario);
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await verify(page, external);
        } finally {
            await page.close();
        }
    }
    const contains = (page, value) => page.waitForFunction(value => document.body.innerText.includes(value), {}, value);
    const open = (page, heading) => page.evaluate(heading => [...document.querySelectorAll('button')].find(button => button.querySelector('h2')?.textContent.trim() === heading).click(), heading);
    const assertLocalOnly = async (page, external) => {
        assert.deepEqual(await page.evaluate(() => window.providerCalls), []);
        assert.equal(await page.evaluate(() => window.databaseReads.includes('rankedin_results_cache')), false);
        assert.deepEqual(external.filter(url => /rankedin/i.test(new URL(url).hostname)), []);
    };

    await t.test('offline multi-event cards show exact native and archive links and saved winners only', () =>
        browse(local, 'multiple', async (page, external) => {
            await page.waitForSelector('a[href="/native-draws/4m-live?tab=draws"]');
            await page.waitForSelector('a[href="/draws/saved-past"]');
            await contains(page, 'Unarchived Featured Open');
            assert.equal(await page.$('a[href="/draws/legacy-upcoming"]'), null);
            await open(page, 'Featured Events');
            await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'View'));
            await open(page, 'Recent Results');
            await page.waitForSelector('a[href="/calendar/4m-past?tab=results"]');
            await contains(page, 'Native Winner One / Native Winner Two');
            await page.waitForSelector('#recent-results button svg.lucide-chevron-right');
            await page.$eval('#recent-results button svg.lucide-chevron-right', icon => icon.closest('button').click());
            await page.waitForSelector('a[href="/calendar/saved-past?tab=results"]');
            await contains(page, 'Verified Archive One / Verified Archive Two');
            assert.equal(await page.evaluate(() => document.body.innerText.includes('Unverified Cached Winner')), false);
            await assertLocalOnly(page, external);
        }));

    await t.test('offline single live card opens its 4M draw and recent results explain empty state', () =>
        browse(local, 'single', async (page, external) => {
            await contains(page, '4M Published Live');
            await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'DRAWS & RESULTS').click());
            await contains(page, '/native-draws/4m-live?tab=draws');
            await open(page, 'Recent Results');
            await contains(page, 'No recent published results are available in 4M.');
            await assertLocalOnly(page, external);
        }));

    await t.test('default builds still read provider classes and retain the existing result fallback', () =>
        browse(legacy, 'multiple', async page => {
            await page.waitForFunction(() => window.providerCalls.some(([method]) => method === 'classes')
                && window.providerCalls.some(([method]) => method === 'standings'));
        }).then(() => browse(legacy, 'single', async page => {
            await page.waitForFunction(() => window.providerCalls.some(([method]) => method === 'recent'));
            await open(page, 'Recent Results');
            await contains(page, 'Legacy fallback Open');
        })));
});
