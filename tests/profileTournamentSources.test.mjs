import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { buildProfileTournaments, profileEventDestination, readProfileSavedParticipation, showPlayerTournaments } from '../src/utils/profileTournamentSources.js';

const player = { id: 100, email: 'fictional@example.test', name: 'Fictional Player' };
const ownedEvent = {
    id: 112, slug: '4m-open', event_name: '4M Open', rankedin_id: '75314',
    rankedin_url: 'https://www.rankedin.com/en/tournament/75314',
    start_date: '2099-01-20', end_date: '2099-01-21',
};
const scheduled = { id: 117, slug: '4m-winter', event_name: '4M Winter', start_date: '2099-02-01' };
const local = {
    localRegs: [{
        event_id: ownedEvent.id, calendar: ownedEvent, partner_email: player.email, payment_status: 'paid', partner_payment_status: 'pending',
    }],
    scheduleRows: [{ calendar: ownedEvent }, { calendar: scheduled }],
    participants: [{ event_id: ownedEvent.id, is_paid: true }],
};

test('4M events and the pending partner payment are available while legacy history is still loading', async () => {
    let provideLegacy;
    const legacy = new Promise(resolve => { provideLegacy = resolve; });
    const observed = [], requests = [];
    const signal = new AbortController().signal;
    const client = {
        from(table) {
            requests.push(table);
            const query = {
                select: () => query, eq: () => query, or: () => query,
                in(field, values) {
                    assert.equal(field, 'event_id');
                    assert.deepEqual(values, requests.includes('calendar') ? [scheduled.id, 81] : [scheduled.id]);
                    return query;
                },
                async abortSignal(actual) {
                    assert.equal(actual, signal);
                    return { data: table === 'calendar' ? [{
                        id: 81, slug: 'saved-open', rankedin_id: '24', rankedin_url: '/en/tournament/24',
                        event_name: 'Saved past Open', start_date: '2023-06-01',
                    }] : [] };
                },
            };
            return query;
        },
    };
    const processing = showPlayerTournaments({
        signal,
        read4M: async () => local,
        readLegacy: () => legacy,
        build: (snapshot, history) => buildProfileTournaments(client, player, snapshot, history, signal),
        show: result => observed.push(result),
    });

    await setImmediate();
    assert.equal(observed.length, 1);
    assert.deepEqual(requests, ['payments']);
    assert.deepEqual(observed[0].upcoming.map(event => event.name), ['4M Open', '4M Winter']);
    assert.equal(observed[0].upcoming[0].payment_status, 'pending');
    assert.equal(observed[0].upcoming[0].isPaid, false);
    assert.equal(observed[0].upcoming[0].isRegistered, true);
    assert.equal(observed[0].upcoming[0].fromSchedule, true);
    assert.equal(observed[0].upcoming[1].isRegistered, false);

    provideLegacy([
        { id: 75314, providerTournamentId: '75314', event_name: 'Older 4M Open', start_date: '2023-05-01', state: 4 },
        { id: 75314, providerTournamentId: null, event_name: 'Separate club league', start_date: '2023-06-12', state: 4 },
        { id: 24, providerTournamentId: '24', event_name: 'Legacy Open', start_date: '2023-06-01', state: 4 },
    ]);
    await processing;
    assert.equal(observed.length, 2);
    assert.deepEqual(observed[1].upcoming, observed[0].upcoming);
    assert.deepEqual(observed[1].past.map(event => [event.name || event.event_name, event.slug]), [
        ['Separate club league', undefined], ['Saved past Open', 'saved-open'],
    ]);
});

test('a failed legacy request or a changed player context cannot clear the 4M events', async () => {
    const updates = [];
    const common = {
        read4M: async () => ['4M event'],
        build: (current, history) => [...current, ...history],
        show: rows => updates.push(rows),
    };
    await showPlayerTournaments({
        ...common,
        signal: new AbortController().signal,
        readLegacy: async () => { throw new Error('Offline'); },
    });
    const controller = new AbortController();
    await showPlayerTournaments({
        ...common,
        signal: controller.signal,
        readLegacy: async () => ['old account history'],
        show: rows => { updates.push(rows); controller.abort(); },
    });
    assert.deepEqual(updates, [['4M event'], ['4M event']]);
});

test('verified participation appears with 4M events and cannot launch RankedIn when disabled', async () => {
    const signal = new AbortController().signal;
    const player = { id: '54', name: 'Saved Player', email: 'saved@example.invalid', rankedin_id: 'R000000054' };
    const eventId = '9007199254740993';
    const reads = [];
    const archive = {
        source: 'archive', coverage: 'complete-provider-feed', playerId: player.id, rankedinId: player.rankedin_id,
        providerPlayerId: '154', snapshotId: '00000000-0000-4000-8000-000000000054',
        projectionId: 'a'.repeat(32), updatedAt: '2026-12-08T11:00:00Z', total: 3,
        events: [
            { providerId: '671', kind: 'tournament', name: 'Saved open', startDate: '2023-11-12', endDate: null, calendarId: eventId },
            { providerId: '672', kind: 'tournament', name: 'Archive without calendar', startDate: '2023-11-11', endDate: null },
            { providerId: '673', kind: 'clubleague', name: 'Hidden fixture', startDate: '2023-11-10', endDate: null, calendarId: '50' },
        ],
    };
    const client = {
        rpc(name, args) {
            reads.push([name, args]);
            return Promise.resolve({ data: archive });
        },
        from(table) {
            const operation = {
                select: () => operation, eq: () => operation, or: () => operation,
                in(column, ids) {
                    reads.push([table, column, ids]);
                    return operation;
                },
                abortSignal() {
                    return Promise.resolve({ data: table === 'calendar' ? [
                        { id: Number(eventId), event_id_text: eventId, slug: 'verified-open', is_visible: true, sanction_status: 'approved' },
                        { id: 50, slug: 'unpublished', is_visible: false },
                    ] : [] });
                },
            };
            return operation;
        },
    };
    const saved = await readProfileSavedParticipation(client, player, signal);
    assert.deepEqual(saved.map(row => profileEventDestination(row, false)), [
        { path: '/calendar/verified-open', external: false }, null, null,
    ]);
    assert.equal(saved[0].db_id, eventId);
    assert.deepEqual(reads[1], ['calendar', 'id', [eventId, '50']]);
    assert.deepEqual(profileEventDestination({ id: 975 }, true),
        { path: 'https://www.rankedin.com/en/tournament/975', external: true });
    assert.equal(profileEventDestination({ id: 975 }, false), null);

    const views = [];
    await showPlayerTournaments({
        signal,
        read4M: async () => ({ localRegs: [], scheduleRows: [], participants: [] }),
        readSaved: async () => saved,
        build: (snapshot, legacy, signal, archive) => buildProfileTournaments(client, player, snapshot, legacy, signal, archive),
        show: rows => views.push(rows),
    });
    assert.deepEqual(views.map(view => view.past.map(row => row.name)), [
        [], ['Saved open', 'Archive without calendar', 'Hidden fixture'],
    ]);
    assert.ok(reads.every(read => !JSON.stringify(read).includes('rankedin.com')));
});
