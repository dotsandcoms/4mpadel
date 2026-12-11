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
  return (mockClient, fetch, extraEnv = {}, onEnvironmentRead = () => {}) => {
    let handler;
    const serve = fn => { handler = fn; };
    const env = { SUPABASE_URL: 'https://supabase.example.test', SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'service', PAYSTACK_SECRET_KEY: 'mock-paystack-key', ...extraEnv };
    evaluate({ serve, env: { get: key => { onEnvironmentRead(key); return env[key]; } } }, fetch, mockClient, serve, { log() {}, error() {} });
    assert.equal(typeof handler, 'function');
    return handler;
  };
}

const [nativeHandler, confirmHandler, refundHandler, organisationHandler, webhookHandler, balanceHandler] = await Promise.all([
  compileHandler('../mobile/supabase/functions/native-event-checkout/index.ts'),
  compileHandler('../supabase/functions/confirm-manual-payment/index.ts'),
  compileHandler('../supabase/functions/paystack-refund/index.ts'),
  compileHandler('../supabase/functions/paystack-organisation-settlement/index.ts'),
  compileHandler('../supabase/functions/paystack-webhook/index.ts'),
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
    limit: value => { filters.limit = value; return builder; },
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

const stageUrl = 'https://cefmzkwabdqqoagxhekc.supabase.co';
const stageEnv = {
  SUPABASE_URL: stageUrl,
  DENO_DEPLOYMENT_ID: 'cefmzkwabdqqoagxhekc_function_1',
  FOURM_PAID_STAGING_EVENT_ID: '899200001',
  FOURM_PAID_STAGING_PAYER_ID: user.id,
  PAYSTACK_SECRET_KEY_TEST: 'sk_test_fixture',
  NATIVE_NAMED_PAYSTACK_REFERENCES: 'off',
};
const stageEvent = {
  id: 899200001, event_name: 'Paid rehearsal example', slug: 'paid-rehearsal-example',
  is_manual: true, is_visible: true, sanction_status: 'approved', registration_access: 'code',
  allow_payments: true, payment_method: 'platform', entry_fee: 300,
};
const stagePayer = { ...user, email: 'rehearsal-example-001@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' };
const stagePartner = { ...user, id: 9, name: 'Fictional partner', email: 'rehearsal-example-196@example.test' };
const stagedInput = {
  eventId: stageEvent.id, action: 'checkout', mode: 'register', isTest: true, accessGrantId: 'grant',
  selections: [{ divisionId: 'open', partnerEmail: stagePartner.email, payForPartner: true }],
  agreed: true, acceptedTotal: 600, attemptId,
};

function stagedCheckoutFixture(options = {}) {
  const calls = [];
  let receipt;
  let initialized;
  const eventRow = { ...stageEvent, ...options.event };
  const authUser = { ...stagePayer, ...options.user };
  const authenticated = {
    auth: { getUser: async () => ok({ user: authUser }) },
    from: table => query(filters => {
      calls.push('read:' + table);
      const data = {
        calendar: () => { assert.equal(filters.id, stageEvent.id); return eventRow; },
        players: () => ({ ...stagePayer, id: 8, ...options.profile }),
        event_registrations: () => options.registrations ?? [],
        tournament_divisions: () => [{ id: 'open', name: 'Open', license_required: options.licenceRequired, ...options.division }],
        commerce_config: () => ({ event_fee_percent: 0, temp_license_enabled: true, temp_license_price: 100 }),
        license_seasons: () => ({}),
      };
      assert.ok(table in data, table);
      return data[table]();
    }),
    rpc: async (name, params) => {
      calls.push('authenticated-rpc:' + name);
      if (name === 'event_access_grant_valid') {
        assert.deepEqual(params, { p_event_id: stageEvent.id, p_grant_id: 'grant' });
        return ok(options.grant !== false);
      }
      if (name === 'find_registration_partner') {
        assert.equal(params.p_event_id, stageEvent.id);
        assert.equal(params.p_email, stagePartner.email);
        return ok([stagePartner]);
      }
      if (name === 'get_event_registrations_for_matching') return ok(options.registrations ?? []);
      assert.equal(name, 'player_license_eligibility');
      return ok({ full: !options.licenceRequired, purchase_year: 2026 });
    },
  };
  const service = {
    from: table => query(filters => {
      assert.equal(table, 'event_registrations');
      assert.deepEqual(filters, { event_id: stageEvent.id, limit: 1000 });
      calls.push('read:fictional-roster');
      return options.roster ?? [];
    }),
    rpc: async (name, params) => {
      calls.push('service-rpc:' + name);
      if (name === 'prepare_native_checkout_payment') {
        assert.equal(params.p_app_reference, appToken);
        assert.match(params.p_gateway_reference, /^MOBILE-PAID-REHEARSAL-EXAMPLE-\d{23}$/);
        assert.equal(params.p_event_id, stageEvent.id);
        assert.equal(params.p_player_id, 8);
        assert.equal(params.p_is_test, true);
        assert.equal(params.p_metadata.staging_payer_auth_id, stagePayer.id);
        assert.deepEqual(params.p_metadata.covers.map(cover => cover.email), [stagePayer.email, stagePartner.email]);
        assert.deepEqual(params.p_metadata.registration_rows.map(row => row.email), [stagePayer.email, stagePartner.email]);
        receipt ??= {
          id: 'payment', player_id: 8, event_id: stageEvent.id, status: 'processing', amount: params.p_amount,
          is_test: true, reference: params.p_gateway_reference, payment_type: 'event_entry_fee', payment_method: 'paystack',
          currency: 'ZAR', ...options.receipt,
          metadata: { ...params.p_metadata, reference: params.p_gateway_reference, ...options.metadata },
        };
        return ok(receipt);
      }
      if (name === 'save_native_checkout_url') {
        assert.deepEqual(params, { p_reference: receipt.reference, p_url: checkoutUrl });
        receipt.metadata.native_authorization_url = params.p_url;
        return ok(params.p_url);
      }
      assert.equal(name, 'resolve_native_checkout_reference');
      return ok(receipt?.reference === params.p_reference && !options.missingAlias
        ? { app_reference: options.alias ?? appToken, gateway_reference: receipt.reference, event_id: stageEvent.id } : null);
    },
  };
  const handler = nativeHandler((_url, key) => key === 'service' ? service : authenticated, async (url, options) => {
    calls.push('provider');
    assert.equal(url, 'https://api.paystack.co/transaction/initialize');
    assert.equal(options.headers.Authorization, 'Bearer sk_test_fixture');
    initialized = JSON.parse(options.body);
    assert.equal(initialized.reference, receipt.reference);
    assert.deepEqual(initialized.metadata, {
      source: 'manual_event', reference: receipt.reference, event_id: stageEvent.id, is_test: true,
    });
    assert.equal(initialized.amount, 60000);
    assert.deepEqual(initialized.channels, ['card']);
    assert.equal(initialized.callback_url, stageUrl + '/functions/v1/native-event-checkout/return?event_id=899200001');
    return Response.json({ status: true, data: { authorization_url: checkoutUrl, reference: receipt.reference } });
  }, { ...stageEnv, ...options.env });
  return { handler, calls, initialized: () => initialized, receipt: () => receipt };
}

test('protected staging quotes and starts named test checkout, retries and returns to the expected app entry', async () => {
  const { handler, calls, initialized } = stagedCheckoutFixture();
  const send = input => handler(post('native-event-checkout', input));
  const quote = await send({ ...stagedInput, action: 'quote' });
  assert.equal(quote.status, 200);
  assert.equal((await quote.json()).quote.total, 600);
  assert.equal(calls.some(call => call.startsWith('service-rpc:') || call === 'provider'), false);

  for (let index = 0; index < 2; index++) {
    const response = await send(stagedInput);
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.reference, appToken);
    assert.equal(body.authorizationUrl, checkoutUrl);
  }
  assert.equal(calls.filter(call => call === 'provider').length, 1);
  assert.equal(calls.includes('authenticated-rpc:reserve_event_registration_places'), false);
  const callback = new URL(initialized().callback_url);
  callback.searchParams.set('trxref', initialized().reference);
  const returned = await handler(new Request(callback));
  assert.equal(returned.status, 302);
  assert.deepEqual(parsePaymentReturn(returned.headers.get('Location')), { eventId: '899200001', reference: appToken });
  for (const query of [
    { trxref: appToken },
    { trxref: initialized().reference, reference: appToken },
    { event_id: '899200002' },
    { mode: 'pay' },
  ]) {
    const changed = new URL(callback);
    for (const [key, value] of Object.entries(query)) changed.searchParams.set(key, value);
    assert.equal((await handler(new Request(changed))).status, 400);
  }
});

for (const [label, setup, input, status] of [
  ['missing test key', { env: { PAYSTACK_SECRET_KEY_TEST: undefined } }, {}, 503],
  ['live key in test slot', { env: { PAYSTACK_SECRET_KEY_TEST: 'sk_live_fixture' } }, {}, 503],
  ['missing payer configuration', { env: { FOURM_PAID_STAGING_PAYER_ID: undefined } }, {}, 503],
  ['different project URL', { env: { SUPABASE_URL: 'https://production.example.test' } }, {}, 503],
  ['noncanonical Staging URL without configuration', {
    env: { SUPABASE_URL: stageUrl + '/', DENO_DEPLOYMENT_ID: undefined,
      FOURM_PAID_STAGING_EVENT_ID: undefined, FOURM_PAID_STAGING_PAYER_ID: undefined },
  }, {}, 503],
  ['conflicting deployment project', { env: { DENO_DEPLOYMENT_ID: 'wrong_function_1' } }, {}, 503],
  ['caller is not the designated payer', { user: { id: '61ecac36-0000-4000-8000-000000000000' } }, {}, 403],
  ['payer email is unconfirmed', { user: { email_confirmed_at: null } }, {}, 403],
  ['different event', {}, { eventId: stageEvent.id + 1 }, 403],
  ['live payment mode', {}, { isTest: false }, 403],
  ['paying an existing entry', {}, { mode: 'pay' }, 403],
  ['register now, pay later', {}, { paymentIntent: 'reserve' }, 403],
  ['payer email outside the fixture namespace', { user: { email: 'rehearsal-other-001@example.test' } }, {}, 400],
  ['player profile email is different', { profile: { email: 'rehearsal-example-002@example.test' } }, {}, 400],
  ['incorrect fixture slug', { event: { slug: 'nationals-rehearsal-example' } }, {}, 400],
  ['hidden fixture', { event: { is_visible: false } }, {}, 400],
  ['public registration', { event: { registration_access: 'public' } }, {}, 400],
  ['bad code grant', { grant: false }, {}, 400],
  ['organisation settlement enabled', { event: { paystack_subaccount_checkout: true } }, {}, 400],
  ['free fixture', { event: { payment_method: 'free' } }, {}, 400],
  ['zero price', { division: { entry_fee: 0 } }, { acceptedTotal: 0 }, 400],
  ['licence in cart', { licenceRequired: true }, {
    licenseChoice: 'temporary',
    selections: [{ ...stagedInput.selections[0], licenseChoice: 'temporary' }],
  }, 400],
  ['real or out-of-scope partner', {}, { selections: [{ ...stagedInput.selections[0], partnerEmail: 'rehearsal-other-196@example.test' }] }, 400],
  ['suffix outside the fictional fixture', {}, { selections: [{ ...stagedInput.selections[0], partnerEmail: 'rehearsal-example-197@example.test' }] }, 400],
  ['cart does not pay for both included rows', {}, { selections: [{ ...stagedInput.selections[0], payForPartner: false }] }, 400],
  ['pre-existing non-test registrations', { roster: [{ email: stagePayer.email, is_test: false }] }, {}, 400],
  ['pre-existing test registrations outside the fixture', { roster: [{ email: 'real@example.test', is_test: true }] }, {}, 400],
  ['attempt that cannot be reconciled to an app reference', {}, { attemptId: 'a'.repeat(36) }, 400],
]) {
  test('protected staging rejects ' + label + ' before writes and provider calls', async () => {
    const { handler, calls } = stagedCheckoutFixture(setup);
    const response = await handler(post('native-event-checkout', { ...stagedInput, ...input }));
    assert.equal(response.status, status, await response.text());
    assert.equal(calls.some(call => call.startsWith('service-rpc:') || call === 'provider'), false);
    assert.equal(calls.includes('authenticated-rpc:reserve_event_registration_places'), false);
  });
}

for (const [label, options] of [
  ['cached live payment', { receipt: { is_test: false, status: 'success' } }],
  ['cached organisation settlement', { metadata: { organisation_paystack_required: true, native_authorization_url: checkoutUrl } }],
  ['different payer marker', { metadata: { staging_payer_auth_id: '61ecac36-0000-4000-8000-000000000000' } }],
  ['an unnamed legacy receipt', { receipt: { reference: oldToken } }],
  ['no private reference mapping', { missingAlias: true }],
  ['a reference mapping belonging to a different attempt', { alias: oldToken }],
]) {
  test('protected staging rejects ' + label + ' before returning a payment link', async () => {
    const { handler, calls } = stagedCheckoutFixture(options);
    const response = await handler(post('native-event-checkout', stagedInput));
    assert.equal(response.status, 400, await response.text());
    assert.equal(calls.includes('provider'), false);
    assert.equal(calls.includes('service-rpc:save_native_checkout_url'), false);
  });
}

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

const stagingPayer = { ...user, email: 'rehearsal-payment-checkout-2031-05-08-001@example.test', email_confirmed_at: '2031-04-08' };
const stagingScope = {
  SUPABASE_URL: 'https://cefmzkwabdqqoagxhekc.supabase.co',
  DENO_DEPLOYMENT_ID: 'cefmzkwabdqqoagxhekc_fixture_1',
  FOURM_PAID_STAGING_EVENT_ID: '825111222',
  FOURM_PAID_STAGING_PAYER_ID: user.id,
  PAYSTACK_SECRET_KEY_TEST: 'sk_test_FictionalOnly',
};
const callbackEvent = { id: Number(stagingScope.FOURM_PAID_STAGING_EVENT_ID), slug: 'paid-rehearsal-payment-checkout-2031-05-08',
  is_manual: true, is_visible: true, sanction_status: 'approved', registration_access: 'code',
  allow_payments: true, payment_method: 'platform', paystack_subaccount_checkout: false };
const callbackPartner = 'rehearsal-payment-checkout-2031-05-08-002@example.test';
const stageReceipt = { id: 'fictional-payment', reference: namedReference, player_id: 8, event_id: callbackEvent.id,
  payment_type: 'event_entry_fee', payment_method: 'paystack', amount: 420, currency: 'ZAR', is_test: true, status: 'processing',
  metadata: { source: 'manual_event', is_test: true, event_id: callbackEvent.id, reference: namedReference,
    staging_payer_auth_id: stagingPayer.id, registrant_email: stagingPayer.email,
    covers: [{ type: 'entry', event_id: callbackEvent.id, division: 'Open', email: stagingPayer.email }],
    registration_rows: [{ event_id: callbackEvent.id, division: 'Open', email: stagingPayer.email, partner_email: callbackPartner }],
    solo_link_updates: [] } };
const stageTransaction = { reference: namedReference, amount: 42000, currency: 'ZAR', status: 'success', domain: 'test' };

function buildStagingCallbacks({
  payment = stageReceipt, actor = stagingPayer, payer = stagingPayer, fixtureEvent = callbackEvent, environment = {}, gateway = stageTransaction,
  mapping = { app_reference: appToken, gateway_reference: payment?.reference ?? namedReference, event_id: fixtureEvent.id },
  binding = { ...payment }, roster = [],
} = {}) {
  const calls = [];
  const reference = payment?.reference ?? namedReference;
  const env = { ...stagingScope, ...environment };
  const service = {
    auth: { admin: { getUserById: async id => {
      assert.equal(id, stagingPayer.id);
      return ok({ user: payer });
    } } },
    from: table => query((filters, update) => {
      calls.push(['table', table, filters, update]);
      if (table === 'payments') return update ? [{ ...payment, status: 'success' }] : payment;
      if (table === 'players') return { email: actor.email };
      if (table === 'calendar') return fixtureEvent;
      if (table === 'event_registrations') return update ? [{ id: 'fictional-entry' }] : roster;
      assert.fail(`Unexpected table ${table}`);
    }),
    rpc: async (name, args) => {
      calls.push(['rpc', name, args]);
      if (name === 'resolve_native_checkout_reference') return ok(mapping);
      if (name === 'payment_verification_context') return ok(binding);
      if (name === 'finalize_paid_event_checkout') return ok({ savedRows: [], persisted: true });
      assert.fail(`Unexpected service RPC ${name}`);
    },
  };
  const authenticated = { auth: { getUser: async () => ok({ user: actor }) },
    rpc: async (name, args) => {
      assert.equal(name, 'event_checkout_state');
      assert.equal(args.p_reference, reference);
      return ok({ state: 'awaiting_payment' });
    } };
  const client = (_url, key) => key === 'anon' ? authenticated : service;
  const fetch = async (url, options) => {
    calls.push(['fetch', url, options.headers.Authorization]);
    assert.equal(url, 'https://api.paystack.co/transaction/verify/' + reference);
    assert.equal(options.headers.Authorization, 'Bearer ' + env.PAYSTACK_SECRET_KEY_TEST);
    return new Response(JSON.stringify({ status: true, data: gateway }));
  };
  const inspectEnv = key => { assert.notEqual(key, 'PAYSTACK_SECRET_KEY', 'Staging cannot read the live secret'); };
  return { calls, confirm: confirmHandler(client, fetch, env, inspectEnv), webhook: webhookHandler(client, fetch, env, inspectEnv) };
}

function callbackRequest(event = 'charge.success', data = stageTransaction, secret = stagingScope.PAYSTACK_SECRET_KEY_TEST) {
  const body = JSON.stringify({ event, data });
  return new Request(`${endpoint}/paystack-webhook`, {
    method: 'POST', body,
    headers: { 'x-paystack-signature': createHmac('sha512', secret).update(body).digest('hex') },
  });
}

const finalizations = calls => calls.filter(([kind, name]) => kind === 'rpc' && name === 'finalize_paid_event_checkout');
const fetches = calls => calls.filter(([kind]) => kind === 'fetch');
const writes = calls => calls.filter(([kind, , , update]) => kind === 'table' && update);

test('Staging browser confirmation resolves the exact payer alias and re-verifies even a previously claimed receipt', async () => {
  for (const status of ['processing', 'success']) {
    const { confirm, calls } = buildStagingCallbacks({ payment: { ...stageReceipt, status } });
    const result = await confirm(post('confirm-manual-payment', { reference: appToken }));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { processed: true, paystackMode: 'test' });
    assert.equal(fetches(calls).length, 1);
    assert.deepEqual(finalizations(calls)[0][2], { p_payment_id: stageReceipt.id });
    assert.ok(writes(calls).length);
  }
});

