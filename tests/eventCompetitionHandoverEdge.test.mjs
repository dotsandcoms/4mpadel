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
const handoverRosterReviewName = 'review_admin_competition_handover_roster';
const handoverRosterClearanceName = 'record_admin_competition_handover_roster_clearance';
const handoverExportClearanceName = 'record_admin_competition_handover_export_clearance';
const externalClearanceName = 'record_admin_external_competition_handover_clearance';
const externalReadinessName = 'review_admin_external_competition_handover_readiness';
const confirmName = 'confirm_admin_event_competition_handover';
const exportConfirmName = 'confirm_admin_event_competition_handover_export';
const transferReviewName = 'review_admin_competition_roster_transfer';
const transferApplyName = 'apply_admin_competition_roster_transfer';
const externalTransferReviewName = 'review_admin_external_competition_roster_transfer';
const externalTransferApplyName = 'apply_admin_external_competition_roster_transfer';
const transferReceiptName = 'read_admin_competition_roster_transfer_receipt';
const rosterSourceName = 'review_admin_event_roster_source';
const setupReviewName = 'review_admin_event_rankedin_divisions';
const setupApplyName = 'apply_admin_event_rankedin_divisions';
const receiptLinkReviewName = 'review_admin_external_competition_receipt_links';
const receiptLinkApplyName = 'apply_admin_external_competition_receipt_links';
const paidPairReviewName = 'review_admin_external_competition_paid_pair_transfer';
const paidPairApplyName = 'apply_admin_external_competition_paid_pair_transfer';
const paidPairReceiptName = 'read_admin_external_competition_paid_pair_transfer_receipt';
const rosterReviewName = 'review_admin_event_roster_reconciliation';
const identityCandidatesName = 'review_admin_event_roster_identity_candidates';
const guestReviewName = 'review_admin_event_roster_guest';
const guestListName = 'list_admin_event_roster_guest_links';
const savedGuestName = 'review_admin_saved_roster_guest';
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
                    calls.push([name, args]);
                    if (name === rosterReviewName) return overrides.rosterResult;
                    if (name === identityCandidatesName) return overrides.candidateResult;
                    if (name === guestReviewName) return overrides.guestResult;
                    if (name === guestListName) return overrides.guestListResult;
                    if (name === savedGuestName) return overrides.savedGuestResult;
                    if (name === handoverRosterReviewName) return overrides.handoverRosterResult;
                    if (name === handoverRosterClearanceName) return overrides.handoverRosterClearance || { data: true };
                    if (name === handoverExportClearanceName) return overrides.handoverExportClearance || { data: true };
                    if (name === externalClearanceName) return overrides.externalClearanceResult || { data: true };
                    if (name === externalReadinessName) return overrides.externalReadinessResult || { data: true };
                    if (name === transferReviewName || name === externalTransferReviewName) return overrides.transferPlanResult;
                    if (name === transferApplyName || name === externalTransferApplyName) return overrides.transferApplyResult;
                    if (name === transferReceiptName) return overrides.transferReceiptResult || { data: null };
                    if (name === setupReviewName) return overrides.setupReviewResult;
                    if (name === setupApplyName) return overrides.setupApplyResult;
                    if (name === receiptLinkReviewName) return overrides.receiptLinkReviewResult;
                    if (name === receiptLinkApplyName) return overrides.receiptLinkApplyResult;
                    if (name === paidPairReviewName) return overrides.paidPairReviewResult;
                    if (name === paidPairApplyName) return overrides.paidPairApplyResult;
                    if (name === paidPairReceiptName) return overrides.paidPairReceiptResult || { data: null };
                    assert.equal(name, clearanceName);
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
                    if (name === rosterSourceName) return overrides.rosterSourceResult || { data: { eventId, providerId } };
                    assert.ok(name === confirmName || name === exportConfirmName);
                    return overrides.receiptResult || { data: { ...complete, ignored: 'actual-private-receipt' } };
                },
            };
        },
        readEvidence: async (id, { signal, allowRegisteredRoster, rosterExport, requireClosedRegistration, includeReceiptMembers }) => {
            assert.equal(signal instanceof AbortSignal, true);
            assert.equal(allowRegisteredRoster, true);
            calls.push(['RankedIn', id]);
            if (overrides.sourceThrows) throw new Error('raw-private-source-error');
            if (overrides.onReadEvidence) return overrides.onReadEvidence(rosterExport, requireClosedRegistration, includeReceiptMembers);
            return { ...(overrides.source || clear), ignored: 'raw-private-provider-data' };
        },
        readRoster: async (id, { signal, findIdentityCandidates }) => {
            assert.equal(signal instanceof AbortSignal, true);
            assert.equal(typeof findIdentityCandidates, 'function');
            calls.push(['RankedIn roster', id]);
            if (overrides.rosterThrows) throw new Error('raw private roster provider error');
            if (overrides.onReadRoster) return overrides.onReadRoster(findIdentityCandidates);
            return overrides.roster;
        },
        readGuest: async (id, { classId, entryId, signal }) => {
            assert.equal(signal instanceof AbortSignal, true);
            calls.push(['RankedIn guest', id, classId, entryId]);
            if (overrides.guestThrows) throw new Error('raw guest source error');
            return 'guestOfficial' in overrides ? overrides.guestOfficial : officialGuest;
        },
        readClassSetup: async (id, { signal }) => {
            assert.ok(signal instanceof AbortSignal);
            calls.push(['RankedIn classes', id]);
            return overrides.setupEvidence;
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

function confirm(handler, token = reviewToken, rosterToken) {
    return submit(handler, { action: 'confirm', eventId, reviewToken: token, rosterToken });
}

function reviewRoster(handler, token = tokenFor()) {
    return submit(handler, { action: 'roster', eventId, providerId: '10', p_classes: [], sessionId: 'forged' }, token);
}

const setupClasses = [{ classId: '801', name: 'Open doubles' }, { classId: '802', name: 'Mixed doubles' }];
const setupEvidence = { state: 'ready', reason: null, providerId, checkedAt, classes: setupClasses };
const setupScope = { p_event: eventId, p_actor: operatorId, p_session_id: sessionId,
    p_expected_provider_id: providerId, p_checked_at: checkedAt, p_classes: setupClasses };
const setupRequest = { action: 'division_setup_review', eventId };
const setupConfirmation = { action: 'division_setup_confirm', eventId, reviewToken, classIds: ['801'] };
const setupDivision = '10000000-0000-4000-8000-000000000080';

test('division setup rejects forged provider evidence and checks event authority before RankedIn', async () => {
    const { handler, calls } = makeFixture({ rosterSourceResult: { error: { code: '42501' } } });
    assert.equal((await submit(handler, setupRequest, '')).status, 401);
    for (const invalid of [
        { ...setupRequest, providerId },
        { ...setupConfirmation, classIds: [] },
        { ...setupConfirmation, classIds: ['801', '801'] },
        { ...setupConfirmation, classIds: [801] },
        { ...setupConfirmation, divisionId: setupDivision },
        { ...setupConfirmation, reviewToken: 'b'.repeat(63) },
        { ...setupConfirmation, divisionSelections: [] },
        { ...setupConfirmation, divisionSelections: [{ classId: '802', divisionId: setupDivision }] },
        { ...setupConfirmation, divisionSelections: [{ classId: '801', divisionId: setupDivision, divisionName: 'Forged' }] },
        { ...setupConfirmation, divisionSelections: [{ classId: '801', divisionId: 'not-a-uuid' }] },
        { ...setupConfirmation, classIds: ['801', '802'], divisionSelections: [
            { classId: '801', divisionId: setupDivision },
            { classId: '802', divisionId: setupDivision },
        ] },
        { ...setupConfirmation, classIds: ['801', '802'], divisionSelections: [
            { classId: '801', divisionId: setupDivision },
            { classId: '801', divisionId: sessionId },
        ] },
    ]) assert.equal((await submit(handler, invalid)).status, 400);
    assert.deepEqual(calls, []);
    assert.equal((await submit(handler, setupRequest)).status, 403);
    assert.deepEqual(calls, [['auth'], [rosterSourceName, { p_event: eventId }]]);
});

test('division setup projects the verified classes and refreshes their source before applying the exact selection', async () => {
    const classes = [
        { ...setupClasses[0], status: 'create', divisionId: null, divisionName: null, reason: null },
        { ...setupClasses[1], status: 'blocked', divisionId: null, divisionName: null, reason: 'Multiple 4M divisions have this name.' },
    ];
    const fixture = makeFixture({
        setupEvidence: { ...setupEvidence, classes: setupClasses.map(row => ({ ...row, ignored: 'private' })) },
        setupReviewResult: { data: { eventId, providerId, reviewToken, classes: classes.map(row => ({ ...row, ignored: 'private' })) } },
        setupApplyResult: { data: { eventId, providerId, saved: [{ classId: '801', action: 'create',
            divisionId: setupDivision, divisionName: 'Open doubles', ignored: 'private' }], remaining: 0 } },
    });
    const review = await submit(fixture.handler, setupRequest);
    assert.equal(review.status, 200);
    assert.deepEqual(await review.json(), { eventId, providerId, state: 'ready', checkedAt, reviewToken, classes });
    assert.deepEqual(fixture.calls, [['auth'], [rosterSourceName, { p_event: eventId }], ['RankedIn classes', providerId],
        ['service client'], [setupReviewName, setupScope]]);

    fixture.calls.length = 0;
    const confirmation = await submit(fixture.handler, setupConfirmation);
    assert.equal(confirmation.status, 200);
    assert.deepEqual(await confirmation.json(), { eventId, providerId, state: 'complete', remaining: 0,
        saved: [{ classId: '801', action: 'create', divisionId: setupDivision, divisionName: 'Open doubles' }] });
    assert.deepEqual(fixture.calls, [['auth'], [rosterSourceName, { p_event: eventId }], ['RankedIn classes', providerId],
        ['service client'], [setupApplyName, { ...setupScope, p_review_token: reviewToken, p_selected_class_ids: ['801'] }]]);
});

test('division setup projects existing local choices with their saved names and exact capabilities', async () => {
    const classes = [
        { ...setupClasses[0], status: 'mapped', divisionId: sessionId, divisionName: 'Previously linked', reason: null, canLinkExisting: false },
        { ...setupClasses[1], status: 'blocked', divisionId: null, divisionName: null,
            reason: 'Multiple 4M divisions have this name.', canLinkExisting: true },
    ];
    const choices = [{ divisionId: setupDivision, divisionName: 'Saturday mixed open' }];
    const review = { eventId, providerId, reviewToken, classes, availableDivisions: choices, availableDivisionsTruncated: false };
    const fixture = makeFixture({ setupEvidence, setupReviewResult: { data: { ...review,
        availableDivisions: choices.map(row => ({ ...row, ignored: 'private payout metadata' })) } } });
    const response = await submit(fixture.handler, setupRequest);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...review, state: 'ready', checkedAt });

    const falseAvailable = makeFixture({ setupEvidence, setupReviewResult: { data: { ...review,
        availableDivisions: [{ divisionId: sessionId, divisionName: 'Previously linked' }] } } });
    assert.equal((await submit(falseAvailable.handler, setupRequest)).status, 503);
});

