import assert from 'node:assert/strict';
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

const [nativeHandler, confirmHandler, refundHandler, organisationHandler] = await Promise.all([
  compileHandler('../mobile/supabase/functions/native-event-checkout/index.ts'),
  compileHandler('../supabase/functions/confirm-manual-payment/index.ts'),
  compileHandler('../supabase/functions/paystack-refund/index.ts'),
  compileHandler('../supabase/functions/paystack-organisation-settlement/index.ts'),
]);
const appSource = await readFile(new URL('../mobile/src/lib/payment-return.ts', import.meta.url), 'utf8');
const parser = await transform(appSource, { loader: 'ts', format: 'esm' });
const { parsePaymentReturn } = await import(`data:text/javascript;base64,${Buffer.from(parser.code).toString('base64')}`);

function query(resolve) {
  const filters = {};
  let changes;
  const builder = {
    eq: (column, value) => { filters[column] = value; return builder; },
    select: () => builder, ilike: () => builder, neq: () => builder,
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

const oldDivision = 'Men Open';
const cheaperDivision = 'Men Intermediate';
const switchEntry = { id: 'switch-entry', event_id: event.id, division_id: 'old-division', division: oldDivision,
  email: user.email, status: 'registered', payment_status: 'paid' };
const switchPayment = { id: 'switch-payment', event_id: event.id, reference: namedReference, status: 'success',
  amount: 300, currency: 'ZAR', is_test: false, payment_method: 'paystack',
  metadata: { covers: [{ type: 'entry', email: user.email, division: oldDivision }] } };
const differenceRefundId = '11111111-1111-4111-8111-111111111112';
const differenceRefundReference = '4MDSREF-' + differenceRefundId;

function paidDivisionFixture({ rejectMove = false, loseGatewayEvidence = false } = {}) {
  const effects = [];
  let moved = false;
  let refund;
  const service = {
    rpc: async (name, args) => {
      if (name === 'move_paid_division_with_refund') {
        assert.deepEqual(args, {
          p_event_id: event.id, p_registration_id: switchEntry.id, p_expected_email: user.email,
          p_source_division_id: switchEntry.division_id, p_source_division: switchEntry.division,
          p_target_division_id: 'cheaper-division', p_payment_id: switchPayment.id, p_refund_amount: 100, p_actor: user.email,
        });
        if (rejectMove) return { error: { message: 'The player is not eligible for this division.' } };
        assert.equal(moved, false, 'test must never repeat the committed move');
        moved = true;
        effects.push('commit move and refund');
        refund = { id: differenceRefundId, status: 'pending', amount: 100, paystack_reference: namedReference,
          metadata: { division_switch_refund_reference: differenceRefundReference } };
        return ok({ refund: structuredClone(refund), payment: switchPayment });
      }
      assert.equal(name, 'apply_paid_division_switch_refund');
      assert.equal(args.p_refund_id, differenceRefundId);
      assert.equal(args.p_gateway.reference, differenceRefundReference);
      assert.equal(args.p_status, 'processing');
      effects.push('reconcile gateway evidence');
      return ok(true);
    },
    from(table) {
      if (table !== 'payment_refunds') return query(filters => {
        if (table === 'event_registrations') {
          const entry = moved ? { ...switchEntry, division_id: 'cheaper-division', division: cheaperDivision } : switchEntry;
          return filters.id ? entry : moved ? [entry] : [];
        }
        if (table === 'calendar') return event;
        if (table === 'tournament_divisions') return [{ id: switchEntry.division_id, name: oldDivision, entry_fee: 300 },
          { id: 'cheaper-division', name: cheaperDivision, entry_fee: 200 }];
        if (table === 'payments') return [switchPayment];
        throw new Error('Unexpected table ' + table);
      });
      let changes;
      const builder = {
        update(value) { changes = value; return builder; },
        eq(column, value) {
          if (column === 'status') assert.equal(refund.status, value);
          if (column === 'id') assert.equal(refund.id, value);
          return builder;
        },
        in(column, values) { assert.ok(values.includes(refund[column])); return builder; },
        is(column, value) { assert.equal(refund[column] ?? null, value); return builder; },
        select() { return builder; }, maybeSingle() { return builder; },
        then(resolve, reject) {
          return Promise.resolve().then(() => {
            assert.equal(moved, true);
            if (changes?.status === 'processing') {
              assert.equal(changes.metadata.division_switch_transaction_id, '1234');
              assert.equal(changes.metadata.division_switch_domain, 'live');
              effects.push('claim refund');
            }
            if (changes?.status === 'needs_attention') effects.push('hold for Finance');
            Object.assign(refund, changes);
            return ok({ id: refund.id });
          }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  const caller = { auth: { getUser: async () => ok({ user }) }, rpc: async name => {
    assert.ok(['account_is_active', 'can_manage_event', 'is_super_admin'].includes(name), name);
    return ok(name === 'account_is_active');
  } };
  const handler = refundHandler((_url, key) => key === 'service' ? service : caller, async (url, options) => {
    assert.equal(moved, true, 'the gateway and notification are downstream of the DB transaction');
    if (url === 'https://api.paystack.co/transaction/verify/' + namedReference) {
      effects.push('verify original charge');
      return Response.json({ status: true, data: { id: 1234, reference: namedReference,
        domain: 'live', currency: 'ZAR', amount: 30000, status: 'success' } });
    }
    if (url === 'https://api.paystack.co/refund') {
      effects.push('submit one refund');
      assert.deepEqual(JSON.parse(options.body), { transaction: namedReference,
        amount: 10000, currency: 'ZAR', reference: differenceRefundReference });
      if (loseGatewayEvidence) throw new Error('Synthetic provider timeout');
      return Response.json({ status: true, data: { id: 7654, reference: differenceRefundReference,
        transaction: { reference: namedReference, id: 1234 }, domain: 'live', currency: 'ZAR', amount: 10000, status: 'pending' } });
    }
    if (url === 'https://api.paystack.co/refund?reference=' + differenceRefundReference) {
      effects.push('look up exact refund');
      return Response.json({ status: true, data: [] });
    }
    if (url === endpoint + '/send-email') return Response.json({});
    throw new Error('Unexpected outbound request ' + url);
  }, { PAYSTACK_SECRET_KEY: 'sk_live_fixture_key' });
  return {
    effects,
    request: () => handler(post('paystack-refund', { action: 'switch_division', registration_id: switchEntry.id,
      target_division_id: 'cheaper-division' })),
  };
}

test('a rejected paid move never writes a refund or contacts Paystack', async () => {
  const fixture = paidDivisionFixture({ rejectMove: true });
  const response = await fixture.request();
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /not eligible/);
  assert.deepEqual(fixture.effects, []);
});

test('a paid lower-fee move records the refund before one Paystack submission', async () => {
  const fixture = paidDivisionFixture();
  const body = await (await fixture.request()).json();
  assert.equal(body.switched, true);
  assert.equal(body.refunded_rands, 100);
  assert.equal((await fixture.request()).status, 400);
  assert.deepEqual(fixture.effects, ['commit move and refund', 'verify original charge', 'claim refund',
    'submit one refund', 'reconcile gateway evidence']);
});

test('an ambiguous refund response preserves the move and sends no second refund', async () => {
  const fixture = paidDivisionFixture({ loseGatewayEvidence: true });
  const body = await (await fixture.request()).json();
  assert.equal(body.switched, true);
  assert.equal(body.refunded_rands, 0);
  assert.equal(body.refund_needs_review, true);
  assert.equal((await fixture.request()).status, 400);
  assert.deepEqual(fixture.effects, ['commit move and refund', 'verify original charge', 'claim refund',
    'submit one refund', 'look up exact refund', 'hold for Finance']);
});

test('Finance reconciles a division fee refund without starting a withdrawal retry', async () => {
  const refund = {
    id: differenceRefundId, reason: 'division_switch', payment_id: switchPayment.id,
    event_registration_id: switchEntry.id, amount: 100, currency: 'ZAR', status: 'failed',
    paystack_reference: namedReference, paystack_refund_id: null,
    metadata: { division_switch_refund_reference: differenceRefundReference,
      division_switch_transaction_id: '1234', division_switch_domain: 'live' },
  };
  const gatewayRefund = {
    id: 7654, reference: differenceRefundReference, transaction: { reference: namedReference, id: 1234 },
    domain: 'live', currency: 'ZAR', amount: 10000, status: 'processed',
  };
  const service = {
    from: table => query(filters => {
      const row = { payments: switchPayment, payment_refunds: refund, event_registrations: switchEntry }[table];
      assert.equal(filters.id, row.id);
      return row;
    }),
    rpc: async (name, args) => {
      assert.equal(name, 'apply_paid_division_switch_refund');
      assert.deepEqual(args, { p_refund_id: refund.id, p_gateway: gatewayRefund, p_status: 'processed' });
      refund.status = 'processed';
      return ok(true);
    },
  };
  let providerCalls = 0;
  const handler = refundHandler(() => service, async (url, options) => {
    providerCalls++;
    assert.equal(url, 'https://api.paystack.co/refund?reference=' + differenceRefundReference);
    assert.equal(options.method, undefined);
    return Response.json({ status: true, data: [gatewayRefund] });
  }, { PAYSTACK_SECRET_KEY: 'sk_live_fixture_key' });
  const request = action => handler(new Request(endpoint + '/paystack-refund', {
    method: 'POST', headers: { Authorization: 'Bearer service' },
    body: JSON.stringify({ action, payment_refund_id: refund.id, reviewed_registration_id: switchEntry.id, event_id: event.id }),
  }));

  const retry = await request('reviewed_retry_failed');
  assert.equal(retry.status, 409);
  assert.equal(providerCalls, 0);
  const reconciliation = await request('reconcile_retry');
  assert.equal(reconciliation.status, 200);
  assert.deepEqual(await reconciliation.json(), {
    status: 'processed', reconciled: true, paystack_reference: namedReference, paystack_refund_id: '7654', amount_rands: 100,
  });
  assert.equal(providerCalls, 1);
});