test('Staging webhook matches the private alias, the configured payer and the signed test receipt', async () => {
  const { webhook, calls } = buildStagingCallbacks();
  const result = await webhook(callbackRequest());
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { received: true, processed: true });
  assert.deepEqual(finalizations(calls)[0][2], { p_payment_id: stageReceipt.id });
  assert.equal(fetches(calls).length, 0, 'signed receipt runs established verification with no extra provider request');
});

test('Staging never finalizes an unbound payer, payment, roster or provider receipt', async () => {
  const attempts = [
    { actor: { ...stagingPayer, id: attemptId } },
    { payer: { ...stagingPayer, email: callbackPartner } },
    { fixtureEvent: { ...callbackEvent, is_visible: false, allow_payments: false, payment_method: 'free' } },
    { fixtureEvent: { ...callbackEvent, registration_access: 'public' } },
    { fixtureEvent: { ...callbackEvent, paystack_subaccount_checkout: true } },
    { mapping: null },
    { mapping: { app_reference: oldToken.replace('40dbeb56', '22222222'), gateway_reference: namedReference, event_id: callbackEvent.id } },
    { payment: { ...stageReceipt, event_id: callbackEvent.id + 1 } },
    { payment: { ...stageReceipt, is_test: false } },
    { payment: { ...stageReceipt, metadata: { ...stageReceipt.metadata, is_test: false } } },
    { payment: { ...stageReceipt, metadata: { ...stageReceipt.metadata, staging_payer_auth_id: attemptId } } },
    { payment: { ...stageReceipt, metadata: { ...stageReceipt.metadata, organisation_paystack_required: true } } },
    { payment: { ...stageReceipt, metadata: { ...stageReceipt.metadata, solo_link_updates: [{ id: 'another-row' }] } } },
    { payment: { ...stageReceipt, metadata: { ...stageReceipt.metadata, covers: [{ type: 'license', email: stagingPayer.email, event_id: callbackEvent.id }] } } },
    { roster: [{ email: stagingPayer.email, is_test: false }] },
    { binding: { ...stageReceipt, is_test: false } },
    { gateway: { ...stageTransaction, amount: 41999 } },
  ];
  for (const attempt of attempts) {
    const { confirm, calls } = buildStagingCallbacks(attempt);
    const response = await confirm(post('confirm-manual-payment', { reference: appToken }));
    assert.ok(response.status >= 400, JSON.stringify(attempt));
    assert.equal(finalizations(calls).length, 0);
    assert.equal(writes(calls).length, 0);
  }
});