test('division setup sends exact explicit links and rejects a receipt with a substituted destination or create action', async () => {
    const divisionSelections = [{ classId: '801', divisionId: setupDivision }];
    const request = { ...setupConfirmation, divisionSelections };
    const saved = { classId: '801', action: 'link', divisionId: setupDivision, divisionName: 'Saturday mixed open' };
    const fixture = savedRow => makeFixture({ setupEvidence,
        setupApplyResult: { data: { eventId, providerId, saved: [savedRow], remaining: 1 } } });
    const accepted = fixture(saved);
    const response = await submit(accepted.handler, request);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { eventId, providerId, state: 'complete', saved: [saved], remaining: 1 });
    assert.deepEqual(accepted.calls, [['auth'], [rosterSourceName, { p_event: eventId }], ['RankedIn classes', providerId],
        ['service client'], [setupApplyName, { ...setupScope, p_review_token: reviewToken, p_selected_class_ids: ['801'],
            p_division_selections: divisionSelections }]]);
    for (const foreign of [{ ...saved, divisionId: sessionId }, { ...saved, action: 'create', divisionName: setupClasses[0].name }]) {
        assert.equal((await submit(fixture(foreign).handler, request)).status, 503);
    }
});

test('division setup never applies when RankedIn has published play or removed a selected class', async () => {
    for (const reason of ['source_canceled', 'draw_published', 'schedule_exists', 'results_exist']) {
        const fixture = makeFixture({ setupEvidence: { state: 'blocked', reason, checkedAt, providerId } });
        const response = await submit(fixture.handler, setupConfirmation);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { eventId, providerId, state: 'blocked', reason, checkedAt });
        assert.ok(!fixture.calls.some(([name]) => name === 'service client'));
    }
    const missing = makeFixture({ setupEvidence: { ...setupEvidence, classes: [setupClasses[1]] } });
    assert.equal((await submit(missing.handler, setupConfirmation)).status, 409);
    assert.ok(!missing.calls.some(([name]) => name === 'service client'));

    const duplicate = makeFixture({ setupEvidence: { ...setupEvidence, classes: [setupClasses[0], setupClasses[0]] } });
    const response = await submit(duplicate.handler, setupConfirmation);
    assert.equal((await response.json()).reason, 'evidence_incomplete');
    assert.ok(!duplicate.calls.some(([name]) => name === 'service client'));
});

test('division setup rejects changed database evidence or a receipt for an unselected division', async () => {
    const blocked = makeFixture({ setupEvidence, setupReviewResult: { error: { code: '40001',
        hint: 'division_setup_ineligible', message: 'private diagnostic' } } });
    const response = await submit(blocked.handler, setupRequest);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { eventId, providerId, state: 'blocked', reason: 'event_ineligible', checkedAt });

    const stale = makeFixture({ setupEvidence, setupApplyResult: { error: { code: '40001' } } });
    const confirmation = await submit(stale.handler, setupConfirmation);
    assert.equal(confirmation.status, 409);
    assert.deepEqual(await confirmation.json(), { code: 'review_changed' });

    const foreign = makeFixture({ setupEvidence, setupApplyResult: { data: { eventId, providerId, remaining: 0,
        saved: [{ classId: '802', action: 'link', divisionId: setupDivision, divisionName: 'Mixed doubles' }] } } });
    assert.equal((await submit(foreign.handler, setupConfirmation)).status, 503);
});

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

const classId = '94321';
const divisionId = '10000000-0000-4000-8000-000000000009';
const rankedinPlayer = n => 'R' + String(n).padStart(9, '0');
const inputPlayer = providerId => ({ providerId, name: null });
const roster = {
    state: 'ready', reason: null, providerId, checkedAt, knownPeople: 9, reportedPeople: 10, coverage: 'limited',
    divisions: [{ providerClassId: classId, name: 'Open doubles', rows: [
        { providerEntryId: '931', playerA: rankedinPlayer(1), playerB: rankedinPlayer(2), matchable: true, issue: null,
            email: 'source-contact@fixture.invalid' },
        { providerEntryId: '932', playerA: rankedinPlayer(3), playerB: null, matchable: false, issue: 'missing_player', guestReviewAvailable: true },
        { providerEntryId: '933', playerA: rankedinPlayer(4), playerB: rankedinPlayer(5), matchable: false, issue: 'unconfirmed_player' },
        { providerEntryId: '934', playerA: rankedinPlayer(6), playerB: rankedinPlayer(7), matchable: false, issue: 'duplicate_entry_id' },
        { providerEntryId: '934', playerA: rankedinPlayer(8), playerB: rankedinPlayer(9), matchable: false, issue: 'duplicate_entry_id' },
    ] }],
};
const rosterClasses = [{ classId, name: 'Open doubles', teams: [
    { entryId: '931', players: [inputPlayer(rankedinPlayer(1)), inputPlayer(rankedinPlayer(2))] },
    { entryId: '932', players: [inputPlayer(rankedinPlayer(3)), inputPlayer(null)] },
    { entryId: null, players: [inputPlayer(rankedinPlayer(4)), inputPlayer(rankedinPlayer(5))] },
    { entryId: '934', players: [inputPlayer(rankedinPlayer(6)), inputPlayer(rankedinPlayer(7))] },
    { entryId: '934', players: [inputPlayer(rankedinPlayer(8)), inputPlayer(rankedinPlayer(9))] },
] }];

function rosterReceipt() {
    const teams = rosterClasses[0].teams.map((team, index) => {
        const status = ['matched', 'missing_player_identity', 'partial_team', 'duplicate_provider_entry', 'duplicate_provider_entry'][index];
        const players = team.players.map((player, slot) => ({ ...player,
            name: index === 0 ? `4M Player ${slot + 1}` : null,
            playerId: index === 0 ? String(31 + slot) : null,
            privateContact: 'private-player@fixture.invalid',
        }));
        return { entryId: team.entryId, status, players, payload: 'private-team' };
    });
    return { eventId, providerId, checkedAt: '2026-12-04T08:00:00.000000Z', auth: 'raw-sql-auth',
        summary: { providerTeams: 5, matched: 1, needsReview: 4, localOnly: 6, session: 'private-summary' },
        classes: [{ ...rosterClasses[0], status: 'mapped', divisionId, divisionName: 'Open pairs', teams, providerJson: 'private-class' }],
    };
}

test('roster reviews published links and projects exact teams, partial slots, coverage and 4M names', async () => {
    const fixture = makeFixture({ roster, rosterResult: { data: rosterReceipt() }, reviewResult: { data: complete } });
    const response = await reviewRoster(fixture.handler);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const result = await response.json();
    assert.deepEqual(result.sourceCoverage, { state: 'limited', reportedPeople: 10, knownPeople: 9, recoveredPeople: 0 });
    assert.deepEqual(result.summary, { providerTeams: 5, matched: 1, needsReview: 4, localOnly: null });
    assert.deepEqual(result.classes[0].teams.map(row => [row.entryId, row.status, row.sourceIssue]), [
        ['931', 'matched', null], ['932', 'missing_player_identity', 'missing_player'], [null, 'partial_team', 'unconfirmed_player'],
        ['934', 'duplicate_provider_entry', 'duplicate_entry_id'], ['934', 'duplicate_provider_entry', 'duplicate_entry_id'],
    ]);
    assert.deepEqual(result.classes[0].teams[0].players, [
        { providerId: rankedinPlayer(1), playerId: '31', name: '4M Player 1' },
        { providerId: rankedinPlayer(2), playerId: '32', name: '4M Player 2' },
    ]);
    assert.equal(result.classes[0].teams[1].guestReviewAvailable, true);
    assert.equal(result.classes[0].teams[0].guestReviewAvailable, null);
    assert.doesNotMatch(JSON.stringify(result), /private|payload|providerJson|@fixture/);
    assert.deepEqual(fixture.calls, [
        ['auth'], [rosterSourceName, { p_event: eventId }], ['RankedIn roster', providerId], ['service client'],
        [rosterReviewName, { p_event: eventId, p_actor: operatorId, p_session_id: sessionId, p_expected_provider_id: providerId,
            p_checked_at: checkedAt, p_classes: rosterClasses }],
    ]);
});

