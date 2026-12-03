import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build, transform } from 'esbuild';
import { nativePaystackReference } from '../mobile/supabase/functions/native-event-checkout/references.mjs';

const event = { id: 517, event_name: 'Rockets Cup SAPA Gold 1000', is_manual: true, is_weekly: true, entry_fee: 300 };
const user = { id: '40dbeb56-0000-4000-8000-000000000000', name: 'Player', email: 'player@example.test', contact_number: '0100000000' };
const attemptId = '11111111-1111-4111-8111-111111111111';
const appToken = 'MOBILE-40dbeb56-11111111-1111-4111-8111-111111111111';
const oldToken = 'MOBILE-40dbeb56-22222222-2222-4222-8222-222222222222';
const namedReference = 'MOBILE-ROCKETS-CUP-SAPA-GOLD-1000-17949878596810000000042';
const endpoint = 'https://supabase.example.test/functions/v1';
const checkoutUrl = 'https://checkout.paystack.com/test-only';
const ok = data => ({ data, error: null });
const post = (name, data) => new Request(`${endpoint}/${name}`, {
  method: 'POST', headers: { Authorization: 'Bearer fixture' }, body: JSON.stringify(data),
});

async function compileHandler(file) {
  const result = await build({
    entryPoints: [new URL(file, import.meta.url).pathname], bundle: true, write: false, platform: 'neutral',
    plugins: [{
      name: 'mock-edge-runtime',
      setup(plugin) {
        plugin.onResolve({ filter: /^(?:https:\/\/|npm:@sentry\/deno@)/ }, ({ path }) => ({ path, namespace: 'fixture' }));
        plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
          if (path.startsWith('https://esm.sh/@supabase/supabase-js@')) return { contents: 'export const createClient = mockClient;' };
          if (path.startsWith('https://deno.land/std@') && path.endsWith('/http/server.ts')) return { contents: 'export const serve = mockServe;' };
          if (path.startsWith('npm:@sentry/deno@')) return { contents: 'export {};' };
          throw new Error(`Unexpected Edge import ${path}`);
        });
      },
    }],
  });
  const evaluate = new Function('Deno', 'fetch', 'mockClient', 'mockServe', 'console', result.outputFiles[0].text);
  return (mockClient, fetch, extraEnv = {}) => {
    let handler;
    const serve = fn => { handler = fn; };
    const env = { SUPABASE_URL: 'https://supabase.example.test', SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'service', PAYSTACK_SECRET_KEY: 'mock-paystack-key', ...extraEnv };
    evaluate({ serve, env: { get: key => env[key] } }, fetch, mockClient, serve, { log() {}, error() {} });
    assert.equal(typeof handler, 'function');
    return handler;
  };
}

const [nativeHandler, confirmHandler, refundHandler, mobileRefundHandler, refundWebhook, organisationHandler, clubHandler, balanceHandler] = await Promise.all([
  compileHandler('../mobile/supabase/functions/native-event-checkout/index.ts'),
  compileHandler('../supabase/functions/confirm-manual-payment/index.ts'),
  compileHandler('../supabase/functions/paystack-refund/index.ts'),
  compileHandler('../mobile/supabase/functions/paystack-refund/index.ts'),
  compileHandler('../supabase/functions/paystack-webhook/index.ts'),
  compileHandler('../supabase/functions/paystack-organisation-settlement/index.ts'),
  compileHandler('../supabase/functions/club-league-checkout/index.ts'),
  compileHandler('../mobile/supabase/functions/native-entry-balance/index.ts'),
]);
const appSource = await readFile(new URL('../mobile/src/lib/payment-return.ts', import.meta.url), 'utf8');
const parser = await transform(appSource, { loader: 'ts', format: 'esm' });
const { parsePaymentReturn } = await import(`data:text/javascript;base64,${Buffer.from(parser.code).toString('base64')}`);

function query(resolve) {
  const filters = {};
  let changes;
  const builder = {
    eq: (column, value) => { filters[column] = value; return builder; },
    select: () => builder, ilike: () => builder, neq: () => builder, in: () => builder,
    update: value => { changes = value; return builder; },
    maybeSingle: () => builder, single: () => builder,
    then: (fulfilled, rejected) => Promise.resolve().then(() => ok(resolve(filters, changes))).then(fulfilled, rejected),
  };
  return builder;
}

test('mobile references keep the app prefix, normalize event names and fit the receipt format', () => {
  assert.equal(nativePaystackReference(event, 1794987859681, 42), namedReference);
  assert.equal(nativePaystackReference({ id: 517, event_name: '  Île / Padel 🏆  ' }, 1794987859681, 42),
    'MOBILE-ILE-PADEL-17949878596810000000042');
  assert.equal(nativePaystackReference({ id: 517, event_name: '🏆' }, 1794987859681, 42),
    'MOBILE-EVENT-517-17949878596810000000042');
  assert.equal(nativePaystackReference({ id: 517, event_name: 'A'.repeat(80) }, 1794987859681, 42).length, 67);
});

