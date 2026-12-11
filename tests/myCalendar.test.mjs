import assert from 'node:assert/strict';
import test from 'node:test';
import { exactCalendarId, loadMyCalendar, loadSavedHomeSchedule } from '../src/utils/myCalendar.js';

const viewer = { id: 'signed-in-fixture', email: 'Player_One@example.invalid' };
const profileId = '9007199254740999';
const archiveEventId = '9007199254740993';
const otherLargeEventId = '9007199254740994';
const calendar = id => ({ id: Number(id), calendar_id_text: id, event_name: 'Repeated Tournament Name',
    is_visible: true, registration_access: 'public', sanction_status: 'approved',
    start_date: ['101', '102', '107'].includes(id) ? '2026-12-10' : '2024-11-01', entry_fee: id === '102' ? 200 : 0,
    allow_payments: id === '102' });
const storedReceipt = {
    source: 'archive', coverage: 'complete-provider-feed', playerId: profileId,
    rankedinId: 'R900000123', providerPlayerId: '1', total: 2,
    snapshotId: '00000001-0000-4000-8000-000000000001', projectionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    updatedAt: '2026-11-01T10:00:00Z', events: [
        { providerId: '12345', kind: 'tournament', name: 'Repeated Tournament Name',
            startDate: '2024-11-01', endDate: '2024-11-02', calendarId: archiveEventId },
        { providerId: '23456', kind: 'tournament', name: 'Repeated Tournament Name',
            startDate: '2024-11-04', endDate: '2024-11-05' },
    ],
};

function clientFixture({
    viewers = [viewer, viewer], missingRpcs = false, profile = true, participation = storedReceipt, archivedMatches = [],
} = {}) {
    const calls = [];
    const calendars = ['101', '102', '103', '104', '105', '106', '107', '108', archiveEventId, otherLargeEventId].map(calendar);
    calendars.find(event => event.calendar_id_text === '106').registration_access = 'code';
    const tables = {
        player_schedule_events: [
            { event_id_text: '101', user_email: viewer.email.toLowerCase() },
            { event_id_text: '103', user_email: 'other@example.invalid' },
            { event_id_text: '106', user_email: viewer.email },
        ],
        event_registrations: [
            { event_id_text: '101', email: viewer.email, status: 'registered' },
            { event_id_text: '102', partner_email: viewer.email, status: 'registered' },
            { event_id_text: '103', email: 'other@example.invalid', status: 'registered' },
            { event_id_text: '104', email: viewer.email, status: 'registered', is_test: true },
            { event_id_text: '105', email: viewer.email, status: 'withdrawn' },
        ],
        players: profile ? [{ player_id_text: profileId, email: viewer.email, rankedin_id: 'R900000123' }] : [],
        calendar: calendars,
    };
    return { calls, client: {
        auth: { async getSession() {
            return { data: { session: { user: viewers.shift() } } };
        } },
        from(table) {
            let rows = tables[table];
            assert.ok(rows, table);
            const query = {
                select: () => query, order: () => query,
                ilike(field, pattern) {
                    calls.push([table, field, pattern]);
                    return query;
                },
                in(field, ids) {
                    assert.equal(field, 'id');
                    calls.push(['calendar', ...ids]);
                    rows = rows.filter(row => ids.includes(row.calendar_id_text));
                    return query;
                },
                range(start, end) { return Promise.resolve({ data: rows.slice(start, end + 1) }); },
                maybeSingle() { return Promise.resolve({ data: rows[0] ?? null }); },
                then(resolve) { return Promise.resolve({ data: rows }).then(resolve); },
            };
            return query;
        },
        async rpc(name, args) {
            calls.push([name, args]);
            assert.equal(args.p_player_id, profileId);
            if (missingRpcs || name === 'get_public_player_competition_results') return { error: { code: 'PGRST202' } };
            if (name === 'get_public_player_rankedin_participation') return { data: participation };
            if (name === 'get_public_player_archived_tournament_results') {
                assert.equal(args.p_rankedin_id, 'R900000123');
                return { data: {
                    source: 'archive', coverage: 'published-tournament-results', playerId: profileId,
                    rankedinId: args.p_rankedin_id, revision: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                    total: archivedMatches.length, matches: archivedMatches,
                } };
            }
            if (name === 'get_public_player_rankedin_match_history') return { data: null };
            if (name === 'get_public_player_upcoming_fixtures') return { data: { playerId: profileId,
                fixtures: [{ id: 'round-1-fixture', kind: 'league', status: 'scheduled', eventId: '107',
                    eventName: 'Local Club League', startsAt: '2026-12-10T18:00:00+02:00', court: 'Court 2',
                    teamOne: ['Away'], teamTwo: ['Home'], playerTeam: 2 }] } };
            assert.equal(name, 'get_public_player_completed_matches');
            return { data: { playerId: profileId, matches: [
                { id: '00000001-0000-4000-8000-000000000002', eventId: '108', eventName: 'Played Final',
                    divisionName: 'Open', roundLabel: null, playedAt: '2024-11-01T18:00:00Z',
                    teamOne: ['Winner'], teamTwo: ['Runner-up'], playerTeam: 1, winnerTeam: 1,
                    retired: false, sets: [[6, 0]], resultSummary: null },
            ] } };
        },
    } };
}