test('verified empty source coverage preserves the reviewed count of exact 4M pairs', async () => {
    const fixture = makeFixture({
        roster: { ...roster, knownPeople: 0, reportedPeople: 0, coverage: 'verified', divisions: [{ ...roster.divisions[0], rows: [] }] },
        rosterResult: { data: { ...rosterReceipt(), summary: { providerTeams: 0, matched: 0, needsReview: 0, localOnly: 2 },
            classes: [{ ...rosterReceipt().classes[0], teams: [] }] } },
    });
    const response = await reviewRoster(fixture.handler);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.sourceCoverage, { state: 'verified', reportedPeople: 0, knownPeople: 0, recoveredPeople: 0 });
    assert.deepEqual(result.summary, { providerTeams: 0, matched: 0, needsReview: 0, localOnly: 2 });
});

test('roster authorization happens before the provider lookup and malformed source links fail closed', async () => {
    const noToken = makeFixture();
    assert.equal((await reviewRoster(noToken.handler, '')).status, 401);
    assert.deepEqual(noToken.calls, []);
    for (const [rosterSourceResult, status, code] of [
        [{ error: { code: '42501', message: 'Expired administrator session' } }, 403, 'not_authorized'],
        [{ error: { code: '40001' } }, 409, 'roster_source_changed'],
        [{ data: { eventId: '10', providerId } }, 503, 'roster_review_unavailable'],
        [{ data: { eventId, providerId: Number(providerId) } }, 503, 'roster_review_unavailable'],
    ]) {
        const fixture = makeFixture({ rosterSourceResult });
        const response = await reviewRoster(fixture.handler);
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), { code });
        assert.deepEqual(fixture.calls, [['auth'], [rosterSourceName, { p_event: eventId }]]);
    }
});

test('unavailable, foreign or contradictory RankedIn roster evidence never reaches the comparison RPC', async () => {
    for (const configuration of [
        { roster: { ...roster, state: 'unavailable' } },
        { roster: { ...roster, providerId: '31' } },
        { roster: { ...roster, coverage: 'verified' } },
        { roster: { ...roster, divisions: [] } },
        { rosterThrows: true },
    ]) {
        const fixture = makeFixture(configuration);
        const response = await reviewRoster(fixture.handler);
        assert.equal(response.status, 502);
        assert.deepEqual(await response.json(), { code: 'roster_source_unavailable' });
        assert.deepEqual(fixture.calls, [['auth'], [rosterSourceName, { p_event: eventId }], ['RankedIn roster', providerId]]);
    }
});

test('roster rechecks source and operator after fetching and rejects a cross-event or inconsistent comparison', async () => {
    const missingRow = rosterReceipt();
    missingRow.classes[0].teams.pop();
    const unknownSlot = rosterReceipt();
    unknownSlot.classes[0].teams[0].players[0].providerId = rankedinPlayer(99);
    for (const [rosterResult, status, code] of [
        [{ error: { code: '42501', message: 'Operator access revoked' } }, 403, 'not_authorized'],
        [{ error: { code: '40001', message: 'Expired snapshot or changed local link' } }, 409, 'roster_source_changed'],
        [{ data: { ...rosterReceipt(), providerId: '31' } }, 503, 'roster_review_unavailable'],
        [{ data: { ...rosterReceipt(), checkedAt: '2026-12-04T09:01:00.000000Z' } }, 503, 'roster_review_unavailable'],
        [{ data: missingRow }, 503, 'roster_review_unavailable'],
        [{ data: unknownSlot }, 503, 'roster_review_unavailable'],
    ]) {
        const fixture = makeFixture({ roster, rosterResult });
        const response = await reviewRoster(fixture.handler);
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), { code });
        assert.equal(fixture.calls.at(-1)[0], rosterReviewName);
        assert.equal(fixture.calls.some(([name]) => name === clearanceName || name === confirmName), false);
    }
});

const identitySlot = { classId, entryId: '932', knownProviderId: rankedinPlayer(3), missingInternalId: '9007199254741006' };
const identityCandidate = { classId, entryId: '932', missingInternalId: identitySlot.missingInternalId,
    candidates: [rankedinPlayer(10), rankedinPlayer(11)] };

test('roster passes only exact scoped candidate hints to the live verifier and projects proven identity provenance', async () => {
    const provedRow = { ...roster.divisions[0].rows[1], playerB: rankedinPlayer(10), issue: null, matchable: true,
        identityEvidence: 'profile', guestReviewAvailable: false };
    const provedRoster = { ...roster, knownPeople: 10, recoveredPeople: 1, divisions: [{ ...roster.divisions[0],
        rows: roster.divisions[0].rows.map((row, index) => index === 1 ? provedRow : row) }] };
    const result = rosterReceipt();
    result.classes[0].teams[1].players = [{ providerId: rankedinPlayer(3), playerId: '33', name: '4M Player 3' },
        { providerId: rankedinPlayer(10), playerId: '34', name: '4M Player 4' }];
    result.classes[0].teams[1].status = 'matched';
    result.summary.matched = 2;
    result.summary.needsReview = 3;
    const fixture = makeFixture({
        candidateResult: { data: [{ ...identityCandidate, email: 'discarded@fixture.invalid', profileId: '999' }] },
        rosterResult: { data: result },
        onReadRoster: async lookup => {
            const hints = await lookup([{ ...identitySlot, email: 'never-sent@fixture.invalid' }], checkedAt);
            assert.deepEqual(hints, [identityCandidate]);
            return provedRoster;
        },
    });
    const response = await reviewRoster(fixture.handler);
    assert.equal(response.status, 200);
    const projection = await response.json();
    assert.equal(projection.sourceCoverage.recoveredPeople, 1);
    assert.equal(projection.classes[0].teams[1].identityEvidence, 'profile');
    assert.equal(projection.classes[0].teams[1].players[1].providerId, rankedinPlayer(10));
    assert.equal(projection.classes[0].teams[0].identityEvidence, null);
    assert.doesNotMatch(JSON.stringify(projection), /9007199254741006|R000000011|discarded|profileId|candidate|never-sent/);
    const lookup = fixture.calls.find(([name]) => name === identityCandidatesName);
    assert.deepEqual(lookup, [identityCandidatesName, {
        p_event: eventId, p_actor: operatorId, p_session_id: sessionId, p_expected_provider_id: providerId,
        p_checked_at: checkedAt, p_slots: [identitySlot],
    }]);
    assert.equal(fixture.calls.filter(([name]) => name === 'service client').length, 1);
});

test('unavailable and foreign identity hints leave unresolved roster rows in place', async () => {
    const wrongEntry = { ...identityCandidate, entryId: '131' };
    const wrongPerson = { ...identityCandidate, missingInternalId: '9007199254741007' };
    const repeated = { ...identityCandidate, candidates: [rankedinPlayer(10), rankedinPlayer(10)] };
    const known = { ...identityCandidate, candidates: [identitySlot.knownProviderId] };
    for (const candidateResult of [{ error: { code: '40001' } }, { data: [wrongEntry] }, { data: [wrongPerson] },
        { data: [repeated] }, { data: [known] }, { data: [identityCandidate, identityCandidate] }]) {
        const fixture = makeFixture({ candidateResult, rosterResult: { data: rosterReceipt() }, onReadRoster: async lookup => {
            assert.deepEqual(await lookup([identitySlot], checkedAt), []);
            return roster;
        } });
        const response = await reviewRoster(fixture.handler);
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.equal(result.sourceCoverage.recoveredPeople, 0);
        assert.equal(result.classes[0].teams[1].identityEvidence, null);
        assert.equal(result.classes[0].teams[1].sourceIssue, 'missing_player');
        assert.equal(fixture.calls.at(-1)[0], rosterReviewName);
    }
});

test('malformed, oversized, duplicate and aborted candidate requests never reach the service RPC', async () => {
    const fixture = makeFixture({ rosterResult: { data: rosterReceipt() }, onReadRoster: async lookup => {
        const oversized = Array.from({ length: 17 }, (_, index) => ({ ...identitySlot, entryId: String(index + 1) }));
        assert.deepEqual(await lookup(oversized, checkedAt), []);
        assert.deepEqual(await lookup([identitySlot, identitySlot], checkedAt), []);
        assert.deepEqual(await lookup([{ ...identitySlot, missingInternalId: Number(identitySlot.missingInternalId) }], checkedAt), []);
        assert.deepEqual(await lookup([identitySlot], checkedAt, AbortSignal.abort()), []);
        return roster;
    } });
    const response = await reviewRoster(fixture.handler);
    assert.equal(response.status, 200);
    assert.equal(fixture.calls.some(([name]) => name === identityCandidatesName), false);
});

const guestEntryId = '932';
const guestToken = '10000000-0000-4000-8000-000000000019';
const revocationToken = '10000000-0000-4000-8000-000000000020';
const decisionId = '10000000-0000-4000-8000-000000000021';
const registrationId = '10000000-0000-4000-8000-000000000022';
const guestExpiresAt = '2026-12-04T08:02:00.000000Z';
const officialGuest = { providerId, classId, entryId: guestEntryId, knownProviderId: rankedinPlayer(3), checkedAt,
    sourceProof: 'f'.repeat(64), fakePlayerId: 'F000003123', privateSource: 'discarded official evidence' };
const guestReady = { eventId, providerId, classId, entryId: guestEntryId, state: 'ready', reason: null,
    decisionId: null, allowedAction: 'link', reviewToken: guestToken, expiresAt: guestExpiresAt, evidenceKind: null,
    registrationId, divisionName: 'Open doubles', knownPlayer: { playerId: '33', name: '4M Player 3' },
    guestPlayer: { playerId: '34', name: '4M Player 4' } };