test('native checkout initializes once, resumes after rename and returns the installed app token', async () => {
  let receipt;
  let initialized;
  let eventName = event.event_name;
  let gatewayCalls = 0;
  const authenticated = {
    auth: { getUser: async () => ok({ user }) },
    from: table => query(() => {
      const fixtures = { calendar: { ...event, event_name: eventName }, players: { ...user, id: 8 },
        event_registrations: [], commerce_config: { event_fee_percent: 0 }, license_seasons: {} };
      assert.ok(table in fixtures, table);
      return fixtures[table];
    }),
    rpc: async name => {
      assert.ok(['player_license_eligibility', 'get_event_registrations_for_matching', 'reserve_event_registration_places'].includes(name), name);
      return ok(name === 'get_event_registrations_for_matching' ? [] : {});
    },
  };
  const service = {
    rpc: async (name, p) => {
      if (name === 'prepare_native_checkout_payment') {
        assert.equal(p.p_app_reference, appToken);
        assert.match(p.p_gateway_reference, /^MOBILE-(ROCKETS-CUP-SAPA-GOLD-1000|RENAMED)-\d{23}$/);
        receipt ??= { id: 'payment', player_id: p.p_player_id, event_id: p.p_event_id, status: 'processing', amount: p.p_amount,
          is_test: p.p_is_test, reference: p.p_gateway_reference, metadata: { ...p.p_metadata, reference: p.p_gateway_reference,
            registration_rows: p.p_metadata.registration_rows.map(row => Object.fromEntries(Object.entries(row).reverse())) } };
        return ok(receipt);
      }
      if (name === 'save_native_checkout_url') {
        assert.equal(p.p_reference, receipt.reference);
        receipt.metadata.native_authorization_url = p.p_url;
        return ok(p.p_url);
      }
      assert.equal(name, 'resolve_native_checkout_reference');
      return ok(p.p_reference === receipt.reference
        ? { app_reference: appToken, event_id: 517, gateway_reference: receipt.reference } : null);
    },
  };
  const handler = nativeHandler((_url, key) => key === 'service' ? service : authenticated, async (url, options) => {
    assert.equal(url, 'https://api.paystack.co/transaction/initialize');
    gatewayCalls++;
    initialized = JSON.parse(options.body);
    assert.equal(initialized.reference, receipt.reference);
    assert.equal(initialized.metadata.reference, receipt.reference);
    assert.equal(initialized.amount, 30000);
    return Response.json({ status: true, data: { authorization_url: checkoutUrl, reference: receipt.reference } });
  });
  const attempt = { eventId: 517, action: 'checkout', agreed: true, acceptedTotal: 300, attemptId };
  const start = () => handler(post('native-event-checkout', attempt));
  const initial = await start();
  assert.equal(initial.status, 200);
  const response = await initial.json();
  assert.equal(response.reference, appToken);
  assert.equal(response.authorizationUrl, checkoutUrl);
  eventName = 'Renamed';
  assert.equal((await (await start()).json()).authorizationUrl, checkoutUrl);
  assert.equal(gatewayCalls, 1);

  const callback = async (reference, id = 517, field = 'reference') => {
    const url = new URL(initialized.callback_url);
    url.searchParams.set(field, reference);
    url.searchParams.set('event_id', String(id));
    url.searchParams.set('mode', 'pay');
    return handler(new Request(url));
  };
  for (const [providerReference, expected] of [[receipt.reference, appToken], [oldToken, oldToken]]) {
    const result = await callback(providerReference, 517, 'trxref');
    assert.equal(result.status, 302);
    assert.deepEqual(parsePaymentReturn(result.headers.get('Location')), { eventId: '517', reference: expected, mode: 'pay' });
  }
  assert.equal((await callback(receipt.reference, 518)).status, 400);
  assert.equal((await callback('MOBILE-UNKNOWN-17949878596810000000043')).status, 400);
});

for (const [requested, reference] of [[appToken, namedReference], [oldToken, oldToken]]) {
  test(`confirms a ${reference === oldToken ? 'legacy' : 'named'} checkout against its original Paystack charge`, async () => {
    const payment = { id: 'payment', reference, amount: 300, currency: 'ZAR', is_test: false, status: 'processing', metadata: { source: 'manual_event' } };
    const service = {
      from: table => query((filters, changes) => {
        assert.equal(table, 'payments');
        if (changes) {
          assert.equal(filters.id, payment.id);
          assert.deepEqual(changes, { status: 'success' });
          return [{ ...payment, ...changes }];
        }
        assert.equal(filters.reference, reference);
        return payment;
      }),
      rpc: async (name, params) => {
        if (name === 'resolve_native_checkout_reference') {
          assert.equal(params.p_reference, requested);
          return ok(reference === oldToken ? null : { gateway_reference: reference });
        }
        if (name === 'payment_verification_context') {
          assert.equal(params.p_reference, reference);
          return ok(payment);
        }
        assert.equal(name, 'finalize_paid_event_checkout');
        assert.equal(params.p_payment_id, payment.id);
        return ok({ savedRows: [], persisted: true });
      },
    };
    let allowed = false;
    let verifyCalls = 0;
    const caller = { auth: { getUser: async () => ok({ user }) }, rpc: async (name, p) => {
      assert.equal(name, 'event_checkout_state');
      assert.equal(p.p_reference, reference);
      return allowed ? ok({ state: 'awaiting_payment' }) : { data: null, error: 'Forbidden' };
    } };
    const handler = confirmHandler((_url, key) => key === 'service' ? service : caller, async url => {
      assert.equal(url, `https://api.paystack.co/transaction/verify/${reference}`);
      verifyCalls++;
      return Response.json({ status: true, data: { reference, amount: 30000, currency: 'ZAR', status: 'success', domain: 'live' } });
    });
    const request = () => post('confirm-manual-payment', { reference: requested });
    assert.equal((await handler(request())).status, 403);
    assert.equal(verifyCalls, 0);
    allowed = true;
    const result = await handler(request());
    assert.equal(result.status, 200);
    assert.equal((await result.json()).processed, true);
    assert.equal(verifyCalls, 1);
  });
}

const reviewedReference = '4m-refund-41aa2db7fe2045b3b79c5cb4de523479';
const refundId = '7121a425-0cc5-44f5-b8a0-85830db37a4d';
const regId = '32faf63b-8aa3-4c48-9bd5-6376fcff41e9';
const payId = 'ccb2cfb0-05bb-4753-be89-601dbe176949';
const gatewayId = 16723;

