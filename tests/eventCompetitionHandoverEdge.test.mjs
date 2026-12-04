import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createCompetitionHandoverHandler } from '../supabase/functions/event-competition-handover/handler.mjs';

const operatorId = '10000000-0000-4000-8000-000000000001';
const sessionId = '10000000-0000-4000-8000-000000000002';
const eventId = '9007199254741001';
const providerId = '9007199254741002';
const reviewToken = 'a'.repeat(64);
const checkedAt = '2026-12-04T08:00:00Z';
const reviewName = 'review_admin_event_competition_handover';
const clearanceName = 'record_admin_competition_handover_clearance';
const confirmName = 'confirm_admin_event_competition_handover';
const ready = { eventId, eventName: 'Fixture Open', providerId, reviewToken, reason: null,
    startDate: '2026-12-12', state: 'ready', handedOverAt: null };
const complete = { ...ready, reviewToken: null, state: 'complete', handedOverAt: checkedAt };
const clear = { state: 'clear', reason: null, checkedAt, providerId };

function tokenFor(claims = {}) {
    return 'header.' + Buffer.from(JSON.stringify({ sub: operatorId, session_id: sessionId, role: 'authenticated', ...claims })).toString('base64url') + '.signature';
}

function makeFixture(overrides = {}) {
    const calls = [];
    const url = 'https://fourm.fixture.invalid';
    const handler = createCompetitionHandoverHandler({ url, key: 'anonymous-key-fixture', serviceKey: 'service-key-fixture',
        createClient: (actualUrl, key, options) => {
            assert.equal(actualUrl, url);
            assert.deepEqual(options.auth, { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false });
            if (key === 'service-key-fixture') {
                assert.equal(options.global, undefined);
                calls.push(['service client']);
                return { rpc: async (name, args) => {
                    assert.equal(name, clearanceName);
                    calls.push([name, args]);
                    return overrides.clearanceResult || { data: true };
                } };
            }
            assert.equal(key, 'anonymous-key-fixture');
            return {
                auth: { getUser: async token => {
                    assert.equal(options.global.headers.Authorization, 'Bearer ' + token);
                    calls.push(['auth']);
                    return overrides.authResult || { data: { user: { id: operatorId } } };
                } },
                rpc: async (name, args) => {
                    calls.push([name, args]);
                    if (name === reviewName) return overrides.reviewResult || { data: { ...ready, ignored: 'local-private-data' } };
                    assert.equal(name, confirmName);
                    return overrides.receiptResult || { data: { ...complete, ignored: 'actual-private-receipt' } };
                },
            };
        },
        readEvidence: async id => {
            calls.push(['RankedIn', id]);
            if (overrides.sourceThrows) throw new Error('raw-private-source-error');
            return { ...(overrides.source || clear), ignored: 'raw-private-provider-data' };
        },
    });
    return { handler, calls };
}