const guestLinked = { ...guestReady, state: 'linked', decisionId, allowedAction: 'revoke', reviewToken: revocationToken,
    evidenceKind: 'organiser_confirmation' };

function submitGuest(handler, action = 'guest_review', detail = {}, token = tokenFor()) {
    return submit(handler, { action, eventId, classId, entryId: guestEntryId, ...detail }, token);
}

function guestArgs(action, reviewToken = null, evidenceKind = null, evidenceReference = null) {
    return {
        p_event: eventId, p_actor: operatorId, p_session_id: sessionId, p_expected_provider_id: providerId,
        p_class_id: classId, p_entry_id: guestEntryId, p_known_provider_id: officialGuest.knownProviderId,
        p_source_proof: officialGuest.sourceProof, p_checked_at: checkedAt, p_action: action,
        p_review_token: reviewToken, p_evidence_kind: evidenceKind, p_evidence_reference: evidenceReference,
    };
}

test('guest review rechecks the provider entry and projects only scoped application identities', async () => {
    const responseData = { ...guestReady, providerEvidence: 'discarded evidence', fakePlayerId: officialGuest.fakePlayerId,
        sourceProof: officialGuest.sourceProof, evidenceReference: 'discarded reference',
        knownPlayer: { ...guestReady.knownPlayer, email: 'discarded@fixture.invalid' } };
    const fixture = makeFixture({ guestResult: { data: responseData } });
    const response = await submitGuest(fixture.handler, 'guest_review', { providerId: '99', actorId: 'forged',
        sourceProof: 'e'.repeat(64), reviewToken: revocationToken, evidenceKind: 'organiser_confirmation', evidenceReference: 'Forged ref' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), guestReady);
    assert.deepEqual(fixture.calls, [
        ['auth'], [rosterSourceName, { p_event: eventId }], ['RankedIn guest', providerId, classId, guestEntryId],
        ['service client'], [guestReviewName, guestArgs('review')],
    ]);
});

test('guest link and revoke send a distinct action, exact UUID token and neutral evidence', async () => {
    const link = makeFixture({ guestResult: { data: guestLinked } });
    const linked = await submitGuest(link.handler, 'guest_link', { reviewToken: guestToken,
        evidenceKind: 'organiser_confirmation', evidenceReference: '  Case #2026-15  ' });
    assert.equal(linked.status, 200);
    assert.deepEqual(await linked.json(), guestLinked);
    assert.deepEqual(link.calls.at(-1), [guestReviewName, guestArgs('link', guestToken, 'organiser_confirmation', 'Case #2026-15')]);

    const revokedState = { ...guestReady, allowedAction: null, reviewToken: null, expiresAt: null };
    const revoke = makeFixture({ guestResult: { data: revokedState } });
    const revoked = await submitGuest(revoke.handler, 'guest_revoke', { reviewToken: revocationToken,
        evidenceKind: 'original_event_record', evidenceReference: 'AUDIT/TN-931' });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await revoked.json(), revokedState);
    assert.deepEqual(revoke.calls.at(-1), [guestReviewName, guestArgs('revoke', revocationToken, 'original_event_record', 'AUDIT/TN-931')]);
});

test('guest review supports a fresh revoke-only token for a changed active decision', async () => {
    const stale = { ...guestLinked, state: 'blocked', reason: 'assignment_changed', registrationId: null,
        knownPlayer: null, guestPlayer: null };
    const fixture = makeFixture({ guestResult: { data: stale } });
    const response = await submitGuest(fixture.handler);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), stale);
});

test('guest write rejects malformed scopes, absent evidence, URLs and contact details before any RPC', async () => {
    const fixture = makeFixture();
    for (const [action, detail] of [
        ['guest_review', { entryId: Number(guestEntryId) }], ['guest_review', { classId: '0' }],
        ['guest_link', { reviewToken, evidenceKind: 'registration_record', evidenceReference: 'Review 2026' }],
        ['guest_revoke', { reviewToken: revocationToken }],
        ['guest_link', { reviewToken: guestToken, evidenceKind: 'unverified', evidenceReference: 'Review 2026' }],
        ...['https://fixture.invalid', 'mailto:someone', '0265550123', 'Ref +27123123123', 'user@fixture.invalid', 'X'.repeat(121)].map(evidenceReference =>
            ['guest_revoke', { reviewToken: revocationToken, evidenceKind: 'registration_record', evidenceReference }]),
    ]) {
        const response = await submitGuest(fixture.handler, action, detail);
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { code: 'invalid_request' });
    }
    assert.deepEqual(fixture.calls, []);
});

test('guest flow confirms current approval before requesting a provider proof, and unavailable proofs never reach the mutation RPC', async () => {
    const unsigned = makeFixture();
    assert.equal((await submitGuest(unsigned.handler, 'guest_review', {}, '')).status, 401);
    assert.deepEqual(unsigned.calls, []);
    const unauthorized = makeFixture({ rosterSourceResult: { error: { code: '42501' } } });
    const denied = await submitGuest(unauthorized.handler);
    assert.equal(denied.status, 403);
    assert.deepEqual(unauthorized.calls, [['auth'], [rosterSourceName, { p_event: eventId }]]);

    for (const options of [
        { guestOfficial: null }, { guestThrows: true }, { guestOfficial: { ...officialGuest, entryId: '933' } },
        { guestOfficial: { ...officialGuest, providerId: '99' } }, { guestOfficial: { ...officialGuest, classId: '1' } },
        { guestOfficial: { ...officialGuest, sourceProof: 'unknown' } }, { guestOfficial: { ...officialGuest, checkedAt: 'Yesterday' } },
        { guestOfficial: { ...officialGuest, knownProviderId: 'R000000000' } },
    ]) {
        const fixture = makeFixture(options);
        const response = await submitGuest(fixture.handler, 'guest_link', { reviewToken: guestToken,
            evidenceKind: 'registration_record', evidenceReference: 'REG.932' });
        assert.equal(response.status, 502);
        assert.deepEqual(await response.json(), { code: 'guest_source_unavailable' });
        assert.deepEqual(fixture.calls, [['auth'], [rosterSourceName, { p_event: eventId }], ['RankedIn guest', providerId, classId, guestEntryId]]);
    }
});

test('guest operation rejects expired or foreign reviews and post-action outcomes inconsistent with the reviewed write', async () => {
    for (const [guestResult, status, code] of [
        [{ error: { code: '40001', message: 'Expired private evidence' } }, 409, 'guest_source_changed'],
        [{ error: { code: '42501', message: 'Expired platform session' } }, 403, 'not_authorized'],
        [{ data: { ...guestLinked, entryId: '1' } }, 503, 'guest_review_unavailable'],
        [{ data: { ...guestLinked, classId: '1' } }, 503, 'guest_review_unavailable'],
        [{ data: guestReady }, 503, 'guest_review_unavailable'],
    ]) {
        const fixture = makeFixture({ guestResult });
        const response = await submitGuest(fixture.handler, 'guest_link', { reviewToken: guestToken,
            evidenceKind: 'registration_record', evidenceReference: 'REG.932' });
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), { code });
    }
});

const recordedGuest = { decisionId, classId, entryId: guestEntryId, knownName: '4M Player 3', guestName: '4M Player 4', divisionName: 'Open doubles' };
const guestList = { eventId, providerId, links: [recordedGuest] };
const guestScope = { p_event: eventId, p_actor: operatorId, p_session_id: sessionId, p_expected_provider_id: providerId };
const guestRemoved = { ...guestLinked, state: 'blocked', reason: 'assignment_removed', decisionId: null, evidenceKind: null,
    allowedAction: null, reviewToken: null, expiresAt: null };

function savedGuestArgs(action, reviewToken = null, evidenceKind = null, evidenceReference = null) {
    return { ...guestScope, p_decision_id: decisionId, p_action: action, p_review_token: reviewToken,
        p_evidence_kind: evidenceKind, p_evidence_reference: evidenceReference };
}

test('recorded guest links load without contacting RankedIn and strip private decision details', async () => {
    const fixture = makeFixture({ sourceThrows: true, rosterThrows: true, guestThrows: true,
        guestListResult: { data: { ...guestList, auditSecret: 'discarded', links: [{ ...recordedGuest,
            email: 'removed@fixture.invalid', originalProof: officialGuest.sourceProof, fakeId: officialGuest.fakePlayerId }] } } });
    const response = await submitGuest(fixture.handler, 'guest_list', { providerId: '31', actorId: 'forged', evidenceReference: 'Ignore' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), guestList);
    assert.deepEqual(fixture.calls, [['auth'], [rosterSourceName, { p_event: eventId }], ['service client'], [guestListName, guestScope]]);
});

test('saved guest review and revoke preserve exact slot binding even when the public entry is gone', async () => {
    for (const [action, detail, receipt, args] of [
        ['guest_saved_review', { decisionId, reviewToken: guestToken, evidenceKind: 'registration_record', evidenceReference: 'Ignore me' },
            guestLinked, savedGuestArgs('review')],
        ['guest_saved_revoke', { decisionId, reviewToken: revocationToken, evidenceKind: 'registration_record', evidenceReference: '  REG/932  ' },
            guestRemoved, savedGuestArgs('revoke', revocationToken, 'registration_record', 'REG/932')],
    ]) {
        const fixture = makeFixture({ guestOfficial: null, guestThrows: true, guestListResult: { data: guestList },
            savedGuestResult: { data: { ...receipt, evidenceReference: 'private audit', fakePlayerId: officialGuest.fakePlayerId } } });
        const response = await submitGuest(fixture.handler, action, detail);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), receipt);
        assert.deepEqual(fixture.calls, [
            ['auth'], [rosterSourceName, { p_event: eventId }], ['service client'], [guestListName, guestScope], [savedGuestName, args],
        ]);
    }
});

