import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const origin = 'http://127.0.0.1:9327';
const tournamentPath = '/admin-preview/tournaments';
const setupPath = tournamentPath + '?workspace=ranking-setup';
const exampleEvent = {
    id: 900312000,
    event_name: 'Fictional Friday Open',
    venue: 'Fixture courts',
    start_date: '2030-12-13',
    end_date: '2030-12-14',
    sapa_status: 'Gold',
};
const men = { divisionId: '15000000-0000-4000-8000-000000000001', divisionName: 'Men Open', message: 'Missing ranking tier' };
const ladies = { divisionId: '15000000-0000-4000-8000-000000000002', divisionName: 'Ladies Open', message: 'Missing ranking category' };

const fixture = `
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

const actor = { id: 'fixture-points-operator', email: 'operator@example.test' };
const sessionId = 'fixture-tournament-session';
const token = 'fake.' + btoa(JSON.stringify({ session_id: sessionId })) + '.fake';
const isScorer = window.fixtureRole === 'scorer';
const isOrganiser = window.fixtureRole === 'organiser';
const isPlatform = window.fixtureRole === 'platform';
const organisationId = '15000000-0000-4000-8000-000000000003';
const hostEvent = isOrganiser ? { id: 900312000, organisationId } : undefined;
const reply = data => Object.assign(Promise.resolve({ data }), { abortSignal: () => Promise.resolve({ data }) });

const client = {
    auth: {
        getUser: async () => ({ data: { user: actor } }),
        getClaims: async () => ({ data: { claims: { sub: actor.id, session_id: sessionId, role: 'authenticated' } } }),
    },
    from(table) { throw new Error('Unexpected table access: ' + table); },
    rpc(name) {
        window.fixtureRpcs.push(name);
        if (name === 'tm_list_events') return reply(isScorer ? [{
            id: 900312010, event_name: 'Fictional scoring assignment', capabilities: ['results'],
        }] : []);
        if (name === 'list_admin_rankings_handoffs') return reply({ rows: [], nextCursor: null });
        if (name === 'tm_host_schedule') return reply({
            organisationId, hostSchedule: true, hostDrawPreparation: true,
            event: { id: hostEvent.id, event_name: 'Fictional assigned tournament', is_visible: true, start_date: '2030-12-13' },
            capabilities: [], draws: [], divisions: [], matches: [], confirmations: [], registrations: [],
            playDays: [], settings: {}, audit: [],
        });
        throw new Error('Unexpected RPC: ' + name);
    },
};
window.fixtureClient = client;
createRoot(document.getElementById('root')).render(<BrowserRouter>
    <TournamentWorkspace client={client} session={{ user: actor, access_token: token }} returnHref="/event"
        scopeId={isOrganiser ? 'org:' + organisationId : 'all'} hostEvent={hostEvent}
        canAwardRankingPoints={isPlatform || isOrganiser} canBuildEvents={isPlatform}
        onEditEvent={(event, options) => window.fixtureEdits.push({ eventId: event.id, options })} />
</BrowserRouter>);
`;

const readSetup = `
export async function loadUpcomingRankingSetup({ client, session, scopeId, signal }) {
    if (client !== window.fixtureClient || session?.user?.id !== 'fixture-points-operator'
        || scopeId !== 'all' || !(signal instanceof AbortSignal)) {
        throw new Error('The ranking setup read was not scoped to the authorised workspace.');
    }
    window.fixtureSetupReads++;
    if (window.fixtureSetupFailure) throw new Error('The fixture could not load upcoming ranking setup.');
    return structuredClone(window.fixtureSetupRows);
}
`;

const calls = page => page.evaluate(() => ({ reads: window.fixtureSetupReads, edits: window.fixtureEdits, rpcs: window.fixtureRpcs }));

async function waitForText(page, value) {
    await page.waitForFunction(text => document.body.textContent.includes(text), { polling: 25 }, value);
}

async function click(page, label, division) {
    const used = await page.evaluate(({ pattern, flags, division }) => {
        const label = new RegExp(pattern, flags);
        const matches = [...document.querySelectorAll('a[href],button')].filter(node =>
            !node.disabled && label.test(node.textContent.trim()));
        const target = division
            ? matches.find(node => node.getAttribute('aria-label')?.includes(division)
                || node.closest('li')?.textContent.includes(division))
            : matches[0];
        target?.click();
        return Boolean(target);
    }, { pattern: label.source, flags: label.flags, division });
    assert.equal(used, true, 'Expected action ' + label + (division ? ' for ' + division : ''));
}