test('Staging webhook never handles unsigned or live-key events, refunds, unmatched rows or other modes', async () => {
  const { webhook, calls } = buildStagingCallbacks({ payment: null });
  assert.equal((await webhook(callbackRequest('charge.success', stageTransaction, 'sk_live_FictionalWrong'))).status, 401);
  assert.equal((await webhook(callbackRequest('refund.processed'))).status, 200);
  assert.equal((await webhook(callbackRequest('charge.success', { ...stageTransaction, domain: 'live' }))).status, 400);
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await webhook(callbackRequest())).json(), { received: true, skipped: true });
  assert.equal(finalizations(calls).length, 0);
  assert.equal(writes(calls).length, 0);
  assert.deepEqual(calls.map(([kind, name]) => [kind, name]), [['table', 'payments']]);
});

test('Staging callback deployment and test keys fail closed before reaching database or provider', async () => {
  for (const environment of [
    { SUPABASE_URL: 'https://wrong.example.test' },
    { DENO_DEPLOYMENT_ID: 'wrong_fixture_1' },
    { FOURM_PAID_STAGING_EVENT_ID: '0' },
    { FOURM_PAID_STAGING_PAYER_ID: undefined },
    { PAYSTACK_SECRET_KEY_TEST: 'sk_live_FictionalWrong' },
  ]) {
    const { confirm, webhook, calls } = buildStagingCallbacks({ environment });
    assert.equal((await confirm(post('confirm-manual-payment', { reference: appToken }))).status, 500);
    assert.equal((await webhook(callbackRequest())).status, 503);
    assert.deepEqual(calls, []);
  }
});