function submit(handler, body, token = tokenFor()) {
    const authorization = token ? { authorization: 'Bearer ' + token } : {};
    return handler(new Request('https://edge.fixture.invalid/', {
        method: 'POST', headers: { ...authorization, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
}

function confirm(handler, token = reviewToken) {
    return submit(handler, { action: 'confirm', eventId, reviewToken: token });
}

test('protocol rejects unsigned, malformed, oversized and anonymous requests before any evidence checks', async () => {
    const { handler, calls } = makeFixture();
    const preflight = await handler(new Request('https://edge.fixture.invalid/', { method: 'OPTIONS' }));
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
    assert.equal((await handler(new Request('https://edge.fixture.invalid/'))).status, 405);
    assert.equal((await submit(handler, { action: 'review', eventId }, '')).status, 401);
    for (const malformed of [
        { action: 'review', eventId: Number(eventId) }, { action: 'review', eventId: '9223372036854775808' },
        { action: 'review', eventId: '0123' }, { action: 'open', eventId },
        { action: 'confirm', eventId }, { action: 'confirm', eventId, reviewToken: 'z'.repeat(64) },
        { action: 'review', eventId, ignore: 'x'.repeat(2048) },
    ]) assert.equal((await submit(handler, malformed)).status, 400);
    assert.deepEqual(calls, []);
    for (const claims of [{ is_anonymous: true }, { session_id: null }, { role: 'service_role' }, { sub: sessionId }]) {
        assert.equal((await submit(handler, { action: 'review', eventId }, tokenFor(claims))).status, 401);
    }
    assert.deepEqual(calls, Array(4).fill(['auth']));
    const unsigned = makeFixture({ authResult: { error: { message: 'raw auth diagnostic' } } });
    const badAuth = await submit(unsigned.handler, { action: 'review', eventId });
    assert.deepEqual(await badAuth.json(), { code: 'sign_in_required' });
    assert.deepEqual(unsigned.calls, [['auth']]);
});

test('review verifies operator access before exact provider read and returns no internal data', async () => {
    const { handler, calls } = makeFixture();
    const response = await submit(handler, { action: 'review', eventId, providerId: '99', sessionId: 'forged' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), { ...ready, sourceCheck: clear });
    assert.deepEqual(calls, [['auth'], [reviewName, { p_event: eventId }], ['RankedIn', providerId]]);

    const denied = makeFixture({ reviewResult: { error: { code: '42501', message: 'private database error' } } });
    const notAdmin = await submit(denied.handler, { action: 'review', eventId });
    assert.equal(notAdmin.status, 403);
    assert.deepEqual(await notAdmin.json(), { code: 'not_authorized' });
    assert.deepEqual(denied.calls, [['auth'], [reviewName, { p_event: eventId }]]);
});

test('local blocked and foreign event reviews never contact RankedIn', async () => {
    const blockedReview = { ...ready, state: 'blocked', reviewToken: null, reason: 'Provider publish evidence exists.' };
    const blocked = makeFixture({ reviewResult: { data: blockedReview } });
    const response = await submit(blocked.handler, { action: 'review', eventId });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...blockedReview, sourceCheck: null });
    assert.deepEqual(blocked.calls, [['auth'], [reviewName, { p_event: eventId }]]);

    const foreign = makeFixture({ reviewResult: { data: { ...ready, eventId: '31' } } });
    assert.equal((await submit(foreign.handler, { action: 'review', eventId })).status, 503);
    assert.deepEqual(foreign.calls, [['auth'], [reviewName, { p_event: eventId }]]);
});

test('confirmation freshly verifies provider evidence and records both exact session and exact review', async () => {
    const { handler, calls } = makeFixture();
    const response = await submit(handler, { action: 'confirm', eventId, reviewToken,
        sessionId: 'forged-session', providerId: '99', actorId: 'forged-actor', sourceCheck: clear });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...complete, sourceCheck: null });
    assert.deepEqual(calls, [
        ['auth'], [reviewName, { p_event: eventId }], ['RankedIn', providerId], ['service client'],
        [clearanceName, { p_event: eventId, p_actor: operatorId, p_session_id: sessionId, p_expected_provider_id: providerId,
            p_review_token: reviewToken, p_checked_at: checkedAt }],
        [confirmName, { p_event: eventId, p_review_token: reviewToken }],
    ]);
});

test('changed review tokens or missing live evidence cannot create clearance or move the event', async () => {
    const previousReview = makeFixture();
    const conflict = await confirm(previousReview.handler, 'b'.repeat(64));
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { code: 'review_changed' });
    assert.deepEqual(previousReview.calls, [['auth'], [reviewName, { p_event: eventId }]]);

    for (const configuration of [
        { source: { ...clear, state: 'blocked', reason: 'external_entries' } },
        { source: { ...clear, state: 'unavailable', reason: 'evidence_incomplete' } },
        { source: { ...clear, providerId: '99' } },
        { source: { ...clear, checkedAt: 'invalid' } },
        { source: { ...clear, state: 'blocked', reason: 'constructor' } },
        { sourceThrows: true },
    ]) {
        const fixture = makeFixture(configuration);
        const response = await confirm(fixture.handler);
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.equal(result.state, 'ready');
        assert.equal(result.sourceCheck.providerId, providerId);
        assert.notEqual(result.sourceCheck.state, 'clear');
        assert.doesNotMatch(JSON.stringify(result), /raw-private/);
        assert.deepEqual(fixture.calls, [['auth'], [reviewName, { p_event: eventId }], ['RankedIn', providerId]]);
    }
});

