import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = await mkdtemp(path.join(tmpdir(), '4m-club-league-admin-'));
const script = path.join(fixture, 'app.js');
// The intercepted loopback origin lets the league editor generate pool IDs with Web Crypto.
const fixtureUrl = 'http://localhost/club-league-admin-fixture';
let browser, bundle, css;

before(async () => {
    await build({
        stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
            import { createRoot } from 'react-dom/client';
            import { MemoryRouter } from 'react-router-dom';
            import { LiveEventCommandCentre } from './src/pages/AdminPreview.jsx';
            const session = { user: { id: 'club-organiser', email: 'organiser@example.invalid' } };
            const base = { id: 63, event_name: 'Saturday Box League', organisation_id: 'club-west',
                is_manual: true, is_league: true, is_visible: true, start_date: '2035-02-01', end_date: '2035-02-26' };
            const people = [{ id: 101, name: 'Player Alpha' }, { id: 102, name: 'Player Bravo' },
                { id: 103, name: 'Player Charlie' }, { id: 104, name: 'Player Delta' }];
            const id = '00000000-0000-4000-8000-000000000063';
            const testId = number => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
            const read = value => {
                const result = Promise.resolve(value);
                return Object.assign(result, { abortSignal: () => result });
            };
            const flatten = round => round.pools.flatMap(pool => pool.fixtures);
            const blank = () => ({ source: 'native', eventId: '63', revision: 0, promoteCount: 1, rounds: [] });
            const roster = pools => pools.map(pool => ({ ...pool, standings: [], fixtures: [], entries: pool.entries.map(entry => {
                const players = entry.playerIds.map(id => ({ id, name: people.find(player => String(player.id) === id).name }));
                return { id: entry.id, name: players.map(player => player.name).join(' / '), players };
            }) }));
            let stored, mode, event, reports, proposals, signup, fees;
            function currentSignup() {
                const latest = stored.rounds.at(-1);
                const status = { eventId: stored.eventId, round: latest?.number ?? 1, seasonRevision: stored.revision,
                    editable: !latest || (latest.state === 'draft' && !flatten(latest).length), ...signup };
                if (window.signupFault === 'foreign') status.eventId = '62';
                if (window.signupFault === 'foreign-round') status.round++;
                return structuredClone(status);
            }
            function incomingRequest(id, ids, status = 'pending') {
                return { id: testId(id), revision: 1, status, inviterId: String(ids[0]),
                    players: ids.map(id => ({ id: String(id), name: people.find(person => person.id === id).name })) };
            }
            function recordScore(round, fixtureId, sets) {
                const pool = round.pools.find(item => item.fixtures.some(fixture => fixture.id === fixtureId));
                Object.assign(pool.fixtures.find(fixture => fixture.id === fixtureId), {
                    status: 'played', sets: sets.map(([home, away]) => ({ home, away })),
                });
                const home = sets.reduce((sum, set) => sum + set[0], 0);
                const away = sets.reduce((sum, set) => sum + set[1], 0);
                Object.assign(pool.standings[0], { wins: 1, played: 1, setsFor: 2, gamesFor: home, gamesAgainst: away });
                Object.assign(pool.standings[1], { losses: 1, played: 1, setsAgainst: 2, gamesFor: away, gamesAgainst: home });
            }
            function reportRound() {
                return { number: 1, state: 'published', pools: [0,1].map(index => {
                    const [pool] = roster([{ id: testId(600+index), name: index ? 'East' : 'West',
                        entries: [0,1].map(offset => {
                            const entry = index*2+offset;
                            return { id: testId(620+entry), playerIds: [String(people[entry].id)] };
                        }) }]);
                    pool.fixtures = [{ id: testId(640+index), homeId: pool.entries[0].id, awayId: pool.entries[1].id, status: 'unplayed' }];
                    pool.standings = pool.entries.map((entry, offset) => ({ entryId: entry.id, position: offset+1,
                        wins: 0, losses: 0, played: 0, setsFor: 0, setsAgainst: 0, gamesFor: 0, gamesAgainst: 0 }));
                    return pool;
                }) };
            }
            const emptyTeam = { eventId: 63, revision: 0, state: 'draft', teams: [], fixtures: [],
                rules: { gamesPerFixture: 4, winPoints: 2, drawPoints: 1, lossPoints: 0 } };
            const client = {
                auth: { getUser: async () => ({ data: { user: window.actorChanged ? { ...session.user, id: 'different-user' } : session.user } }) },
                from(table) {
                    const query = {
                        select: () => query, in: () => query, eq: () => query, order: () => query,
                        abortSignal: () => read({ data: table === 'players_public' ? people : [] }),
                        single: () => read({ data: table === 'calendar' ? event : null }),
                        then: resolve => read({ data: [] }).then(resolve),
                    };
                    return query;
                },
                rpc(name, args) {
                    window.calls.push([name, args]);
                    if (name === 'account_is_active' || name === 'is_organisation_admin') return read({ data: true });
                    if (name === 'is_super_admin') return read({ data: false });
                    if (name === 'event_finance_overview_source') return read({ data: { events: [event], registrations: [], payments: [], divisions: [] } });
                    if (name === 'find_registration_partner') return read({ data: people.filter(p => p.name.toLowerCase().includes(args.p_search.toLowerCase())) });
                    if (name === 'get_native_team_league') return read({ data: mode === 'team' ? { ...emptyTeam, revision: 3 } : emptyTeam });
                    if (name === 'get_native_team_league_registration') return read({ error: { code: 'PGRST202' } });
                    if (name === 'get_native_club_league') {
                        if (mode === 'team') return read({ error: { code: '42501', message: 'Team league owns this event.' } });
                        if (mode === 'missing') return read({ error: { code: 'PGRST202' } });
                        const result = mode === 'foreign' ? { ...stored, eventId: '45' } : stored;
                        return read({ data: structuredClone(result) });
                    }
                    if (name === 'get_native_club_league_registration') {
                        return signup ? read({ data: currentSignup() }) : read({ error: { code: 'PGRST202' } });
                    }
                    if (name === 'get_native_club_league_fees') {
                        if (!mode.startsWith('fee-') || mode === 'fee-legacy') return read({ error: { code: 'PGRST202' } });
                        if (mode === 'fee-denied') return read({ error: { code: '42501' } });
                        return read({ data: { eventId: window.feeReadForeign ? '62' : '63', fees: structuredClone(fees) } });
                    }
                    if (name === 'issue_native_club_league_fee') {
                        const request = signup.requests.find(item => item.id === args.p_request);
                        if (window.staleFee) { window.staleFee = false; request.revision++; }
                        const payer = request.players.find(item => item.id === args.p_payer);
                        if (args.p_event !== 63 || request.revision !== args.p_expected_revision || !payer) {
                            return read({ error: { code: '40001' } });
                        }
                        const fee = { eventId: '63', id: testId(810 + fees.length), requestId: request.id, round: 1, payerId: payer.id,
                            payerName: payer.name, entryName: request.players.map(player => player.name).join(' / '),
                            amountCents: args.p_amount_cents, status: 'due', canVoid: true };
                        fees.push(fee);
                        return read({ data: { ...fee, ...(window.foreignFeeReceipt && { payerId: '999' }) } });
                    }
                    if (name === 'void_native_club_league_fee') {
                        const fee = fees.find(item => item.id === args.p_fee);
                        if (!fee?.canVoid || args.p_event !== 63) return read({ error: { code: '40001' } });
                        fee.status = 'void';
                        fee.canVoid = false;
                        delete fee.paymentReference;
                        return read({ data: structuredClone(fee) });
                    }
                    if (name === 'manage_native_club_league_registration') {
                        const action = args.p_action, payload = args.p_data;
                        const current = currentSignup();
                        if (args.p_event !== 63 || args.p_round !== current.round
                            || args.p_expected_season_revision !== stored.revision || args.p_expected_signup_revision !== signup.signupRevision) {
                            return read({ error: { code: '40001' } });
                        }
                        if (action === 'configure') {
                            if (!stored.revision) {
                                stored.rounds = [{ number: 1, state: 'draft', pools: [] }];
                                stored.revision++;
                            }
                            Object.assign(signup, { signupRevision: signup.signupRevision + 1, configured: true,
                                open: payload.open, entrySize: payload.entrySize });
                        } else {
                            const request = signup.requests.find(row => row.id === payload.id);
                            if (window.staleSignup) {
                                window.staleSignup = false;
                                request.revision++;
                            }
                            if (request?.revision !== payload.revision) return read({ error: { code: '40001' } });
                            if (action === 'pair') {
                                const partner = signup.requests.find(row => row.id === payload.partnerRequestId);
                                if (partner?.revision !== payload.partnerRevision) return read({ error: { code: '40001' } });
                                request.players.push(...partner.players);
                                signup.requests = signup.requests.filter(row => row.id !== partner.id);
                            } else if (action === 'approve') request.status = 'approved';
                            else if (action === 'decline') request.status = 'declined';
                            else throw new Error('Unknown signup operation: ' + action);
                            request.revision++;
                        }
                        return read({ data: currentSignup() });
                    }
                    if (name === 'get_native_club_time_proposals') {
                        if (!mode.startsWith('time-') || mode === 'time-legacy') return read({ error: { code: 'PGRST202' } });
                        return read({ data: structuredClone({ eventId: stored.eventId, round: stored.rounds.at(-1).number,
                            seasonRevision: stored.revision, proposals }) });
                    }
                    if (name === 'book_native_club_time_proposal') {
                        const proposal = proposals.find(item => item.fixtureId === args.p_fixture);
                        if (args.p_event !== 63 || args.p_expected_season_revision !== stored.revision || !proposal
                            || args.p_expected_revision !== proposal.revision) return read({ error: { code: '40001' } });
                        if (window.bookingFailure) return read({ error: { code: window.bookingFailure, message: 'This court has an overlapping booking.' } });
                        const current = stored.rounds.at(-1);
                        const fixture = flatten(current).find(item => item.id === proposal.fixtureId);
                        const booking = { startsAt: args.p_starts_at, court: args.p_court, durationMinutes: args.p_duration_minutes };
                        if (fixture.startsAt !== booking.startsAt || fixture.court !== booking.court || fixture.durationMinutes !== booking.durationMinutes) {
                            Object.assign(fixture, booking);
                            stored.revision++;
                        }
                        proposals = proposals.filter(item => item !== proposal);
                        return read({ data: { eventId: stored.eventId, round: current.number, seasonRevision: stored.revision,
                            fixtureId: fixture.id, proposalRevision: proposal.revision + 1, ...booking } });
                    }
                    if (name === 'get_native_club_score_submissions') {
                        if (!mode.startsWith('reports-')) return read({ error: { code: 'PGRST202' } });
                        const latest = stored.rounds.at(-1);
                        const submissions = reports.filter(report => report.status === 'pending'
                            && flatten(latest).some(fixture => fixture.id === report.fixtureId && fixture.status === 'unplayed'));
                        const state = { eventId: stored.eventId, round: latest.number, revision: stored.revision, submissions };
                        if (window.readFault === 'foreign') state.eventId = '62';
                        if (window.readFault === 'foreign-fixture') state.submissions = [{ ...reports[0], fixtureId: testId(999) }];
                        if (window.readFault === 'stale') state.revision--;
                        if (mode === 'reports-hidden') Object.assign(state, { round: null, submissions: [] });
                        return read({ data: structuredClone(state) });
                    }
                    if (name === 'review_native_club_score_submission') {
                        const report = reports.find(row => row.id === args.p_submission);
                        if (!report || args.p_event !== 63 || args.p_expected_revision !== report.revision
                            || args.p_expected_season_revision !== stored.revision || report.status !== 'pending') {
                            return read({ error: { code: '40001' } });
                        }
                        if (window.reportStale) {
                            window.reportStale = false;
                            report.revision++;
                            report.sets = [[6,2],[6,3]];
                            return read({ error: { code: '40001' } });
                        }
                        report.status = args.p_decision === 'approve' ? 'approved' : 'declined';
                        report.revision++;
                        if (report.status === 'approved') {
                            recordScore(stored.rounds.at(-1), report.fixtureId, report.sets);
                            stored.revision++;
                        }
                        const { playerName: _name, ...submission } = report;
                        return read({ data: structuredClone({ eventId: window.foreignReceipt ? '62' : stored.eventId,
                            seasonRevision: stored.revision, submission }) });
                    }
                    if (name !== 'manage_native_club_league') return read({ data: null });
                    if (args.p_event !== 63 || args.p_expected_revision !== stored.revision) return read({ error: { code: '40001' } });
                    const { p_action: action, p_data: data } = args;
                    if (window.failNext === action) {
                        window.failNext = null;
                        stored.revision++;
                        return read({ error: { code: '40001' } });
                    }
                    const round = stored.rounds.at(-1);
                    switch(action) {
                        case 'save_setup':
                            stored.promoteCount = data.promoteCount;
                            stored.rounds = [{ number: 1, state: 'draft', pools: roster(data.pools) }];
                            break;
                        case 'generate':
                            for (const pool of round.pools) {
                                pool.fixtures = [{ id, homeId: pool.entries[0].id, awayId: pool.entries[1].id, status: 'unplayed' }];
                                pool.standings = pool.entries.map((entry, index) => ({ entryId: entry.id, position: index + 1,
                                    wins: 0, losses: 0, played: 0, setsFor: 0, setsAgainst: 0, gamesFor: 0, gamesAgainst: 0 }));
                            }
                            break;
                        case 'save_schedule':
                            for (const booking of data.fixtures) Object.assign(flatten(round).find(f => f.id === booking.id), booking);
                            break;
                        case 'publish': round.state = 'published'; break;
                        case 'save_result':
                            recordScore(round, data.fixtureId, data.sets);
                            break;
                        case 'complete': round.state = 'completed'; break;
                        case 'next_round': stored.rounds.push({ number: 2, state: 'draft',
                            pools: round.pools.map(pool => ({ ...pool, fixtures: [], standings: [] })) }); break;
                        default: throw new Error('Unknown test operation ' + action);
                    }
                    stored.revision++;
                    return read({ data: structuredClone(stored) });
                },
            };
            const root = createRoot(document.getElementById('root'));
            window.receiveClubRequests = () => {
                signup.requests = [incomingRequest(721, [101]), incomingRequest(722, [102]), incomingRequest(723, [103,104], 'invited')];
            };
            window.acceptClubInvitation = () => {
                const pair = signup.requests.find(row => row.id === testId(723));
                pair.status = 'pending';
                pair.revision++;
            };
            window.confirmAsOpponent = id => {
                const report = reports.find(item => item.id === testId(id));
                recordScore(stored.rounds.at(-1), report.fixtureId, report.sets);
                report.status = 'approved';
                report.revision++;
                stored.revision++;
            };
            window.changeFeeStatus = (id, status, canVoid = false) => {
                Object.assign(fees.find(fee => fee.id === testId(id)), { status, canVoid, paymentReference: 'CLUB-fixture-' + id });
            };
            window.renderFixture = (kind, tab) => {
                mode = kind;
                stored = blank();
                signup = kind.startsWith('signup-') && kind !== 'signup-legacy'
                    ? { signupRevision: 0, configured: false, open: false, entrySize: null, requests: [] } : null;
                event = kind === 'imported' ? { ...base, rankedin_id: '4322' } : base;
                if (kind.startsWith('fee-')) {
                    stored = { ...stored, revision: 1, rounds: [{ number: 1, state: 'draft', pools: [] }] };
                    signup = { signupRevision: 1, configured: true, open: true, entrySize: 2,
                        requests: [incomingRequest(721, [101,102], 'approved'), incomingRequest(723, [103,104], 'approved')] };
                    event = { ...base, allow_payments: true, paystack_subaccount_checkout: kind !== 'fee-no-route' };
                    fees = [];
                }
                if (kind === 'owned') {
                    stored.revision = 1;
                    stored.rounds = [{ number: 1, state: 'draft', pools: roster([{ id, name: 'West',
                        entries: [{ id: '00000000-0000-4000-8000-000000000101', playerIds: ['101'] },
                            { id: '00000000-0000-4000-8000-000000000102', playerIds: ['102'] }] }]) }];
                }
                if (kind.startsWith('reports-')) {
                    stored.revision = 4;
                    stored.rounds = [reportRound()];
                    reports = [
                        { id: testId(651), fixtureId: testId(640), revision: 2, status: 'pending', sets: [[6,1],[6,2]], playerName: 'Player Alpha' },
                        { id: testId(652), fixtureId: testId(640), revision: 1, status: 'pending', sets: [[6,0],[6,2]], playerName: 'Player Bravo' },
                        { id: testId(653), fixtureId: testId(641), revision: 1, status: 'pending', sets: [[6,1],[6,2]], playerName: 'Player Charlie' },
                    ];
                    if (kind === 'reports-past') {
                        stored.rounds[0].state = 'completed';
                        stored.rounds.push({ ...reportRound(), number: 2, state: 'draft' });
                    }
                    window.readFault = kind === 'reports-foreign' ? 'foreign-fixture' : null;
                }
                if (kind.startsWith('time-')) {
                    stored.revision = 4;
                    stored.rounds = [reportRound()];
                    proposals = [
                        { fixtureId: testId(640), revision: 1, status: 'pending', startsAt: '2035-02-07T08:30:00Z', side: 'away' },
                        { fixtureId: testId(641), revision: 3, status: 'agreed', startsAt: '2035-02-08T11:30:00Z', side: 'home' },
                    ];
                    if (kind === 'time-conflict') {
                        Object.assign(stored.rounds[0].pools[0].fixtures[0], {
                            startsAt: '2035-02-06T09:00:00Z', court: 'Existing Court', durationMinutes: 45,
                        });
                        proposals = proposals.slice(1);
                    }
                    if (kind === 'time-identical') Object.assign(stored.rounds[0].pools[1].fixtures[0], {
                        startsAt: proposals[1].startsAt, court: 'East Court', durationMinutes: 60,
                    });
                }
                window.calls = [];
                const registrations = kind === 'signup-new' ? [{ id: 'ordinary-booking', event_id: base.id,
                    full_name: 'Previous booking', email: 'booked@example.invalid', status: 'registered', payment_status: 'pending' }] : [];
                root.render(<MemoryRouter><div className="ap-root" style={{ display: 'block' }}><div className="ap-main">
                    <LiveEventCommandCentre client={client} event={event} session={session} scopeId={kind === 'wrong-scope' ? 'org:other' : 'org:club-west'}
                        registrations={registrations} divisions={[]} payments={[]} activity={[]} go={()=>{}} initialTab={tab}
                        canReadEventStatement={kind.startsWith('fee-')} canManageTeamLeague/>
                </div></div></MemoryRouter>);
            };` },
        bundle: true, jsx: 'automatic', loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.svg': 'dataurl' },
        format: 'iife', outfile: script, define: { 'import.meta.env': '{}' }, logLevel: 'error',
        plugins: [{ name: 'no-live-connector', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'stub', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({
                contents: 'export const supabase={}; export const isSupabaseConfigured=()=>false;',
            }));
        } }],
    });
    [bundle, css] = await Promise.all([readFile(script, 'utf8'), readFile(script.replace(/\.js$/, '.css'), 'utf8')]);
    browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
});

after(async () => {
    await browser?.close();
    await rm(fixture, { recursive: true, force: true });
});

async function open(kind, tab = 'league') {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    await page.setViewport({ width: 1280, height: 960 });
    await page.setRequestInterception(true);
    page.on('request', request => request.url() === fixtureUrl ? request.respond({
        contentType: 'text/html', body: '<main id="root"></main>',
    }) : request.abort());
    await page.goto(fixtureUrl);
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: bundle });
    await page.evaluate((kind, tab) => window.renderFixture(kind, tab), kind, tab);
    return page;
}

const visibleText = (page, text, selector = 'body') => page.waitForFunction((text, selector) =>
    document.querySelector(selector)?.innerText.includes(text), {}, text, selector);
async function click(page, label, selector = 'button') {
    const handle = await page.waitForFunction((label, selector) =>
        [...document.querySelectorAll(selector)].find(button => (button.textContent.trim() === label || button.querySelector('b')?.textContent.trim() === label)
            && button.getClientRects().length && !button.disabled),
    {}, label, selector);
    await handle.asElement().click();
}
const writes = (page) => page.evaluate(() => window.calls.filter(([rpc]) => rpc === 'manage_native_club_league').map(([, args]) => args));

async function approve(page, label) {
    await click(page, label, 'dialog button');
    await click(page, 'Done', 'dialog button');
    await page.waitForSelector('dialog[open]', { hidden: true });
}

async function enterScore(page) {
    await click(page, 'Enter score');
    await page.waitForSelector('dialog[open] input', { visible: true });
    const fields = await page.$$('dialog[open] input');
    for (const [index, value] of ['6','1','6','2'].entries()) await fields[index].type(value);
    await click(page, 'Review score', 'dialog button');
}

const feePanel = 'section[aria-label="Club League fees"]';
const feeHistory = '[aria-label="Club League fee history"]';
const feeWrites = page => page.evaluate(() => window.calls.filter(([name]) =>
    ['issue_native_club_league_fee', 'void_native_club_league_fee'].includes(name)));
const feeId = number => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');

async function chooseFee(page, request, payer, amount) {
    await page.waitForSelector(`${feePanel} select`, { visible: true });
    await page.select(`${feePanel} select`, feeId(request));
    await page.select(`${feePanel} label:nth-child(2) select`, String(payer));
    await page.$eval(`${feePanel} input`, input => { input.focus(); input.select(); });
    await page.type(`${feePanel} input`, amount);
    await click(page, 'Review fee', `${feePanel} button`);
}

test('a Club League organiser issues, tracks and waives one-off fees apart from booking income', async () => {
    const page = await open('fee-live');
    try {
        await click(page, 'Registration');
        await visibleText(page, 'No Club League fees have been issued.', feePanel);
        await chooseFee(page, 721, 102, '125,50');
        await visibleText(page, 'Review Club League fee', 'dialog[open]');
        await visibleText(page, 'Player Alpha / Player Bravo', 'dialog[open]');
        await visibleText(page, 'Round 1 · Player Bravo', 'dialog[open]');
        assert.deepEqual(await feeWrites(page), []);
        await click(page, 'Issue fee', 'dialog button');
        await visibleText(page, 'Fee issued.', 'dialog[open]');
        await click(page, 'Done', 'dialog button');
        await visibleText(page, 'Due', feeHistory);
        assert.deepEqual(await feeWrites(page), [['issue_native_club_league_fee', {
            p_event: 63, p_request: feeId(721), p_expected_revision: 1, p_payer: '102', p_amount_cents: 12550,
        }]]);
        await page.evaluate(() => window.changeFeeStatus(810, 'pending'));
        await click(page, 'Refresh fees', `${feePanel} button`);
        await visibleText(page, 'Checkout pending', feeHistory);
        assert.equal(await page.$(`${feePanel} [aria-label="Waive fee for Player Alpha / Player Bravo"]`), null);
        await page.evaluate(() => window.changeFeeStatus(810, 'paid'));
        await chooseFee(page, 723, 103, '65');
        await approve(page, 'Issue fee');
        await visibleText(page, 'Due', feeHistory);
        await page.evaluate(() => window.changeFeeStatus(811, 'pending', true));
        await click(page, 'Refresh fees', `${feePanel} button`);
        await visibleText(page, 'CLUB-fixture-811', feeHistory);
        await click(page, 'Waive fee', `${feePanel} button`);
        await approve(page, 'Confirm waiver');
        await visibleText(page, 'Waived', feeHistory);
        assert.deepEqual((await feeWrites(page)).at(-1), ['void_native_club_league_fee', { p_event: 63, p_fee: feeId(811) }]);

        await click(page, 'Income statement', 'button[role="tab"]');
        await page.waitForSelector(`${feePanel} form`, { hidden: true });
        await visibleText(page, 'CLUB-fixture-810', feeHistory);
        await visibleText(page, 'Paid', feeHistory);
        await visibleText(page, 'Waived', feeHistory);
        assert.equal(await page.$(`${feePanel} form`), null);
        assert.equal(await page.$(`${feePanel} [aria-label^="Waive fee for"]`), null);
    } finally { await page.close(); }
});

test('stale fee reviews and changed accounts cannot issue a fee for the wrong entrant', async () => {
    const page = await open('fee-live');
    try {
        await click(page, 'Registration');
        await chooseFee(page, 721, 102, '250');
        await page.evaluate(() => { window.actorChanged = true; });
        await click(page, 'Issue fee', 'dialog button');
        await visibleText(page, 'Your signed-in account changed.', 'dialog[open] [role="alert"]');
        assert.deepEqual(await feeWrites(page), []);
        await click(page, 'Close and refresh', 'dialog button');
        await page.evaluate(() => { window.actorChanged = false; });
        await chooseFee(page, 721, 102, '250');
        await page.evaluate(() => { window.staleFee = true; });
        await click(page, 'Issue fee', 'dialog button');
        await visibleText(page, 'entry or fee changed', 'dialog[open] [role="alert"]');
        await click(page, 'Close and refresh', 'dialog button');
        await visibleText(page, 'No Club League fees have been issued.', feePanel);
        await chooseFee(page, 721, 102, '250');
        await approve(page, 'Issue fee');
        await visibleText(page, 'Due', feeHistory);
        assert.deepEqual((await feeWrites(page)).map(([, args]) => args.p_expected_revision), [1, 2]);
    } finally { await page.close(); }
});

test('fee history fails closed for foreign records and leaves old and unconfigured checkouts available', async () => {
    for (const mode of ['fee-legacy', 'fee-denied', 'fee-no-route', 'fee-live']) {
        const page = await open(mode);
        try {
            if (mode === 'fee-live') await page.evaluate(() => { window.feeReadForeign = true; });
            await click(page, 'Registration');
            await visibleText(page, 'Reviewed requests (2)', 'section[aria-label="Club League registration"]');
            await page.waitForFunction(() => window.calls.some(([rpc]) => rpc === 'get_native_club_league_fees'));
            if (mode === 'fee-live') await visibleText(page, 'fee history could not be verified', `${feePanel} [role="alert"]`);
            else if (mode === 'fee-no-route') await visibleText(page, 'link an organiser Paystack subaccount', feePanel);
            else await page.waitForSelector(feePanel, { hidden: true });
            assert.equal(await page.$(`${feePanel} form`), null);
            assert.deepEqual(await feeWrites(page), []);
        } finally { await page.close(); }
    }
});

test('a scoped organiser sets up, books, publishes, scores and rolls over the Club League', async () => {
    const page = await open('new');
    try {
        await click(page, 'Set up Club League');
        await page.waitForSelector('section[aria-label="Pools and players"] select');
        await page.select('section[aria-label="Pools and players"] select', '1');
        await click(page, 'Add pool');
        await page.waitForSelector('.ap-club-work-area input', { visible: true });
        await page.type('.ap-club-work-area input', ' Cape Town');
        await click(page, 'Add player');
        await page.waitForSelector('input[type=search]', { visible: true });
        await page.type('input[type=search]', 'Alpha');
        await click(page, 'Player Alpha', 'ul[aria-label="Matching players"] button');
        await click(page, 'Add player');
        await page.waitForSelector('input[type=search]', { visible: true });
        await page.type('input[type=search]', 'Bravo');
        await click(page, 'Player Bravo', 'ul[aria-label="Matching players"] button');
        await click(page, 'Review pool setup');
        assert.deepEqual(await writes(page), []);
        await approve(page, 'Save pool setup');
        assert.deepEqual(await page.$$eval('[role=tab]', buttons => buttons.map(item => item.textContent.trim()).filter(label => label.includes('league'))),
            ['Club league']);
        await click(page, 'Generate fixtures');
        await approve(page, 'Generate fixtures');
        await page.click('.ap-league-planner summary');
        await page.type('.ap-league-planner input[maxlength="120"]', 'Centre Court');
        // A native datetime field uses the input event, including when edited by a scheduler or autofill.
        await page.$eval('.ap-league-planner input[type=time]', input => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, '11:00'); input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await click(page, 'Fill bookings');
        await click(page, 'Review bookings');
        await visibleText(page, 'Centre Court · 60 min', 'dialog');
        await approve(page, 'Save fixture bookings');
        await click(page, 'Publish round');
        await approve(page, 'Publish round');
        await visibleText(page, 'Round 1 · Published');
        await page.waitForFunction(() => window.calls.some(([name]) => name === 'get_native_club_score_submissions')
            && !document.querySelector('.ap-club-score-reports'));
        await page.evaluate(() => { window.failNext = 'save_result'; });
        await enterScore(page);
        await click(page, 'Save result', 'dialog button');
        await visibleText(page, 'changed since you opened it', 'dialog');
        const staleWorkspace = await page.$('.ap-club-league');
        await click(page, 'Close and refresh', 'dialog button');
        await page.waitForFunction(workspace => !workspace.isConnected, {}, staleWorkspace);
        await page.waitForSelector('dialog[open]', { hidden: true });
        await enterScore(page);
        await approve(page, 'Save result');
        await visibleText(page, '6–1, 6–2');
        await click(page, 'Finish round');
        await approve(page, 'Finish round');
        await click(page, 'Create next round');
        await approve(page, 'Create next round');
        await visibleText(page, 'Round 2 · Private draft');
        await visibleText(page, '2 players', '[aria-label="Round 2 roster"]');
        const requests = await writes(page);
        assert.deepEqual(requests.map(row => [row.p_event, row.p_expected_revision, row.p_action]), [
            [63,0,'save_setup'], [63,1,'generate'], [63,2,'save_schedule'], [63,3,'publish'],
            [63,4,'save_result'], [63,5,'save_result'], [63,6,'complete'], [63,7,'next_round'],
        ]);
        assert.deepEqual(requests[0].p_data.pools[0].entries.map(entry => entry.playerIds), [['101'],['102']]);
        assert.deepEqual(requests[2].p_data.fixtures.map(row => [row.startsAt, row.court, row.durationMinutes]), [
            ['2035-02-01T09:00:00.000Z','Centre Court',60],
        ]);
        assert.deepEqual(requests[5].p_data.sets, [[6,1],[6,2]]);
        assert.deepEqual(requests[6].p_data, { allowUnplayed: false });
        await page.select('.ap-club-round-select select', '1');
        await visibleText(page, 'Round 1 · Completed');
        await visibleText(page, '2 entries', '[aria-label="Round 2 roster"]');
        assert.equal(await page.$$('button[aria-label^="Edit score"]').then(list => list.length), 0);
        if (process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS) await page.screenshot({
            path: path.join(process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS, 'club-league-admin-desktop.png'), fullPage: true,
        });
        await page.setViewport({ width: 375, height: 780 });
        const contentFits = await page.$eval('.ap-club-pool-layout', node => node.clientWidth === node.scrollWidth);
        assert.equal(contentFits, true);
        assert.equal(await page.$eval('.ap-club-standings', node => node.clientWidth === node.scrollWidth), true);
        if (process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS) await page.screenshot({
            path: path.join(process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS, 'club-league-admin-narrow.png'), fullPage: true,
        });
    } finally { await page.close(); }
});

test('ownership, unavailable rollout and scopes route to the exact permitted editor', async () => {
    for (const [kind, tab, title, rpcNames] of [
        ['owned', 'team-league', 'Club League', ['get_native_club_league']],
        ['team', 'club-league', 'Team league', ['get_native_club_league','get_native_team_league']],
        ['missing', 'club-league', 'Team league', ['get_native_club_league','get_native_team_league']],
        ['imported', 'club-league', 'Team league', ['get_native_team_league']],
        ['wrong-scope', 'league', 'Choose a team league in your authorised workspace.', []],
        ['foreign', 'club-league', 'The saved Club League could not be verified.', ['get_native_club_league']],
    ]) {
        const page = await open(kind, tab);
        try {
            await visibleText(page, title, ['wrong-scope', 'foreign'].includes(kind) ? '[role=alert]' : '.ap-team-league h2');
            const called = await page.evaluate(() => window.calls.filter(([name]) => ['get_native_club_league','get_native_team_league'].includes(name)));
            assert.deepEqual(called, rpcNames.map(name => [name, { p_event: 63 }]), kind);
            const selected = await page.$$eval('[role=tab][aria-selected=true]', tabs => tabs.map(tab => tab.textContent.trim()));
            assert.deepEqual(selected, [title === 'Club League' ? 'Club league' : title === 'Team league' ? 'Team league' : 'League'], kind);
            assert.equal(await page.$('[aria-label="Booking finances"]').then(group => !!group), kind === 'owned');
            assert.deepEqual(await writes(page), []);
        } finally { await page.close(); }
    }
});

const signupSection = '[aria-label="Club League registration"]';
const firstRoundRoster = '[aria-label="Round 1 roster"]';
const bookingFinances = '[aria-label="Booking finances"]';
const signupWrites = page => page.evaluate(() => window.calls
    .filter(([rpc]) => rpc === 'manage_native_club_league_registration').map(([, args]) => args));

test('organiser claims an empty Club League, resolves doubles requests and assigns approved entries before draws', async () => {
    const page = await open('signup-new');
    try {
        await click(page, 'Set up Club League');
        await click(page, 'Registration', 'nav[aria-label="Club League stages"] button');
        await visibleText(page, 'Choose singles or doubles', signupSection);
        assert.deepEqual(await signupWrites(page), []);
        await page.select(`${signupSection} select`, '1');
        await click(page, 'Save closed setup', `${signupSection} button`);
        await approve(page, 'Save closed registration');
        await visibleText(page, 'Registration is closed.', signupSection);
        await visibleText(page, '0 entries', firstRoundRoster);
        await visibleText(page, '1 total', bookingFinances);
        assert.equal(await page.$eval(`${signupSection} select`, select => select.value), '1');
        await page.select(`${signupSection} select`, '2');
        await click(page, 'Open registration', `${signupSection} button`);
        await visibleText(page, 'Open doubles requests', 'dialog[open]');
        await approve(page, 'Open registration');
        await page.evaluate(() => window.receiveClubRequests());
        await click(page, 'Refresh requests', `${signupSection} button`);
        await visibleText(page, 'Invitation sent', signupSection);
        await visibleText(page, 'Needs partner', signupSection);
        assert.equal(await page.$(`${signupSection} button[aria-label^="Approve"]`), null);
        await click(page, 'Fixtures & schedule');
        await visibleText(page, 'Close registration before generating fixtures.');
        await click(page, 'Review registration');
        await click(page, 'Close registration', `${signupSection} button`);
        await approve(page, 'Close registration');
        await click(page, 'Fixtures & schedule');
        await visibleText(page, 'Resolve the remaining registration requests');
        await click(page, 'Review registration');
        await click(page, 'Pair requests', 'button[aria-label="Pair Player Alpha"]');
        await visibleText(page, 'Choose a partner for Player Alpha', 'dialog[open]');
        assert.equal(await page.$eval('dialog[open] button[type="submit"]', button => button.disabled), true);
        await page.select('dialog[open] select', '00000000-0000-4000-8000-000000000722');
        await approve(page, 'Pair requests');
        await visibleText(page, 'Player Alpha / Player Bravo', signupSection);
        assert.equal(await page.$(`${signupSection} button[aria-label="Pair Player Bravo"]`), null);
        await click(page, 'Approve', 'button[aria-label="Approve Player Alpha / Player Bravo"]');
        await approve(page, 'Approve request');
        await page.evaluate(() => window.acceptClubInvitation());
        await click(page, 'Refresh requests', `${signupSection} button`);
        await click(page, 'Approve', 'button[aria-label="Approve Player Charlie / Player Delta"]');
        await approve(page, 'Approve request');
        await click(page, 'Fixtures & schedule');
        await visibleText(page, 'Save every approved entry in a pool');
        await click(page, 'Review registration');
        await page.setViewport({ width: 390, height: 900 });
        if (process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS) await page.screenshot({
            path: path.join(process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS, 'club-registration-phone.png'), fullPage: true,
        });
        assert.equal(await page.$eval(signupSection, panel => panel.scrollWidth <= panel.clientWidth), true);
        await click(page, 'Create pool and add approved entries', `${signupSection} button`);
        await visibleText(page, 'Added 2 approved entries to Pool 1.', '[aria-label="Pools and players"]');
        assert.match(await page.$eval(firstRoundRoster, summary => summary.innerText), /0 players/);
        await click(page, 'Registration', 'nav[aria-label="Club League stages"] button');
        await click(page, 'Refresh requests', `${signupSection} button`);
        await visibleText(page, 'Reviewed requests (2)', signupSection);
        await click(page, 'Pools & players', 'nav[aria-label="Club League stages"] button');
        await visibleText(page, 'Player Charlie / Player Delta', '[aria-label="Pools and players"]');
        await click(page, 'Review pool setup');
        await approve(page, 'Save pool setup');
        await visibleText(page, '2 pairs', firstRoundRoster);
        await visibleText(page, '4 players', firstRoundRoster);
        await visibleText(page, '0 paid', bookingFinances);
        assert.equal(await page.$eval('.ap-event-demo-meta', summary => summary.scrollWidth <= summary.clientWidth), true);
        await click(page, 'Registration', 'nav[aria-label="Club League stages"] button');
        await page.click(`${signupSection} details summary`);
        await visibleText(page, 'Pool 1', `${signupSection} details`);
        assert.equal(await page.$(`${signupSection} button[aria-label="Decline Player Alpha / Player Bravo"]`), null);
        await click(page, 'Fixtures & schedule');
        await click(page, 'Generate fixtures');
        await approve(page, 'Generate fixtures');
        await click(page, 'Overview', '[role="tab"]');
        await visibleText(page, '2 saved pairs', '.ap-live-summary');
        await visibleText(page, 'Round 1 pools', '.ap-live-divisions');
        await visibleText(page, 'Pool 1', '.ap-live-divisions');
        await visibleText(page, 'Net booking income', '.ap-live-summary');
        await click(page, 'Open Club League', '.ap-live-divisions button');
        await visibleText(page, 'Club League', '.ap-club-league h2');
        assert.deepEqual((await writes(page)).map(row => [row.p_expected_revision, row.p_action]), [[1, 'save_setup'], [2, 'generate']]);
        assert.deepEqual((await writes(page))[0].p_data.pools[0].entries.map(entry => entry.playerIds), [['101','102'], ['103','104']]);
        assert.deepEqual((await signupWrites(page)).map(row => [row.p_event, row.p_round, row.p_expected_season_revision,
            row.p_expected_signup_revision, row.p_action]), [
            [63,1,0,0,'configure'], [63,1,1,1,'configure'], [63,1,1,2,'configure'],
            [63,1,1,3,'pair'], [63,1,1,3,'approve'], [63,1,1,3,'approve'],
        ]);
        assert.deepEqual((await signupWrites(page))[3].p_data, {
            id: '00000000-0000-4000-8000-000000000721', revision: 1,
            partnerRequestId: '00000000-0000-4000-8000-000000000722', partnerRevision: 1,
        });
    } finally { await page.close(); }
});

test('stale and foreign signup receipts require refresh and preserve local pool edits', async () => {
    const page = await open('signup-scope');
    try {
        await click(page, 'Set up Club League');
        await click(page, 'Add pool');
        await page.type('.ap-club-work-area input', ' draft');
        await click(page, 'Registration', 'nav[aria-label="Club League stages"] button');
        await click(page, 'Open registration', `${signupSection} button`);
        await approve(page, 'Open registration');
        await page.evaluate(() => window.receiveClubRequests());
        await click(page, 'Refresh requests', `${signupSection} button`);
        await click(page, 'Decline', 'button[aria-label="Decline Player Alpha"]');
        await page.evaluate(() => { window.staleSignup = true; });
        await click(page, 'Decline request', 'dialog[open] button');
        await visibleText(page, 'registration requests changed', 'dialog[open]');
        await click(page, 'Close and refresh', 'dialog[open] button');
        await click(page, 'Decline', 'button[aria-label="Decline Player Alpha"]');
        await approve(page, 'Decline request');
        assert.deepEqual((await signupWrites(page)).slice(1).map(row => row.p_data.revision), [1, 2]);
        await page.evaluate(() => { window.signupFault = 'foreign'; });
        await click(page, 'Refresh requests', `${signupSection} button`);
        await visibleText(page, 'registration list could not be verified', signupSection);
        assert.equal(await page.$(`${signupSection} button[aria-label="Decline Player Bravo"]`), null);
        await page.evaluate(() => { window.signupFault = null; });
        await click(page, 'Retry registration check', `${signupSection} button`);
        await visibleText(page, 'Invitation sent', signupSection);
        await page.evaluate(() => window.acceptClubInvitation());
        await click(page, 'Refresh requests', `${signupSection} button`);
        await click(page, 'Approve', 'button[aria-label="Approve Player Charlie / Player Delta"]');
        await approve(page, 'Approve request');
        await page.click(`${signupSection} details summary`);
        await click(page, 'Decline', 'button[aria-label="Decline Player Charlie / Player Delta"]');
        await approve(page, 'Decline request');
        await page.waitForFunction(section => [...document.querySelectorAll(`${section} tr`)]
            .some(row => row.innerText.includes('Player Charlie / Player Delta') && row.innerText.includes('Declined')), {}, signupSection);
        assert.deepEqual((await signupWrites(page)).slice(-2).map(row => [row.p_action, row.p_data.revision]),
            [['approve',2], ['decline',3]]);
        await click(page, 'Pools & players', 'nav[aria-label="Club League stages"] button');
        assert.equal(await page.$eval('.ap-club-work-area input', input => input.value), 'Pool 1 draft');
    } finally { await page.close(); }
});

test('an older server keeps manual pool setup available without registration controls', async () => {
    const page = await open('signup-legacy');
    try {
        await click(page, 'Set up Club League');
        await page.waitForFunction(() => window.calls.some(([name]) => name === 'get_native_club_league_registration'));
        assert.doesNotMatch(await page.$eval('nav[aria-label="Club League stages"]', nav => nav.innerText), /Registration/);
        await click(page, 'Add pool');
        await visibleText(page, 'Pool 1', '[aria-label="Pools and players"]');
        assert.deepEqual(await signupWrites(page), []);
    } finally { await page.close(); }
});

const reportsSection = '[aria-label="Pending score reports"]';
const reportedBy = name => `${reportsSection} button[aria-label$="reported by ${name}"]`;
const reportWrites = page => page.evaluate(() => window.calls.filter(([rpc]) => rpc === 'review_native_club_score_submission').map(([, args]) => args));
const clubReads = page => page.evaluate(() => window.calls.filter(([rpc]) => rpc === 'get_native_club_league').length);

async function openReport(page, player) {
    await click(page, 'Review report', reportedBy(player));
    await visibleText(page, `Reported by ${player}`, 'dialog[open]');
}

async function closeAndRefreshReport(page) {
    const workspace = await page.$('.ap-club-league');
    await click(page, 'Close and refresh', 'dialog[open] button');
    await page.waitForFunction(original => !original.isConnected, {}, workspace);
}

test('organiser reviews reports across pools and refreshes official results after both decisions', async () => {
    const page = await open('reports-ready', 'club-league');
    try {
        await visibleText(page, 'East · Reported by Player Charlie', reportsSection);
        const pictures = process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS;
        if (pictures) await page.screenshot({ path: path.join(pictures, 'club-score-reports-desktop.png'), fullPage: true });
        await page.setViewport({ width: 390, height: 900 });
        assert.equal(await page.$eval(reportsSection, node => node.scrollWidth <= node.clientWidth), true);
        await openReport(page, 'Player Bravo');
        await visibleText(page, '6–0, 6–2', 'dialog[open]');
        if (pictures) await page.screenshot({ path: path.join(pictures, 'club-score-review-phone.png') });
        await click(page, 'Cancel', 'dialog[open] button');
        await page.waitForSelector('dialog[open]', { hidden: true });
        assert.deepEqual(await reportWrites(page), []);
        await openReport(page, 'Player Bravo');
        await click(page, 'Decline report', 'dialog[open] button');
        await visibleText(page, 'Report declined.', 'dialog[open]');
        await click(page, 'Done', 'dialog[open] button');
        await page.waitForSelector('dialog[open]', { hidden: true });
        await page.waitForSelector(reportedBy('Player Bravo'), { hidden: true });
        await visibleText(page, '0 of 2 fixtures played', 'section[aria-label="Results and standings"]');
        await openReport(page, 'Player Alpha');
        await approve(page, 'Approve score');
        await visibleText(page, '1 of 2 fixtures played', 'section[aria-label="Results and standings"]');
        await visibleText(page, '6–1, 6–2', '.ap-club-pool-layout');
        await visibleText(page, '12–3', '.ap-club-standings');
        assert.equal(await clubReads(page), 3);
        assert.equal(await page.$(reportedBy('Player Alpha')), null);
        assert.deepEqual(await reportWrites(page), [{
            p_event: 63, p_submission: '00000000-0000-4000-8000-000000000652',
            p_expected_revision: 1, p_expected_season_revision: 4, p_decision: 'decline',
        }, {
            p_event: 63, p_submission: '00000000-0000-4000-8000-000000000651',
            p_expected_revision: 2, p_expected_season_revision: 4, p_decision: 'approve',
        }]);
    } finally { await page.close(); }
});

test('a stale score report restarts from the current report and official revision', async () => {
    const page = await open('reports-ready', 'club-league');
    try {
        await openReport(page, 'Player Alpha');
        await page.evaluate(() => { window.reportStale = true; });
        await click(page, 'Approve score', 'dialog[open] button');
        await visibleText(page, 'Club League changed', 'dialog[open] [role=alert]');
        await closeAndRefreshReport(page);
        await openReport(page, 'Player Alpha');
        await visibleText(page, '6–2, 6–3', 'dialog[open]');
        await approve(page, 'Approve score');
        await visibleText(page, '6–2, 6–3', '.ap-club-pool-layout');
        assert.deepEqual((await reportWrites(page)).map(row => [row.p_event, row.p_expected_revision, row.p_expected_season_revision]), [[63,2,4],[63,3,4]]);
    } finally { await page.close(); }
});

test('an opponent-confirmed result replaces stale review actions and keeps organiser correction available', async () => {
    const page = await open('reports-ready', 'club-league');
    try {
        await openReport(page, 'Player Alpha');
        await page.evaluate(() => window.confirmAsOpponent(652));
        await click(page, 'Approve score', 'dialog[open] button');
        await visibleText(page, 'Club League changed', 'dialog[open] [role=alert]');
        await closeAndRefreshReport(page);
        await visibleText(page, '1 of 2 fixtures played', 'section[aria-label="Results and standings"]');
        await visibleText(page, '6–0, 6–2', '.ap-club-pool-layout');
        await page.waitForSelector(reportedBy('Player Charlie'));
        assert.equal(await page.$(reportedBy('Player Alpha')), null);
        assert.equal(await page.$(reportedBy('Player Bravo')), null);
        assert.ok(await page.$('button[aria-label="Edit score for Player Alpha vs Player Bravo"]'));
        assert.deepEqual((await reportWrites(page)).map(row => row.p_expected_season_revision), [4]);
        assert.deepEqual(await writes(page), []);
    } finally { await page.close(); }
});

test('invalid report reads stay private and a changed signed-in actor cannot decide', async () => {
    const page = await open('reports-foreign', 'club-league');
    try {
        await visibleText(page, 'could not be verified', `${reportsSection} [role=alert]`);
        assert.equal(await page.$(reportedBy('Player Alpha')), null);
        assert.ok(await page.$('button[aria-label^="Enter score"]'));
        await page.evaluate(() => { window.readFault = 'foreign'; });
        await click(page, 'Retry score reports');
        await visibleText(page, 'could not be verified for this event', `${reportsSection} [role=alert]`);
        await page.evaluate(() => { window.readFault = 'stale'; });
        await click(page, 'Retry score reports');
        await visibleText(page, 'Refresh the round', `${reportsSection} [role=alert]`);
        await page.evaluate(() => { window.readFault = null; });
        await click(page, 'Refresh round');
        await openReport(page, 'Player Charlie');
        await page.evaluate(() => { window.actorChanged = true; });
        await click(page, 'Approve score', 'dialog[open] button');
        await visibleText(page, 'signed-in account changed', 'dialog[open] [role=alert]');
        assert.deepEqual(await reportWrites(page), []);
    } finally { await page.close(); }
});

test('an unverified decision receipt stays unconfirmed until exact results are reloaded', async () => {
    const page = await open('reports-ready', 'club-league');
    try {
        await openReport(page, 'Player Alpha');
        await page.evaluate(() => { window.foreignReceipt = true; });
        await click(page, 'Approve score', 'dialog[open] button');
        await visibleText(page, 'receipt could not be verified', 'dialog[open] [role=alert]');
        assert.equal(await clubReads(page), 1);
        assert.equal(await page.$('dialog[open] [role=status]'), null);
        await closeAndRefreshReport(page);
        await visibleText(page, '1 of 2 fixtures played', 'section[aria-label="Results and standings"]');
        await visibleText(page, '6–1, 6–2', '.ap-club-pool-layout');
        assert.equal((await reportWrites(page)).length, 1);
    } finally { await page.close(); }
});

test('score reports are absent when browsing a completed round', async () => {
    const page = await open('reports-past', 'club-league');
    try {
        await page.waitForSelector('.ap-club-round-select select');
        await page.select('.ap-club-round-select select', '1');
        await visibleText(page, 'Round 1 · Completed');
        assert.equal(await page.$(reportsSection), null);
        assert.deepEqual(await page.evaluate(() => window.calls.filter(([rpc]) => rpc === 'get_native_club_score_submissions')), []);
    } finally { await page.close(); }
});

test('a hidden event with the same official revision keeps manual score entry available', async () => {
    const page = await open('reports-hidden', 'club-league');
    try {
        await page.waitForFunction(() => window.calls.some(([rpc]) => rpc === 'get_native_club_score_submissions')
            && !document.querySelector('.ap-club-league [role=status]')
            && document.querySelector('button[aria-label^="Enter score"]'));
        assert.equal(await page.$(reportsSection), null);
        assert.deepEqual(await reportWrites(page), []);
    } finally { await page.close(); }
});

const timeQueue = '[aria-label="Proposed match times"]';
const eastBooking = 'button[aria-label="Review booking for Player Charlie vs Player Delta"]';
const bookingWrites = page => page.evaluate(() => window.calls.filter(([rpc]) => rpc === 'book_native_club_time_proposal').map(([, args]) => args));

async function setBookingInput(page, selector, value) {
    await page.waitForSelector(selector, { visible: true });
    await page.$eval(selector, (input, next) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
}

async function openEastBooking(page) {
    await click(page, 'Review booking', eastBooking);
    await page.waitForSelector('dialog[open] input[type=datetime-local]', { visible: true });
}

test('organiser reviews proposed times across pools and publishes the adjusted court booking', async () => {
    const page = await open('time-ready', 'club-league');
    try {
        await click(page, 'Fixtures & schedule');
        await visibleText(page, 'West · Awaiting opponents', timeQueue);
        await visibleText(page, 'East · Time agreed · court pending', timeQueue);
        await visibleText(page, '13:30 SAST', timeQueue);
        await page.waitForSelector('input[aria-label="Fixture 1 court"]', { visible: true });
        await page.type('input[aria-label="Fixture 1 court"]', 'Unsaved West Court');
        await openEastBooking(page);
        assert.equal(await page.$eval('dialog input[type=datetime-local]', input => input.value), '2035-02-08T13:30');
        assert.equal(await page.$eval('dialog input[type=number]', input => input.value), '60');
        assert.deepEqual(await bookingWrites(page), []);
        await setBookingInput(page, 'dialog input[type=datetime-local]', '2035-02-08T14:00');
        await setBookingInput(page, 'dialog input[maxlength="120"]', 'East Court');
        await setBookingInput(page, 'dialog input[type=number]', '75');
        const pictures = process.env.FOURM_CLUB_LEAGUE_SCREENSHOTS;
        if (pictures) {
            await page.setViewport({ width: 390, height: 900 });
            await page.screenshot({ path: path.join(pictures, 'club-time-booking-phone.png') });
        }
        await click(page, 'Save court booking', 'dialog[open] button');
        await visibleText(page, 'Court booking saved.', 'dialog[open]');
        await click(page, 'Done', 'dialog[open] button');
        await page.waitForSelector('dialog[open]', { hidden: true });
        await page.waitForSelector(eastBooking, { hidden: true });
        await visibleText(page, 'West · Awaiting opponents', timeQueue);
        assert.equal(await page.$eval('input[aria-label="Fixture 1 court"]', input => input.value), 'Unsaved West Court');
        await page.click('.ap-club-pools button[aria-pressed="false"]');
        await page.waitForFunction(() => document.querySelector('input[aria-label="Fixture 1 court"]')?.value === 'East Court');
        assert.equal(await page.$eval('input[aria-label="Fixture 1 starts (SAST)"]', input => input.value), '2035-02-08T14:00');
        assert.equal(await page.$eval('input[aria-label="Fixture 1 duration"]', input => input.value), '75');
        assert.deepEqual(await bookingWrites(page), [{
            p_event: 63, p_fixture: '00000000-0000-4000-8000-000000000641', p_expected_revision: 3,
            p_expected_season_revision: 4, p_starts_at: '2035-02-08T12:00:00.000Z', p_court: 'East Court', p_duration_minutes: 75,
        }]);
        assert.deepEqual(await writes(page), []);
    } finally { await page.close(); }
});

test('a court conflict keeps the existing booking and leaves the proposal for review', async () => {
    const page = await open('time-conflict', 'club-league');
    try {
        await click(page, 'Fixtures & schedule');
        await openEastBooking(page);
        await setBookingInput(page, 'dialog input[maxlength="120"]', 'East Court');
        await page.evaluate(() => { window.bookingFailure = 'P0001'; });
        await click(page, 'Save court booking', 'dialog[open] button');
        await visibleText(page, 'This court has an overlapping booking.', 'dialog[open] [role=alert]');
        await closeAndRefreshReport(page);
        await click(page, 'Fixtures & schedule');
        await page.waitForSelector(eastBooking);
        assert.equal(await page.$eval('input[aria-label="Fixture 1 court"]', input => input.value), 'Existing Court');
        assert.equal(await page.$eval('input[aria-label="Fixture 1 starts (SAST)"]', input => input.value), '2035-02-06T11:00');
        assert.equal((await bookingWrites(page)).length, 1);
        assert.deepEqual(await writes(page), []);
    } finally { await page.close(); }
});

test('adopting an identical court booking resolves the proposal without advancing the season', async () => {
    const page = await open('time-identical', 'club-league');
    try {
        await click(page, 'Fixtures & schedule');
        await openEastBooking(page);
        assert.equal(await page.$eval('dialog input[maxlength="120"]', input => input.value), 'East Court');
        await approve(page, 'Save court booking');
        await page.waitForSelector(eastBooking, { hidden: true });
        assert.equal((await bookingWrites(page))[0].p_expected_season_revision, 4);
    } finally { await page.close(); }
});

test('an older backend still saves the manual schedule when the proposal RPC is unavailable', async () => {
    const page = await open('time-legacy', 'club-league');
    try {
        await click(page, 'Fixtures & schedule');
        await page.waitForFunction(() => window.calls.some(([rpc]) => rpc === 'get_native_club_time_proposals')
            && !document.querySelector('section[aria-label="Fixtures and schedule"] [role=status]'));
        assert.equal(await page.$(timeQueue), null);
        await setBookingInput(page, 'input[aria-label="Fixture 1 starts (SAST)"]', '2035-02-08T11:15');
        await setBookingInput(page, 'input[aria-label="Fixture 1 court"]', 'Manual Court');
        await click(page, 'Review bookings');
        await approve(page, 'Save fixture bookings');
        assert.deepEqual((await writes(page)).map(item => item.p_action), ['save_schedule']);
        assert.deepEqual(await bookingWrites(page), []);
    } finally { await page.close(); }
});
