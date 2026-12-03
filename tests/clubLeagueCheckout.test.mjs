import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
    clubLeagueReturnTarget, confirmClubLeagueWebhook, createClubLeagueCheckoutHandler,
    isClubLeagueAuthorizationUrl, isClubLeagueReference,
} from '../supabase/functions/_shared/club-league-checkout.mjs';
import { assertPaystackPayment } from '../supabase/functions/_shared/paystack.ts';

const endpoint = 'https://fixture.supabase.co/functions/v1/club-league-checkout';
const checkout = 'https://checkout.paystack.com/fixture83';
const actor = { id: '86000000-0000-4000-8000-000000000000', email: 'Player@Example.test ' };
const feeId = '86000000-0000-4000-8000-000000000001';
const reference = 'CLUB-86000000-0000-4000-8000-000000000002';
const requestId = '86000000-0000-4000-8000-000000000003';
const fee = {
    eventId: '7201', id: feeId, requestId, round: 1, payerId: '808',
    payerEmail: 'player@example.test', amountCents: 43045, status: 'pending', reference, isTest: true,
    authorizationUrl: null, initialize: true, split: { code: 'ACCT_fixture123', retainedCents: 3045, providerId: 1108 },
};
const payment = {
    reference, status: 'success', amount: 43045, currency: 'ZAR', domain: 'test',
    subaccount: { subaccount_code: fee.split.code },
    fees_split: { integration: 3045, subaccount: 39800, paystack: 200 },
};
const subaccount = {
    id: 1108, active: true, currency: 'ZAR', domain: 'test', subaccount_code: fee.split.code,
    percentage_charge: 0, account_name: 'Fixture account', is_verified: true,
};
const actorRequest = (action, platform = 'native', values = {}) => new Request(endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ feeId, action, platform, ...values }),
});
const returnParams = (platform = 'native') => new URLSearchParams({ fee: feeId, event: fee.eventId, platform, reference });

function fixture({ overrides, feeChanges, providerPatch, transactionPatch, initialized, stored, mismatch, review, closeOnSave } = {}) {
    const calls = [];
    const row = { ...fee, ...feeChanges };
    let started = Boolean(initialized || stored);
    let saved = stored ?? null;
    let status = row.status;
    let verified = row.verified === true;
    const snapshot = () => ({ ...row, status, authorizationUrl: saved, initialize: !started, verified });
    const dependencies = {
        functionOrigin: endpoint,
        checkoutMode: 'test',
        settlementMode: 'test',
        refundFundingConfirmed: false,
        async readActor(auth) { calls.push(['auth', auth]); return actor; },
        async rpc(name, args) {
            calls.push([name, args]);
            if (name === 'prepare_native_club_league_checkout' || name === 'get_native_club_league_checkout') return snapshot();
            if (name === 'get_native_club_league_checkout_by_reference') return args.p_reference === row.reference ? snapshot() : null;
            if (name === 'begin_native_club_league_checkout') {
                if (started) return false;
                started = true;
                return true;
            }
            if (name === 'save_native_club_league_checkout_url') {
                if (closeOnSave) return { ...snapshot(), authorizationUrl: null };
                saved = args.p_url;
                return snapshot();
            }
            if (name === 'confirm_native_club_league_checkout') {
                status = mismatch || review ? 'review' : 'paid';
                verified = !mismatch;
                return snapshot();
            }
            throw new Error('Unexpected database call.');
        },
        getSecrets(binding) {
            assert.equal(binding.is_test, true);
            return { secrets: ['sk_test_fixture'] };
        },
        async fetchGateway(url, request) {
            const requestBody = request.body && JSON.parse(request.body);
            calls.push(['provider', url, requestBody, request.headers.Authorization]);
            if (url.includes('/subaccount/')) return Response.json({ status: true, data: { ...subaccount, ...providerPatch } });
            return Response.json({ status: true, data: { reference, authorization_url: checkout } });
        },
        async verifyGateway(ref, secrets) {
            calls.push(['verify', ref, secrets]);
            return { ok: true, data: { ...payment, ...transactionPatch } };
        },
        assertBinding: assertPaystackPayment,
        ...overrides,
    };
    return { calls, dependencies, handle: createClubLeagueCheckoutHandler(dependencies) };
}

