import assert from 'node:assert/strict';
import test from 'node:test';
import { createImpersonatedEventClient } from '../../src/pages/admin-preview/tournament/impersonatedEventClient.js';

const event = { id: 17, organisationId: 'host-a' };
const eventRecord = { id: event.id, organisation_id: event.organisationId, is_manual: true };

function fixture({ calendarEvent = eventRecord, snapshot = eventRecord, checkAccess = async () => {}, isCurrent = () => true, scopeId = 'org:host-a' } = {}) {
    const reads = [];
    const writes = [];
    const raw = {
        auth: {},
        from(table) {
            assert.equal(table, 'calendar');
            return { select() {
                const filters = {};
                const query = {
                    eq(column, value) { filters[column] = value; return query; },
                    async maybeSingle() { reads.push(filters); return { data: calendarEvent }; },
                };
                return query;
            } };
        },
        async rpc(method, args) {
            writes.push([method, args]);
            return { data: method === 'tm_snapshot' ? { event: snapshot } : { saved: true } };
        },
    };
    const client = createImpersonatedEventClient(raw, { ...event, checkAccess }, scopeId, isCurrent);
    return { client, reads, writes };
}

test('Super Admin tournament operations stay on the impersonated event', async () => {
    let checks = 0;
    const { client, reads, writes } = fixture({ checkAccess: async () => { checks++; } });
    const score = { p_event: 17, p_match: 'match-one' };
    await client.rpc('tm_snapshot', { p_event: '17' });
    await client.rpc('tm_record_reviewed_result', score);
    await client.rpc('confirm_admin_native_ranking_awards', { p_event: 17 });
    assert.equal(checks, 3);
    assert.deepEqual(reads, [{ id: 17, organisation_id: 'host-a' }, { id: 17, organisation_id: 'host-a' }]);
    assert.deepEqual(writes, [['tm_snapshot', { p_event: '17' }], ['tm_record_reviewed_result', score],
        ['confirm_admin_native_ranking_awards', { p_event: 17 }]]);

    const rejected = [
        ['tm_list_events', {}], ['tm_set_access', { p_event: 17 }],
        ['tm_record_reviewed_result', { p_event: 18 }], ['native_record_reviewed_main_result', { p_event_id: 18 }],
        ['tm_finish_reviewed_tournament', { p_event: 17, p_organisation: 'host-b' }],
    ];
    for (const [method, params] of rejected) {
        await assert.rejects(async () => client.rpc(method, params), /authorised organisation/);
    }
    assert.equal(writes.length, 3);
});

test('Host changes and expired impersonation stop tournament writes', async () => {
    const moved = fixture({ snapshot: { ...eventRecord, organisation_id: 'host-b' }, calendarEvent: null });
    await assert.rejects(async () => moved.client.rpc('tm_snapshot', { p_event: 17 }), /authorised organisation/);
    await assert.rejects(async () => moved.client.rpc('tm_record_reviewed_result', { p_event: 17 }), /authorised organisation/);
    assert.equal(moved.writes.length, 1);

    const changed = fixture({ scopeId: 'org:host-b' });
    await assert.rejects(async () => changed.client.rpc('tm_snapshot', { p_event: 17 }), /authorised organisation/);
    assert.equal(changed.writes.length, 0);

    const expired = fixture({ checkAccess: async () => { throw new Error('Current assignments changed'); } });
    await assert.rejects(async () => expired.client.rpc('tm_record_reviewed_result', { p_event: 17 }), /assignments changed/);
    assert.equal(expired.writes.length, 0);

    let current = true;
    const left = fixture({ isCurrent: () => current, checkAccess: async () => { current = false; } });
    await assert.rejects(async () => left.client.rpc('tm_record_reviewed_result', { p_event: 17 }), /authorised organisation/);
    assert.equal(left.writes.length, 0);
});