test('the staged checkout receipt and app return pass both verification handlers for the same pair', async () => {
  const checkout = stagedCheckoutFixture();
  const response = await checkout.handler(post('native-event-checkout', stagedInput));
  assert.equal(response.status, 200);
  const payment = checkout.receipt();
  const initialized = checkout.initialized();
  const returned = new URL(initialized.callback_url);
  returned.searchParams.set('trxref', initialized.reference);
  const redirect = await checkout.handler(new Request(returned));
  const appReturn = parsePaymentReturn(redirect.headers.get('Location'));
  assert.deepEqual(appReturn, { eventId: String(stageEvent.id), reference: appToken });

  const verified = { reference: initialized.reference, amount: initialized.amount,
    currency: initialized.currency, status: 'success', domain: 'test' };
  const { confirm, webhook, calls } = buildStagingCallbacks({
    payment, actor: stagePayer, payer: stagePayer, fixtureEvent: stageEvent, environment: stageEnv, gateway: verified,
  });
  assert.deepEqual(payment.metadata.registration_rows.map(row => [row.email, row.partner_email]),
    [[stagePayer.email, stagePartner.email], [stagePartner.email, stagePayer.email]]);
  const results = [
    await confirm(post('confirm-manual-payment', { reference: appReturn.reference })),
    await webhook(callbackRequest('charge.success', verified, stageEnv.PAYSTACK_SECRET_KEY_TEST)),
  ];
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.equal((await result.json()).processed, true);
  }
  assert.deepEqual(finalizations(calls).map(([, , args]) => args), [{ p_payment_id: payment.id }, { p_payment_id: payment.id }]);
  assert.equal(checkout.calls.filter(call => call === 'provider').length, 1);
  assert.equal(fetches(calls).length, 1);
});

