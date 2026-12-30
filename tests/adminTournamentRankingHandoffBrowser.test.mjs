import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';

const actor = { id: 'fictional-operator', email: 'fictional-operator@example.test' };
const sessionId = 'fixture-tournament-session';
const eventId = 899123457;
const organisationId = '20999999-0000-4000-8000-000000000001';
const divisionId = '20999999-0000-4000-8000-000000000002';
const drawId = '20999999-0000-4000-8000-000000000003';
const isHost = window.testRole === 'organiser';
const isPlatform = window.testRole === 'platform';
const finishedAt = '2026-12-09T14:12:01.000013Z';
const event = { id: eventId, organisation_id: organisationId, event_name: 'Fictional ranking tournament',
    is_manual: true, is_visible: true, sapa_status: 'Gold', registration_access: 'public',
    start_date: '2026-12-09', end_date: '2026-12-09', event_status: 'finished' };
const division = { id: divisionId, name: 'Men Open', is_active: true };
const draw = { id: drawId, event_id: eventId, division_id: divisionId, draw_kind: 'main', format: 'knockout',
    status: 'completed' };
const snapshot = { event, divisions: [division], draws: [draw], matches: [], entries: [], sets: [],
    standings: [], confirmations: [], audit: [], players: [], registrations: [], playDays: [], settings: {},
    finalisations: [{ division_id: divisionId, valid: true, fingerprint: 'f'.repeat(32) }],
    tournamentFinish: { finishedAt }, hostDrawPreparation: isHost, organisationId,
    capabilities: isHost ? ['draws'] : isPlatform ? ['results','corrections'] : ['results'] };
