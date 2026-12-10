import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const eventId = 899123458;
const divisionId = '20999999-0000-4000-8000-000000000021';
const drawId = '20999999-0000-4000-8000-000000000022';
const organisationId = '20999999-0000-4000-8000-000000000023';
const reviewedAt = '2045-05-13T10:00:00Z';
const savedAt = '2045-05-13T10:10:00Z';
const source = 'fourm:sapa-main:men';
const reviewToken = 'f'.repeat(32);
const registrationIds = ['20999999-0000-4000-8000-000000000031', '20999999-0000-4000-8000-000000000032'];
const fixture = `
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

const { eventId, divisionId, drawId, organisationId, reviewedAt, savedAt, source, reviewToken, registrationIds } = window.fixture;
const actor = { id: 'fixture-platform-admin' };
const session = { user: actor, access_token: 'fake.' + btoa(JSON.stringify({ session_id: 'fictional-session' })) + '.fake' };
const host = window.scenario === 'organiser';
const players = [
    { id: 110, name: 'Casey Fixture', email: 'casey@example.test', points: 5 },
    { id: 111, name: 'Drew Fixture', email: 'drew@example.test', points: 10 },
    { id: 112, name: 'Avery Fixture', email: 'avery@example.test', points: 500 },
    { id: 113, name: 'Bailey Fixture', email: 'bailey@example.test', points: 500 },
];
const registrations = registrationIds.map((id, index) => ({ id, event_id: eventId, division_id: divisionId,
    full_name: players[index * 2].name, email: players[index * 2].email,
    partner_name: players[index * 2 + 1].name, partner_email: players[index * 2 + 1].email,
    status: 'registered', payment_status: 'paid' }));
const evidence = { category: 'men', edition: '2045-05-01', editionRevision: 3, entries: [
    { registrationId: registrationIds[0], points: 260, players: [{ playerId: '110', points: 150, status: 'ranked' },
        { playerId: '111', points: 110, status: 'ranked' }] },
    { registrationId: registrationIds[1], points: 100, players: [{ playerId: '112', points: 100, status: 'ranked' },
        { playerId: '113', points: 0, status: 'unranked' }] },
] };
const review = { excluded: [], exceptions: {}, seeds: [] };
const event = { id: eventId, organisation_id: organisationId, event_name: 'Fictional SAPA Tournament', is_manual: true,
    is_visible: true, sanction_status: 'approved', sapa_status: 'Gold', event_status: 'active',
    start_date: '2045-05-14', end_date: '2045-05-15' };
const snapshot = { event, divisions: [{ id: divisionId, name: 'Fixture Open Doubles', is_active: true }],
    confirmations: [{ division_id: divisionId, revision: 1, players_valid: true, players_confirmed_at: reviewedAt, review }],
    registrations, players, playDays: [], draws: [], entries: [], matches: [], sets: [], standings: [],
    finalisations: [], settings: {}, tournamentFinish: { finishedAt: null },
    capabilities: host ? ['host_players_review', 'seeds', 'draws'] : ['players', 'seeds', 'draws'],
    ...(host && { organisationId, hostDrawPreparation: true }),
};
let currentPlayersReviewed = window.scenario !== 'needs-player-review';
const playerReviewError = { code: '40001', message: 'Confirm the current players and licence checks before reviewing SAPA Main seeds',
    details: 'TM_NATIVE_SEED_PLAYER_REVIEW_REQUIRED' };

const client = {
    auth: {
        getUser: async () => ({ data: { user: actor } }),
        getClaims: async () => ({ data: { claims: { sub: actor.id, session_id: 'fictional-session', role: 'authenticated' } } }),
    },
    async rpc(name, args) {
        window.requests.push([name, args]);
        switch (name) {
        case 'tm_snapshot':
        case 'tm_host_schedule':
            return { data: snapshot };
        case 'tm_review_native_sapa_seeding':
            if (!currentPlayersReviewed) return { error: playerReviewError };
            return { data: { ...evidence, reviewToken } };
        case 'tm_confirm_native_sapa_seeding':
            if (window.scenario === 'stale') return { error: { code: '40001', message: 'The edition, player list or session changed.' } };
            snapshot.confirmations = [{ ...snapshot.confirmations[0], revision: args.p_expected + 2, format_confirmed_at: reviewedAt,
                seeds_confirmed_at: reviewedAt, seeds_valid: true, configuration: args.p_configuration,
                review: { ...review, seeds: args.p_seeds, native_seeding: evidence } }];
            return { data: null };
        case 'tm_confirm':
            if (args.p_kind !== 'players') throw new Error('Unexpected confirmation kind: ' + args.p_kind);
            currentPlayersReviewed = true;
            snapshot.confirmations = [{ ...snapshot.confirmations[0], revision: args.p_expected + 1, review: args.p_payload }];
            return { data: null };
        case 'tm_save_draw': {
            const preview = args.p_draw;
            snapshot.draws = [{ id: drawId, event_id: eventId, division_id: divisionId, draw_kind: 'main',
                format: preview.format, status: 'draft', updated_at: savedAt,
                scoring_rules: { ranking_source: source, preparation_revision: args.p_expected } }];
            snapshot.entries = preview.entries.map(entry => ({ ...entry, draw_id: drawId }));
            snapshot.matches = preview.matches.map(match => ({ ...match, draw_id: drawId }));
            return { data: null };
        }
        case 'tm_publish_draw':
            snapshot.draws = [{ ...snapshot.draws[0], status: 'published' }];
            return { data: null };
        default:
            throw new Error('Unexpected request: ' + name);
        }
    },
};
const route = '/admin-preview/tournaments?event=' + eventId + '&workspace=divisions&division=' + divisionId;
createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[route]}>
    <TournamentWorkspace client={client} session={session} scopeId={host ? 'org:' + organisationId : 'all'}
        hostEvent={host ? { id: eventId, organisationId } : undefined} returnHref="/event" />
</MemoryRouter>);
`;

