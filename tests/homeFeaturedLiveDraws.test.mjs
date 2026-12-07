import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const exactId = '9007199254740993';
const event = (id, name, fields = {}) => ({ id, event_name: name, is_manual: true,
    is_visible: true, sanction_status: 'approved', registration_access: 'public', ...fields });

test('home featured competitions use the 4M Calendar and verified publication', async t => {
    const bundle = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
        import { createRoot } from 'react-dom/client';
        import { MemoryRouter, useLocation } from 'react-router-dom';
        import FeaturedSections from './src/components/FeaturedSections.jsx';
        function Location() {
            const { pathname, search } = useLocation();
            return <output id="location">{pathname + search}</output>;
        }
        createRoot(document.getElementById('root')).render(<MemoryRouter>
            <FeaturedSections/><Location/>
        </MemoryRouter>);
    ` }, bundle: true, write: false, jsx: 'automatic', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'featured-live-fixture', setup(plugin) {
        plugin.onResolve({ filter: /\/(?:supabaseClient|useRankedin|CommunityCtaBanner)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
        plugin.onLoad({ filter: /./, namespace: 'fixture' }, ({ path }) => {
            if (path.endsWith('CommunityCtaBanner')) return { contents: 'export default () => null;' };
            if (path.endsWith('useRankedin')) return { contents: `
                const empty = async () => [];
                const provider = { getTournamentStandings: empty, getTournamentWinners: empty,
                    async getRecentTournaments() {
                        window.recentProviderReads++;
                        return [{ eventId: 9999, eventName: 'Unlisted provider tournament' }];
                    },
                    async getTournamentClasses(id) {
                        window.providerReads.push(String(id));
                        return [{ IsPublished: true, TournamentDraws: [{}] }];
                    }
                };
                export const useRankedin = () => provider;
            ` };
            return { contents: `
                window.drawReads = [];
                window.providerReads = [];
                window.archiveReads = [];
                window.recentProviderReads = 0;
                window.recentCalendarReads = 0;
                export const supabase = {
                    from(table) {
                        const equal = new Map();
                        let columns = '';
                        let statuses = [];
                        let recent = false;
                        return {
                            select(value) { columns = value; return this; },
                            eq(column, value) { equal.set(column, value); return this; },
                            in(column, values) {
                                if (column === 'status') statuses = values;
                                if (table === 'calendar' && column === 'sapa_status') recent = true;
                                return this;
                            },
                            or(value) { if (value.includes('featured_result')) recent = true; return this; },
                            neq() { return this; }, gte() { return this; }, order() { return this; }, limit() { return this; },
                            then(resolve) {
                                if (table === 'calendar' && recent) {
                                    window.recentCalendarReads++;
                                    if (window.fixture.calendarUnavailable) return Promise.resolve({ error: { message: 'Calendar unavailable' } }).then(resolve);
                                }
                                let data = [];
                                if (table === 'calendar' && equal.get('featured_live') === true) {
                                    data = window.fixture.events.map(({ event_id_text, ...event }) =>
                                        columns.includes('event_id_text:id::text') ? { ...event, event_id_text } : event);
                                }
                                if (table === 'draws') {
                                    const id = String(equal.get('event_id'));
                                    window.drawReads.push(id);
                                    data = window.fixture.draws.filter(draw => draw.event_id === id && statuses.includes(draw.status));
                                }
                                return Promise.resolve({ data }).then(resolve);
                            },
                        };
                    },
                    async rpc(name, args) {
                        window.archiveReads.push([name, args]);
                        return { data: args.p_rankedin_id === '70008' ? {
                            source: 'archive', section: 'summary', eventId: 471, providerId: '70008',
                            payload: { classes: [], winners: [], hasResults: true },
                        } : null };
                    },
                };
            ` };
        });
    } }] });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function withFixture(fixture, check) {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        try {
            await page.setRequestInterception(true);
            page.on('request', request => request.abort());
            await page.setContent('<main id="root"></main>');
            await page.evaluate(value => { window.fixture = value; }, fixture);
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await check(page);
        } finally { await page.close(); }
    }

    await t.test('a single moved event keeps its stream and uses its exact 4M draw', () => withFixture({
        events: [event(Number(exactId), 'Moved Open', { event_id_text: exactId, live_youtube_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })],
        draws: [{ event_id: exactId, status: 'published' }],
    }, async page => {
        await page.waitForSelector(`#featured-live a[href="/native-draws/${exactId}?tab=draws"]`);
        assert.deepEqual(await page.evaluate(() => window.drawReads), [exactId]);
        assert.deepEqual(await page.evaluate(() => window.providerReads), []);
        assert.deepEqual(await page.evaluate(() => window.archiveReads), []);
        const watch = await page.$('#featured-live button');
        assert.equal(await watch.evaluate(node => node.textContent.trim()), 'WATCH LIVE NOW');
        await watch.click();
        await page.waitForSelector('iframe[title="Moved Open"][src*="dQw4w9WgXcQ"]');
    }));

    await t.test('the grid keeps native results, a historical archive and a linked provider draw in their own routes', () => withFixture({
        events: [event(469, 'Native Open', { slug: 'native-open' }), event(470, 'Draft Open'),
            event(471, 'Historical Open', { slug: 'historical-open', rankedin_id: '70008', is_manual: false }),
            event(472, 'Linked Open', { rankedin_url: 'https://www.rankedin.com/en/tournament/70009/linked-open', is_manual: false }),
            event(473, 'Protected Open', { registration_access: 'code' })],
        draws: [{ event_id: '469', status: 'completed' }, { event_id: '470', status: 'draft' }, { event_id: '473', status: 'completed' }],
    }, async page => {
        const nativeLink = await page.waitForSelector('#featured-live a[href="/native-draws/native-open?tab=results"]');
        await page.waitForSelector('#featured-live a[href="/results/historical-open"]');
        await page.waitForSelector('#featured-live a[href="/draws/70009"]');
        assert.deepEqual(await page.evaluate(() => window.providerReads), ['70009']);
        assert.deepEqual(await page.evaluate(() => window.archiveReads), [
            ['get_rankedin_event_publication', { p_event: 471, p_rankedin_id: '70008', p_section: 'summary' }],
            ['get_rankedin_event_publication', { p_event: 472, p_rankedin_id: '70009', p_section: 'summary' }],
        ]);
        assert.deepEqual(await page.evaluate(() => window.drawReads), ['469', '470']);
        assert.ok(await page.$('#featured-live a[href="/calendar/470"]'));
        assert.equal(await page.$('#featured-live a a'), null);
        await nativeLink.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#location').textContent === '/native-draws/native-open?tab=results');
    }));

    for (const calendarUnavailable of [false, true]) {
        await t.test(`recent results never use an unscoped provider list when the Calendar is ${calendarUnavailable ? 'unavailable' : 'empty'}`, () => withFixture({
            events: [], draws: [], calendarUnavailable,
        }, async page => {
            await page.waitForFunction(() => window.recentCalendarReads === 2, { polling: 50 });
            assert.equal(await page.evaluate(() => window.recentProviderReads), 0);
            assert.doesNotMatch(await page.$eval('body', node => node.textContent), /Unlisted provider tournament/);
        }));
    }
});