if (window.flowPhase) {
    const phase = window.flowPhase;
    Object.assign(snapshot, {
        hostSchedule: phase !== 'legacy',
        capabilities: [
            'host_players_review', 'seeds', 'draws', ...(phase === 'legacy' ? [] : ['host_schedule_settings', 'schedule']),
        ],
        playDays: phase === 'setup' ? [] : [{ play_date: '2026-12-09', is_active: true,
            start_time: '09:00:00', end_time: '16:00:00', courts_count: 2 }],
        settings: {},
        registrations: phase === 'players' ? [] : [{ id: 'registration-one', division_id: divisionId,
            full_name: 'Fictional Player', email: 'fictional@example.test', status: 'registered', payment_status: 'comped' }],
        players: [],
        draws: ['private-schedule', 'publish-draw'].includes(phase) ? [{ ...draw, status: 'draft' }]
            : ['publish-schedule', 'live', 'finalise', 'finish', 'private-event', 'finished'].includes(phase)
                ? [{ ...draw, status: phase === 'live' ? 'published' : draw.status }] : [],
        schedule: ['publish-draw', 'publish-schedule', 'live', 'finalise', 'finish', 'private-event', 'finished'].includes(phase)
            ? { status: ['publish-draw', 'publish-schedule', 'private-event'].includes(phase) ? 'draft' : 'published',
                revision: 1, assignments: {} } : null,
        confirmations: !['empty', 'setup', 'players', 'legacy'].includes(phase) ? [{
            division_id: divisionId, players_confirmed_at: finishedAt, players_valid: true,
            ...(phase !== 'format' && { format_confirmed_at: finishedAt, seeds_confirmed_at: finishedAt, seeds_valid: true }),
        }] : [],
        finalisations: ['finish', 'finished'].includes(phase) ? snapshot.finalisations : [],
        matches: ['finalise', 'finish', 'finished'].includes(phase) ? [{ id: 'match-one', draw_id: draw.id,
            entry_one_id: 'one', entry_two_id: 'two', stage: 'knockout', status: 'completed' }] : [],
        tournamentFinish: { finishedAt: phase === 'finished' ? finishedAt : null },
        privateSchedulePlanning: ['private-schedule', 'publish-draw'].includes(phase),
        privateScheduleBlockers: [],
    });
    if (window.groupPreview) {
        // Puppeteer's about:blank fixture is not a secure browser context.
        let sequence = 0;
        if (!crypto.randomUUID) crypto.randomUUID = () => 'fixture-' + ++sequence;
        Object.assign(snapshot.draws[0], { format: 'group_knockout', group_count: 2, advancers_per_group: 4 });
        snapshot.registrations = Array.from({length: 8}, (_, i) => ({
            id: 'registration-' + i, division_id: divisionId, full_name: 'Team ' + i, email: 't' + i + '@example.test',
            partner_name: 'Partner ' + i, partner_email: 'p' + i + '@example.test', payment_status: 'paid',
        }));
    }
    if (window.staleDraw) {
        snapshot.draws[0].scoring_rules = { preparation_revision: 2 };
        snapshot.confirmations[0].revision = 3;
        snapshot.privateScheduleBlockers = [{ divisionId, reason: 'refresh-draft' }];
    }
    if (phase === 'finished' && window.finishedKnockout) {
        // The draw alone still qualifies for a Silver plate. Finishing the event hides this optional setup.
        Object.assign(snapshot.draws[0], { updated_at: finishedAt, scoring_rules: { plate_mode: 'none' } });
        snapshot.entries = [
            ['Kai Jacobs', 'Luke Naidoo'], ['Liam Mokoena', 'Evan Daniels'],
            ['Ben Smith', 'Sam Adams'], ['Noah Petersen', 'Leo Williams'],
        ].map(([first, second], index) => ({
            id: 'pair-' + (index + 1), draw_id: drawId, team_name: first + ' / ' + second,
            player_one_name: first, player_two_name: second, player_one_id: 101 + index * 2, player_two_id: 102 + index * 2,
        }));
        const semifinal = { draw_id: drawId, stage: 'knockout', round_number: 1, round_code: 'semifinal',
            round_label: 'Semi-final', winner_to_match_id: 'final' };
        snapshot.matches = [
            { ...semifinal, id: 'semi-one', bracket_position: 1, winner_to_slot: 1, entry_one_id: 'pair-1',
                entry_two_id: 'pair-2', winner_entry_id: 'pair-1', status: 'walkover', result_type: 'walkover' },
            { ...semifinal, id: 'semi-two', bracket_position: 2, winner_to_slot: 2, entry_one_id: 'pair-3',
                entry_two_id: 'pair-4', winner_entry_id: 'pair-4', status: 'completed', result_type: 'played', result_summary: [1, 2], court_name: 'Court 2' },
            { id: 'final', draw_id: drawId, stage: 'knockout', round_number: 2, round_code: 'final', round_label: 'Final',
                bracket_position: 1, entry_one_id: 'pair-1', entry_two_id: 'pair-4', winner_entry_id: 'pair-4',
                status: 'walkover', result_type: 'withdrawal', result_summary: null, court_name: 'Court 2' },
        ];
    }
    if (window.missingDraftProfile) {
        division.ranking_tier_id = '20999999-0000-4000-8000-000000000009';
        snapshot.entries = [{ id: 'entry-one', draw_id: draw.id, player_one_id: 101,
            player_one_name: 'Linked Fixture Player', player_two_name: 'Unlinked Fixture Player' }];
    }
    if (phase === 'empty') snapshot.divisions = [];
    if (phase === 'live') {
        window.resolveLastMatch = () => {
            snapshot.matches = [{ id: 'match-one', draw_id: draw.id, entry_one_id: 'one', entry_two_id: 'two',
                stage: 'knockout', status: 'completed' }];
        };
    }
    event.event_status = phase === 'finished' ? 'finished' : 'active';
    event.is_visible = phase !== 'private-event';
}
if (window.quickConfirmation) {
    Object.assign(event, { is_quick_event: true, event_status: 'active' });
    snapshot.matches = [{ id: 'final', draw_id: drawId, entry_one_id: 'one', entry_two_id: 'two', stage: 'knockout',
        status: 'completed', result_type: 'played', winner_entry_id: 'one', loser_entry_id: 'two', result_summary: [1, 0],
        round_code: 'r1', round_label: 'Final', round_number: 1, bracket_position: 1 }];
    snapshot.entries = [{ id: 'one', team_name: 'Pair A' }, { id: 'two', team_name: 'Pair B' }];
    snapshot.finalisations = [];
    snapshot.draws = [{ ...draw, status: 'published' }];
    if (isHost || window.quickConfirmation === 'legacy') delete snapshot.tournamentFinish;
    else snapshot.tournamentFinish = { finishedAt: null };
}
if (window.rankingSetupScenario) {
    const rankingTierId = '20999999-0000-4000-8000-000000000009';
    const missing = ['missing', 'unranked'].includes(window.rankingSetupScenario);
    event.event_status = 'active';
    event.sapa_status = window.rankingSetupScenario === 'unranked' ? '' : 'Gold';
    snapshot.tournamentFinish = { finishedAt: null };
    snapshot.draws = window.rankingSetupScenario === 'rotation' ? [{ ...draw, format: 'americano', status: 'draft' }] : [];
    Object.assign(division, { ranking_tier_id: missing || window.rankingSetupScenario === 'rotation' ? null : rankingTierId,
        ranking_category: missing ? 1 : window.rankingSetupScenario === 'rotation' ? null : 2 });
    if (missing) snapshot.divisions.push(
        { id: 'late-category', name: 'Ladies Open', ranking_tier_id: rankingTierId, ranking_category: null },
        { id: 'ready-pair', name: 'Mixed Open', ranking_tier_id: rankingTierId, ranking_category: 2 },
        { id: 'cancelled-pair', name: 'Cancelled Open', cancelled_at: finishedAt, ranking_tier_id: null, ranking_category: null },
    );
    if (isPlatform) snapshot.capabilities.push('settings', 'seeds');
}
const session = { user: actor, access_token: 'fake.' + btoa(JSON.stringify({ session_id: sessionId })) + '.fake' };
const reviewToken = '20999999-0000-4000-8000-000000000004';
const awardIdentity = { version: 1, eventId: String(eventId), divisionId, drawId, reviewToken };
const player = { id: '101', name: 'Player One' };
const rule = { round_code: 'win', round_label: 'Winner', points: 900 };
let awarded = false;
const reply = data => Object.assign(Promise.resolve({ data }), { abortSignal: () => Promise.resolve({ data }) });
const client = {
    from(table) {
        if (!isPlatform || table !== 'calendar') throw new Error('Unexpected table request');
        const query = {
            select: () => query, abortSignal: () => query, single: () => reply(event),
            eq(field, value) {
                if (field !== 'id' || value !== eventId) throw new Error('Unexpected award event');
                return query;
            },
        };
        return query;
    },
    auth: {
        getUser: async () => ({ data: { user: actor } }),
        getClaims: async () => ({ data: { claims: { sub: actor.id, session_id: sessionId, role: 'authenticated' } } }),
    },
    rpc(name, args) {
        window.calls.push([name, args]);
        if (name === 'tm_host_schedule' || name === 'tm_snapshot') return { data: structuredClone(snapshot) };
        if (window.quickConfirmation) {
            const scope = { eventId: String(eventId), organisationId: isHost ? organisationId : null };
            const fingerprint = 'e'.repeat(32);
            const token = 'b'.repeat(64);
            if (name === 'tm_review_tournament_finish' || name === 'tm_finish_reviewed_tournament') {
                if (window.quickConfirmation === 'legacy') return { error: { code: '42501', message: 'Choose the exact public 4M tournament' } };
                const finalised = snapshot.finalisations.length > 0;
                if (name === 'tm_finish_reviewed_tournament') {
                    if (!finalised || args.p_expected !== token) throw Error('Finish without review');
                    if (isPlatform) snapshot.tournamentFinish = { finishedAt };
                    window.confirmedFinish = true;
                }
                const state = window.confirmedFinish ? 'finished' : finalised ? 'ready' : 'needs-finalisation';
                return reply({ ...scope, state, finishedAt: window.confirmedFinish ? finishedAt : null, endDate: event.end_date,
                    divisions: [{ divisionId, name: division.name, finalised }],
                    reviewToken: state === 'ready' || name === 'tm_finish_reviewed_tournament' ? token : null });
            }
            if (['tm_host_division_finalisation', 'tm_review_division_finalisation', 'tm_finalise_reviewed_division'].includes(name)) {
                if (args.p_division !== divisionId || (isHost && args.p_organisation !== organisationId)) throw Error('Wrong division');
                if (args.p_expected) {
                    if (args.p_expected !== fingerprint) throw Error('Wrong review');
                    snapshot.finalisations = [{ division_id: divisionId, valid: true, fingerprint }];
                    snapshot.draws[0].status = 'completed';
                }
                return reply({ ...scope, divisionId, fingerprint });
            }
        }
        if (name === 'tm_list_events') return { data: [] };
        if (name === 'list_admin_rankings_handoffs' && isPlatform) return { data: { rows: [], nextCursor: null } };
        if (isPlatform && ['account_is_active', 'is_super_admin', 'can_manage_event'].includes(name)) return reply(true);
        if (isPlatform && name === 'review_admin_native_ranking_awards') return reply({
            ...awardIdentity, state: 'ready', issue: null, existing: [], expiresAt: '2036-01-01T12:00:00Z',
            rows: [{ entry_id: 'one', entry: { id: 'one', team_name: 'Fixture Pair' }, players: [player],
                placement: '1st', roundCode: 'win', selectedRoundCode: 'win', requiresManualPlacement: false,
                pointsRule: rule, overrideRules: [] }],
        });
        if (isPlatform && name === 'confirm_admin_native_ranking_awards') {
            if (awarded) throw new Error('Duplicate confirmation');
            awarded = true;
            return reply({
                ...awardIdentity, confirmedAt: finishedAt, awardCount: 1,
                awards: [{ id: 'award-one', playerId: player.id, points: rule.points, roundCode: rule.round_code }],
            });
        }
        if (name === 'event_settlement_status' && (isHost || isPlatform)) {
            if (args.p_event_ids.length !== 1 || args.p_event_ids[0] !== eventId) throw new Error('Wrong event');
            return reply([{ event_id: eventId, stage: 'Complete', sapa: true, finished_at: finishedAt, days: 0,
                hold: awarded ? 'signoff' : 'rankings', draws: 1, matches: 3,
                ...(awarded && isPlatform ? { profile_awards: 1, review_key: 'checked' } : {}) }]);
        }
        if (name === 'tm_rankings_handoff_status' && (isHost || isPlatform)) {
            if (window.handoffMissing) return { error: { code: 'PGRST202' } };
            return { data: { eventId: String(eventId), rows: [{
                eventId: String(eventId), divisionId, drawId, eventName: event.event_name, divisionName: division.name,
                finishedAt, format: draw.format, state: awarded ? 'recorded' : window.pointsState,
            }] } };
        }
        if (name === 'get_event_points_sheet') return { data: { divisions: isPlatform && !awarded ? [] : [{
            name: division.name, rows: [{ position: 'Winner', points: 900,
                players: window.finishedKnockout ? ['Noah Petersen', 'Leo Williams'] : ['Player One'] }],
        }] } };
        throw new Error('Unexpected request: ' + name);
    },
};

createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[window.testRoute]}>
    <TournamentWorkspace client={client} session={session} scopeId={isHost ? 'org:' + organisationId : 'all'}
        hostEvent={isHost ? { id: eventId, organisationId } : undefined} returnHref="/event" canAwardRankingPoints={isPlatform}
        canBuildEvents={isPlatform && Boolean(window.rankingSetupScenario)}
        onEditEvent={(chosen, options) => { window.rankingEditorEvent = { id: chosen.id, ...options }; }} />
</MemoryRouter>);
`;

const testEventPath = '/admin/tournaments?event=899123457&workspace=results';
const waitForText = (page, text) => page.waitForFunction(text => document.body.innerText.includes(text), {}, text);
const click = (page, text) => page.evaluate(text => {
    const target = [...document.querySelectorAll('a,button')].find(node => node.innerText.trim() === text && !node.disabled);
    if (!target) throw new Error('Action unavailable: ' + text);
    target.click();
}, text);
const requests = page => page.evaluate(() => window.calls);

test('the compiled Tournament Manager puts the finished points handoff in the appropriate workspace', async t => {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, jsx: 'automatic',
        bundle: true, write: false, format: 'iife', loader: { '.css': 'empty' },
        define: { 'import.meta.env': '{}' },
        plugins: [{ name: 'mock-supabase', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({
                contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;',
            }));
        } }],
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    async function withRole(role, options, verify) {
        const page = await browser.newPage();
        try {
            page.setDefaultTimeout(6000);
            await page.setRequestInterception(true);
            page.on('request', request => request.abort().catch(() => {}));
            await page.setContent('<div id="root"></div>');
            await page.evaluate(config => Object.assign(window, config), {
                calls: [], testRole: role, testRoute: testEventPath, pointsState: 'awaiting_review', ...options,
            });
            await page.addScriptTag({ content: outputFiles[0].text });
            await verify(page);
        } finally { await page.close(); }
    }

    for (const role of ['organiser', 'platform']) {
        await t.test(role + ' confirms a Quick Event division and then its finish without editing the score', () =>
            withRole(role, { quickConfirmation: true }, async page => {
                await waitForText(page, 'Finalise division');
                const results = await page.$eval('.tm-results', el => el.innerText);
                assert.doesNotMatch(results, /Mark draw complete|Correct result/);
                assert.match(results, /Edit result/);
                await click(page, 'Finalise division');
                await page.waitForSelector('dialog[open] button[type=submit]:enabled');
                await click(page, 'Confirm finalisation');
                await waitForText(page, '1 of 1 division finalised');
                await click(page, 'Finish tournament');
                await waitForText(page, 'Confirming queues a thank-you email');
                assert.equal((await requests(page)).some(([name]) => name === 'tm_finish_reviewed_tournament'), false);
                await click(page, 'Confirm tournament finish');
                await page.waitForSelector('.tm-results-summary.is-finished');
                assert.match(await page.$eval('time[datetime="2026-12-16"]', time => time.parentElement.textContent),
                    /Payouts and ranking points will be allocated on Wednesday, 16 December 2026/);
                const seen = (await requests(page)).map(([name]) => name);
                assert.equal(seen.filter(name => name === 'tm_finish_reviewed_tournament').length, 1);
                assert.ok(seen.includes(role === 'organiser' ? 'tm_host_division_finalisation' : 'tm_finalise_reviewed_division'));
                assert.ok(!seen.some(name => /record_result|record_reviewed_result|confirm_admin_native_ranking_awards/.test(name)));
            }));
    }

    await t.test('older Quick Event backends do not show an unsupported platform finalisation action', () =>
        withRole('platform', { quickConfirmation: 'legacy' }, async page => {
            await waitForText(page, 'Edit result');
            assert.doesNotMatch(await page.$eval('.tm-results', el => el.innerText), /Finalise division|Finish tournament/);
        }));

    await t.test('setup shows exactly which divisions need ranking settings before play', async () => {
        const options = { rankingSetupScenario: 'missing', testRoute: testEventPath.replace('workspace=results', 'workspace=overview') };
        const section = 'section[aria-labelledby]:has(> div > h2)';
        for (const role of ['organiser', 'platform']) {
            await withRole(role, options, async page => {
                await waitForText(page, 'Review ranking points setup');
                const panel = await page.$$eval(section, sections => {
                    const notice = sections.find(s => s.querySelector('h2')?.textContent === 'Review ranking points setup');
                    return { text: notice.innerText, divisions: [...notice.querySelectorAll('li')].map(row =>
                        [...row.children].map(part => part.textContent)) };
                });
                assert.deepEqual(panel.divisions, [
                    ['Men Open', 'Missing ranking tier'],
                    ['Ladies Open', 'Missing ranking category'],
                ]);
                if (role === 'platform') {
                    await click(page, 'Set division ranking points');
                    assert.deepEqual(await page.evaluate(() => window.rankingEditorEvent), {
                        id: 899123457, section: 'Divisions', divisionId: '20999999-0000-4000-8000-000000000002',
                    });
                } else {
                    assert.match(panel.text, /Ask a platform admin to review these divisions before play/);
                    assert.doesNotMatch(panel.text, /Set division ranking points/);
                }
                assert(!(await requests(page)).some(([name]) => name.startsWith('review_admin_') || name.startsWith('confirm_admin_')));
            });
        }
        await withRole('organiser', { ...options, testRoute: options.testRoute.replace('workspace=overview', 'workspace=draws') },
            page => waitForText(page, 'Review ranking points setup'));
        for (const [role, scenario] of [['scorer', 'missing'], ['organiser', 'configured'], ['organiser', 'rotation'], ['organiser', 'unranked']]) {
            await withRole(role, { ...options, rankingSetupScenario: scenario }, async page => {
                await waitForText(page, 'Fictional ranking tournament');
                assert(!(await page.evaluate(() => document.body.innerText)).includes('Review ranking points setup'));
            });
        }
    });

    await t.test('organisers can swap complete pairs and see every group matchup before saving', async () => {
        await withRole('organiser', { flowPhase: 'private-schedule', groupPreview: true,
            testRoute: testEventPath.replace('workspace=results', 'workspace=draws') }, async page => {
            await waitForText(page, 'Regenerate draw preview');
            await click(page, 'Regenerate draw preview');
            const first = '[aria-label="Group A position 1"]';
            const last = '[aria-label="Group B position 4"]';
            await page.waitForFunction(selector => document.querySelector(selector) || document.querySelector('.tm-draw-layout [role="alert"]'), {}, first);
            assert.ok(await page.$(first), await page.$eval('.tm-draw-layout', panel => panel.innerText));
            const before = await page.$eval(first, select => select.value);
            const replacement = await page.$eval(last, select => select.value);
            await page.select(first, replacement);
            assert.equal(await page.$eval(last, select => select.value), before);
            assert.equal(await page.$eval(first, select => select.value), replacement);
            const games = await page.$$eval('.tm-draw-layout tbody tr', rows => rows.map(row => row.innerText));
            assert.equal(games.length, 12);
            assert.equal(games.filter(row => row.includes('Group B') && row.includes('Team 0 / Partner 0')).length, 3);
            assert.equal(await page.$('[aria-label="Publish draw"]'), null);
        });
    });

    await t.test('private setup shows the saved day, inactive-day requirement and stale draw action', async () => {
        await withRole('organiser', { flowPhase: 'private-schedule',
            testRoute: testEventPath.replace('workspace=results', 'workspace=details') }, async page => {
            await waitForText(page, 'Availability saved');
            await page.click('.tm-court-day input[type=checkbox]');
            await waitForText(page, 'Hours on inactive days are excluded');
            assert.equal(await page.$eval('.tm-court-day + div + [role="alert"] + .tm-actions button', button => button.disabled), true);
            await page.click('.tm-court-day input[type=checkbox]');
            await waitForText(page, 'Open court schedule');
        });
        await withRole('organiser', { flowPhase: 'private-schedule', staleDraw: true,
            testRoute: testEventPath.replace('workspace=results', 'workspace=draws') }, async page => {
            await waitForText(page, 'The setup changed after this draw was saved');
            assert.equal(await page.$('[aria-label="Publish draw"]'), null);
            assert.equal(await page.$('[aria-label="Send push notifications"]'), null);
        });
    });

    await t.test('the organiser sees a missing points profile before publishing a ranked draw', () =>
        withRole('organiser', { flowPhase: 'publish-draw', missingDraftProfile: true,
            testRoute: testEventPath.replace('workspace=results', 'workspace=draws') }, async page => {
            const warning = '1 player needs a 4M profile link before points can be awarded';
            await waitForText(page, warning);
            await page.evaluate(text => [...document.querySelectorAll('summary')]
                .find(node => node.textContent.trim() === text).click(), warning);
            await waitForText(page, 'Unlinked Fixture Player');
            assert.equal(await page.$eval('details[open].tm-notice ul', element => element.textContent.trim()), 'Unlinked Fixture Player');
            await click(page, 'Review player list');
            await page.waitForFunction(() => document.querySelector('.tm-tabs [aria-current="page"]')?.href.includes('workspace=players'));
            assert(!(await requests(page)).some(([name]) => name.includes('native_award_profile')));
        }));

    await t.test('organiser next steps follow the saved tournament from setup through results and finish', async t => {
        const overview = testEventPath.replace('workspace=results', 'workspace=overview');
        for (const [state, phase, title, workspace, divisionScoped] of [
            ['setup', 'Setup', 'Set playing days and courts', 'details'],
            ['players', 'Prepare', 'Prepare the player list', 'players', true],
            ['format', 'Prepare', 'Review format and seeding', 'divisions', true],
            ['draw', 'Prepare', 'Create the draw', 'draws', true],
            ['private-schedule', 'Schedule', 'Plan the court schedule', 'schedule'],
            ['publish-draw', 'Schedule', 'Review the private schedule', 'schedule'],
            ['publish-schedule', 'Schedule', 'Publish the court schedule', 'schedule'],
            ['live', 'Live', 'Run matches and enter scores', 'results'],
            ['finalise', 'Results', 'Finalise the divisions', 'results'],
            ['finish', 'Results', 'Finish the tournament', 'results'],
            ['finished', 'Complete', 'Tournament finished', 'results'],
        ]) {
            await t.test(state, () => withRole('organiser', { flowPhase: state, testRoute: overview }, async page => {
                const guide = '[aria-label="Tournament next step"]';
                await page.waitForSelector(guide + ' a');
                assert.equal(await page.$eval('[aria-current="step"]', step => step.textContent.replace(/^\s*\d+/, '').trim()), phase);
                assert.equal(await page.$eval(guide + ' h2', heading => heading.textContent.trim()), title);
                const destination = await page.$eval(guide + ' a', link => new URL(link.getAttribute('href'), 'https://fixture.example.test').search);
                assert.equal(new URLSearchParams(destination).get('event'), '899123457');
                assert.equal(new URLSearchParams(destination).get('workspace'), workspace);
                assert.equal(new URLSearchParams(destination).get('division') !== null, Boolean(divisionScoped));
                if (['players', 'finish', 'finished'].includes(state)) {
                    await page.$eval(guide + ' a', link => link.click());
                    await page.waitForFunction(workspace => document.querySelector('.tm-tabs [aria-current="page"]')?.href
                        && new URL(document.querySelector('.tm-tabs [aria-current="page"]').getAttribute('href'), 'https://fixture.example.test').searchParams.get('workspace') === workspace, {}, workspace);
                    assert.equal(await page.$(guide + ' a'), null);
                    if (state === 'finish') await waitForText(page, 'Tournament completion');
                    if (state === 'finished') await waitForText(page, 'Awaiting ranking review');
                }
            }));
        }
        await t.test('after the last match resolves the same Results page opens finalisation', () =>
            withRole('organiser', { flowPhase: 'live', testRoute: testEventPath }, async page => {
                await waitForText(page, 'Next up');
                assert.equal(await page.$('time[datetime="2026-12-16"]'), null);
                await page.evaluate(() => window.resolveLastMatch());
                await click(page, 'Refresh');
                await waitForText(page, 'Review & finalise divisions');
                await waitForText(page, 'Finalise the divisions');
                assert.equal(await page.$('[aria-label="Tournament next step"] a'), null);
                assert.match(await page.$eval('time[datetime="2026-12-16"]', time => time.textContent),
                    /Wednesday, 16 December 2026/);
                assert.equal(await page.$eval('.tm-allocation-banner', banner => banner.nextElementSibling.matches('.ap-tournament')), true);
                await click(page, 'Dismiss');
                await page.waitForSelector('.tm-allocation-banner', { hidden: true });
                await click(page, 'Refresh');
                await waitForText(page, 'Tournament refreshed');
                assert.equal(await page.$('.tm-allocation-banner'), null);
                await page.click('nav[aria-label="Tournament workspaces"] a[href*="workspace=overview"]');
                await page.waitForSelector('nav a[href*="workspace=overview"][aria-current="page"]');
                await page.click('nav[aria-label="Tournament workspaces"] a[href*="workspace=results"]');
                await page.waitForSelector('.tm-allocation-banner time[datetime="2026-12-16"]');
            }));
        await t.test('a direct player link shows the current step without a duplicate navigation action on mobile', () =>
            withRole('organiser', { flowPhase: 'players', testRoute: testEventPath.replace('workspace=results', 'workspace=players&division=20999999-0000-4000-8000-000000000002') }, async page => {
                await page.setViewport({ width: 390, height: 844 });
                await page.addStyleTag({ content: await readFile(new URL('../src/pages/admin-preview/tournament/TournamentWorkspace.css', import.meta.url), 'utf8') });
                await waitForText(page, 'Add entries or wait for players to register');
                assert.equal(await page.$('[aria-label="Tournament next step"] a'), null);
                assert.ok(await page.$eval('.tm-phases', bar => bar.scrollWidth <= bar.clientWidth));
                assert.ok(await page.$eval('.tm-host-next', card => card.getBoundingClientRect().right <= window.innerWidth));
            }));
        await t.test('a legacy organiser connection never links to unavailable scheduling or results', () =>
            withRole('organiser', { flowPhase: 'legacy', testRoute: overview }, async page => {
                await waitForText(page, 'Prepare the player list');
                const destinations = await page.$$eval('.tm-tabs a, [aria-label="Tournament next step"] a', links =>
                    links.map(link => new URL(link.getAttribute('href'), 'https://fixture.example.test').searchParams.get('workspace')));
                assert.ok(!destinations.some(target => ['details', 'schedule', 'results', 'finances', 'activity'].includes(target)));
            }));
        for (const [state, title] of [['empty', 'Add a division'], ['private-event', 'Make the event public']]) {
            await t.test(state + ' uses the existing Event Manager destination', () =>
                withRole('organiser', { flowPhase: state, testRoute: overview }, async page => {
                    await page.waitForSelector('.tm-host-next a');
                    assert.equal(await page.$eval('.tm-host-next h2', heading => heading.textContent.trim()), title);
                    assert.equal(await page.$eval('.tm-host-next a', link => link.getAttribute('href')), '/event');
                }));
        }
    });

    for (const width of [360, 1366]) {
        await t.test('finished organiser results show one read-only summary and published points at ' + width + 'px', () =>
            withRole('organiser', { flowPhase: 'finished', finishedKnockout: true, pointsState: 'recorded' }, async page => {
                await page.setViewport({ width, height: 800 });
                for (const file of ['TournamentWorkspace.css', 'Results.css']) {
                    const path = new URL('../src/pages/admin-preview/tournament/' + file, import.meta.url);
                    await page.addStyleTag({ content: await readFile(path, 'utf8') });
                }
                await page.waitForFunction(() => document.querySelector('.tm-results-summary')?.innerText.includes('Points recorded'));
                const summary = await page.evaluate(() => {
                    const card = document.querySelector('.tm-results-summary');
                    const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')].filter(node =>
                        node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'
                        && node.innerText.trim() === 'Tournament finished');
                    const bounds = card.getBoundingClientRect();
                    return {
                        finishedHeadings: headings.map(node => card.contains(node)),
                        text: card.innerText.replace(/\s+/g, ' '),
                        plate: document.body.innerText.includes('Enable Silver plate'),
                        fits: bounds.left >= 0 && bounds.right <= window.innerWidth && card.scrollWidth <= card.clientWidth + 1
                            && document.documentElement.scrollWidth <= window.innerWidth + 1,
                    };
                });
                assert.deepEqual(summary.finishedHeadings, [true]);
                assert.equal(summary.plate, false);
                const outcomes = await page.$$eval('.tm-result-pair', pairs => pairs.map(pair => ({
                    winner: pair.querySelector('.is-winner')?.innerText,
                    sets: [...pair.querySelectorAll('.tm-set-total')].map(number => number.innerText),
                    heading: pair.previousElementSibling.innerText,
                })));
                assert.equal(outcomes.length, 3);
                assert.match(outcomes[0].heading, /Final/);
                assert.match(outcomes[0].heading, /Withdrawal/);
                assert.match(outcomes[0].winner, /Noah Petersen/);
                assert.deepEqual(outcomes[0].sets, []);
                assert.match(outcomes[1].heading, /Walkover/);
                assert.deepEqual(outcomes[2].sets, ['1 set', '2 sets']);
                assert.ok(summary.fits, 'The summary must fit the viewport without horizontal scrolling');
                for (const phrase of ['Men Open', '3 of 3 matches resolved', 'Finalised', 'Points recorded', 'Noah Petersen / Leo Williams']) {
                    assert.ok(summary.text.includes(phrase), 'Expected ' + phrase + ' in ' + summary.text);
                }
                await click(page, 'View published points');
                await page.waitForSelector('.tm-published-points-content tbody', { visible: true });
                const sheet = await page.$eval('.tm-published-points-content', node => node.innerText);
                assert.match(sheet, /Noah Petersen \/ Leo Williams/);
                assert.match(sheet, /\b900\b/);
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
                const seen = await requests(page);
                assert.ok(seen.some(([name]) => name === 'get_event_points_sheet'));
                for (const [name, args] of seen) {
                    assert.ok(['tm_host_schedule', 'tm_rankings_handoff_status', 'event_settlement_status', 'get_event_points_sheet'].includes(name), name);
                    if (name === 'tm_host_schedule') assert.equal(args.p_action, 'snapshot');
                }
            }));
    }

    await t.test('organiser sees and refreshes the exact event status without a points award RPC', () => withRole('organiser', {}, async page => {
        await waitForText(page, 'Awaiting ranking review');
        await waitForText(page, 'Complete – In Review');
        assert.equal(await page.$eval('body', el => el.innerText.includes('Finalise SAPA event')), false);
        await page.evaluate(() => { window.pointsState = 'recorded'; });
        await click(page, 'Refresh ranking status');
        await waitForText(page, 'Points recorded');
        await click(page, 'View published points');
        await waitForText(page, 'Player One');
        const seen = await requests(page);
        assert.equal(seen.filter(([name]) => name === 'tm_rankings_handoff_status').length, 2);
        assert.ok(seen.filter(([name]) => name === 'tm_rankings_handoff_status').every(([, args]) => args.p_event === 899123457
            && args.p_organisation === '20999999-0000-4000-8000-000000000001'));
        assert.equal(seen.some(([name]) => name.startsWith('confirm_admin_') || name.startsWith('review_admin_')), false);
    }));

    for (const open of [true, false]) {
        await t.test('closing a confirmed award refreshes ranking status with the published sheet ' + (open ? 'open' : 'closed'),
            () => withRole('platform', {}, async page => {
                const review = 'button[aria-label="Review ranking points for Men Open"]';
                await waitForText(page, 'Awaiting ranking review');
                if (open) {
                    await click(page, 'View published points');
                    await waitForText(page, 'No ranking points are currently published for this event.');
                }
                await page.$eval(review, button => { button.focus(); button.click(); });
                await waitForText(page, 'Review points to award');
                await click(page, 'Close');
                await page.waitForSelector('dialog', { hidden: true });
                const idleRequests = await requests(page);
                assert.equal(idleRequests.filter(([name]) => name === 'tm_rankings_handoff_status').length, 1);
                assert.equal(idleRequests.filter(([name]) => name === 'get_event_points_sheet').length, Number(open));

                await page.$eval(review, button => { button.focus(); button.click(); });
                await waitForText(page, 'Review points to award');
                await click(page, 'Review points to award');
                await click(page, 'Award ranking points');
                await waitForText(page, '1 player award recorded.');
                await click(page, 'Done');
                await waitForText(page, 'Points recorded');
                await waitForText(page, 'Finalise SAPA event');
                assert.ok(await page.$eval(review, button => document.activeElement === button));
                if (open) {
                    await waitForText(page, 'Player One');
                    assert.equal(await page.$eval('button[aria-expanded=true]', button => button.textContent.trim()), 'Hide published points');
                } else {
                    assert.equal(await page.$eval('.tm-published-points-content', sheet => sheet.hidden), true);
                }
                await click(page, 'Refresh');
                await waitForText(page, 'Tournament refreshed');
                const seen = await requests(page);
                assert.deepEqual(seen.filter(([name]) => name === 'tm_rankings_handoff_status').map(([, args]) => args), [
                    { p_event: 899123457, p_organisation: null }, { p_event: 899123457, p_organisation: null },
                ]);
                assert.deepEqual(seen.filter(([name]) => name === 'get_event_points_sheet').map(([, args]) => args),
                    open ? [{ p_event: 899123457 }, { p_event: 899123457 }] : []);
                assert.equal(seen.filter(([name]) => name === 'confirm_admin_native_ranking_awards').length, 1);
            }));
    }

    await t.test('an older server keeps the published sheet available', () => withRole('organiser', { handoffMissing: true }, async page => {
        await waitForText(page, 'Tournament finished');
        await click(page, 'View published points');
        await waitForText(page, 'Player One');
        assert.equal(await page.$eval('body', body => body.innerText.includes('Ranking points review')), false);
    }));

    await t.test('scorers retain results with no ranking worklist or handoff request', () => withRole('scorer', {}, async page => {
        await waitForText(page, 'Tournament live & results');
        assert.deepEqual((await requests(page)).map(([name]) => name), ['tm_snapshot']);
        assert.equal(await page.$eval('body', body => body.innerText.includes('Ranking points review')), false);
    }));

    await t.test('platform reviewer opens the worklist from Tournament Manager', () => withRole('platform', { testRoute: '/admin/tournaments' }, async page => {
        await waitForText(page, 'Ranking points review');
        await click(page, 'Ranking points review');
        await page.waitForFunction(() => window.calls.some(call => call[0] === 'list_admin_rankings_handoffs'));
        assert.ok(await page.$eval('h1', title => title.innerText === 'Ranking points review'));
    }));
});
