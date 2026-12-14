import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { transform } from 'esbuild';

function loadFinalizer(code, persisted, savedRows = []) {
  const mod = { exports: {} };
  const finalisations = [], notifications = [], splits = [];
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports,
    require: () => ({
      serve() {}, traceEdgeRequest: (_route, handler) => handler, parseMetadata: value => value,
      async persistManualEventRegistrations(_client, receipt) {
        finalisations.push(receipt.id);
        return { savedRows, persisted };
      },
      async markManualEventEntryCoversPaid() {},
      async recordLicensePaymentSplit(_client, receipt) { splits.push(receipt.id); },
    }),
    Deno: { env: { get: key => ({ SUPABASE_URL: 'https://fixture.example.test', SUPABASE_SERVICE_ROLE_KEY: 'fixture-key' })[key] } },
    fetch: async (url, options) => {
      assert.equal(url, 'https://fixture.example.test/functions/v1/send-email');
      notifications.push(JSON.parse(options.body));
      return { ok: true };
    },
  });
  return { finalize: mod.exports.finalizeManualEventPayment, finalisations, notifications, splits };
}

for (const path of ['supabase/functions/paystack-webhook/index.ts', 'supabase/functions/confirm-manual-payment/index.ts']) {
  const source = (await fs.readFile(path, 'utf8')).replace('async function finalizeManualEventPayment(', 'export async function finalizeManualEventPayment(');
  const { code } = await transform(source, { loader: 'ts', format: 'cjs' });
  test(`${path}: a verified replay finalizes an existing successful ledger row without duplicate side effects`, async () => {
    const { finalize, finalisations, notifications } = loadFinalizer(code, false);
    const writes = [];
    const receipt = { id: 'paid-license-checkout', status: 'success', metadata: { source: 'manual_event', covers: [] } };
    const reads = [];
    const database = { from(table) {
      const write = { table, filters: [], values: null, claimed: false };
      const q = { update(values) { write.values = values; return q; }, eq(k, v) { write.filters.push([k, v]); return q; }, neq() { write.claimed = true; return q; }, select() { return q; }, async maybeSingle() { reads.push(write); return { data: receipt, error: null }; }, then(resolve) { writes.push(write); return Promise.resolve({ data: [], error: null }).then(resolve); } };
      return q;
    } };
    const result = await finalize(database, receipt);
    assert.equal(result.alreadyProcessed, true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].table, 'payments');
    assert.equal(writes[0].values.status, 'success');
    assert.equal(writes[0].claimed, true);
    assert.deepEqual(writes[0].filters[0], ['id', 'paid-license-checkout']);
    assert.equal(reads.length, 1);
    assert.deepEqual(finalisations, ['paid-license-checkout']);
    assert.deepEqual(notifications, []);
  });

  for (const isTest of [true, false]) {
    test(`${path}: a verified ${isTest ? 'sandbox' : 'live'} receipt follows its stored notification mode`, async () => {
      const { finalize, finalisations, notifications, splits } = loadFinalizer(code, true, [
        { email: 'pending-partner@example.test', division: 'Open', payment_status: 'pending' },
      ]);
      const receipt = {
        id: 'fictional-checkout', status: 'processing', reference: 'fixture-reference', event_id: 570, is_test: isTest,
        metadata: {
          source: 'manual_event', registrant_email: 'player@example.test', is_test: !isTest,
          division_entry_fees: { Open: 100 },
          covers: [{ type: 'entry', email: 'paid-partner@example.test', division: 'Open' }],
        },
      };
      const database = {
        from(table) {
          const q = {
            update() { return q; }, eq() { return q; }, neq() { return q; }, select() { return q; },
            ilike() { return q; }, limit() { return q; },
            async maybeSingle() {
              assert.equal(table, 'event_registrations');
              return { data: { full_name: 'Fictional partner' }, error: null };
            },
            then(resolve) {
              assert.equal(table, 'payments');
              return Promise.resolve({ data: [{ ...receipt, status: 'success' }], error: null }).then(resolve);
            },
          };
          return q;
        },
      };
      assert.equal((await finalize(database, receipt)).processed, true);
      assert.deepEqual(finalisations, [receipt.id]);
      assert.deepEqual(splits, [receipt.id]);
      assert.deepEqual(notifications.map(message => message.template), isTest
        ? [] : ['event_registration', 'payment_confirmation', 'partner_entry_paid', 'partner_invite']);
    });
  }
}