test('a stale or foreign saved guest tuple cannot reach the saved review or revoke RPC', async () => {
    for (const [detail, sourceList] of [
        [{ decisionId, classId: '27' }, guestList],
        [{ decisionId, entryId: '933' }, guestList],
        [{ decisionId: guestToken }, guestList],
        [{ decisionId }, { ...guestList, links: [] }],
    ]) {
        const fixture = makeFixture({ guestListResult: { data: sourceList } });
        const response = await submitGuest(fixture.handler, 'guest_saved_revoke', { reviewToken: revocationToken,
            evidenceKind: 'registration_record', evidenceReference: 'REG/932', ...detail });
        assert.equal(response.status, 409);
        assert.deepEqual(await response.json(), { code: 'guest_source_changed' });
        assert.equal(fixture.calls.at(-1)[0], guestListName);
    }
});

test('saved guest operations verify operator and source, and reject malformed or cross-event saved data', async () => {
    const unauthenticated = makeFixture();
    assert.equal((await submitGuest(unauthenticated.handler, 'guest_list', {}, '')).status, 401);
    assert.equal((await submitGuest(unauthenticated.handler, 'guest_saved_review', { decisionId: '12' })).status, 400);
    assert.equal((await submitGuest(unauthenticated.handler, 'guest_saved_revoke', { decisionId })).status, 400);
    assert.deepEqual(unauthenticated.calls, []);
    for (const [overrides, status, code] of [
        [{ rosterSourceResult: { error: { code: '42501' } } }, 403, 'not_authorized'],
        [{ rosterSourceResult: { error: { code: '40001' } } }, 409, 'guest_source_changed'],
        [{ guestListResult: { data: { ...guestList, eventId: '10' } } }, 503, 'guest_review_unavailable'],
        [{ guestListResult: { data: { ...guestList, links: [recordedGuest, recordedGuest] } } }, 503, 'guest_review_unavailable'],
        [{ guestListResult: { data: guestList }, savedGuestResult: { error: { code: '40001', message: 'Expired private token' } } },
            409, 'guest_source_changed'],
        [{ guestListResult: { data: guestList }, savedGuestResult: { error: { code: '42501', message: 'Expired platform session' } } },
            403, 'not_authorized'],
        [{ guestListResult: { data: guestList }, savedGuestResult: { data: { ...guestRemoved, classId: '500' } } },
            503, 'guest_review_unavailable'],
        [{ guestListResult: { data: guestList }, savedGuestResult: { data: guestLinked } }, 503, 'guest_review_unavailable'],
    ]) {
        const fixture = makeFixture(overrides);
        const response = await submitGuest(fixture.handler, 'guest_saved_revoke', { decisionId, reviewToken: revocationToken,
            evidenceKind: 'organiser_confirmation', evidenceReference: 'AUDIT/TN-932' });
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), { code });
        assert.equal(fixture.calls.some(([name]) => name.startsWith('RankedIn')), false);
    }
});

const mirrorToken = '9'.repeat(64);
const guestIdentityHash = '2'.repeat(64);
const handoverRoster = { totalPeople: 4, classes: [{ classId, totalEntries: 2, entries: [
    { entryId: '931', players: [rankedinPlayer(1), rankedinPlayer(2)], guestProof: null, guestIdentity: null },
    { entryId: guestEntryId, players: [null, rankedinPlayer(3)], guestProof: officialGuest.sourceProof, guestIdentity: guestIdentityHash },
] }] };
const mirrorReview = { eventId, providerId, pairs: 2, reviewedGuests: 1, rosterToken: mirrorToken };
const mirrorSource = { ...clear, roster: { ...handoverRoster, privateAudit: 'private-roster-audit',
    classes: [{ ...handoverRoster.classes[0], privateClassContact: 'private@fixture.invalid', entries: [
        handoverRoster.classes[0].entries[0], { ...handoverRoster.classes[0].entries[1], guestAlias: officialGuest.fakePlayerId },
    ] }] } };
const mirrorScope = { ...guestScope, p_checked_at: checkedAt, p_roster: handoverRoster };
const mirrorMismatch = { code: '40001', hint: 'roster_mismatch', message: 'Private mismatch diagnostics' };
const csvMembership = { classes: [{ name: 'Open doubles', players: [
    rankedinPlayer(2), rankedinPlayer(1), rankedinPlayer(3), officialGuest.fakePlayerId,
] }] };
const transferToken = '7'.repeat(64);
const pendingPair = { classId, entryId: '931', divisionName: 'Open doubles', players: ['Fixture Two', 'Fixture Eight'] };
const transferPlan = { eventId, providerId, transferToken, existing: 0, blocked: 1, entries: [pendingPair] };
const transferReceipt = { eventId, providerId, transferred: 1, remaining: 1 };
const externalReview = { ...ready, registrationSource: 'rankedin' };
const externalComplete = { ...complete, registrationSource: 'rankedin' };
const receiptMembers = [{ classId, entryId: '931', className: 'Open doubles', players: [
    { providerPlayerId: rankedinPlayer(1), participantId: '801' }, { providerPlayerId: rankedinPlayer(2), participantId: '802' },
] }];
const receiptRow = { receiptId: '10000000-0000-4000-8000-000000000087', receiptReference: 'MANUAL-RANKEDIN-fixture',
    playerName: 'Fixture Player', divisionName: '4M Open', amount: 410.35, currency: 'ZAR' };
const receiptReviewRequest = { action: 'paid_receipt_review', eventId };
const receiptApplyRequest = { action: 'paid_receipt_confirm', eventId, reviewToken, receiptIds: [receiptRow.receiptId] };
const paidPair = { classId, entryId: '931', divisionName: '4M Open', players: ['Fixture Player', 'Fixture Partner'], payments: [
    { status: 'paid', receiptReference: receiptRow.receiptReference, amount: 410.35, currency: 'ZAR' }, { status: 'pending' },
] };
const paidPairsRead = { action: 'paid_pair_review', eventId };
const paidPairsApply = { action: 'paid_pair_confirm', eventId, reviewToken, pairs: [{ classId, entryId: '931' }] };

test('paid pair review displays separate payment states and sends only exact selected source pairs', async () => {
    const reviews = [];
    const fixture = makeFixture({
        reviewResult: { data: externalReview },
        onReadEvidence: (file, requireClosure, includeMembers) => {
            assert.equal(requireClosure, true);
            assert.equal(includeMembers, true);
            reviews.push(file);
            return { ...mirrorSource, registrationClosed: true, receiptMembers };
        },
        paidPairReviewResult: { data: { eventId, providerId, reviewToken, entries: [{ ...paidPair, privatePaymentIds: ['private'],
            payments: [{ ...paidPair.payments[0], receiptId: receiptRow.receiptId }, { status: 'pending', payout: 'private' }] }],
            moreAvailable: false } },
        paidPairApplyResult: { data: { eventId, providerId, transferred: 1, remaining: 0 } },
    });
    const reviewed = await submit(fixture.handler, { ...paidPairsRead, rosterExport: csvMembership });
    assert.equal(reviewed.status, 200);
    assert.deepEqual(await reviewed.json(), { eventId, providerId, state: 'ready', reviewToken, checkedAt, entries: [paidPair],
        moreAvailable: false });
    const confirmed = await submit(fixture.handler, { ...paidPairsApply, rosterExport: csvMembership });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(await confirmed.json(), { eventId, providerId, state: 'complete', checkedAt, transferred: 1, remaining: 0 });
    assert.equal(reviews.length, 2);
    const scope = { ...mirrorScope, p_registration_closed_at: checkedAt, p_members: receiptMembers };
    assert.deepEqual(fixture.calls.filter(([name]) => [paidPairReviewName, paidPairApplyName].includes(name)), [
        [paidPairReviewName, scope], [paidPairApplyName, { ...scope, p_review_token: reviewToken, p_pairs: paidPairsApply.pairs }],
    ]);
});

test('paid pair transfer rejects fabricated payments, mismatched source pairs and stale confirmed counts', async () => {
    const base = { reviewResult: { data: externalReview }, source: { ...mirrorSource, registrationClosed: true, receiptMembers } };
    const fixture = makeFixture(base);
    for (const invalid of [
        { ...paidPairsRead, amount: 800 },
        { ...paidPairsApply, pairs: [paidPairsApply.pairs[0], paidPairsApply.pairs[0]] },
        { ...paidPairsApply, pairs: [{ classId, entryId: '931', status: 'paid' }] },
    ]) assert.equal((await submit(fixture.handler, invalid)).status, 400);
    assert.deepEqual(fixture.calls, []);
    const unknown = await submit(fixture.handler, { ...paidPairsApply, pairs: [{ classId, entryId: guestEntryId }] });
    assert.equal(unknown.status, 409);
    assert.ok(!fixture.calls.some(([name]) => name === paidPairApplyName));
    const badProof = makeFixture({ ...base, paidPairReviewResult: { data: { eventId, providerId, reviewToken, moreAvailable: false,
        entries: [{ ...paidPair, payments: [{ status: 'pending' }, { status: 'pending' }] }] } } });
    assert.equal((await submit(badProof.handler, paidPairsRead)).status, 503);
    const stale = makeFixture({ ...base, paidPairApplyResult: { error: { code: '40001' } } });
    assert.equal((await submit(stale.handler, paidPairsApply)).status, 409);
    const foreign = makeFixture({ ...base, paidPairApplyResult: { data: { eventId, providerId, transferred: 2, remaining: 0 } } });
    assert.equal((await submit(foreign.handler, paidPairsApply)).status, 503);
});