function refundFixture({ reference = namedReference, licence = false, metadata = { verify_failed: true }, previousId = null, mode = 'live' } = {}) {
  const amount = licence ? 120 : 300;
  const payment = { id: payId, event_id: 517, reference: licence ? `LIC-${reference}` : reference,
    is_test: mode === 'test', status: 'success', payment_method: 'paystack', metadata: licence ? { parent_reference: reference } : {} };
  const refund = { id: refundId, event_registration_id: regId, payment_id: payment.id, amount, currency: 'ZAR', status: 'failed', metadata, paystack_refund_id: previousId };
  const registration = { id: regId, event_id: 517 };
  const calls = [];
  const service = {
    from: table => query((filters, changes) => {
      if (table === 'payments') { assert.equal(filters.id, payment.id); return { ...payment }; }
      if (table === 'event_registrations') { assert.equal(filters.id, registration.id); return registration; }
      assert.equal(table, 'payment_refunds');
      if (filters.paystack_reference === reference) return [{ ...refund }];
      assert.ok(filters.id === refund.id || filters.paystack_refund_id === refund.paystack_refund_id
        || filters['metadata->reviewed_retry->>reference'] === refund.metadata.reviewed_retry?.reference);
      if (changes) Object.assign(refund, changes);
      return { ...refund, metadata: { ...refund.metadata } };
    }),
    async rpc(name, args) {
      assert.equal(args.p_refund_id, refundId);
      assert.equal(args.p_event_id, 517);
      assert.equal(args.p_registration_id, regId);
      calls.push([name,args]);
      if (name === 'claim_event_refund_retry') {
        assert.equal(args.p_transaction_ref, reference);
        assert.equal(args.p_amount, amount);
        if (refund.status !== 'failed') return ok(null);
        refund.status = 'needs_attention';
        refund.paystack_refund_id = null;
        refund.metadata.reviewed_retry = { reference: reviewedReference, phase: 'held', method: 'paystack', domain: mode,
          transaction_reference: reference, transaction_id: String(gatewayId) };
        return ok(refund.metadata.reviewed_retry);
      }
      assert.equal(name, 'apply_event_refund_retry_evidence');
      assert.equal(args.p_reference, reviewedReference);
      refund.status = args.p_status;
      refund.paystack_refund_id = args.p_provider_id;
      refund.metadata.reviewed_retry.phase = 'verified';
      return ok({ id: refund.id, status: refund.status, paystack_refund_id: refund.paystack_refund_id });
    },
  };
  const transaction = () => Response.json({ status: true, data: { id: gatewayId, reference, status: 'success', currency: 'ZAR', domain: mode, amount: 42000 } });
  const receipt = (extra = {}) => ({ reference: reviewedReference, id: 42, status: 'pending', amount: amount * 100,
    currency: 'ZAR', domain: mode, transaction: gatewayId, ...extra });
  return { service, calls, refund, payment, receipt, transaction, reference };
}

function sendRefund(action, body = {}, bearer = 'service') {
  return new Request(`${endpoint}/paystack-refund`, { method: 'POST', headers: { Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ action, payment_refund_id: refundId, ...body }) });
}
const exact = { event_id: 517, reviewed_registration_id: regId };

for (const [name, edge] of [['web', refundHandler], ['installed app', mobileRefundHandler]]) {
  for (const reference of [oldToken, namedReference]) {
    for (const licence of [false, true]) {
      test(`${name} legacy retry keeps the ${reference === oldToken ? 'legacy' : 'named'} ${licence ? 'split licence' : 'entry'} checkout parent`, async () => {
        const fixture = refundFixture({ reference, licence });
        const calls = [];
        const handler = edge(() => fixture.service, async (url, options) => {
          calls.push(url);
          if (url === `https://api.paystack.co/transaction/verify/${reference}`) return fixture.transaction();
          assert.equal(url, 'https://api.paystack.co/refund');
          assert.equal(fixture.refund.status, 'needs_attention');
          assert.deepEqual(JSON.parse(options.body), { transaction: reference, amount: fixture.refund.amount * 100, currency: 'ZAR', reference: reviewedReference });
          return Response.json({ status: true, data: fixture.receipt() });
        });
        const result = await handler(sendRefund('retry_failed'));
        assert.equal(result.status, 200);
        const body = await result.json();
        assert.equal(body.paystack_reference, reference);
        assert.equal(body.status, 'processing');
        assert.equal(body.retried, true);
        assert.equal(calls.length, 2);
      });
    }
  }

  test(`${name} concurrent retry claims send one POST and reconcile an ambiguous attempt without resubmission`, async () => {
    const fixture = refundFixture();
    let submitted = 0;
    let statusChecks = 0;
    let providerCanVerify = false;
    let received;
    const started = new Promise(resolve => { received = resolve; });
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const handler = edge(() => fixture.service, async (url, options) => {
      if (url.includes('/transaction/verify/')) return fixture.transaction();
      if (options.method === 'POST') { submitted++; received(); await hold; throw new Error('Fixture network disconnected'); }
      assert.equal(url, `https://api.paystack.co/refund?reference=${reviewedReference}`);
      statusChecks++;
      return Response.json({ status: true, data: providerCanVerify ? [fixture.receipt({status:'processed'})] : [] });
    });
    const first = handler(sendRefund('reviewed_retry_failed', exact));
    await started;
    const concurrent = await handler(sendRefund('retry_failed'));
    assert.equal(concurrent.status, 409);
    assert.equal((await concurrent.json()).retry_held, true);
    release();
    const indeterminate = await first;
    assert.equal(indeterminate.status, 409);
    assert.equal(fixture.refund.status, 'needs_attention');
    assert.equal(fixture.refund.metadata.reviewed_retry.phase, 'held');
    assert.equal((await handler(sendRefund('reconcile_retry', exact))).status, 409);
    providerCanVerify = true;
    const proven = await handler(sendRefund('reconcile_retry', exact));
    assert.equal(proven.status, 200);
    assert.equal((await proven.json()).status, 'processed');
    assert.equal(submitted, 1);
    assert.equal(statusChecks, 3);
  });

  test(`${name} handles Paystack's duplicate-reference response by fetching the same refund`, async () => {
    const fixture = refundFixture();
    let submitted = 0;
    const handler = edge(() => fixture.service, async (url, options) => {
      if (url.includes('/transaction/verify/')) return fixture.transaction();
      if (options.method === 'POST') {
        submitted++;
        return Response.json({ status: false, message: 'Refund reference already exists' }, { status: 409 });
      }
      assert.equal(url, `https://api.paystack.co/refund?reference=${reviewedReference}`);
      return Response.json({ status: true, data: [fixture.receipt()] });
    });
    const result = await handler(sendRefund('reviewed_retry_failed', exact));
    assert.equal(result.status, 200);
    assert.equal((await result.json()).status, 'processing');
    assert.equal(submitted, 1);
  });

  test(`${name} denies delegated roles, wrong event and unknown history before any upstream request`, async () => {
    const fixture = refundFixture({ metadata: { paystack_error: 'connection timeout' } });
    const actor = { auth: { getUser: async () => ok({user}) }, rpc: async name => ok(name === 'account_is_active') };
    const handler = edge((_url, key) => key === 'service' ? fixture.service : actor, async () => { throw new Error('unexpected network request'); });
    assert.equal((await handler(sendRefund('reviewed_retry_failed', exact, 'tenant'))).status, 403);
    assert.equal((await handler(sendRefund('reviewed_retry_failed', { ...exact, event_id: 518 }))).status, 404);
    assert.equal((await handler(sendRefund('reviewed_retry_failed', { event_id: 517, registration_id: regId }))).status, 400);
    assert.equal((await handler(sendRefund('unknown_operation', { event_id: 517, registration_id: regId }))).status, 400);
    assert.equal((await handler(sendRefund('retry_failed'))).status, 409);
    assert.equal(fixture.calls.length, 0);
  });

  test(`${name} existing Paystack retry fetches exact provider evidence, rejects mismatches and preserves an already processed refund`, async () => {
    const fixture = refundFixture({ metadata: {}, previousId: '42', mode: 'test' });
    let confirmed = false;
    const handler = edge(() => fixture.service, async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer synthetic-test-key');
      if (url.includes('/transaction/verify/')) return fixture.transaction();
      assert.equal(url, 'https://api.paystack.co/refund/42');
      assert.notEqual(options.method, 'POST');
      return Response.json({ status: true, data: fixture.receipt({ id: 42, status: 'processed', domain: confirmed ? 'test' : 'live' }) });
    }, { PAYSTACK_SECRET_KEY_TEST: 'synthetic-test-key' });
    assert.equal((await handler(sendRefund('reviewed_retry_failed', exact))).status, 409);
    assert.equal(fixture.calls.length, 0);
    confirmed = true;
    const result = await handler(sendRefund('reviewed_retry_failed', exact));
    assert.equal(result.status, 200);
    assert.equal((await result.json()).status, 'processed');
    assert.equal(fixture.refund.paystack_refund_id, '42');
  });
}

