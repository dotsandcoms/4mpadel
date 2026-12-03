import assert from 'node:assert/strict';
import test from 'node:test';
import { processClubLeagueCancellationRefunds } from '../supabase/functions/paystack-refund/club-league-cancellation-refunds.ts';

const refundId = '50000000-0000-4000-8000-000000000009';
const originalReference = 'CLUB-50000000-0000-4000-8000-000000000010';
const providerReference = `ORGREF-${refundId}`;
const organisationId = '50000000-0000-4000-8000-000000000011';
const actorId = '50000000-0000-4000-8000-000000000012';
const validReceipt = { eventId: '9007199254740997', roundNumber: 2, status: 'processing', processed: 0, processing: 1, needsAttention: 0, pending: 0, hasMore: false };
const gatewayRefund = { id: 606, reference: providerReference, transaction_reference: originalReference,
    domain: 'test', currency: 'ZAR', amount: 17000, status: 'processed' };

async function run({ mode = 'submit', domain = 'test', env = {}, queueError, sendReceipt = gatewayRefund, transaction = {},
    lookupData = [sendReceipt], lookupStatus = 200, lookupMeta, recoveryAllowed = true, hasMore = false,
    eventId = validReceipt.eventId } = {}) {
    const previousDeno = globalThis.Deno;
    const previousFetch = globalThis.fetch;
    globalThis.Deno = { env: { get: key => ({ PAYSTACK_SECRET_KEY_TEST: 'sk_test_fixture', ...env })[key] } };
    const queries = [];
    const network = [];
    globalThis.fetch = async (url, options) => {
        const method = options.method || 'GET';
        network.push({ url, method, body: options.body && JSON.parse(options.body), auth: options.headers.Authorization });
        if (url.includes('/transaction/verify/')) return Response.json({ status: true, data: {
            id: 17, reference: originalReference, domain: 'test', currency: 'ZAR', amount: 17000, status: 'reversed', ...transaction,
        } });
        if (method === 'GET') return Response.json({ status: true, data: lookupData, meta: lookupMeta }, { status: lookupStatus });
        const data = sendReceipt;
        return Response.json({ status: true, data });
    };
    let dispatched = false;
    const client = {
        async rpc(name, args) {
            queries.push([name, structuredClone(args)]);
            if (name === 'next_native_club_cancellation_refund') {
                if (queueError) return { data: null, error: queueError };
                const allowed = domain === 'test' ? args.p_test_ready : args.p_live_ready;
                if (!dispatched && args.p_claim && allowed) {
                    dispatched = true;
                    return { data: { ...validReceipt, candidate: { refundId, originalReference, amountCents: 17000, domain, mode } } };
                }
                return { data: { ...validReceipt, hasMore, candidate: null } };
            }
            if (name === 'claim_paystack_split_refund') return { data: { reference: providerReference, domain, fundedBy: 'organiser_and_4m' } };
            if (name === 'claim_native_club_cancellation_refund_recovery') return { data: recoveryAllowed };
            if (name === 'apply_paystack_split_refund' || name === 'note_native_club_cancellation_refund_ambiguity') return { data: true };
            assert.fail(`Unexpected RPC ${name}`);
        },
    };
    try {
        const response = await processClubLeagueCancellationRefunds({ service: client, actorId, email: 'owner@example.invalid',
            eventId, roundNumber: 2, organisationId, json: (status, body) => Response.json(body, { status }) });
        return { status: response.status, payload: await response.json(), queries, network };
    } finally {
        globalThis.fetch = previousFetch;
        if (previousDeno === undefined) delete globalThis.Deno;
        else globalThis.Deno = previousDeno;
    }
}

test('a Club League fee sends one whole refund for its original transaction and stores exact gateway evidence', async () => {
    const result = await run();
    assert.equal(result.status, 200);
    assert.deepEqual(result.payload, validReceipt);
    assert.deepEqual(result.network, [{ url: 'https://api.paystack.co/refund', method: 'POST',
        body: { transaction: originalReference, amount: 17000, reference: providerReference }, auth: 'Bearer sk_test_fixture' }]);
    assert.deepEqual(result.queries[0][1], { p_event: validReceipt.eventId, p_round: 2, p_organisation: organisationId, p_actor: actorId,
        p_email: 'owner@example.invalid', p_live_ready: false, p_test_ready: true, p_exclude: [], p_claim: true });
    const stored = result.queries.find(([name]) => name === 'apply_paystack_split_refund')[1];
    assert.equal(stored.p_refund_id, refundId);
    assert.equal(stored.p_status, 'processed');
    assert.equal(stored.p_gateway.transaction_reference, originalReference);
    assert.equal(stored.p_gateway.reference, providerReference);
    assert.deepEqual(result.queries.at(-1)[1].p_exclude, [refundId]);
    assert.equal(result.queries.at(-1)[1].p_claim, false);
});