test('a lost paid pair receipt can be recovered without checking RankedIn or reapplying the transfer', async () => {
    const fixture = makeFixture({ reviewResult: { data: externalComplete }, sourceThrows: true,
        paidPairReceiptResult: { data: { eventId, providerId, transferred: 1, remaining: 0 } } });
    const response = await submit(fixture.handler, paidPairsApply);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { eventId, providerId, state: 'complete', transferred: 1, remaining: 0 });
    assert.deepEqual(fixture.calls.slice(-2), [['service client'], [paidPairReceiptName,
        { ...guestScope, p_review_token: reviewToken, p_pairs: paidPairsApply.pairs }]]);
    assert.ok(!fixture.calls.some(([name]) => name === 'RankedIn' || name === paidPairApplyName));
});

test('receipt linking verifies the provider closure and sends exact private members only to the service', async () => {
    const reads = [];
    const fixture = makeFixture({
        reviewResult: { data: externalReview },
        onReadEvidence: (file, requiresClosure, includesMembers) => {
            assert.equal(requiresClosure, true);
            assert.equal(includesMembers, true);
            reads.push(file);
            return { ...mirrorSource, registrationClosed: true, receiptMembers: receiptMembers.map(row => ({ ...row, ignored: 'private' })) };
        },
        receiptLinkReviewResult: { data: { eventId, providerId, reviewToken, links: [{ ...receiptRow, private: 'secret' }] } },
        receiptLinkApplyResult: { data: { eventId, providerId, linked: [{ ...receiptRow, participantId: '801' }] } },
    });
    const displayed = await submit(fixture.handler, { ...receiptReviewRequest, rosterExport: csvMembership });
    assert.equal(displayed.status, 200);
    assert.deepEqual(await displayed.json(), { eventId, providerId, state: 'ready', checkedAt, reviewToken, links: [receiptRow] });
    const confirmed = await submit(fixture.handler, { ...receiptApplyRequest, rosterExport: csvMembership });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(await confirmed.json(), { eventId, providerId, state: 'complete', checkedAt, linked: [receiptRow] });
    assert.deepEqual(reads, Array(2).fill({ classes: [{ name: 'Open doubles', players: [...csvMembership.classes[0].players].sort() }] }));
    const scope = { ...mirrorScope, p_registration_closed_at: checkedAt, p_members: receiptMembers };
    assert.deepEqual(fixture.calls.filter(([name]) => [receiptLinkReviewName, receiptLinkApplyName].includes(name)), [
        [receiptLinkReviewName, scope],
        [receiptLinkApplyName, { ...scope, p_review_token: reviewToken, p_receipt_ids: [receiptRow.receiptId] }],
    ]);
});

test('receipt linking rejects asserted source evidence, duplicate receipts and foreign confirmations', async () => {
    const permission = makeFixture({ reviewResult: { error: { code: '42501' } } });
    for (const body of [{ ...receiptReviewRequest, members: receiptMembers }, { ...receiptReviewRequest, receiptIds: [receiptRow.receiptId] },
        { ...receiptApplyRequest, receiptIds: [receiptRow.receiptId, receiptRow.receiptId] },
        { ...receiptApplyRequest, receiptIds: ['123456'] }, { ...receiptApplyRequest, amount: 410.35 }]) {
        assert.equal((await submit(permission.handler, body)).status, 400);
    }
    assert.deepEqual(permission.calls, []);
    assert.equal((await submit(permission.handler, receiptReviewRequest)).status, 403);
    assert.deepEqual(permission.calls, [['auth'], [reviewName, { p_event: eventId }]]);

    const open = makeFixture({ reviewResult: { data: externalReview }, source: { ...clear, state: 'blocked', reason: 'registration_open' } });
    assert.equal((await (await submit(open.handler, receiptApplyRequest)).json()).reason, 'registration_open');
    assert.ok(!open.calls.some(([name]) => name === 'service client'));
    const mismatched = makeFixture({ reviewResult: { data: externalReview }, source: { ...mirrorSource, registrationClosed: true,
        receiptMembers: [{ ...receiptMembers[0], players: [...receiptMembers[0].players].reverse() }] } });
    assert.equal((await (await submit(mismatched.handler, receiptApplyRequest)).json()).reason, 'evidence_incomplete');
    assert.ok(!mismatched.calls.some(([name]) => name === 'service client'));
    const noMembers = makeFixture({ reviewResult: { data: externalReview }, source: { ...mirrorSource, registrationClosed: true, receiptMembers: [] },
        receiptLinkReviewResult: { data: { eventId, providerId, reviewToken, links: [receiptRow] } } });
    assert.equal((await submit(noMembers.handler, receiptReviewRequest)).status, 503);
    assert.equal((await submit(noMembers.handler, receiptApplyRequest)).status, 409);
    const foreign = makeFixture({ reviewResult: { data: externalReview }, source: { ...mirrorSource, registrationClosed: true, receiptMembers },
        receiptLinkApplyResult: { data: { eventId, providerId, linked: [{ ...receiptRow, receiptId: sessionId }] } } });
    assert.equal((await submit(foreign.handler, receiptApplyRequest)).status, 503);
});

test('external signup must be proved closed before an empty or mirrored roster can move to 4M', async () => {
    for (const sourceRoster of [null, mirrorSource.roster]) {
        const checks = [];
        const fixture = makeFixture({ reviewResult: { data: externalReview }, receiptResult: { data: externalComplete },
            onReadEvidence: (file, requireClosure) => {
                assert.equal(file, undefined);
                checks.push(requireClosure);
                return { ...clear, registrationClosed: true, ...(sourceRoster && { roster: sourceRoster }) };
            },
            handoverRosterResult: { data: mirrorReview },
        });
        const response = await submit(fixture.handler, { action: 'review', eventId });
        const review = await response.json();
        assert.equal(review.registrationSource, 'rankedin');
        assert.equal(review.sourceCheck.registrationClosed, true);
        assert.equal(review.sourceCheck.roster?.pairs, sourceRoster ? 2 : undefined);
        assert.deepEqual(fixture.calls.at(-1), [externalReadinessName, { ...guestScope,
            p_review_token: reviewToken, p_checked_at: checkedAt, p_registration_closed_at: checkedAt,
            p_roster_token: sourceRoster ? mirrorToken : null, p_roster: sourceRoster ? handoverRoster : null }]);
        assert.equal(fixture.calls.some(([name]) => name === externalClearanceName || name === confirmName), false);
        const result = await confirm(fixture.handler, reviewToken, review.sourceCheck.roster?.rosterToken);
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), { ...externalComplete, sourceCheck: null });
        assert.deepEqual(checks, [true, true]);
        assert.deepEqual(fixture.calls.slice(-2), [
            [externalClearanceName, { ...guestScope, p_review_token: reviewToken, p_checked_at: checkedAt,
                p_registration_closed_at: checkedAt, p_roster_token: sourceRoster ? mirrorToken : null,
                p_roster: sourceRoster ? handoverRoster : null, p_export_digest: null }],
            [confirmName, { p_event: eventId, p_review_token: reviewToken }],
        ]);
    }
});

test('external review checks local blockers and returns only their public reasons', async () => {
    for (const reason of ['registration_payment_review', 'registration_roster_review', 'roster_mismatch']) {
        const fixture = makeFixture({ reviewResult: { data: externalReview },
            source: { ...mirrorSource, registrationClosed: true }, handoverRosterResult: { data: mirrorReview },
            externalReadinessResult: { error: { code: '40001', hint: reason, details: 'private receipt evidence' } },
        });
        const response = await submit(fixture.handler, { action: 'review', eventId });
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).sourceCheck, {
            state: 'blocked', providerId, checkedAt, reason, registrationClosed: true,
        });
        assert.equal(fixture.calls.some(([name]) => name === externalClearanceName || name === confirmName), false);
    }
    const unavailable = makeFixture({ reviewResult: { data: externalReview }, source: { ...clear, registrationClosed: true },
        externalReadinessResult: { data: false } });
    assert.equal((await submit(unavailable.handler, { action: 'review', eventId })).status, 503);
});

test('external handover rejects open or unproven signup and reports payment review without consuming the move', async () => {
    for (const [options, reason] of [
        [{ source: { ...clear, state: 'blocked', reason: 'registration_open' } }, 'registration_open'],
        [{ source: clear }, 'registration_unverified'],
        [{ source: { ...clear, registrationClosed: true },
            externalClearanceResult: { error: { code: '40001', hint: 'registration_payment_review', detail: 'private receipt' } } },
        'registration_payment_review'],
        [{ source: { ...clear, registrationClosed: true },
            externalClearanceResult: { error: { code: '40001', hint: 'registration_roster_review', detail: 'private receipt' } } },
        'registration_roster_review'],
    ]) {
        const fixture = makeFixture({ reviewResult: { data: externalReview }, ...options });
        const response = await confirm(fixture.handler);
        assert.equal(response.status, 200);
        const review = await response.json();
        assert.equal(review.sourceCheck.state, 'blocked');
        assert.equal(review.sourceCheck.reason, reason);
        assert.doesNotMatch(JSON.stringify(review), /private receipt/);
        assert.equal(fixture.calls.some(([name]) => name === confirmName || name === clearanceName), false);
    }
});

test('the reviewed organiser CSV remains bound when external signup moves to 4M', async () => {
    const fixture = makeFixture({ reviewResult: { data: externalReview }, receiptResult: { data: externalComplete },
        source: { ...mirrorSource, registrationClosed: true }, handoverRosterResult: { data: mirrorReview } });
    const preview = await submit(fixture.handler, { action: 'review', eventId, rosterExport: csvMembership });
    const { sourceCheck: { roster: { rosterToken, exportDigest } } } = await preview.json();
    const confirmed = await submit(fixture.handler, { action: 'confirm', eventId, reviewToken, rosterToken, rosterExport: csvMembership });
    assert.deepEqual(await confirmed.json(), { ...externalComplete, sourceCheck: null });
    assert.deepEqual(fixture.calls.slice(-2), [
        [externalClearanceName, { ...mirrorScope, p_review_token: reviewToken, p_registration_closed_at: checkedAt,
            p_roster_token: mirrorToken, p_export_digest: exportDigest }],
        [exportConfirmName, { p_event: eventId, p_review_token: reviewToken, p_roster_token: rosterToken, p_export_digest: exportDigest }],
    ]);
});