test('failed clearance, concurrent local change and an inexact receipt return safe errors', async () => {
    for (const [configuration, expectedStatus, expectedCode] of [
        [{ clearanceResult: { data: false } }, 503, 'handover_unavailable'],
        [{ clearanceResult: { error: { code: 'PGRST202', message: 'private RPC lookup hints' } } }, 503, 'handover_unavailable'],
        [{ clearanceResult: { error: { code: '40001', message: 'private SQL lookup hints' } } }, 409, 'review_changed'],
        [{ receiptResult: { error: { code: '40001', message: 'private SQL lookup hints' } } }, 409, 'review_changed'],
        [{ receiptResult: { data: { ...complete, providerId: '8000' } } }, 503, 'handover_unavailable'],
    ]) {
        const fixture = makeFixture(configuration);
        const response = await confirm(fixture.handler);
        assert.equal(response.status, expectedStatus);
        assert.deepEqual(await response.json(), { code: expectedCode });
        if (configuration.clearanceResult) assert.equal(fixture.calls.at(-1)[0], clearanceName);
    }
});

test('completed event reviews and exact confirmation retries use saved receipts', async () => {
    const fixture = makeFixture({ reviewResult: { data: complete } });
    const reviewResponse = await submit(fixture.handler, { action: 'review', eventId });
    assert.deepEqual(await reviewResponse.json(), { ...complete, sourceCheck: null });
    const retryResponse = await confirm(fixture.handler);
    assert.deepEqual(await retryResponse.json(), { ...complete, sourceCheck: null });
    assert.deepEqual(fixture.calls, [
        ['auth'], [reviewName, { p_event: eventId }], ['auth'], [reviewName, { p_event: eventId }],
        [confirmName, { p_event: eventId, p_review_token: reviewToken }],
    ]);
});

test('the Supabase client sends the user token for Auth, review and confirm, and service credentials only for clearance', async () => {
    const callerKey = 'public-key-fixture';
    const serviceKey = 'service-key-fixture';
    const calls = [];
    const mockHttp = async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        const apikey = request.headers.get('apikey');
        const bearer = request.headers.get('authorization');
        const args = request.method === 'POST' ? await request.json() : null;
        calls.push([path, apikey, bearer, args]);
        if (path === '/auth/v1/user') return Response.json({ id: operatorId, email: 'operator@fixture.invalid' });
        if (path.endsWith(reviewName)) return Response.json(ready);
        if (path.endsWith(clearanceName)) return Response.json(true);
        if (path.endsWith(confirmName)) return Response.json(complete);
        throw new Error('Unexpected synthetic request');
    };
    const handler = createCompetitionHandoverHandler({
        url: 'https://fourm.fixture.invalid', key: callerKey, serviceKey,
        createClient: (url, key, options) => createClient(url, key, { ...options, global: { ...options.global, fetch: mockHttp } }),
        readEvidence: async () => clear,
    });
    const response = await confirm(handler);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...complete, sourceCheck: null });
    const callerBearer = 'Bearer ' + tokenFor();
    assert.deepEqual(calls, [
        ['/auth/v1/user', callerKey, callerBearer, null],
        ['/rest/v1/rpc/' + reviewName, callerKey, callerBearer, { p_event: eventId }],
        ['/rest/v1/rpc/' + clearanceName, serviceKey, 'Bearer ' + serviceKey, {
            p_event: eventId, p_actor: operatorId, p_session_id: sessionId, p_expected_provider_id: providerId,
            p_review_token: reviewToken, p_checked_at: checkedAt,
        }],
        ['/rest/v1/rpc/' + confirmName, callerKey, callerBearer, { p_event: eventId, p_review_token: reviewToken }],
    ]);
});