test('signed Paystack webhook accepts an exact reviewed reference and preserves legacy known-provider-ID refunds', async () => {
  const fixture = refundFixture();
  await fixture.service.rpc('claim_event_refund_retry', {
    p_refund_id: refundId, p_event_id: 517, p_registration_id: regId, p_amount: 300, p_transaction_ref: fixture.reference,
  });
  const handler = refundWebhook(() => fixture.service, () => { throw new Error('unexpected network request'); });
  function webhook(data, event = 'refund.processed') {
    const body = JSON.stringify({ event, data });
    const signature = createHmac('sha512', 'mock-paystack-key').update(body).digest('hex');
    return new Request(`${endpoint}/paystack-webhook`, { method: 'POST', headers: { 'x-paystack-signature': signature }, body });
  }
  const data = fixture.receipt({ status: 'processed' });
  const wrong = await handler(webhook({ ...data, amount: data.amount + 1 }));
  assert.equal((await wrong.json()).updated, false);
  assert.equal(fixture.refund.status, 'needs_attention');
  const ambiguous = await handler(webhook({ transaction_reference: fixture.reference, amount: 30000 }));
  assert.equal((await ambiguous.json()).reason, 'reviewed_refund_requires_exact_reference');
  assert.equal(fixture.refund.status, 'needs_attention');
  const result = await handler(webhook(data));
  assert.equal((await result.json()).updated, true);
  assert.equal(fixture.refund.status, 'processed');
  // An existing refund with no claim continues to use its known provider ID.
  fixture.refund.metadata = {};
  fixture.refund.status = 'processing';
  fixture.refund.event_registration_id = null;
  const legacy = await handler(webhook({ id: 42, transaction_reference: fixture.reference, amount: 30000 }));
  assert.equal((await legacy.json()).updated, true);
  assert.equal(fixture.refund.status, 'processed');
  fixture.refund.status = 'pending';
  fixture.refund.paystack_refund_id = null;
  const legacyByReference = await handler(webhook({ transaction_reference: fixture.reference, amount: 30000 }));
  assert.equal((await legacyByReference.json()).updated, true);
  assert.equal(fixture.refund.status, 'processed');
});

test('signed Club League fee webhook resolves the pinned checkout before any legacy inference', async () => {
  const reference = 'CLUB-b6000000-0000-4000-8000-000000000001';
  const row = {
    eventId: '517', id: 'b6000000-0000-4000-8000-000000000002', requestId: 'b6000000-0000-4000-8000-000000000003',
    round: 1, payerId: '8', payerEmail: null, amountCents: 45000, status: 'pending', reference, isTest: false,
    authorizationUrl: 'https://checkout.paystack.com/fee-fixture', initialize: false, verified: false,
  };
  const transaction = {
    reference, status: 'success', amount: 45000, currency: 'ZAR', domain: 'live',
    fees_split: { integration: 2500, paystack: 500, subaccount: 42000 }, subaccount: { subaccount_code: 'ACCT_fixture' },
  };
  const calls = [];
  const handler = refundWebhook(() => ({
    async rpc(name, args) {
      calls.push(name);
      if (name === 'get_native_club_league_checkout_by_reference') return ok(args.p_reference === reference ? row : null);
      assert.equal(name, 'confirm_native_club_league_checkout');
      assert.deepEqual(args, { p_reference: reference, p_gateway: transaction });
      row.status = 'review';
      row.verified = true;
      return ok(row);
    },
    from() { throw new Error('Club fee cannot enter legacy payment inference.'); },
  }), async (url, request) => {
    calls.push('Paystack verify');
    assert.equal(url, 'https://api.paystack.co/transaction/verify/' + reference);
    assert.equal(request.headers.Authorization, 'Bearer mock-paystack-key');
    return Response.json({ status: true, data: transaction });
  });
  const send = (value, signed = true) => {
    const body = JSON.stringify({ event: 'charge.success', data: { reference: value, amount: 45000, metadata: { source: 'web_license_modal' } } });
    const signature = signed ? createHmac('sha512', 'mock-paystack-key').update(body).digest('hex') : 'invalid';
    return new Request(`${endpoint}/paystack-webhook`, { method: 'POST', headers: { 'x-paystack-signature': signature }, body });
  };
  assert.equal((await handler(send(reference, false))).status, 401);
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await handler(send('CLUB-b6000000-0000-4000-8000-000000000008'))).json(), { received: true, skipped: true });
  assert.equal((await (await handler(send(reference))).json()).status, 'needs_review');
  assert.equal((await (await handler(send(reference))).json()).status, 'needs_review');
  assert.deepEqual(calls, ['get_native_club_league_checkout_by_reference', 'get_native_club_league_checkout_by_reference',
    'Paystack verify', 'confirm_native_club_league_checkout', 'get_native_club_league_checkout_by_reference']);
});