test('external pair staging requires a fresh closed-signup check and the dedicated service scope', async () => {
    const fixture = makeFixture({
        reviewResult: { data: externalReview }, source: { ...mirrorSource, registrationClosed: true },
        transferPlanResult: { data: transferPlan }, transferApplyResult: { data: transferReceipt },
    });
    const checked = await submit(fixture.handler, { action: 'transfer_review', eventId });
    assert.deepEqual(await checked.json(), { ...transferPlan, state: 'ready', checkedAt });
    assert.deepEqual(fixture.calls.at(-1), [externalTransferReviewName, {
        ...mirrorScope, p_export_digest: null, p_registration_closed_at: checkedAt,
    }]);
    const result = await submit(fixture.handler, { action: 'transfer_confirm', eventId, transferToken });
    assert.deepEqual(await result.json(), { ...transferReceipt, state: 'complete' });
    assert.deepEqual(fixture.calls.at(-1), [externalTransferApplyName, {
        ...mirrorScope, p_export_digest: null, p_registration_closed_at: checkedAt, p_transfer_token: transferToken,
    }]);

    const opened = makeFixture({ reviewResult: { data: externalReview }, source: { ...clear, state: 'blocked', reason: 'registration_open' } });
    const blocked = await submit(opened.handler, { action: 'transfer_confirm', eventId, transferToken });
    assert.equal((await blocked.json()).reason, 'registration_open');
    assert.equal(opened.calls.some(([name]) => name === externalTransferApplyName), false);
});

test('transfer review and application use fresh verified pair evidence and project only the reviewed plan and receipt', async () => {
    const seen = [];
    const fixture = makeFixture({
        onReadEvidence: input => { seen.push(input); return mirrorSource; },
        transferPlanResult: { data: { ...transferPlan, entries: [{ ...pendingPair, email: 'private@fixture.invalid' }],
            paymentInfo: 'untrusted-provider-data' } },
        transferApplyResult: { data: { ...transferReceipt, binding: 'private-registration-ids' } },
    });
    const review = await submit(fixture.handler, { action: 'transfer_review', eventId, rosterExport: csvMembership });
    assert.equal(review.status, 200);
    assert.deepEqual(await review.json(), { ...transferPlan, state: 'ready', checkedAt });
    const reviewCall = fixture.calls.at(-1);
    assert.equal(reviewCall[0], transferReviewName);
    const exportDigest = reviewCall[1].p_export_digest;
    assert.match(exportDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(reviewCall[1], { ...mirrorScope, p_export_digest: exportDigest });

    const response = await submit(fixture.handler, { action: 'transfer_confirm', eventId, transferToken, rosterExport: csvMembership });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...transferReceipt, state: 'complete' });
    assert.deepEqual(seen[0], seen[1]);
    assert.deepEqual(fixture.calls.slice(-3), [
        [transferReceiptName, { ...guestScope, p_export_digest: exportDigest, p_transfer_token: transferToken }],
        ['RankedIn', providerId],
        [transferApplyName, { ...mirrorScope, p_export_digest: exportDigest, p_transfer_token: transferToken }],
    ]);
});

test('a lost transfer reply can be recovered without depending on the live provider or adding a second pair', async () => {
    const fixture = makeFixture({ reviewResult: { data: complete }, sourceThrows: true,
        transferReceiptResult: { data: transferReceipt } });
    const response = await submit(fixture.handler, { action: 'transfer_confirm', eventId, transferToken });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...transferReceipt, state: 'complete' });
    assert.deepEqual(fixture.calls, [
        ['auth'], [reviewName, { p_event: eventId }], ['service client'],
        [transferReceiptName, { ...guestScope, p_export_digest: null, p_transfer_token: transferToken }],
    ]);
});

test('missing or changed transfer proof cannot apply registration updates', async () => {
    for (const [options, reason] of [
        [{ source: clear }, 'no_rankedin_pairs'],
        [{ source: { ...clear, state: 'blocked', reason: 'schedule_exists' } }, 'schedule_exists'],
        [{ reviewResult: { data: { ...ready, state: 'blocked', reviewToken: null, reason: 'Existing 4M draw' } } }, 'event_ineligible'],
        [{ source: { ...clear, state: 'blocked', reason: 'export_mismatch' } }, 'export_mismatch'],
        [{ sourceThrows: true }, 'source_unavailable'],
    ]) {
        const fixture = makeFixture(options);
        const response = await submit(fixture.handler, { action: 'transfer_confirm', eventId, transferToken });
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.deepEqual({ ...result, checkedAt: null }, { eventId, providerId, state: 'blocked', reason, checkedAt: null });
        assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
        assert.equal(fixture.calls.some(([name]) => name === transferApplyName), false);
    }
    const stale = makeFixture({ source: mirrorSource, transferApplyResult: { error: { code: '40001', hint: 'private details' } } });
    const rejected = await submit(stale.handler, { action: 'transfer_confirm', eventId, transferToken });
    assert.equal(rejected.status, 409);
    assert.deepEqual(await rejected.json(), { code: 'review_changed' });
});

test('transfer requests cannot assert registrations and foreign or duplicate reviewed pairs are rejected', async () => {
    const denied = makeFixture({ reviewResult: { error: { code: '42501' } } });
    assert.equal((await submit(denied.handler, { action: 'transfer_review', eventId })).status, 403);
    assert.deepEqual(denied.calls.map(([name]) => name), ['auth', reviewName]);

    const malformed = makeFixture();
    for (const body of [
        { action: 'transfer_confirm', eventId }, { action: 'transfer_confirm', eventId, transferToken: 'fake' },
        { action: 'transfer_review', eventId, transferToken }, { action: 'transfer_confirm', eventId, transferToken, p_payment_status: 'paid' },
        { action: 'transfer_review', eventId, rows: [] },
    ]) assert.equal((await submit(malformed.handler, body)).status, 400);
    assert.deepEqual(malformed.calls, []);

    for (const evidence of [
        { ...transferPlan, providerId: '31' }, { ...transferPlan, blocked: 3 },
        { ...transferPlan, entries: [{ ...pendingPair, entryId: guestEntryId }] },
        { ...transferPlan, entries: [{ ...pendingPair, classId: '32' }] },
        { ...transferPlan, entries: [pendingPair, pendingPair], blocked: 0 },
    ]) {
        const fixture = makeFixture({ source: mirrorSource, transferPlanResult: { data: evidence } });
        const response = await submit(fixture.handler, { action: 'transfer_review', eventId });
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), { code: 'handover_unavailable' });
    }
});

test('an administrator reviews canonical CSV coverage and records only its digest with the live roster', async () => {
    const inputs = [];
    const sorted = { classes: [{ name: 'Open doubles', players: [...csvMembership.classes[0].players].sort() }] };
    const fixture = makeFixture({
        onReadEvidence: value => { inputs.push(value); return mirrorSource; },
        handoverRosterResult: { data: mirrorReview },
    });
    const checked = await submit(fixture.handler, { action: 'review', eventId, rosterExport: csvMembership });
    assert.equal(checked.status, 200);
    const { sourceCheck } = await checked.json();
    const { rosterToken, exportDigest } = sourceCheck.roster;
    assert.match(exportDigest, /^[a-f0-9]{64}$/);
    assert.match(rosterToken, /^[a-f0-9]{64}$/);
    assert.notEqual(rosterToken, mirrorToken);
    assert.deepEqual(inputs, [sorted]);
    assert.doesNotMatch(JSON.stringify(sourceCheck), /classes|Open doubles|[RF]0{6}|guestProof/);
    assert.equal(fixture.calls.at(-1)[0], handoverRosterReviewName);

    const resubmitted = { classes: [{ name: ' Open doubles ', players: [...sorted.classes[0].players].reverse() }] };
    const moved = await submit(fixture.handler, { action: 'confirm', eventId, reviewToken, rosterToken, rosterExport: resubmitted });
    assert.equal(moved.status, 200);
    assert.deepEqual(await moved.json(), { ...complete, sourceCheck: null });
    assert.deepEqual(inputs, [sorted, sorted]);
    assert.deepEqual(fixture.calls.slice(-2), [
        [handoverExportClearanceName, { ...mirrorScope, p_review_token: reviewToken, p_roster_token: mirrorToken, p_export_digest: exportDigest }],
        [exportConfirmName, { p_event: eventId, p_review_token: reviewToken, p_roster_token: rosterToken, p_export_digest: exportDigest }],
    ]);

    const completed = makeFixture({ reviewResult: { data: complete }, sourceThrows: true });
    const retry = await submit(completed.handler, { action: 'confirm', eventId, reviewToken, rosterToken, rosterExport: csvMembership });
    assert.deepEqual(await retry.json(), { ...complete, sourceCheck: null });
    assert.deepEqual(completed.calls, [
        ['auth'], [reviewName, { p_event: eventId }],
        [exportConfirmName, { p_event: eventId, p_review_token: reviewToken, p_roster_token: rosterToken, p_export_digest: exportDigest }],
    ]);
});