test('checkout uses the server fee, verified organiser split and fixed callback, and resumes the same reference', async () => {
    const { calls, handle } = fixture();
    const response = await handle(actorRequest('start'));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'checkout', eventId: fee.eventId, feeId, reference, authorizationUrl: checkout });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(calls.map(call => call[0]), [
        'auth', 'prepare_native_club_league_checkout', 'provider', 'begin_native_club_league_checkout', 'provider', 'save_native_club_league_checkout_url',
    ]);
    assert.deepEqual(calls[1][1], { p_fee: feeId, p_actor: actor.id, p_email: fee.payerEmail, p_is_test: true });
    assert.equal(calls[2][1], 'https://api.paystack.co/subaccount/' + fee.split.code);
    assert.deepEqual(calls[4].slice(1), ['https://api.paystack.co/transaction/initialize', {
        email: fee.payerEmail, amount: fee.amountCents, currency: 'ZAR', reference,
        callback_url: endpoint + '/return?event=7201&fee=' + feeId + '&platform=native',
        metadata: { source: 'native_club_league_fee', event_id: fee.eventId, club_fee_id: feeId },
        subaccount: fee.split.code, bearer: 'subaccount', transaction_charge: 3045,
    }, 'Bearer sk_test_fixture']);
    assert.deepEqual(calls[5][1], { p_reference: reference, p_url: checkout });
    const replay = await handle(actorRequest('start', 'web'));
    assert.equal((await replay.json()).authorizationUrl, checkout);
    assert.equal(calls.filter(call => call[0] === 'provider').length, 2);
    assert.equal(calls.filter(call => call[0] === 'save_native_club_league_checkout_url').length, 2);
});

test('a new or stored checkout link is withheld when cancellation wins the server recheck', async () => {
    for (const platform of ['native', 'web']) {
        for (const stored of [undefined, checkout]) {
            const { calls, handle } = fixture({ stored, closeOnSave: true });
            const response = await handle(actorRequest('start', platform));
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), { status: 'pending', eventId: fee.eventId, feeId, reference });
            assert.ok(calls.some(call => call[0] === 'save_native_club_league_checkout_url'));
            assert.equal(calls.some(call => call[1] === 'https://api.paystack.co/transaction/initialize'), !stored);
        }
    }
});

test('concurrent requests initialize at most one gateway payment', async () => {
    const { calls, handle } = fixture();
    const outcomes = await Promise.all([handle(actorRequest('start')), handle(actorRequest('start'))]);
    assert.deepEqual((await Promise.all(outcomes.map(item => item.json()))).map(item => item.status).sort(), ['checkout', 'pending']);
    assert.equal(calls.filter(call => call[1] === 'https://api.paystack.co/transaction/initialize').length, 1);
});

test('wrong payer, changed subaccount, invalid deployment mode and missing split never initialize', async () => {
    for (const options of [
        { feeChanges: { payerEmail: 'outsider@example.test' } }, { providerPatch: { id: 1109 } },
        { providerPatch: { percentage_charge: 5 } }, { feeChanges: { split: null } },
        { overrides: { settlementMode: 'live' } },
        { overrides: { getSecrets: () => ({ secrets: ['sk_live_fixture'] }) } },
    ]) {
        const { calls, handle } = fixture(options);
        assert.equal((await handle(actorRequest('start'))).status, 503);
        assert.equal(calls.some(call => call[0] === 'begin_native_club_league_checkout'), false);
    }
    const { calls, handle } = fixture();
    assert.equal((await handle(actorRequest('start', 'native', { amount: 1, isTest: false }))).status, 400);
    assert.equal((await handle(new Request(endpoint, { method: 'POST' }))).status, 401);
    assert.deepEqual(calls.map(call => call[0]), ['auth']);
});

test('ambiguous provider start stays pending on the reserved reference and a confused URL is never leaked', async () => {
    const tries = [];
    const { handle, calls } = fixture({ overrides: {
        async fetchGateway(url) {
            tries.push(url);
            if (url.includes('/subaccount/')) return Response.json({ status: true, data: subaccount });
            return Response.json({ status: true, data: { reference, authorization_url: 'https://checkout.paystack.com.other.test/fixture83' } });
        },
    } });
    const first = await (await handle(actorRequest('start'))).json();
    assert.deepEqual(first, { status: 'pending', eventId: fee.eventId, feeId, reference });
    const again = await (await handle(actorRequest('start'))).json();
    assert.deepEqual(again, first);
    assert.equal(tries.filter(url => url.endsWith('/transaction/initialize')).length, 1);
    assert.equal(calls.some(call => call[0] === 'save_native_club_league_checkout_url'), false);
    assert.equal(isClubLeagueAuthorizationUrl('https://user@checkout.paystack.com/receipt'), false);
    assert.equal(isClubLeagueAuthorizationUrl('http://checkout.paystack.com/receipt'), false);
    assert.equal(isClubLeagueAuthorizationUrl('https://checkout.paystack.com/receipt?next=https://other.test'), false);
    assert.equal(isClubLeagueAuthorizationUrl('https://checkout.paystack.com/receipt/other'), false);
});