function reviewedMoveBalanceFixture({ verification = 'paid', funding = 'confirmed', isTest = false, missingSplit = false,
  platformHeld = false, initializeFailure = false, verificationEventId = event.id } = {}) {
  const reference = 'MBAL-' + 'b'.repeat(48);
  const nonce = 'b6000000-0000-4000-8000-000000000008';
  const registration = { id: 'b6000000-0000-4000-8000-000000000007', event_id: event.id, email: user.email, is_test: isTest };
  const base = { eventId: String(event.id), registrationId: registration.id, divisionId: 'd2', division: 'Open', eventName: event.event_name,
    priceCents: 47500, paidCents: 30000, dueCents: 17500, amountCents: null, state: 'due', reference: null, authorizationUrl: null,
    initialize: false, canPayBalance: true, isTest, payerEmail: user.email, platform: null, verified: false,
    requiresSplit: !platformHeld, split: null };
  const split = { code: 'ACCT_fixture', retainedCents: 0, providerId: 41 };
  const gatewayAllocation = platformHeld ? { subaccount: null, split: {}, fees_split: null } : {
    subaccount: { subaccount_code: split.code }, fees_split: { integration: 0, paystack: 300, subaccount: 17200 },
  };
  const gatewayCalls = [], rpcCalls = [];
  let row, initialized, verificationCalls = 0;
  const authorised = { p_actor: user.id, p_email: user.email };
  const service = {
    async rpc(name, args) {
      rpcCalls.push(name);
      if (name === 'review_host_division_move_balance') {
        assert.deepEqual(args, { ...authorised, p_registration: registration.id, p_is_test: isTest });
        return ok(row || base);
      }
      if (name === 'prepare_host_division_move_balance') {
        assert.deepEqual(args, { ...authorised, p_registration: registration.id, p_is_test: isTest, p_accepted_cents: 17500,
          p_platform: args.p_platform, p_funding_confirmed: funding === 'confirmed' });
        assert.ok(['native', 'web'].includes(args.p_platform));
        row ??= { ...base, state: 'pending', reference, platform: args.p_platform, amountCents: 17500, initialize: true,
          split: missingSplit || platformHeld ? null : split };
        return ok(row);
      }
      if (name === 'begin_host_division_move_balance') {
        assert.deepEqual(args, { ...authorised, p_reference: reference, p_funding_confirmed: funding === 'confirmed' });
        if (!row.initialize) return ok(null);
        row = { ...row, nonce, initialize: false, canPayBalance: false };
        return ok({ nonce });
      }
      if (name === 'save_host_division_move_balance_url') {
        assert.deepEqual(args, { p_reference: reference, p_nonce: nonce, p_url: checkoutUrl });
        row = { ...row, authorizationUrl: checkoutUrl, canPayBalance: true };
        return ok(row);
      }
      if (name === 'get_host_division_move_balance_checkout_by_reference') return ok(args.p_reference === reference ? row || null : null);
      if (name === 'get_host_division_move_balance_checkout') {
        assert.deepEqual(args, { ...authorised, p_reference: reference });
        return ok(row || null);
      }
      assert.equal(name, 'confirm_host_division_move_balance');
      assert.deepEqual(args, { p_reference: reference, p_gateway: {
        id: 99, reference, status: 'success', amount: 17500, domain: isTest ? 'test' : 'live', currency: 'ZAR',
        customer: { email: user.email }, ...gatewayAllocation, metadata: { source: 'native_entry_balance', host_move_balance: true,
          registration_id: registration.id, user_id: user.id, event_id: event.id, nonce },
      } });
      row = { ...row, state: verification, canPayBalance: false, authorizationUrl: null, verified: true,
        dueCents: verification === 'paid' ? 0 : null, paidCents: verification === 'paid' ? 47500 : row.paidCents };
      return ok(row);
    },
    from(table) {
      return query(filters => {
        const rows = { calendar: event, event_registrations: filters.id ? registration : [registration] };
        assert.ok(table in rows, `A claimed move unexpectedly opened ${table}.`);
        return rows[table];
      });
    },
  };
  const secret = isTest ? 'sk_test_fixture' : 'sk_live_fixture';
  const domain = isTest ? 'test' : 'live';
  const fetchGateway = async (url, request) => {
    gatewayCalls.push(url);
    assert.equal(request.headers.Authorization, `Bearer ${secret}`);
    if (url.endsWith(`/subaccount/${split.code}`)) return Response.json({ status: true, data: {
      id: split.providerId, subaccount_code: split.code, domain, active: true, currency: 'ZAR',
      account_name: 'Fixture organiser', percentage_charge: 0, is_verified: true,
    } });
    if (url.endsWith('/transaction/initialize')) {
      initialized = JSON.parse(request.body);
      if (initializeFailure) throw new Error('Mock timeout after submission.');
      return Response.json({ status: true, data: { reference, authorization_url: checkoutUrl } });
    }
    assert.equal(url, `https://api.paystack.co/transaction/verify/${reference}`);
    verificationCalls += 1;
    return Response.json({ status: true, data: { id: 99, reference, status: 'success', amount: 17500, domain, currency: 'ZAR',
      customer: { email: user.email }, metadata: JSON.stringify({ ...initialized.metadata, event_id: verificationEventId }), ...gatewayAllocation,
    } });
  };
  const env = { PAYSTACK_ORGANISATION_SETTLEMENT_MODE: domain, PAYSTACK_ORGANISATION_REFUND_FUNDING: funding,
    [isTest ? 'PAYSTACK_SECRET_KEY_TEST' : 'PAYSTACK_SECRET_KEY']: secret };
  const edge = balanceHandler((_url, key) => key === 'service' ? service : { auth: { getUser: async () => ok({ user }) } }, fetchGateway, env);
  const webhook = refundWebhook(() => ({ ...service, from() { throw new Error('Claimed MBAL fell through to legacy event settlement.'); } }), fetchGateway, env);
  return { edge, gatewayCalls, rpcCalls, reference, registration,
    get initialized() { return initialized; }, get verificationCalls() { return verificationCalls; },
    async action(action, extra = {}) { return edge(post('native-entry-balance', { action, registrationId: registration.id, ...extra })); },
    notify(signed = true) {
      const body = JSON.stringify({ event: 'charge.success', data: { reference, metadata: { source: 'web_license_modal' }, amount: 9999 } });
      const signature = signed ? createHmac('sha512', secret).update(body).digest('hex') : 'invalid';
      return webhook(new Request(`${endpoint}/paystack-webhook`, { method: 'POST', headers: { 'x-paystack-signature': signature }, body }));
    },
  };
}

