import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

const scenario = window.scenario;
const eventId = 17;
const divisionId = 'open-doubles';
const drawId = 'published-draw';
const organisationId = 'approved-host';
const organiser = ['organiser', 'outside'].includes(scenario);
const impersonating = scenario.startsWith('impersonated-');
const scopeId = scenario === 'outside' ? 'org:outside' : organiser || impersonating ? 'org:' + organisationId : 'all';
const user = { id: 'fictional-operator' };
const session = { user, access_token: 'fake.' + btoa(JSON.stringify({ session_id: 'current-session' })) + '.fake' };
const stamp = '2035-06-19T10:00:00Z';
const draw = { id: drawId, event_id: eventId, division_id: divisionId, draw_kind: 'main',
    format: scenario === 'rotation' ? 'americano' : scenario === 'impersonated-score' ? 'group_only' : 'knockout', status: 'published',
    updated_at: stamp, generated_at: stamp, published_at: stamp, scoring_rules: {
        preparation_revision: scenario === 'legacy' ? null : 8, ranking_source: 'active',
        ...(scenario === 'impersonated-score' ? { sets_to_win: 1 } : {}),
    } };
const registrations = [
    { id: 'reg-one', full_name: 'Avery Fixture', email: 'avery@example.test', partner_name: 'Drew Fixture', partner_email: 'drew@example.test' },
    { id: 'reg-two', full_name: 'Toni Fixture', email: 'toni@example.test', partner_name: 'Casey Fixture', partner_email: 'casey@example.test' },
].map(row => ({ ...row, division_id: divisionId, status: 'registered', payment_status: 'paid' }));
const confirmation = {
    revision: 8, division_id: divisionId, players_confirmed_at: stamp, format_confirmed_at: stamp, seeds_confirmed_at: stamp,
    players_valid: true, seeds_valid: true, configuration: { format: 'knockout', ranking_source: 'active' },
    review: { excluded: [], exceptions: {}, seeds: registrations.map(row => row.id) },
};
const matches = [
    { id: 'match-one', draw_id: drawId, stage: scenario === 'impersonated-score' ? 'group' : 'knockout',
        status: scenario === 'started' ? 'in_progress' : scenario === 'impersonated-score' ? 'pending' : 'scheduled',
        round_number: 1, entry_one_id: 'pair-a', entry_two_id: 'pair-b', updated_at: stamp },
    { id: 'match-bye', draw_id: drawId, stage: 'knockout', status: 'walkover', result_type: 'walkover',
        round_number: 1, bracket_position: 2, entry_one_id: 'pair-a',
        entry_two_id: scenario === 'real-walkover' ? 'pair-b' : null, winner_entry_id: 'pair-a', updated_at: stamp },
];
const projected = ['delegated-platform', 'projection-without-marker'].includes(scenario);
const event = { id: eventId, event_name: 'Fictional nationals rehearsal', start_date: '2035-06-19', end_date: '2035-06-21' };
const snapshot = {
    event: projected ? event : { ...event, is_manual: true, is_visible: scenario !== 'private',
        sanction_status: 'approved', organisation_id: scenario === 'impersonated-host-mismatch' ? 'another-host' : organisationId,
        event_status: 'active' },
    divisions: [{ id: divisionId, name: "Men's Open", is_active: true, license_required: false }],
    draws: [draw, ...(scenario === 'linked' ? [{ ...draw, id: 'linked-plate', draw_kind: 'silver' }] : [])],
    entries: [{ id:'pair-a', draw_id: drawId, team_name:'Fictional Pair A' }, { id:'pair-b', draw_id: drawId, team_name:'Fictional Pair B' }],
    matches, registrations, confirmations: [confirmation], finalisations: scenario === 'finalised' ? [{ division_id: divisionId }] : [],
    capabilities: ['draws', 'players', 'seeds', 'results', ...(!organiser && scenario !== 'scorer' ? ['corrections'] : []),
        ...(impersonating ? ['access', 'finance'] : [])],
    players: [], sets: scenario === 'scores' ? [{ match_id: 'match-one', set_number: 1 }] : [],
    standings: [], settings: {}, playDays: [],
    ...(scenario === 'projection-without-marker' ? {} : { tournamentFinish: { finishedAt: null } }),
    schedule: { revision: 4, published_revision: 3, assignments: {}, status: 'published' },
    ...(organiser ? { organisationId, hostDrawPreparation: true, hostSchedule: true } : {}),
};
const reviewed = { eventId: '17', drawId, matchCount: 2, bookingCount: 2, publishedBookingCount: 1 };
const mock = {
    auth: {
        getUser: async () => ({ data: { user } }),
        getClaims: async () => ({ data: { claims: { sub: user.id, role: 'authenticated',
            session_id: window.changedSession ? 'different-session' : 'current-session' } } }),
    },
    from(table) {
        if (!impersonating || table !== 'calendar') throw Error('Unexpected fixture table: ' + table);
        const filters = {};
        const request = {
            select: () => request,
            eq(column, value) { filters[column] = value; return request; },
            abortSignal: () => request,
            async maybeSingle() {
                window.scopeReads.push(filters);
                const matches = String(filters.id) === String(eventId) && filters.organisation_id === organisationId;
                return { data: matches ? { id: eventId, is_manual: true, cancelled_at: null, event_status: 'active' } : null };
            },
        };
        return request;
    },
    async rpc(name, args) {
        window.calls.push([name, args]);
        if (name === 'tm_snapshot' || name === 'tm_host_schedule') return { data: structuredClone(snapshot) };
        if (scenario === 'impersonated-score' && name === 'tm_record_reviewed_result') {
            const updatedAt = '2035-06-19T10:15:00Z';
            snapshot.matches = [{ ...matches[0], status: 'completed', winner_entry_id: 'pair-a', result_type: 'played',
                result_summary: [1, 0], updated_at: updatedAt }, matches[1]];
            snapshot.sets = [{ match_id: 'match-one', set_number: 1, entry_one_games: 6, entry_two_games: 3 }];
            return { data: { eventId: '17', drawId, matchId: 'match-one', status: 'completed', winnerEntryId: 'pair-a', updatedAt } };
        }
        if (name === 'tm_review_unstarted_draw_reopening') {
            if (scenario === 'old-backend') return { error: { code: 'PGRST202' } };
            if (scenario === 'server-denied') return { error: { code: '42501', message: 'Current event corrections access is required.' } };
            if (scenario === 'wrong-review') return { data: { ...reviewed, drawId: 'unrelated-draw', reviewToken: 'e'.repeat(64) } };
            return { data: { ...reviewed, reviewToken: 'e'.repeat(64) } };
        }
        if (name === 'tm_reopen_unstarted_draw') {
            if (scenario === 'stale') return { error: { code: '40001', message: 'The draw or its bookings changed after review.' } };
            if (scenario === 'wrong-receipt') return { data: { ...reviewed, publishedBookingCount: 2, reopened: true } };
            snapshot.draws = [{ ...draw, status: 'draft', published_at: null, updated_at: '2035-06-19T10:15:00Z' }];
            snapshot.confirmations = [{ ...confirmation, revision: 9 }];
            snapshot.schedule = { ...snapshot.schedule, revision: 5, published_revision: 5 };
            return { data: { ...reviewed, reopened: true } };
        }
        throw Error('Unexpected fixture request: ' + name);
    },
};
const route = (organiser || impersonating ? '/admin/event?event=17&action=host-draw' : '/admin/tournaments?event=17') + '&workspace=draws&division=' + divisionId;
const impersonatedEvent = impersonating ? {
    id: eventId, organisationId,
    async checkAccess(signal) {
        window.accessChecks += 1;
        if (signal?.aborted || window.impersonationExpired) throw new Error('The host access changed.');
    },
} : undefined;
createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[route]}>
    <TournamentWorkspace client={mock} session={session} scopeId={scopeId}
        hostEvent={organiser ? { id: eventId, organisationId } : undefined} impersonatedEvent={impersonatedEvent}
        returnHref={organiser || impersonating ? '/event' : undefined} />