test('CSV coverage cannot be changed, added, or removed between handover review and confirmation', async () => {
    const fixture = makeFixture({ source: mirrorSource, handoverRosterResult: { data: mirrorReview } });
    const reviewed = await submit(fixture.handler, { action: 'review', eventId, rosterExport: csvMembership });
    const { sourceCheck: { roster: { rosterToken } } } = await reviewed.json();
    const swapped = { classes: [{ ...csvMembership.classes[0], name: 'Different division' }] };
    for (const [token, rosterExport] of [[rosterToken, swapped], [rosterToken, undefined], [mirrorToken, csvMembership]]) {
        const response = await submit(fixture.handler, { action: 'confirm', eventId, reviewToken, rosterToken: token, rosterExport });
        assert.equal(response.status, 409);
        assert.deepEqual(await response.json(), { code: 'review_changed' });
    }
    assert.equal(fixture.calls.some(([name]) => [confirmName, exportConfirmName, clearanceName, handoverRosterClearanceName,
        handoverExportClearanceName].includes(name)), false);
});

test('CSV uploads require exact eligibility and never substitute for missing live evidence', async () => {
    const noAccess = makeFixture({ reviewResult: { error: { code: '42501' } } });
    assert.equal((await submit(noAccess.handler, { action: 'review', eventId, rosterExport: csvMembership })).status, 403);
    assert.deepEqual(noAccess.calls.map(([name]) => name), ['auth', reviewName]);
    for (const source of [clear, { ...clear, state: 'blocked', reason: 'export_mismatch' }, {
        ...clear, state: 'blocked', reason: 'draw_published',
    }]) {
        const fixture = makeFixture({ source });
        const response = await submit(fixture.handler, { action: 'confirm', eventId, reviewToken, rosterToken: mirrorToken, rosterExport: csvMembership });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ...ready, sourceCheck: { ...clear, state: 'blocked',
            reason: source.reason || 'export_mismatch' } });
        assert.deepEqual(fixture.calls.map(([name]) => name), ['auth', reviewName, 'RankedIn']);
    }
});

test('Edge accepts a roster-sized request and rejects extra export fields, invalid memberships and oversized uploads', async () => {
    const fixture = makeFixture({ source: { ...clear, state: 'blocked', reason: 'export_mismatch' } });
    const firstClass = csvMembership.classes[0];
    for (const rosterExport of [
        null, { classes: [] }, { classes: [firstClass], rawCsv: 'private' },
        { classes: [{ ...firstClass, email: 'private@fixture.invalid' }] },
        { classes: [firstClass, { ...firstClass, name: ' Open doubles ' }] },
        { classes: [{ ...firstClass, players: [rankedinPlayer(1), rankedinPlayer(1)] }] },
        { classes: [{ ...firstClass, players: ['F000000000'] }] },
        { classes: [{ ...firstClass, name: 'Open\nDoubles' }] },
    ]) assert.equal((await submit(fixture.handler, { action: 'review', eventId, rosterExport })).status, 400);
    assert.equal((await submit(fixture.handler, { action: 'roster', eventId, rosterExport: csvMembership })).status, 400);
    assert.equal((await submit(fixture.handler, { action: 'confirm', eventId, reviewToken, rosterExport: csvMembership })).status, 400);
    assert.equal((await submit(fixture.handler, { action: 'review', eventId, rosterExport: csvMembership, rawCsv: 'x'.repeat(170000) })).status, 400);
    assert.deepEqual(fixture.calls, []);
    const large = { classes: [{ name: 'Open doubles', players: Array.from({ length: 8000 }, (_, index) => rankedinPlayer(index + 1)) }] };
    const checked = await submit(fixture.handler, { action: 'review', eventId, rosterExport: large });
    assert.equal(checked.status, 200);
    assert.equal((await checked.json()).sourceCheck.reason, 'export_mismatch');
});

test('a captured registered roster is compared privately and the reviewed guest proof reaches the dedicated clearance only', async () => {
    const fixture = makeFixture({ source: mirrorSource, handoverRosterResult: { data: { ...mirrorReview, privateSource: mirrorSource } } });
    const preview = await submit(fixture.handler, { action: 'review', eventId, roster: handoverRoster, providerId: '50' });
    assert.equal(preview.status, 200);
    const expected = { ...clear, roster: { pairs: 2, reviewedGuests: 1, rosterToken: mirrorToken } };
    const review = await preview.json();
    assert.deepEqual(review, { ...ready, sourceCheck: expected });
    assert.doesNotMatch(JSON.stringify(review), /guestProof|guestIdentity|2{64}|F000003123|R00000000|private-roster-audit|@fixture/);
    assert.deepEqual(fixture.calls, [
        ['auth'], [reviewName, { p_event: eventId }], ['RankedIn', providerId], ['service client'],
        [handoverRosterReviewName, mirrorScope],
    ]);

    const moved = await confirm(fixture.handler, review.reviewToken, review.sourceCheck.roster.rosterToken);
    assert.equal(moved.status, 200);
    assert.deepEqual(await moved.json(), { ...complete, sourceCheck: null });
    assert.deepEqual(fixture.calls.slice(5), [
        ['auth'], [reviewName, { p_event: eventId }], ['RankedIn', providerId], ['service client'],
        [handoverRosterReviewName, mirrorScope],
        [handoverRosterClearanceName, { ...mirrorScope, p_review_token: reviewToken, p_roster_token: mirrorToken }],
        [confirmName, { p_event: eventId, p_review_token: reviewToken }],
    ]);
});

test('new provider roster mismatch is explicit through review, clearance and final recheck', async () => {
    for (const [options, operation, finalCall] of [
        [{ handoverRosterResult: { error: mirrorMismatch } }, 'review', handoverRosterReviewName],
        [{ handoverRosterResult: { error: mirrorMismatch } }, 'confirm', handoverRosterReviewName],
        [{ handoverRosterResult: { data: mirrorReview }, handoverRosterClearance: { error: mirrorMismatch } }, 'confirm', handoverRosterClearanceName],
        [{ handoverRosterResult: { data: mirrorReview }, receiptResult: { error: mirrorMismatch } }, 'confirm', confirmName],
    ]) {
        const fixture = makeFixture({ source: mirrorSource, ...options });
        const response = operation === 'review' ? await submit(fixture.handler, { action: 'review', eventId })
            : await confirm(fixture.handler, reviewToken, mirrorToken);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ...ready, sourceCheck: { ...clear, state: 'blocked', reason: 'roster_mismatch' } });
        assert.equal(fixture.calls.at(-1)[0], finalCall);
        assert.equal(fixture.calls.some(([name]) => name === clearanceName), false);
    }
});

test('confirmation rejects stale or missing mirrored-roster token and roster-presence changes before clearance', async () => {
    for (const [options, bodyToken, last] of [
        [{ source: mirrorSource, handoverRosterResult: { data: mirrorReview } }, '8'.repeat(64), handoverRosterReviewName],
        [{ source: mirrorSource, handoverRosterResult: { data: mirrorReview } }, undefined, handoverRosterReviewName],
        [{ source: clear }, mirrorToken, 'RankedIn'],
    ]) {
        const fixture = makeFixture(options);
        const response = await confirm(fixture.handler, reviewToken, bodyToken);
        assert.equal(response.status, 409);
        assert.deepEqual(await response.json(), { code: 'review_changed' });
        assert.equal(fixture.calls.at(-1)[0], last);
    }
    const malformed = makeFixture();
    assert.equal((await confirm(malformed.handler, reviewToken, null)).status, 400);
    assert.deepEqual(malformed.calls, []);
});

test('incomplete roster evidence never downgrades into an empty populated-roster clearance', async () => {
    const invalidGuest = { ...handoverRoster, classes: [{ ...handoverRoster.classes[0], entries: [
        handoverRoster.classes[0].entries[0], { ...handoverRoster.classes[0].entries[1], guestProof: null },
    ] }] };
    const invalidGuestIdentity = { ...handoverRoster, classes: [{ ...handoverRoster.classes[0], entries: [
        handoverRoster.classes[0].entries[0], { ...handoverRoster.classes[0].entries[1], guestIdentity: null },
    ] }] };
    const invalidCanonicalIdentity = { ...handoverRoster, classes: [{ ...handoverRoster.classes[0], entries: [
        { ...handoverRoster.classes[0].entries[0], guestIdentity: undefined }, handoverRoster.classes[0].entries[1],
    ] }] };
    const invalidCount = { ...handoverRoster, classes: [{ ...handoverRoster.classes[0], totalEntries: 3 }] };
    for (const roster of [null, {}, invalidGuest, invalidGuestIdentity, invalidCanonicalIdentity, invalidCount,
        { ...handoverRoster, totalPeople: 0 }]) {
        const fixture = makeFixture({ source: { ...clear, roster } });
        const response = await confirm(fixture.handler, reviewToken, mirrorToken);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ...ready, sourceCheck: { ...clear, state: 'unavailable', reason: 'evidence_incomplete' } });
        assert.deepEqual(fixture.calls, [['auth'], [reviewName, { p_event: eventId }], ['RankedIn', providerId]]);
    }
});

test('populated-roster comparison still rechecks session authority and rejects foreign or stale receipts', async () => {
    for (const [result, status, code] of [
        [{ error: { code: '42501', message: 'Private session detail' } }, 403, 'not_authorized'],
        [{ error: { code: '40001', message: 'Private local state changed' } }, 409, 'review_changed'],
        [{ data: { ...mirrorReview, providerId: '31' } }, 503, 'handover_unavailable'],
        [{ data: { ...mirrorReview, reviewedGuests: 0 } }, 503, 'handover_unavailable'],
        [{ data: { ...mirrorReview, pairs: 1 } }, 503, 'handover_unavailable'],
    ]) {
        const fixture = makeFixture({ source: mirrorSource, handoverRosterResult: result });
        const response = await confirm(fixture.handler, reviewToken, mirrorToken);
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), { code });
        assert.equal(fixture.calls.at(-1)[0], handoverRosterReviewName);
    }
});
