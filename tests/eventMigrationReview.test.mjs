import test from 'node:test';
import assert from 'node:assert/strict';
import { EventMigrationReviewUnavailable, loadEventMigrationReview, requestReviewedEventArchive } from '../src/pages/admin-preview/eventMigrationReview.js';

const row = {
    eventId: '9223372036854775807', eventName: 'Growthpoint rehearsal', startDate: '2026-10-12', endDate: '2026-10-18',
    providerId: '75314', eventType: 'tournament', state: 'rankedin', archiveStatus: 'needs_review', queueEligible: true,
    archiveUpdatedAt: '2026-11-30T09:03:00+02:00', linkConflict: false,
    evidence: { draw: 'archived', schedule: 'provider', roster: 'pending', results: 'archived', points: 'provider' },
};
const counts = { native: 4, archived: 1, rankedin: 1, setup: 3, excluded: 2 };
const report = { total: 1, offset: 0, limit: 25, counts, events: [row] };
const reply = (data, error = null) => ({ rpc: async () => ({ data, error }) });

test('review requests the exact filter and accepts search totals from all source states', async () => {
    const signal = new AbortController().signal;
    const result = await loadEventMigrationReview({
        client: { rpc(name, args) {
            assert.equal(name, 'get_admin_event_migration_review');
            assert.deepEqual(args, { p_search: '%Growthpoint_', p_filter: 'rankedin', p_limit: 25, p_offset: 0 });
            return Object.assign(Promise.resolve(), { abortSignal: async value => {
                assert.equal(value, signal);
                return { data: { ...report, events: [{ ...row, organiserEmail: 'private@example.test' }] } };
            } });
        } },
        search: '  %Growthpoint_  ', filter: 'rankedin', signal,
    });
    assert.deepEqual(result, report);
});

test('review distinguishes a genuine empty search, inaccessible data and corrupt counts or rows', async () => {
    const empty = { total: 0, offset: 25, limit: 25, counts: { ...counts, rankedin: 0 }, events: [] };
    assert.deepEqual(await loadEventMigrationReview({ client: reply(empty), filter: 'rankedin', offset: 25 }), empty);
    for (const bad of [
        { ...report, limit: 2 }, { ...report, total: 2 }, { ...report, events: [] },
        { ...report, events: [{ ...row, state: 'native' }] },
        { ...report, events: [{ ...row, startDate: '2026-11-31' }] },
        { ...report, events: [{ ...row, providerId: 75314 }] },
        { ...report, events: [{ ...row, linkConflict: true }] },
    ]) {
        await assert.rejects(loadEventMigrationReview({ client: reply(bad), filter: 'rankedin' }), /server returned/);
    }
    await assert.rejects(loadEventMigrationReview({ client: reply(null, { code: 'PGRST202' }) }), EventMigrationReviewUnavailable);
    await assert.rejects(loadEventMigrationReview({ client: reply(null, { code: '42501' }) }), /no longer have access/);
});

function reviewer({ status = 'queued', actualUser = 'active-staff', error = null, receipt = null, active = true, legacy = false } = {}) {
    const calls = [];
    const client = {
        auth: { async getUser() { return { data: { user: { id: actualUser, email: 'staff@example.test' } } }; } },
        async rpc(name, args) {
            calls.push([name, args]);
            if (name === 'account_is_active') return { data: active };
            if (name === 'is_super_admin') return { data: true };
            assert.equal(name, 'request_admin_event_archive');
            if (legacy && args.p_expected_event_type) return { error: { code: 'PGRST202' } };
            return { data: receipt ?? { eventId: row.eventId, providerId: row.providerId, status,
                eventType: args.p_expected_event_type,
                requestedAt: '2026-12-02T08:02:00Z' }, error };
        },
    };
    const run = (changes = {}) => requestReviewedEventArchive({
        client, event: row, expectedUserId: 'active-staff', scopeId: 'all', isCurrent: () => true, ...changes,
    });
    return { calls, run };
}

test('request verifies the actor and sends the exact reviewed IDs and event type', async () => {
    const fixture = reviewer({ status: 'running' });
    const receipt = await fixture.run();
    assert.equal(receipt.status, 'running');
    assert.deepEqual(fixture.calls, [
        ['account_is_active', undefined], ['is_super_admin', { user_email: 'staff@example.test' }],
        ['request_admin_event_archive', { p_event: row.eventId, p_expected_provider_id: row.providerId, p_expected_event_type: row.eventType }],
    ]);
});

test('request rejects stale actors, eligibility, scope and foreign confirmations', async () => {
    const differentActor = reviewer({ actualUser: 'another-staff' });
    await assert.rejects(differentActor.run(), /Sign in again/);
    assert.deepEqual(differentActor.calls, []);
    const expired = reviewer({ active: false });
    await assert.rejects(expired.run(), /super-admin account/);
    assert.equal(expired.calls.length, 2);
    const noWrite = reviewer();
    await assert.rejects(noWrite.run({ scopeId: 'tenant' }), /all-workspaces/);
    await assert.rejects(noWrite.run({ event: { ...row, queueEligible: false } }), /eligible event/);
    assert.deepEqual(noWrite.calls, []);
    await assert.rejects(reviewer({ error: { code: '40001' } }).run(), /changed/);
    await assert.rejects(reviewer({ receipt: { eventId: '42', providerId: row.providerId, status: 'queued' } }).run(), /exact archive request/);
});

test('only previous competition formats can fall back to the legacy request and a typed receipt must match', async () => {
    const legacy = reviewer({ legacy: true });
    assert.equal((await legacy.run()).status, 'queued');
    assert.deepEqual(legacy.calls.filter(([name]) => name === 'request_admin_event_archive').map(([, args]) => args), [
        { p_event: row.eventId, p_expected_provider_id: row.providerId, p_expected_event_type: 'tournament' },
        { p_event: row.eventId, p_expected_provider_id: row.providerId },
    ]);
    const club = { ...row, eventType: 'club_league' };
    const missing = reviewer({ legacy: true });
    await assert.rejects(missing.run({ event: club }), EventMigrationReviewUnavailable);
    assert.equal(missing.calls.filter(([name]) => name === 'request_admin_event_archive').length, 1);
    const wrongType = reviewer({ receipt: { eventId: row.eventId, providerId: row.providerId, eventType: 'team_league',
        status: 'queued', requestedAt: '2026-12-02T08:02:00Z' } });
    await assert.rejects(wrongType.run({ event: club }), /exact archive request/);
});