test('a previously dispatched Club refund only reconciles the saved ORGREF', async () => {
    const result = await run({ mode: 'reconcile' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.network.map(({ method, url }) => [method, url]), [
        ['GET', `https://api.paystack.co/refund?reference=${providerReference}`],
    ]);
    assert.ok(result.queries.some(([name]) => name === 'apply_paystack_split_refund'));
});

test('a Club refund interrupted before POST may recover once with the exact existing reference', async () => {
    const recovered = await run({ mode: 'recover', lookupData: [], transaction: { status: 'success' }, hasMore: true });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.payload.hasMore, true);
    assert.deepEqual(recovered.network.map(({ method, url }) => [method, url]), [
        ['GET', `https://api.paystack.co/refund?reference=${providerReference}`],
        ['GET', `https://api.paystack.co/transaction/verify/${originalReference}`],
        ['POST', 'https://api.paystack.co/refund'],
    ]);
    assert.deepEqual(recovered.network.at(-1).body, { transaction: originalReference, amount: 17000, reference: providerReference });
    assert.deepEqual(recovered.queries.find(([name]) => name === 'claim_native_club_cancellation_refund_recovery')[1], {
        p_refund_id: refundId, p_reference: originalReference,
    });
    assert.ok(recovered.queries.some(([name]) => name === 'apply_paystack_split_refund'));
    const alreadyReserved = await run({ mode: 'recover', lookupData: [], transaction: { status: 'success' }, recoveryAllowed: false });
    assert.equal(alreadyReserved.network.some(({ method }) => method === 'POST'), false);
});

test('recovery never posts after exact, foreign, incomplete or unknown provider evidence', async () => {
    for (const options of [
        {}, { lookupData: [{ ...gatewayRefund, transaction_reference: 'CLUB-foreign' }] },
        { lookupData: [], lookupStatus: 503 }, { lookupData: [], lookupMeta: { total: 1 } },
        { lookupData: [], transaction: { status: 'reversal_pending' } },
        { lookupData: [], transaction: { amount: 16999 } },
    ]) {
        const result = await run({ mode: 'recover', transaction: { status: 'success' }, ...options });
        assert.equal(result.network.some(({ method }) => method === 'POST'), false);
        assert.equal(result.queries.some(([name]) => name === 'claim_native_club_cancellation_refund_recovery'), false);
    }
});

test('reconciliation checks a numeric provider transaction against the original settled fee', async () => {
    const numericReceipt = { ...gatewayRefund, transaction_reference: undefined, transaction: 17 };
    const result = await run({ mode: 'reconcile', sendReceipt: numericReceipt });
    assert.deepEqual(result.network.map(({ url }) => url), [
        `https://api.paystack.co/refund?reference=${providerReference}`,
        `https://api.paystack.co/transaction/verify/${originalReference}`,
    ]);
    assert.ok(result.queries.some(([name]) => name === 'apply_paystack_split_refund'));
    const wrong = await run({ mode: 'reconcile', sendReceipt: numericReceipt, transaction: { id: 18 } });
    assert.equal(wrong.queries.some(([name]) => name === 'apply_paystack_split_refund'), false);
    assert.ok(wrong.queries.some(([name]) => name === 'note_native_club_cancellation_refund_ambiguity'));
});

test('funding and actor failures stop dispatch, and foreign gateway evidence remains held', async () => {
    const unsafeId = await run({ eventId: Number(validReceipt.eventId) });
    assert.equal(unsafeId.status, 400);
    assert.equal(unsafeId.queries.length, 0);
    const funding = await run({ domain: 'live', env: { PAYSTACK_SECRET_KEY: 'sk_live_fixture' } });
    assert.equal(funding.queries[0][1].p_live_ready, false);
    assert.equal(funding.network.length, 0);
    const denied = await run({ queueError: { code: '42501', message: 'Current organisation access is required.' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.network.length, 0);
    const foreign = await run({ sendReceipt: { ...gatewayRefund, transaction_reference: 'CLUB-foreign' } });
    assert.equal(foreign.queries.some(([name]) => name === 'apply_paystack_split_refund'), false);
    assert.deepEqual(foreign.network.map(({ method }) => method), ['POST', 'GET']);
    assert.ok(foreign.queries.some(([name]) => name === 'note_native_club_cancellation_refund_ambiguity'));
});