test('reviewed moved-entry balance charges only the held organiser difference and uses the exact browser return', async () => {
  const fixture = reviewedMoveBalanceFixture();
  const { reference } = fixture;
  const { quote } = await (await fixture.action('quote', { platform: 'web' })).json();
  assert.deepEqual(quote, { registrationId: fixture.registration.id, division: 'Open', reviewedDivisionMove: true, canPayBalance: true,
    known: true, paid: 300, price: 475, due: 175, total: 175, eventId: event.id, eventName: event.event_name });
  const summary = await (await fixture.action('summary', { eventId: event.id, platform: 'web' })).json();
  assert.deepEqual(summary.balances[0], { registrationId: fixture.registration.id, division: 'Open', reviewedDivisionMove: true,
    canPayBalance: true, known: true, paid: 300, price: 475, due: 175 });
  assert.equal((await fixture.action('checkout', { platform: 'web', acceptedTotal: 475 })).status, 400);
  assert.equal((await fixture.action('checkout', { platform: 'web', acceptedTotal: 175, eventId: 999 })).status, 400);
  assert.equal(fixture.gatewayCalls.length, 0);
  const started = await (await fixture.action('checkout', { platform: 'web', acceptedTotal: 175, callback_url: 'https://wrong.test/' })).json();
  assert.equal(started.reference, reference);
  assert.equal(started.authorizationUrl, checkoutUrl);
  assert.equal(fixture.initialized.amount, 17500);
  assert.equal(fixture.initialized.subaccount, 'ACCT_fixture');
  assert.equal(fixture.initialized.bearer, 'subaccount');
  assert.equal('transaction_charge' in fixture.initialized, false);
  assert.equal(fixture.initialized.callback_url, `${endpoint}/native-entry-balance/return?platform=web`);
  const resume = await (await fixture.action('checkout', { platform: 'web', acceptedTotal: 175, reference })).json();
  assert.equal(resume.authorizationUrl, checkoutUrl);
  assert.equal(fixture.gatewayCalls.filter(url => url.endsWith('/initialize')).length, 1);
  assert.equal(fixture.rpcCalls.filter(name => name === 'save_host_division_move_balance_url').length, 2);
  const native = await (await fixture.action('quote', { reference })).json();
  assert.equal(native.quote.canPayBalance, false);
  assert.equal(native.authorizationUrl, null);
  const callback = `${fixture.initialized.callback_url}&reference=${reference}`;
  const redirect = await fixture.edge(new Request(`${callback}&eventId=999&redirect=https://wrong.test/`));
  assert.equal(redirect.headers.get('location'), `https://4mpadel.co.za/calendar/${event.id}?balanceReference=${reference}`);
  assert.equal((await fixture.edge(new Request(`${callback}&trxref=wrong`))).status, 400);
  assert.equal((await fixture.edge(new Request(callback.replace(reference, 'MBAL-' + 'd'.repeat(48))))).status, 400);
  assert.equal((await fixture.action('confirm', { registrationId: 'different-entry', reference })).status, 400);
  assert.equal((await fixture.action('confirm', { eventId: 999, reference })).status, 400);
  assert.equal(fixture.verificationCalls, 0);
  assert.equal((await fixture.notify(false)).status, 401);
  assert.equal(fixture.verificationCalls, 0);
  assert.deepEqual(await (await fixture.notify()).json(), { received: true, settled: true });
  const settled = await (await fixture.action('confirm', { platform: 'web', reference })).json();
  assert.equal(settled.paid, true);
  assert.equal(settled.balance.due, 0);
  assert.equal(fixture.verificationCalls, 1);
});

test('reviewed moved-entry balance fails closed without funded split and preserves late capture for review', async () => {
  for (const options of [{ funding: '' }, { missingSplit: true }]) {
    const fixture = reviewedMoveBalanceFixture(options);
    const result = await fixture.action('checkout', { acceptedTotal: 175 });
    assert.equal(result.status, 400);
    assert.deepEqual(fixture.gatewayCalls, []);
  }
  const late = reviewedMoveBalanceFixture({ isTest: true, funding: '', verification: 'review' });
  assert.equal((await late.action('checkout', { acceptedTotal: 175 })).status, 200);
  assert.equal(late.initialized.callback_url, `${endpoint}/native-entry-balance/return`);
  assert.equal((await late.edge(new Request(`${late.initialized.callback_url}?reference=${late.reference}`))).headers.get('location'),
    `fourmpadel://events/pay-balance?reference=${late.reference}`);
  const response = await (await late.action('confirm', { reference: late.reference })).json();
  assert.equal(response.paid, false);
  assert.equal(response.verified, true);
  assert.equal(response.needsReview, true);
  const review = await (await late.action('summary', { eventId: event.id })).json();
  assert.equal(review.balances[0].paymentReference, late.reference);
  assert.equal(review.balances[0].canPayBalance, false);
  assert.deepEqual(await (await late.notify()).json(), { received: true, settled: false, needsReview: true });
  assert.equal(late.verificationCalls, 1);
});

test('reviewed moved-entry balance uses the primary account only for an explicit 4M-held reservation', async () => {
  const fixture = reviewedMoveBalanceFixture({ platformHeld: true, funding: '' });
  const options = { platform: 'web', eventId: event.id, acceptedTotal: 175 };
  assert.equal((await fixture.action('checkout', options)).status, 200);
  assert.equal(fixture.initialized.amount, 17500);
  for (const field of ['subaccount', 'split', 'bearer', 'transaction_charge']) assert.equal(field in fixture.initialized, false);
  assert.deepEqual(fixture.gatewayCalls, ['https://api.paystack.co/transaction/initialize']);
  assert.deepEqual(await (await fixture.notify()).json(), { received: true, settled: true });
  assert.equal((await (await fixture.action('confirm', { platform: 'web', eventId: event.id, reference: fixture.reference })).json()).paid, true);
  assert.equal(fixture.verificationCalls, 1);
});