</MemoryRouter>);
`;

const recovery = 'section[aria-label="Reopen published draw"]';
const form = recovery + ' form';
const guidance = 'section[aria-label="Correct the reopened draw"]';
const reviewCall = organisation => ['tm_review_unstarted_draw_reopening', { p_event: 17, p_draw: 'published-draw', p_organisation: organisation }];
const recoveryCalls = page => page.evaluate(() => window.calls.filter(([name]) => name.includes('unstarted_draw')));
const snapshotCalls = page => page.evaluate(() => window.calls
    .filter(([name]) => ['tm_snapshot', 'tm_host_schedule', 'tm_host_draw_preparation'].includes(name))
    .map(([name, args]) => [name, Number(args.p_event)]));
const contains = (page, selector, value) => page.waitForFunction((selector, value) => document.querySelector(selector)?.textContent.includes(value),
    { polling: 50 }, selector, value);
const action = async (page, label, selector = 'button') => {
    await page.waitForFunction((selector, label) => [...document.querySelectorAll(selector)]
        .some(button => button.textContent.trim() === label && !button.disabled), { polling: 50 }, selector, label);
    await page.$$eval(selector, (buttons, label) => buttons.find(button => button.textContent.trim() === label && !button.disabled).click(), label);
};

test('Tournament Manager reviews and reopens an unstarted draw by exact event and booking state', async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
        jsx: 'automatic', bundle: true, write: false, format: 'iife', loader: { '.css': 'empty' },
        define: { 'import.meta.env': '{}' },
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
            await page.setViewport({ width: 390, height: 844 });
            page.setDefaultTimeout(8000);
            page.on('pageerror', error => errors.push(error.message));
            await page.setRequestInterception(true);
            page.on('request', request => request.url() === 'http://localhost/review-published-draw'
                ? request.respond({ contentType: 'text/html', body: '<div id="root"></div>' }) : request.abort());
            await page.goto('http://localhost/review-published-draw');
            await page.evaluate(scenario => Object.assign(window, { scenario, calls: [], scopeReads: [], accessChecks: 0 }), scenario);
            await page.addScriptTag({ content: outputFiles[0].text });
            if (scenario === 'outside') await contains(page, '[role="alert"]', 'authorised organisation workspace');
            else if (scenario === 'impersonated-host-mismatch') await page.waitForSelector('[role="alert"]');
            else {
                await contains(page, 'h1', 'Fictional nationals rehearsal');
                await contains(page, '[aria-label="Draw setup summary"]', 'Tournament format');
            }
            await verify(page);
            assert.deepEqual(errors, []);
        } finally { await page.close(); }
    }

    await t.test('an approved organiser reviews counts, gives a reason and generates a fresh preview', () => withFixture('organiser', async page => {
        assert.deepEqual(await recoveryCalls(page), []);
        assert.deepEqual(await snapshotCalls(page), [['tm_host_schedule', 17]]);
        await action(page, 'Review draw reopening');
        await contains(page, form, 'Matches in this draw · 2');
        await contains(page, form, 'Court bookings to clear · 2');
        await contains(page, form, 'Published bookings included · 1');
        await page.waitForFunction(() => document.activeElement?.textContent === 'Review draw and court bookings', { polling: 50 });
        assert.equal(await page.$eval(form + ' button[type="submit"]', button => button.disabled), true);
        await action(page, 'Cancel review');
        await page.waitForFunction(() => document.activeElement?.textContent === 'Review draw reopening', { polling: 50 });
        assert.deepEqual(await recoveryCalls(page), [reviewCall('approved-host')]);

        await action(page, 'Review draw reopening');
        await page.locator(form + ' textarea').fill('  The wrong seed order was published.  ');
        await action(page, 'Reopen as draft');
        await contains(page, '[role="status"]', 'Draw reopened as a private draft.');
        await contains(page, guidance, 'Rebuild the affected court bookings');
        assert.deepEqual(await recoveryCalls(page), [reviewCall('approved-host'), reviewCall('approved-host'),
            ['tm_reopen_unstarted_draw', { p_event: 17, p_draw: 'published-draw', p_organisation: 'approved-host',
                p_token: 'e'.repeat(64), p_reason: 'The wrong seed order was published.' }]]);
        assert.equal(await page.$(recovery), null);
        await action(page, 'Review format and seeds', guidance + ' button');
        await page.waitForSelector('.tm-tabs [aria-current="page"][href*="workspace=divisions"][href*="division=open-doubles"]');
        await action(page, 'Draws', '.tm-tabs a');
        assert.equal(await page.$$eval('button', buttons => buttons.some(button => button.textContent.trim() === 'Publish draw')), false);
        await action(page, 'Regenerate draw preview');
        await contains(page, 'body', 'Save draft');
    }));

    await t.test('delegated platform staff can reopen from a projected event snapshot', () => withFixture('delegated-platform', async page => {
        await action(page, 'Review draw reopening');
        await contains(page, form, 'Published bookings included · 1');
        await page.locator(form + ' textarea').fill('Correct the opening seeds.');
        await action(page, 'Reopen as draft');
        await contains(page, guidance, 'Correct the reopened draw');
        assert.deepEqual(await recoveryCalls(page), [reviewCall(null),
            ['tm_reopen_unstarted_draw', { p_event: 17, p_draw: 'published-draw', p_organisation: null,
                p_token: 'e'.repeat(64), p_reason: 'Correct the opening seeds.' }]]);
    }));

    await t.test('an impersonated host event uses scoped platform draw operations', () => withFixture('impersonated-platform', async page => {
        assert.deepEqual(await snapshotCalls(page), [['tm_snapshot', 17]]);
        const tabs = await page.$$eval('.tm-tabs a', links => links.map(link => link.textContent.trim()));
        assert.ok(!tabs.includes('Access') && !tabs.includes('Finances'));
        const back = await page.$eval('.tm-back', link => ({ label: link.textContent.trim(), href: link.getAttribute('href') }));
        assert.deepEqual(back, { label: 'Back to event draws', href: '/event' });

        await action(page, 'Review draw reopening');
        await page.locator(form + ' textarea').fill('Correct the opening seeds.');
        await action(page, 'Reopen as draft');
        await contains(page, guidance, 'Correct the reopened draw');
        assert.deepEqual(await recoveryCalls(page), [reviewCall(null),
            ['tm_reopen_unstarted_draw', { p_event: 17, p_draw: 'published-draw', p_organisation: null,
                p_token: 'e'.repeat(64), p_reason: 'Correct the opening seeds.' }]]);
        assert.ok(await page.evaluate(() => window.accessChecks > 1 && window.scopeReads.length > 0
            && window.scopeReads.every(filters => String(filters.id) === '17' && filters.organisation_id === 'approved-host')));
    }));

    await t.test('an impersonated workspace rejects a platform snapshot for another host', () => withFixture('impersonated-host-mismatch', async page => {
        assert.deepEqual(await snapshotCalls(page), [['tm_snapshot', 17]]);
        assert.equal(await page.$('.tm-tabs'), null);
        assert.deepEqual(await recoveryCalls(page), []);
    }));

    await t.test('an impersonated host event reviews and saves a score in Results', () => withFixture('impersonated-score', async page => {
        await action(page, 'Results', '.tm-tabs a');
        await action(page, 'Find match');
        await action(page, 'Enter result');
        const scoreFields = 'dialog[open] fieldset > .ap-native-match-score-pair:first-of-type';
        await page.locator(scoreFields + ' label:nth-child(1) input').fill('6');
        await page.locator(scoreFields + ' label:nth-child(2) input').fill('3');
        await action(page, 'Review result', 'dialog[open] button');
        await contains(page, 'dialog[open] h2', 'Review match result');
        await action(page, 'Save reviewed score', 'dialog[open] button');
        await contains(page, '.tm-body > [role="status"]', 'Result saved');
        await contains(page, '.tm-allocation-banner', 'Payouts and ranking points will be allocated');
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name.includes('record_'))), [[
            'tm_record_reviewed_result', { p_event: 17, p_draw: 'published-draw', p_match: 'match-one',
                p_expected_draw: '2035-06-19T10:00:00Z', p_expected_match: '2035-06-19T10:00:00Z',
                p_result: { kind: 'played', winner: 'pair-a', summary: [1, 0],
                    sets: [{ games: [6, 3], tiebreak: null, duration: null, match_tiebreak: false }] } },
        ]]);
    }));

    await t.test('expired impersonation access blocks the next draw request', () => withFixture('impersonated-expired', async page => {
        await page.evaluate(() => { window.impersonationExpired = true; });
        await action(page, 'Review draw reopening');
        await contains(page, recovery + ' [role="alert"]', 'The host access changed.');
        assert.equal(await page.$(form), null);
        assert.deepEqual(await recoveryCalls(page), []);
    }));

    await t.test('platform corrections use a null organisation and stale reviews cannot advance', () => withFixture('stale', async page => {
        await action(page, 'Review draw reopening');
        await page.locator(form + ' textarea').fill('Correct the entrant list.');
        await action(page, 'Reopen as draft');
        await contains(page, 'body', 'The draw or its bookings changed after review.');
        assert.equal(await page.$(guidance), null);
        assert.deepEqual(await recoveryCalls(page), [reviewCall(null),
            ['tm_reopen_unstarted_draw', { p_event: 17, p_draw: 'published-draw', p_organisation: null,
                p_token: 'e'.repeat(64), p_reason: 'Correct the entrant list.' }]]);
    }));

    await t.test('scope, play, linked plates, finalised divisions and unrelated formats suppress recovery', async () => {
        for (const scenario of ['scorer', 'outside', 'started', 'scores', 'real-walkover', 'linked', 'finalised', 'rotation', 'legacy', 'private', 'projection-without-marker']) {
            await withFixture(scenario, async page => {
                assert.equal(await page.$(recovery), null, scenario);
                assert.deepEqual(await recoveryCalls(page), [], scenario);
            });
        }
    });

    await t.test('server denial, stale session and bad review receipts remain read only', async () => {
        for (const [scenario, error] of [
            ['server-denied', 'Current event corrections access is required.'],
            ['old-backend', 'Reviewed draw reopening is unavailable on this connection.'],
            ['wrong-review', 'The reopening response did not match this draw and its reviewed bookings.'],
            ['changed-session', 'Tournament context changed.'],
        ]) {
            await withFixture(scenario, async page => {
                if (scenario === 'changed-session') await page.evaluate(() => { window.changedSession = true; });
                await action(page, 'Review draw reopening');
                await contains(page, recovery + ' [role="alert"]', error);
                assert.equal(await page.$(form), null, scenario);
                assert.deepEqual(await recoveryCalls(page), scenario === 'changed-session' ? [] : [reviewCall(null)], scenario);
            });
        }
    });

    await t.test('a mismatched confirmation receipt never reports success', () => withFixture('wrong-receipt', async page => {
        await action(page, 'Review draw reopening');
        await page.locator(form + ' textarea').fill('Correct the entrant list.');
        await action(page, 'Reopen as draft');
        await contains(page, 'body', 'The reopening response did not match this draw and its reviewed bookings.');
        assert.equal(await page.$(guidance), null);
        assert.equal((await recoveryCalls(page)).length, 2);
    }));
});