test('Tournament Manager reviews upcoming ranking setup in a separate platform workspace', async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, sourcefile: 'ranking-setup-fixture.jsx', loader: 'jsx', resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
        jsx: 'automatic',
        bundle: true,
        write: false,
        format: 'iife',
        loader: { '.css': 'empty' },
        define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'isolated-ranking-setup', setup(builder) {
            builder.onResolve({ filter: /\/rankingSetup(?:\.js)?$/ }, () => ({ path: 'ranking-reader', namespace: 'fixture' }));
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'supabase-client', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
                contents: path === 'ranking-reader' ? readSetup : 'export const supabase = {}; export const isSupabaseConfigured = () => false;',
            }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, protocolTimeout: 10000, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    async function withWorkspace({ role = 'platform', route = tournamentPath, failure = false } = {}, verify) {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        try {
            page.setDefaultTimeout(6000);
            await page.setRequestInterception(true);
            page.on('request', async request => {
                if (request.isNavigationRequest() && request.url() === origin + route) {
                    await request.respond({
                        contentType: 'text/html',
                        headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'" },
                        body: '<div id="root"></div>',
                    });
                } else await request.abort();
            });
            await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
            await page.evaluate(input => Object.assign(window, {
                fixtureRole: input.role, fixtureSetupFailure: input.failure,
                fixtureSetupRows: input.rows, fixtureSetupReads: 0, fixtureEdits: [], fixtureRpcs: [],
            }), { role, failure, rows: [{ event: exampleEvent, issues: [men, ladies] }] });
            await page.addScriptTag({ content: outputFiles[0].text });
            await verify(page);
            assert.deepEqual(errors, []);
        } finally {
            await page.close();
        }
    }

    await t.test('lists cases on demand, edits the exact division and refreshes current gaps', () => withWorkspace({}, async page => {
        await waitForText(page, 'Ranking points review');
        await click(page, /^Ranking points review$/);
        await waitForText(page, 'Upcoming setup');
        await page.waitForFunction(() => window.fixtureRpcs.includes('list_admin_rankings_handoffs'), { polling: 25 });
        assert.equal((await calls(page)).reads, 0);

        await click(page, /^Upcoming setup$/);
        await waitForText(page, 'Fictional Friday Open');
        assert.equal(new URL(page.url()).searchParams.get('workspace'), 'ranking-setup');
        assert.match(await page.$eval('main', node => node.textContent), /Men Open.*Missing ranking tier.*Ladies Open.*Missing ranking category/s);
        assert.equal((await calls(page)).reads, 1);
        await click(page, /^Set ranking points$/, 'Ladies Open');
        assert.deepEqual((await calls(page)).edits, [{
            eventId: exampleEvent.id,
            options: { section: 'Divisions', divisionId: ladies.divisionId },
        }]);
        await page.evaluate(remaining => { window.fixtureSetupRows[0].issues = [remaining]; }, men);
        await click(page, /refresh/i);
        await page.waitForFunction(() => window.fixtureSetupReads === 2
            && document.querySelector('main')?.textContent.includes('Missing ranking tier')
            && !document.querySelector('main')?.textContent.includes('Missing ranking category'), { polling: 25 });
        assert.equal((await calls(page)).edits.length, 1);
    }));

    await t.test('distinguishes an unavailable setup read from an empty list and allows retry', () =>
        withWorkspace({ route: setupPath, failure: true }, async page => {
            await page.waitForSelector('main [role="alert"]');
            assert.doesNotMatch(await page.$eval('main', node => node.textContent), /Fictional Friday Open/);
            assert.equal((await calls(page)).reads, 1);
            await page.evaluate(() => { window.fixtureSetupFailure = false; });
            await click(page, /retry|refresh|try again/i);
            await waitForText(page, 'Fictional Friday Open');
            assert.equal(await page.$('main [role="alert"]'), null);
            assert.equal((await calls(page)).reads, 2);
            await page.evaluate(() => { window.fixtureSetupRows = []; });
            await click(page, /refresh/i);
            await waitForText(page, 'No ranking setup issues found in upcoming tournaments.');
            assert.equal(await page.$('main [role="alert"]'), null);
            assert.equal((await calls(page)).reads, 3);
        }));

    for (const role of ['scorer', 'organiser']) {
        await t.test(role + ' cannot read the global upcoming list using a direct URL', () =>
            withWorkspace({ role, route: setupPath }, async page => {
                await page.waitForFunction(role => window.fixtureRpcs.includes(role === 'organiser' ? 'tm_host_schedule' : 'tm_list_events'),
                    { polling: 25 }, role);
                await waitForText(page, role === 'organiser' ? 'Fictional assigned tournament' : 'Fictional scoring assignment');
                assert.doesNotMatch(await page.$eval('body', node => node.textContent), /Ranking points review|Upcoming setup|Fictional Friday Open/);
                assert.equal((await calls(page)).reads, 0);
                assert.deepEqual((await calls(page)).edits, []);
            }));
    }
});