test('reviewed moved-entry balance does not reinitialize after an ambiguous gateway response', async () => {
  const fixture = reviewedMoveBalanceFixture({ initializeFailure: true });
  const result = await (await fixture.action('checkout', { acceptedTotal: 175 })).json();
  assert.equal(result.reference, fixture.reference);
  assert.equal(result.authorizationUrl, null);
  assert.equal(result.quote.paymentReference, fixture.reference);
  assert.equal(result.quote.canPayBalance, false);
  const summary = await (await fixture.action('summary', { eventId: event.id })).json();
  assert.equal(summary.balances[0].paymentReference, fixture.reference);
  assert.equal(summary.balances[0].canPayBalance, false);
  assert.equal('authorizationUrl' in summary.balances[0], false);
  const reopened = await (await fixture.action('quote', { eventId: event.id })).json();
  assert.equal(reopened.reference, fixture.reference);
  assert.equal(reopened.authorizationUrl, null);
  assert.equal(reopened.quote.canPayBalance, false);
  assert.equal((await fixture.action('checkout', { acceptedTotal: 175 })).status, 400);
  assert.equal(fixture.gatewayCalls.filter(url => url.endsWith('/initialize')).length, 1);
  const confirmed = await (await fixture.action('confirm', { reference: summary.balances[0].paymentReference })).json();
  assert.equal(confirmed.paid, true);
  assert.equal('paymentReference' in confirmed.balance, false);
});

test('reviewed entry balance cannot settle when the verified gateway metadata names a different event', async () => {
  const fixture = reviewedMoveBalanceFixture({ verificationEventId: 999 });
  assert.equal((await fixture.action('checkout', { acceptedTotal: 175 })).status, 200);
  const response = await fixture.action('confirm', { reference: fixture.reference, eventId: event.id });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /does not match the event/);
  assert.equal((await fixture.notify()).status, 500);
  assert.equal(fixture.rpcCalls.includes('confirm_host_division_move_balance'), false);
});

test('deployed Club League checkout wrapper validates Auth before calling the worker and validates its provider return', async () => {
  const config = await readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8');
  assert.match(config, /\[functions\.club-league-checkout\]\s+enabled = true\s+#[^\n]*\s+verify_jwt = false\s+entrypoint = "\.\/functions\/club-league-checkout\/index\.ts"/);
  const feeId = 'b6000000-0000-4000-8000-000000000002';
  const reference = 'CLUB-b6000000-0000-4000-8000-000000000001';
  const fee = {
    id: feeId, requestId: 'b6000000-0000-4000-8000-000000000003', eventId: '517', status: 'pending',
    payerId: '8', payerEmail: user.email, reference, amountCents: 45000, isTest: true,
    authorizationUrl: checkoutUrl, initialize: false, verified: false, split: { code: 'ACCT_fixture', retainedCents: 2500, providerId: 41 },
  };
  const calls = [];
  let authenticated = false;
  const handler = clubHandler((_url, key, options) => {
    assert.equal(_url, 'https://supabase.example.test');
    if (key === 'service') return { async rpc(name, args) {
      calls.push(name);
      if (name === 'get_native_club_league_checkout_by_reference') {
        assert.deepEqual(args, { p_reference: reference });
        return ok(fee);
      }
      if (name === 'save_native_club_league_checkout_url') {
        assert.deepEqual(args, { p_reference: reference, p_url: checkoutUrl });
        return ok(fee);
      }
      assert.equal(name, 'prepare_native_club_league_checkout');
      assert.deepEqual(args, { p_fee: feeId, p_actor: user.id, p_email: user.email, p_is_test: true });
      return ok(fee);
    } };
    assert.equal(key, 'anon');
    assert.equal(options.global.headers.Authorization, 'Bearer fixture');
    return { auth: { async getUser() { return ok({ user: authenticated ? user : null }); } } };
  }, () => { throw new Error('A stored checkout should not initialize again.'); }, {
    CLUB_LEAGUE_PAYSTACK_MODE: 'test', PAYSTACK_ORGANISATION_SETTLEMENT_MODE: 'test', PAYSTACK_SECRET_KEY_TEST: 'sk_test_fixture',
  });
  const start = () => post('club-league-checkout', { action: 'start', feeId, platform: 'web' });
  assert.equal((await handler(start())).status, 401);
  assert.deepEqual(calls, []);
  authenticated = true;
  const result = await handler(start());
  assert.equal(result.status, 200);
  assert.equal((await result.json()).authorizationUrl, checkoutUrl);
  const callback = await handler(new Request(`${endpoint}/club-league-checkout/return?event=517&fee=${feeId}&platform=web&reference=${reference}`));
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), 'https://4mpadel.co.za/calendar/517?section=signup&clubFee=' + feeId);
  assert.deepEqual(calls, ['prepare_native_club_league_checkout', 'save_native_club_league_checkout_url', 'get_native_club_league_checkout_by_reference']);
});

for (const reference of [oldToken, namedReference]) {
  for (const licence of [false, true]) {
    test(`keeps the live reviewed retry for a ${reference === oldToken ? 'legacy' : 'named'} ${licence ? 'licence' : 'entry'} refund`, async () => {
      const retryReference = '4m-refund-fixture-42';
      const registration = { id: 'registration', event_id: 517 };
      const payment = { id: 'payment', event_id: 517, status: 'success', reference: licence ? `LIC-${reference}` : reference,
        is_test: false, metadata: licence ? { parent_reference: reference } : {} };
      const refund = { id: 'refund', payment_id: payment.id, event_registration_id: registration.id,
        currency: 'ZAR', amount: licence ? 120 : 300, status: 'failed', metadata: { verify_failed: true } };
      let saved;
      const service = {
        rpc: async (name, args) => {
          if (name === 'claim_event_refund_retry') {
            assert.equal(args.p_transaction_ref, reference);
            return ok({ reference: retryReference });
          }
          assert.equal(name, 'apply_event_refund_retry_evidence');
          assert.equal(args.p_reference, retryReference);
          saved = args;
          return ok({ id: refund.id, status: 'processing', paystack_refund_id: '42' });
        },
        from: table => query(filters => {
          const result = { payments: payment, payment_refunds: refund, event_registrations: registration }[table];
          assert.equal(filters.id, result.id);
          return result;
        }),
      };
      const providerCalls = [];
      const handler = refundHandler(() => service, async (url, options) => {
        providerCalls.push(url);
        if (url === `https://api.paystack.co/transaction/verify/${reference}`) {
          return Response.json({ status: true, data: { id: 517, reference, status: 'success', currency: 'ZAR', domain: 'live', amount: 42000 } });
        }
        assert.equal(url, 'https://api.paystack.co/refund');
        assert.deepEqual(JSON.parse(options.body), { transaction: reference, amount: refund.amount * 100, currency: 'ZAR', reference: retryReference });
        return Response.json({ status: true, data: { id: 42, status: 'pending', reference: retryReference,
          transaction: { id: 517, reference }, amount: refund.amount * 100, currency: 'ZAR', domain: 'live' } });
      });
      const result = await handler(new Request(`${endpoint}/paystack-refund`, {
        method: 'POST', headers: { Authorization: 'Bearer service' },
        body: JSON.stringify({ action: 'retry_failed', payment_refund_id: refund.id }),
      }));
      const body = await result.json();
      assert.equal(result.status, 200, body.error);
      assert.equal(body.paystack_reference, reference);
      assert.equal(saved.p_refund_id, refund.id);
      assert.equal(providerCalls.length, 2);
    });
  }
}