const waitText = (page, text) => page.waitForFunction(value => document.body.innerText.includes(value), { polling: 50 }, text);
const clickAction = async (page, label, selector = 'a,button') => {
    await page.waitForFunction((label, selector) => [...document.querySelectorAll(selector)]
        .some(el => el.textContent.trim() === label && !el.disabled), { polling: 50 }, label, selector);
    await page.$$eval(selector, (items, label) => items.find(el => el.textContent.trim() === label && !el.disabled).click(), label);
};
const sourceInput = 'label:has(select option[value="active"]) select';
const requests = page => page.evaluate(() => window.requests);
async function chooseOfficialEdition(page) {
    await page.waitForSelector(sourceInput);
    assert.equal(await page.$eval(sourceInput, select => select.value), 'active');
    await page.select(sourceInput, source);
    await clickAction(page, 'Review 4M edition');
}
async function reviewEdition(page) {
    await chooseOfficialEdition(page);
    await waitText(page, 'Edition ready to confirm');
}

test('Tournament Manager reviews the official 4M edition and publishes the same platform draw', async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, jsx: 'automatic', bundle: true, write: false,
        format: 'iife', loader: { '.css': 'empty' }, define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'mock-supabase', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    async function withFixture(scenario, verify) {
        const page = await browser.newPage();
        const errors = [];
        try {
            page.setDefaultTimeout(8_000);
            page.on('pageerror', error => errors.push(error.message));
            await page.setRequestInterception(true);
            page.on('request', request => {
                if (request.url() === 'http://localhost/official-seeds') {
                    return request.respond({ contentType: 'text/html', body: '<div id="root"></div>' });
                }
                return request.abort();
            });
            await page.goto('http://localhost/official-seeds');
            await page.evaluate((fixture, scenario) => Object.assign(window, { fixture, scenario, requests: [] }),
                { eventId, divisionId, drawId, organisationId, reviewedAt, savedAt, source, reviewToken, registrationIds }, scenario);
            await page.addScriptTag({ content: outputFiles[0].text });
            await verify(page);
            assert.deepEqual(errors, []);
        } finally { await page.close(); }
    }

    await t.test('the selected edition controls the exact protected seed order through publication', () => withFixture('platform', async page => {
        await reviewEdition(page);
        await clickAction(page, 'Confirm seeds');
        await waitText(page, 'Confirmed edition');
        const findCall = async name => (await requests(page)).find(([rpc]) => rpc === name)?.[1];
        assert.deepEqual(await findCall('tm_review_native_sapa_seeding'), {
            p_event: eventId, p_division: divisionId, p_expected: 1, p_organisation: null, p_source: source,
        });
        const { p_configuration: config, ...confirmation } = await findCall('tm_confirm_native_sapa_seeding');
        assert.equal(config.ranking_source, source);
        assert.equal(config.seeded_team_count, 2);
        assert.deepEqual(confirmation, { p_event: eventId, p_division: divisionId, p_expected: 1, p_organisation: null,
            p_seeds: registrationIds, p_review_token: reviewToken });

        await clickAction(page, 'Draws');
        await clickAction(page, 'Generate draw preview');
        await clickAction(page, 'Save draft');
        await waitText(page, 'Saved draw: draft');
        const saved = await findCall('tm_save_draw');
        assert.equal(saved.p_event, eventId);
        assert.equal(saved.p_division, divisionId);
        assert.equal(saved.p_expected, 3);
        assert.deepEqual(saved.p_draw.entries.map(entry => [entry.source_registration_id, entry.seed_number, entry.seeding_value]),
            [[registrationIds[0], 1, 260], [registrationIds[1], 2, 100]]);
        await page.click('label:has(input[type="checkbox"]) input[type="checkbox"]');
        await clickAction(page, 'Publish draw');
        await waitText(page, 'Published · preparation locked');
        assert.deepEqual(await findCall('tm_publish_draw'), { p_event: eventId, p_draw: drawId, p_expected: savedAt });
        assert(!(await requests(page)).some(([name]) => name === 'tm_confirm'));
    }));

    await t.test('a stale edition locks the draft until it can be reviewed again', () => withFixture('stale', async page => {
        await reviewEdition(page);
        await clickAction(page, 'Confirm seeds');
        await waitText(page, 'The edition, player list or session changed.');
        await waitText(page, 'Refresh the tournament and review the 4M edition again before confirming.');
        assert.deepEqual((await requests(page)).filter(([rpc]) => !rpc.endsWith('snapshot')).map(([rpc]) => rpc),
            ['tm_review_native_sapa_seeding', 'tm_confirm_native_sapa_seeding']);
    }));

    await t.test('an older confirmed roster can be rechecked in Players for the exact division', () => withFixture('needs-player-review', async page => {
        await chooseOfficialEdition(page);
        await waitText(page, 'Confirm the player list again so the 4M edition uses the current entries and licence checks.');
        assert(!(await requests(page)).some(([rpc]) => rpc.startsWith('tm_confirm')));
        await clickAction(page, 'Review player list', '[aria-label="SAPA Main edition review"] button');
        await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=players"][href*="division=' + divisionId + '"]');
        await clickAction(page, 'Confirm player list');
        await waitText(page, 'Player list confirmed');
        assert.deepEqual((await requests(page)).find(([rpc]) => rpc === 'tm_confirm')?.[1], {
            p_event: eventId, p_division: divisionId, p_expected: 1, p_kind: 'players',
            p_payload: { excluded: [], exceptions: {}, seeds: [] },
        });
        await clickAction(page, 'Divisions', '.tm-tabs a');
        await reviewEdition(page);
        await clickAction(page, 'Confirm seeds');
        await waitText(page, 'Confirmed edition');
        assert.equal((await requests(page)).find(([rpc]) => rpc === 'tm_confirm_native_sapa_seeding')?.[1].p_expected, 2);
    }));

    await t.test('the organisation portal keeps the reviewed edition scoped to its own host', () => withFixture('organiser', async page => {
        await reviewEdition(page);
        await clickAction(page, 'Confirm seeds');
        await waitText(page, 'Confirmed edition');
        assert.deepEqual((await requests(page)).filter(([rpc]) => rpc.endsWith('native_sapa_seeding'))
            .map(([rpc, args]) => [rpc, args.p_organisation, args.p_event, args.p_division]),
        ['tm_review_native_sapa_seeding', 'tm_confirm_native_sapa_seeding'].map(rpc => [rpc, organisationId, eventId, divisionId]));
    }));
});
