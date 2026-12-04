import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { readMyCalendarParticipation } from '../mobile/src/lib/calendar-participation.ts';
import { navigateToEntryCta, resolveScheduleEntryCta, scheduleParticipationLabel } from '../src/utils/eventCta.js';

const bundle = await build({ entryPoints: ['src/utils/playerCalendar.js'], bundle: true, write: false, format: 'esm', plugins: [{
    name: 'isolated-calendar', setup(plugin) {
        plugin.onResolve({ filter: /^\.\/playerSchedule$/ }, () => ({ path: 'schedule', namespace: 'isolated-calendar' }));
        plugin.onLoad({ filter: /./, namespace: 'isolated-calendar' }, () => ({ contents: 'export const fetchScheduledEventsWithCalendar = async () => [];' }));
    },
}] });
const { loadPlayerCalendar, mergePlayerCalendar, playerEventProviderLink, splitPlayerCalendar } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`,
);
const email = 'player@example.invalid';
const calendar = (id, fields = {}) => ({
    id, event_name: 'Calendar ' + id, slug: 'event-' + id, start_date: '2031-02-10', end_date: '2031-02-12',
    is_visible: true, event_status: 'active', ...fields,
});

test('the account participation reader sends no caller-selected identity and rejects ambiguous receipts', async () => {
    const read = result => readMyCalendarParticipation({ rpc(...args) {
        assert.deepEqual(args, ['get_my_calendar_participation']);
        return Promise.resolve(result);
    } });
    assert.equal(await read({ error: { code: 'PGRST202' } }), null);
    const pending = { eventId: '9007199254740992', kind: 'league', status: 'pending', teamName: 'Swifts' };
    assert.deepEqual(await read({ data: { events: [{ ...pending, contact: 'extra' }] } }), [pending]);
    await assert.rejects(read({ data: { events: [pending, pending] } }), /Duplicate/);
    await assert.rejects(read({ data: { events: [{ ...pending, kind: 'tournament' }] } }), /Invalid/);
    const invited = { ...pending, clubStatus: 'invitation_received' };
    assert.deepEqual(await read({ data: { events: [invited] } }), [invited]);
    await assert.rejects(read({ data: { events: [{ ...invited, status: 'registered' }] } }), /Invalid/);
    await assert.rejects(read({ data: { events: [{ ...invited, clubStatus: 'unknown' }] } }), /Invalid/);
    await assert.rejects(read({ error: { code: '42501' } }), /could not be loaded/);
});

test('Club League cards route exact invitations and published fixtures while a verified booking balance takes priority', () => {
    const native = id => calendar(id, { is_manual: true, is_league: true, entry_fee: 300, allow_payments: true });
    const inviteStatuses = ['invitation_received', 'invitation_sent', 'pending', 'approved', 'rostered'];
    const calendars = inviteStatuses.map((_, index) => native(41 + index));
    const linkedEvent = { ...native(46), rankedin_url: 'https://www.rankedin.com/en/clubleague/46' };
    const hidden = { ...native(47), is_visible: false };
    const participation = [...inviteStatuses, 'approved', 'invitation_received'].map((clubStatus, index) => ({
        eventId: String(index + 41), kind: 'league', status: clubStatus === 'rostered' ? 'registered' : 'pending', clubStatus,
    }));
    const rows = mergePlayerCalendar({ email, calendars: [...calendars, linkedEvent, hidden], participation,
        registrations: [{ calendar: calendars[1], email, status: 'confirmed', payment_status: 'pending' }] });
    const routes = [];
    assert.deepEqual(rows.map(row => row.db_id), [42, 41, 43, 44, 45]);
    assert.deepEqual(rows.map(row => [scheduleParticipationLabel(row), resolveScheduleEntryCta(row).label]), [
        ['Awaiting partner', 'Pay Now'], ['Doubles invitation received', 'Review invitation'], ['Entry awaiting review', 'Check Club League entry'],
        ['Entry approved', 'Check Club League entry'], ['Club League roster confirmed', 'View Club League fixtures'],
    ]);
    for (const row of rows) navigateToEntryCta((...args) => routes.push(args), row, resolveScheduleEntryCta(row));
    assert.deepEqual(routes, [
        ['/calendar/event-42', { state: { eventCta: 'pay' } }], ['/calendar/event-41?section=signup'],
        ['/calendar/event-43?section=signup'], ['/calendar/event-44?section=signup'], ['/calendar/event-45?tab=fixtures'],
    ]);
});

test('exact provider type and ID select one calendar event without merging a different format or prefix', () => {
    const tournament = calendar(11, { rankedin_id: '5', rankedin_url: 'https://www.rankedin.com/en/tournament/5/name' });
    const league = calendar(12, { rankedin_id: '5', rankedin_url: 'https://www.rankedin.com/en/teamleague/5/name', is_league: true });
    const prefix = calendar(13, { rankedin_id: '55', rankedin_url: 'https://www.rankedin.com/en/tournament/55' });
    const item = { id: 5, providerUrl: '/en/tournament/5', providerType: 4, state: 4 };
    const sources = { email, provider: [item, { ...item, providerUrl: '/en/teamleague/5', providerType: 3 }],
        calendars: [tournament, league, prefix], scheduled: [{ calendar: tournament }],
        participation: [{ eventId: '11', kind: 'tournament', status: 'registered' }] };
    const results = mergePlayerCalendar(sources);
    assert.deepEqual(results.map(row => row.db_id), [11, 12]);
    assert.equal(results[0].fromSchedule, true);
    assert.equal(results[0].state, 1);
    const duplicate = calendar(14, { rankedin_url: '/en/tournament/5' });
    const ambiguous = mergePlayerCalendar({ ...sources, calendars: [...sources.calendars, duplicate] });
    assert.equal(ambiguous.filter(row => row.db_id === 11).length, 1);
    assert.equal(playerEventProviderLink(ambiguous.find(row => row.eventKey === 'tournament:5')), 'https://www.rankedin.com/en/tournament/5');
    assert.equal(playerEventProviderLink({ ...item, providerUrl: 'https://other.example/en/tournament/5' }), null);
});

test('own entries retain balance controls, withdrawals suppress paid fallbacks and pending leagues stay pending', () => {
    const paid = calendar(1, { entry_fee: 20, allow_payments: true });
    const withdrawn = calendar(2);
    const league = calendar(3, { is_league: true, entry_fee: 50, allow_payments: true });
    const rows = mergePlayerCalendar({ email, calendars: [league],
        scheduled: [{ calendar: withdrawn }, { calendar: league }],
        registrations: [
            { calendar: paid, email, payment_status: 'paid' },
            { calendar: paid, partner_email: email, partner_payment_status: 'pending', payment_status: 'paid' },
            { calendar: withdrawn, email, status: 'withdrawn', payment_status: 'paid' },
        ], legacyPaidIds: [2, 3], participation: [{ eventId: '3', kind: 'league', status: 'pending', teamName: 'Swifts' }],
    });
    const row = id => rows.find(item => item.db_id === id);
    assert.deepEqual(resolveScheduleEntryCta(row(1)), { label: 'Pay balance', action: 'manage' });
    assert.equal(row(2).isPaid, undefined);
    assert.equal(row(3).isRegistered, undefined);
    assert.deepEqual(resolveScheduleEntryCta(row(3)), { label: 'Check team request', action: 'league-signup' });
    assert.deepEqual(splitPlayerCalendar([{ ...row(1), state: 4 }, row(3)], new Date(2031, 1, 9)), { upcoming: [row(3)], past: [{ ...row(1), state: 4 }] });
});

test('the 4M event schedule becomes available while the provider is still pending', async () => {
    let resolveProvider;
    const provider = new Promise(resolve => { resolveProvider = resolve; });
    const local = calendar(3, { is_league: true });
    const query = rows => {
        const request = {
            select: () => request, or: () => request,
            in(column, ids) { assert.equal(column, 'id'); assert.deepEqual(ids, ['3']); return request; },
            then: resolve => resolve({ data: rows }),
        };
        return request;
    };
    const client = {
        auth: { getSession: async () => ({ data: { session: { user: { id: 'fixture-player', email } } } }) },
        rpc: async () => ({ data: { events: [{ eventId: '3', kind: 'league', status: 'registered', teamName: 'Swifts' }] } }),
        from(table) { return query(table === 'calendar' ? [local] : []); },
    };
    let firstParty;
    const ready = new Promise(resolve => { firstParty = resolve; });
    const agenda = loadPlayerCalendar({ client, player: { email, rankedin_id: 'R000000001' }, getPlayerEvents: () => provider, onFirstParty: firstParty });
    const first = await ready;
    assert.deepEqual(first.map(row => [row.db_id, row.participationTeamName]), [[3, 'Swifts']]);
    resolveProvider([]);
    assert.deepEqual(await agenda, first);
});

test('past Calendar entries load from 4M while future provider events are still pending', async () => {
    let resolveProvider;
    const live = new Promise(resolve => { resolveProvider = resolve; });
    const player = { id: '9007199254740993', email, rankedin_id: 'R000000001' };
    const saved = calendar(31, { rankedin_id: '831', start_date: '2025-02-10', end_date: '2025-02-11', event_status: 'finished' });
    const client = {
        rpc(name) {
            if (name === 'get_public_event_competition_handovers') return Promise.resolve({ data: {} });
            assert.equal(name, 'get_public_player_rankedin_participation');
            return Promise.resolve({ data: { source: 'archive', coverage: 'complete-provider-feed', playerId: player.id,
                rankedinId: player.rankedin_id, providerPlayerId: '123', snapshotId: '01234567-0123-4123-8123-0123456789ab',
                projectionId: '0'.repeat(32), updatedAt: '2025-03-07T12:34:56Z', total: 1,
                events: [{ kind: 'tournament', providerId: '831', startDate: '2025-02-10', endDate: null, name: 'Past Major' }],
            } });
        },
        from(table) {
            const data = table === 'calendar' ? [saved] : [];
            const request = { select: () => request, or: () => request, in: () => request, eq: () => request,
                then: resolve => resolve({ data }) };
            return request;
        },
    };
    let resolveArchived;
    const ready = new Promise(resolve => { resolveArchived = resolve; });
    const running = loadPlayerCalendar({ client, player, includeParticipation: false, getPlayerEvents: () => live,
        onFirstParty: rows => { if (rows.some(row => row.db_id === 31)) resolveArchived(rows); } });
    assert.deepEqual(splitPlayerCalendar(await ready).past.map(row => row.db_id), [31]);
    resolveProvider([
        { id: '3111', event_name: 'Stale historical entry', start_date: '2025-03-01', state: 4, providerType: 4 },
        { id: '3112', event_name: 'External upcoming event', start_date: '2031-03-03', state: 1, providerType: 4 },
    ]);
    const agenda = splitPlayerCalendar(await running);
    assert.deepEqual(agenda.past.map(row => row.db_id), [31]);
    assert.deepEqual(agenda.upcoming.map(row => row.eventKey), ['tournament:3112']);
});

test('handover keeps exact 4M bookings and fees while suppressing retired provider-only participation', async () => {
    const eventId = '9007199254740993';
    const own = calendar(Number(eventId), { event_id_text: eventId, is_manual: true, entry_fee: 100, allow_payments: true });
    const events = [
        { id: '81001', providerType: 4, providerUrl: '/en/tournament/81001', event_name: 'Former tournament' },
        { id: '81001', providerType: 3, providerUrl: '/en/teamleague/81001', event_name: 'External league' },
        { id: '81002', providerType: 4, providerUrl: '/en/tournament/81002', event_name: 'Unavailable tournament' },
        { id: '81003', providerType: 4, providerUrl: '/en/tournament/81003', event_name: 'External tournament' },
        { id: '81004', providerType: 4, providerUrl: '/en/tournament/81004', event_name: 'Provider-only participation' },
    ];
    const queried = [];
    const client = {
        async rpc(name, args) {
            assert.equal(name, 'get_public_event_competition_handovers');
            assert.deepEqual(args.p_provider_ids, ['81001', '81002', '81003', '81004']);
            return { data: { 81001: { status: 'moved', eventId, slug: null }, 81002: { status: 'unavailable' },
                81004: { status: 'moved', eventId: '9007199254740997', slug: 'public-moved' } } };
        },
        from(table) {
            const rows = table === 'event_registrations' ? [{ calendar: own, email, status: 'confirmed', payment_status: 'pending' }] : [];
            const query = { select: () => query, or: expression => { queried.push([table, expression]); return query; },
                then: resolve => resolve({ data: rows }) };
            return query;
        },
    };
    const rows = await loadPlayerCalendar({ client, includeParticipation: false, player: { email, rankedin_id: 'R000000001' },
        getPlayerEvents: async () => events });
    assert.deepEqual(rows.map(row => row.db_id ?? row.eventKey), [eventId, 'teamleague:81001', 'tournament:81003']);
    assert.deepEqual(resolveScheduleEntryCta(rows[0]), { label: 'Pay Now', action: 'pay' });
    const routes = [];
    navigateToEntryCta((...args) => routes.push(args), { ...rows[0], slug: null }, resolveScheduleEntryCta(rows[0]));
    assert.deepEqual(routes, [[`/calendar/${eventId}`, { state: { eventCta: 'pay' } }]]);
    const calendarQuery = queried.find(([table]) => table === 'calendar')[1];
    assert.doesNotMatch(calendarQuery, /tournament\/(81001|81002|81004)\*/);
    assert.match(calendarQuery, /teamleague\/81001\*/);
});