test('merges only exact personal 4M Calendar IDs from registrations, schedules, native fixtures and saved participation', async () => {
    const { client, calls } = clientFixture();
    const { events } = await loadMyCalendar(client, viewer);
    assert.deepEqual(events.map(event => event.id), ['101', '102', '107', '108', archiveEventId]);
    assert.ok(calls.some(call => call.join('|') === 'event_registrations|partner_email|player\\_one@example.invalid'));
    assert.ok(!calls.find(call => call[0] === 'calendar').includes(otherLargeEventId));
    assert.equal(exactCalendarId(Number(archiveEventId)), null);
    assert.equal(exactCalendarId(archiveEventId), archiveEventId);
});

test('a saved scored match joins the exact public Calendar event without a complete career receipt', async () => {
    const archivedMatches = [archiveEventId, archiveEventId, undefined, Number(otherLargeEventId), '106']
        .map((eventId, index) => ({
            MatchId: String(index + 1),
            Info: { EventName: 'Repeated Tournament Name', ArchivedCalendarEventId: eventId },
            Score: { IsSummary: false, Score: [{ Score1: 6, Score2: 3 }] },
        }));
    const { client, calls } = clientFixture({ participation: null, archivedMatches });
    const { events } = await loadMyCalendar(client, viewer);
    assert.deepEqual(events.map(event => event.id), ['101', '102', '107', '108', archiveEventId]);
    assert.equal(calls.find(call => call[0] === 'calendar').filter(id => id === archiveEventId).length, 1);
    assert.ok(!calls.find(call => call[0] === 'calendar').includes(otherLargeEventId));
});

test('authenticated schedules and entries still load without a player profile or the newer 4M readers', async () => {
    for (const config of [{ profile: false }, { missingRpcs: true }]) {
        const { client } = clientFixture(config);
        assert.deepEqual((await loadMyCalendar(client, viewer)).events.map(event => event.id), ['101', '102']);
    }
});

test('rejects a requested different account and discards rows if the session changes mid-read', async () => {
    const other = { id: 'other', email: 'other@example.invalid' };
    const refused = clientFixture({ viewers: [other] });
    assert.deepEqual((await loadMyCalendar(refused.client, viewer)).events, []);
    assert.deepEqual(refused.calls, []);

    const changed = clientFixture({ viewers: [viewer, other] });
    assert.deepEqual((await loadMyCalendar(changed.client, viewer)).events, []);
});


test('signed-in Home shows exact published sides, saved results and the actual player’s payment action', async () => {
    const { client } = clientFixture();
    const data = await loadSavedHomeSchedule(client, viewer, undefined, new Date('2026-12-09T22:30:00Z'));
    assert.deepEqual(data.upcomingEvents.map(event => [event.db_id, event.entryCta?.action]), [
        ['101', 'manage'], ['102', 'pay'], ['107', undefined],
    ]);
    assert.deepEqual(data.pastEvents.map(event => event.id), ['108', archiveEventId]);
    assert.deepEqual(data.upcomingMatches.map(match => [match.Info.NativeEventId, match.Info.Challenger.Name, match.Info.Court]), [
        ['107', 'Home', 'Court 2'],
    ]);
    assert.deepEqual(data.pastMatches.map(match => match.Info.NativeEventId), ['108']);
});