test('authenticated verification and signed-webhook dispatch settle the exact provider transaction once', async () => {
    const { calls, dependencies, handle } = fixture({ stored: checkout });
    const result = await (await handle(actorRequest('verify'))).json();
    assert.deepEqual(result, { status: 'paid', eventId: fee.eventId, feeId, reference });
    assert.deepEqual(calls.find(call => call[0] === 'confirm_native_club_league_checkout')[1], {
        p_reference: reference, p_gateway: payment,
    });
    assert.deepEqual(await confirmClubLeagueWebhook(reference, dependencies), result);
    assert.equal(calls.filter(call => call[0] === 'verify').length, 1);
    assert.equal(calls.filter(call => call[0] === 'confirm_native_club_league_checkout').length, 1);
    assert.equal(await confirmClubLeagueWebhook('CLUB-86000000-0000-4000-8000-000000000004', dependencies), null);
    assert.equal(await confirmClubLeagueWebhook('CLUB-unknown', dependencies), null);
    assert.equal(isClubLeagueReference('CLUB-unknown'), true);

    const late = fixture({ initialized: true, review: true });
    assert.equal((await confirmClubLeagueWebhook(reference, late.dependencies)).status, 'needs_review');
    assert.equal((await confirmClubLeagueWebhook(reference, late.dependencies)).status, 'needs_review');
    assert.equal(late.calls.filter(call => call[0] === 'verify').length, 1);
    const webhook = readFileSync(new URL('../supabase/functions/paystack-webhook/index.ts', import.meta.url), 'utf8');
    assert.ok(webhook.indexOf('await verifyPaystackWebhookSignature') < webhook.indexOf('if (isClubLeagueReference(reference))'));
    assert.ok(webhook.indexOf('if (isClubLeagueReference(reference))') < webhook.indexOf('const inferredLicense ='));
});

test('a fee marked for review retries gateway verification until the exact settlement is saved', async () => {
    const provisional = fixture({ initialized: true, mismatch: true });
    await assert.rejects(confirmClubLeagueWebhook(reference, provisional.dependencies), /awaiting gateway verification/);
    await assert.rejects(confirmClubLeagueWebhook(reference, provisional.dependencies), /awaiting gateway verification/);
    assert.equal((await (await provisional.handle(actorRequest('verify'))).json()).status, 'needs_review');
    assert.equal(provisional.calls.filter(call => call[0] === 'verify').length, 3);
    assert.equal(provisional.calls.filter(call => call[0] === 'confirm_native_club_league_checkout').length, 3);
});

test('mismatched or unconfirmed Paystack transactions leave the fee unsettled', async () => {
    for (const transactionPatch of [{ amount: fee.amountCents - 1 }, { domain: 'live' }, { status: 'pending' },
        { currency: 'USD' }, { reference: reference.replace(/2$/, '9') }]) {
        const { calls, handle, dependencies } = fixture({ initialized: true, transactionPatch });
        assert.equal((await handle(actorRequest('verify'))).status, 503);
        await assert.rejects(confirmClubLeagueWebhook(reference, dependencies), /does not match/);
        assert.equal(calls.some(call => call[0] === 'confirm_native_club_league_checkout'), false);
    }
    const waiting = fixture({ initialized: true, overrides: { verifyGateway: async () => ({ ok: false, status: 'pending' }) } });
    assert.equal((await (await waiting.handle(actorRequest('verify'))).json()).status, 'pending');
    await assert.rejects(confirmClubLeagueWebhook(reference, waiting.dependencies), /awaiting gateway verification/);
});

test('return redirects to the exact installed app or website route without marking a fee paid', async () => {
    const { calls, handle, dependencies } = fixture({ stored: checkout });
    const response = await handle(new Request(endpoint + '/return?' + returnParams()));
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), 'fourmpadel://events/7201?signup=1&clubFee=' + feeId);
    const web = returnParams('web');
    web.set('trxref', reference);
    assert.equal(await clubLeagueReturnTarget(web, dependencies.rpc), 'https://4mpadel.co.za/calendar/7201?section=signup&clubFee=' + feeId);
    web.append('fee', requestId);
    assert.equal(await clubLeagueReturnTarget(web, dependencies.rpc), null);
    const mismatch = returnParams('native');
    mismatch.set('event', '7202');
    assert.equal(await clubLeagueReturnTarget(mismatch, dependencies.rpc), null);
    assert.ok(calls.every(call => call[0] === 'get_native_club_league_checkout_by_reference'));
});