test('web and native checkout share the pinned Paystack recipient, with the native return URL preserved', async () => {
  const payment = { reference: namedReference, amount: 420, event_id: 517, is_test: false, metadata: { registrant_email: user.email } };
  const plan = { code: 'ACCT_fixture', amount_cents: 42000, retained_cents: 12000, provider_id: 51 };
  const service = {
    from: () => query(() => payment),
    rpc: async (name, params) => {
      if (name === 'prepare_paystack_split') {
        assert.equal(params.p_payment, 'payment');
        assert.equal(params.p_funding_confirmed, true);
        return ok(plan);
      }
      assert.equal(name, 'paystack_split_checkout');
      return ok(params.p_checkout);
    },
  };
  const caller = {
    auth: { getUser: async () => ok({ user }) },
    rpc: async name => {
      assert.equal(name, 'prepare_web_paystack_split');
      return ok({ paymentId: 'payment' });
    },
  };
  const initialized = [];
  const handler = organisationHandler((_url, key) => key === 'service' ? service : caller, async (url, options) => {
    if (url.endsWith('/subaccount/ACCT_fixture')) return Response.json({ status: true, data: {
      subaccount_code: 'ACCT_fixture', id: 51, domain: 'live', active: true, is_verified: true, currency: 'ZAR', percentage_charge: 0,
      account_name: 'Test organisation',
    } });
    assert.equal(url, 'https://api.paystack.co/transaction/initialize');
    initialized.push(JSON.parse(options.body));
    return Response.json({ status: true, data: { authorization_url: checkoutUrl, access_code: 'fixture-code', reference: namedReference } });
  }, { PAYSTACK_SECRET_KEY: 'sk_live_fixture', PAYSTACK_ORGANISATION_REFUND_FUNDING: 'confirmed' });
  const web = await handler(post('paystack-organisation-settlement', { action: 'web_checkout', payment }));
  assert.deepEqual(await web.json(), { authorizationUrl: checkoutUrl, accessCode: 'fixture-code' });
  const nativeRequest = new Request(`${endpoint}/paystack-organisation-settlement`, {
    method: 'POST', headers: { Authorization: 'Bearer service' },
    body: JSON.stringify({ action: 'native_checkout', paymentId: 'payment', mode: 'pay' }),
  });
  assert.equal((await handler(nativeRequest)).status, 200);
  for (const checkout of initialized) {
    assert.equal(checkout.subaccount, 'ACCT_fixture');
    assert.equal(checkout.bearer, 'subaccount');
    assert.equal(checkout.transaction_charge, 12000);
    assert.equal(checkout.amount, 42000);
  }
  assert.equal(initialized[0].callback_url, undefined);
  assert.equal(initialized[1].callback_url, `${endpoint}/native-event-checkout/return?event_id=517&mode=pay`);
});

test('subaccount verification rejects a code from another environment and finance edits require a super admin', async () => {
  let allowed = false;
  let providerCalls = 0;
  const caller = {
    auth: { getUser: async () => ok({ user }) },
    rpc: async name => {
      assert.equal(name, 'can_manage_paystack_subaccounts');
      return ok(allowed);
    },
  };
  const handler = organisationHandler(() => caller, async () => {
    providerCalls++;
    return Response.json({ status: true, data: {
      subaccount_code: 'ACCT_fixture', domain: 'test', id: 51, active: true, currency: 'ZAR', percentage_charge: 0,
      account_name: 'Test organisation',
    } });
  }, { PAYSTACK_SECRET_KEY: 'sk_live_fixture' });
  const request = () => post('paystack-organisation-settlement', { action: 'preview', code: 'ACCT_fixture' });
  assert.equal((await handler(request())).status, 403);
  assert.equal(providerCalls, 0);
  allowed = true;
  const result = await handler(request());
  assert.equal(result.status, 400);
  assert.match((await result.json()).error, /current Paystack environment/);
  assert.equal(providerCalls, 1);
});

test('a subaccount refund without funding approval never reaches Paystack', async () => {
  const registration = { id: 'entry', event_id: 517 };
  const payment = { id: 'payment', event_id: 517, status: 'success', reference: namedReference, currency: 'ZAR', is_test: false,
    metadata: { organisation_paystack_required: true } };
  const refund = { id: 'refund', payment_id: payment.id, event_registration_id: registration.id, amount: 50, currency: 'ZAR', status: 'failed' };
  const service = {
    rpc: async (name, args) => {
      assert.equal(name, 'claim_paystack_split_refund');
      assert.equal(args.p_reference, namedReference);
      assert.equal(args.p_funding_confirmed, false);
      return { data: null, error: { message: 'This refund needs Paystack funding review before it can be sent.' } };
    },
    from: table => query(filters => {
      const row = { payments: payment, payment_refunds: refund, event_registrations: registration }[table];
      assert.equal(filters.id, row.id);
      return row;
    }),
  };
  const handler = refundHandler(() => service, () => assert.fail('A blocked refund must not call Paystack'));
  const result = await handler(new Request(`${endpoint}/paystack-refund`, {
    method: 'POST', headers: { Authorization: 'Bearer service' },
    body: JSON.stringify({ action: 'retry_failed', payment_refund_id: refund.id }),
  }));
  assert.equal(result.status, 409);
  assert.match((await result.json()).error, /funding review/);
});