function reviewedMoveBalanceFixture({ verification = 'paid', funding = 'confirmed', isTest = false, missingSplit = false,
  platformHeld = false, initializeFailure = false, verificationEventId,
  staging = false, webOrigin = 'https://fictional-staging.vercel.app', authenticatedUser } = {}) {
  const actor = staging ? stagingPayer : user;
  const fixtureEvent = staging ? { ...callbackEvent, event_name: 'Fictional paid rehearsal' } : event;
  verificationEventId ??= fixtureEvent.id;
  const reference = 'MBAL-' + 'b'.repeat(48);
  const nonce = 'b6000000-0000-4000-8000-000000000008';
  const registration = { id: 'b6000000-0000-4000-8000-000000000007', event_id: fixtureEvent.id, email: actor.email, is_test: isTest };
  const base = { eventId: String(fixtureEvent.id), registrationId: registration.id, divisionId: 'd2', division: 'Open', eventName: fixtureEvent.event_name,
    priceCents: 47500, paidCents: 30000, dueCents: 17500, amountCents: null, state: 'due', reference: null, authorizationUrl: null,
    initialize: false, canPayBalance: true, isTest, payerEmail: actor.email, platform: null, verified: false,
    requiresSplit: !platformHeld, split: null };
  const split = { code: 'ACCT_fixture', retainedCents: 0, providerId: 41 };
  const gatewayAllocation = platformHeld ? { subaccount: null, split: {}, fees_split: null } : {
    subaccount: { subaccount_code: split.code }, fees_split: { integration: 0, paystack: 300, subaccount: 17200 },
  };
  const gatewayCalls = [], rpcCalls = [];
  let row, initialized, verificationCalls = 0;
  const authorised = { p_actor: actor.id, p_email: actor.email };
  const service = {
    auth: { admin: { async getUserById(id) {
      assert.equal(id, actor.id);
      return ok({ user: actor });
    } } },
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
        customer: { email: actor.email }, ...gatewayAllocation, metadata: { source: 'native_entry_balance', host_move_balance: true,
          registration_id: registration.id, user_id: actor.id, event_id: fixtureEvent.id, nonce },
      } });
      row = { ...row, state: verification, canPayBalance: false, authorizationUrl: null, verified: true,
        dueCents: verification === 'paid' ? 0 : null, paidCents: verification === 'paid' ? 47500 : row.paidCents };
      return ok(row);
    },
    from(table) {
      return query(filters => {
        const rows = { calendar: fixtureEvent, event_registrations: filters.id ? registration : [registration] };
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
      customer: { email: actor.email }, metadata: JSON.stringify({ ...initialized.metadata, event_id: verificationEventId }), ...gatewayAllocation,
    } });
  };
  const env = { PAYSTACK_ORGANISATION_SETTLEMENT_MODE: domain, PAYSTACK_ORGANISATION_REFUND_FUNDING: funding,
    ...(staging && { ...stagingScope, FOURM_PAID_STAGING_WEB_ORIGIN: webOrigin }),
    [isTest ? 'PAYSTACK_SECRET_KEY_TEST' : 'PAYSTACK_SECRET_KEY']: secret };
  const edge = balanceHandler((_url, key) => key === 'service' ? service : { auth: { getUser: async () => ok({ user: authenticatedUser || actor }) } }, fetchGateway, env);
  const webhook = webhookHandler(() => ({ ...service, from() { throw new Error('Claimed MBAL fell through to legacy event settlement.'); } }), fetchGateway, env);
  return { edge, gatewayCalls, rpcCalls, reference, registration,
    get initialized() { return initialized; }, get verificationCalls() { return verificationCalls; },
    async action(action, extra = {}) { return edge(post('native-entry-balance', { action, registrationId: registration.id, ...extra })); },
    notify(signed = true) {
      const body = JSON.stringify({ event: 'charge.success', data: { reference, metadata: { source: 'web_license_modal' }, amount: 9999, domain } });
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

test('the enrolled Staging payer can test only the difference on a Staging web return', async () => {
  const config = { staging: true, isTest: true, platformHeld: true };
  const fixture = reviewedMoveBalanceFixture(config);
  const started = await fixture.action('checkout', { platform: 'web', acceptedTotal: 175 });
  const receipt = await started.json();
  assert.equal(started.status, 200, receipt.error);
  const { reference } = receipt;
  assert.equal(fixture.initialized.amount, 17500);
  assert.match(fixture.initialized.callback_url, /cefmzkwabdqqoagxhekc\.supabase\.co.*platform=web/);
  const returned = await fixture.edge(new Request(fixture.initialized.callback_url + '&reference=' + reference));
  assert.equal(returned.headers.get('location'), `https://fictional-staging.vercel.app/calendar/${callbackEvent.id}?balanceReference=${reference}`);
  assert.deepEqual(await (await fixture.notify()).json(), { received: true, settled: true });
  assert.equal((await (await fixture.action('confirm', { platform: 'web', reference })).json()).paid, true);
  assert.equal(fixture.verificationCalls, 1);

  const productionReturn = reviewedMoveBalanceFixture({ ...config, webOrigin: 'https://4mpadel.co.za' });
  assert.equal((await productionReturn.action('checkout', { platform: 'web', acceptedTotal: 175 })).status, 400);
  assert.deepEqual(productionReturn.gatewayCalls, []);
  const otherUser = reviewedMoveBalanceFixture({ ...config, authenticatedUser: { ...user, id: '60000000-0000-4000-8000-000000000006' } });
  assert.equal((await otherUser.action('checkout', { acceptedTotal: 175 })).status, 403);
  assert.deepEqual(otherUser.gatewayCalls, []);
  const wrongMode = reviewedMoveBalanceFixture({ ...config, isTest: false });
  assert.equal((await wrongMode.action('checkout', { acceptedTotal: 175 })).status, 400);
  assert.deepEqual(wrongMode.gatewayCalls, []);
});
