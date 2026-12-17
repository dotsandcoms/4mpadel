import assert from 'node:assert/strict';
import test from 'node:test';
import { readEventRankingHandoff, readRankingHandoffPage } from '../src/pages/admin-preview/tournament/rankingHandoff.js';
import { canReviewNativeRanking } from '../src/pages/admin-preview/nativeDrawRanking.js';

const row = {
    eventId: '41', eventName: 'Fictional tournament',
    divisionId: '20000000-0000-4000-8000-000000000001', divisionName: 'Men’s Open',
    drawId: '20000000-0000-4000-8000-000000000002', format: 'knockout',
    finishedAt: '2026-12-09T18:39:23.123456Z', state: 'awaiting_review',
};
const snapshot = {
    divisions: [{ id: row.divisionId }],
    draws: [{ id: row.drawId, event_id: 41, division_id: row.divisionId, draw_kind: 'main', format: 'knockout' }],
    tournamentFinish: { finishedAt: '2026-12-09T18:39:23.123456+00:00' },
};
const cursor = { finishedAt: row.finishedAt, divisionId: row.divisionId };
const responses = (data, check = () => {}) => ({ rpc(name, args) { check(name, args); return Promise.resolve(data); } });

test('completed round robins can be reviewed in the queue and the exact event', async () => {
    const draw = { ...snapshot.draws[0], format: 'group_only', status: 'completed' };
    const rows = [{ ...row, format: draw.format }];
    assert.equal(canReviewNativeRanking(draw), true);
    for (const invalid of [{ draw_kind: 'silver' }, { status: 'published' }, { format: 'americano' }]) {
        assert.equal(canReviewNativeRanking({ ...draw, ...invalid }), false);
    }
    const page = { rows: [row, { ...rows[0], divisionId: '20000000-0000-4000-8000-000000000006' }], nextCursor: null };
    assert.deepEqual(await readRankingHandoffPage(responses({ data: page })), page);
    assert.deepEqual(await readEventRankingHandoff(responses({ data: { eventId: row.eventId, rows } }),
        { p_event: 41 }, { ...snapshot, draws: [draw] }), rows);
});

test('organiser status must match the verified exact finish, division and current main draw', async () => {
    const scope = { p_event: 41, p_organisation: '20000000-0000-4000-8000-000000000003' };
    const response = responses({ data: { eventId: row.eventId, rows: [row] } }, (name, args) => {
        assert.equal(name, 'tm_rankings_handoff_status');
        assert.deepEqual(args, scope);
    });
    assert.deepEqual(await readEventRankingHandoff(response, scope, snapshot), [row]);
    for (const changed of [{ eventId: '42' }, { format: 'group_knockout' },
        { drawId: '20000000-0000-4000-8000-000000000008' }, { finishedAt: '2026-12-09T18:40:00.000001Z' }]) {
        await assert.rejects(readEventRankingHandoff(responses({
            data: { eventId: row.eventId, rows: [{ ...row, ...changed }] },
        }), scope, snapshot), /tournament changed/);
    }
    assert.equal(await readEventRankingHandoff(responses({ error: { code: 'PGRST202' } }), scope, snapshot), null);
    await assert.rejects(readEventRankingHandoff(responses({
        error: { code: '42883', message: 'a required internal predecessor is missing' },
    }), scope, snapshot), /could not load/);
});

test('platform queue forwards the precise cursor, rejects stale cursor reuse and validates page bounds', async () => {
    const checkScope = (name, args) => {
        assert.equal(name, 'list_admin_rankings_handoffs');
        assert.deepEqual(args, { p_limit: 20, p_before_at: cursor.finishedAt, p_before_division: cursor.divisionId });
    };
    const older = { ...row, finishedAt: '2026-12-08T19:37:11.000004Z',
        divisionId: '20000000-0000-4000-8000-000000000005', state: 'needs_finalisation' };
    const page = { rows: [older], nextCursor: null };
    assert.deepEqual(await readRankingHandoffPage(responses({ data: page }, checkScope), cursor), page);
    await assert.rejects(readRankingHandoffPage(responses({ data: { rows: [row], nextCursor: null } }), cursor), /page could not be verified/);
    await assert.rejects(readRankingHandoffPage(responses({ data: { rows: [older], nextCursor: cursor } })), /page could not be verified/);
    await assert.rejects(readRankingHandoffPage(responses({
        data: { rows: [{ ...row, state: 'unknown' }], nextCursor: null },
    })), /response could not be verified/);
    await assert.rejects(readRankingHandoffPage(responses({ error: { code: 'PGRST202' } })), /unavailable/);
});
