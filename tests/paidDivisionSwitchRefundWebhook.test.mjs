import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { build } from 'esbuild';

const secret = 'sk_test_division_switch_fixture';
const switchId = '50000000-0000-4000-8000-000000000001';
const switchReference = '4MDSREF-' + switchId;
const paymentReference = 'ORIGINAL-ENTRY-PAYMENT';
const switchRefund = {
    id: switchId, paystack_reference: paymentReference, amount: 100, status: 'processing',
    event_registration_id: 'entry', reason: 'division_switch',
    metadata: { division_switch_refund_reference: switchReference },
};
const ordinaryRefund = {
    id: 'ordinary-refund', paystack_reference: paymentReference, amount: 100, status: 'pending',
    event_registration_id: 'entry', reason: 'withdrawal', metadata: {},
};
const callback = {
    id: 1234, transaction: { id: 4567, reference: paymentReference },
    domain: 'test', amount: 10000, currency: 'ZAR',
};

const bundle = await build({
    entryPoints: [new URL('../supabase/functions/paystack-webhook/index.ts', import.meta.url).pathname],
    bundle: true, write: false, platform: 'neutral',
    plugins: [{
        name: 'local-webhook-runtime',
        setup(plugin) {
            plugin.onResolve({ filter: /^(https:\/\/)|\/sentry-performance\.ts$/ }, ({ path }) => ({ path, namespace: 'stub' }));
            plugin.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => {
                if (path.includes('@supabase/supabase-js@')) return { contents: 'export const createClient = mockClient;' };
                if (path.endsWith('/http/server.ts')) return { contents: 'export const serve = mockServe;' };
                if (path.endsWith('/sentry-performance.ts')) return { contents: 'export const traceEdgeRequest = (_route, handler) => handler;' };
                throw new Error('Unexpected Edge import ' + path);
            });
        },
    }],
});
const load = new Function('Deno', 'mockClient', 'mockServe', bundle.outputFiles[0].text);

function harness(refunds = [], rpcResult = true) {
    const tables = {
        payment_refunds: structuredClone(refunds),
        event_registrations: [{ id: 'entry', payment_status: 'paid' }],
    };
    const calls = [];
    const client = {
        async rpc(name, args) {
            calls.push({ name, args });
            return { data: rpcResult, error: null };
        },
        from(table) {
            calls.push({ table });
            const filters = [];
            let changes;
            function read(single = false) {
                const rows = tables[table].filter(row => filters.every(filter => filter(row)));
                if (changes) rows.forEach(row => Object.assign(row, changes));
                return { data: single ? rows[0] ?? null : rows, error: null };
            }
            return {
                select() { return this; },
                eq(key, value) { filters.push(row => row[key] === value); return this; },
                in(key, values) { filters.push(row => values.includes(row[key])); return this; },
                update(values) { changes = values; return this; },
                async maybeSingle() { return read(true); },
                then(resolve, reject) { return Promise.resolve(read()).then(resolve, reject); },
            };
        },
    };
    let handler;
    load({ env: { get: key => key === 'PAYSTACK_SECRET_KEY_TEST' ? secret : undefined } }, () => client, fn => { handler = fn; });
    return {
        calls, tables,
        async processed(data) {
            const body = JSON.stringify({ event: 'refund.processed', data });
            const signature = createHmac('sha512', secret).update(body).digest('hex');
            const response = await handler(new Request('https://example.test/paystack-webhook', {
                method: 'POST', body, headers: { 'x-paystack-signature': signature },
            }));
            assert.equal(response.status, 200);
            return response.json();
        },
    };
}

const rpcCall = (name, data) => ({ name, args: { p_refund_id: switchId, p_gateway: data, p_status: 'processed' } });

test('a reserved division-switch refund reference goes directly to exact verification', async () => {
    for (const field of ['refund_reference', 'reference']) {
        const app = harness([ordinaryRefund]);
        const data = { ...callback, [field]: switchReference };
        assert.deepEqual(await app.processed(data), { received: true, updated: true });
        assert.deepEqual(app.calls, [rpcCall('apply_paid_division_switch_refund', data)]);
    }
    const app = harness([ordinaryRefund]);
    assert.equal((await app.processed({ ...callback, refund_reference: '4MDSREF-invalid' })).updated, false);
    assert.deepEqual(app.calls, []);
});

test('a stored provider refund ID requires verification and never falls back after rejection', async () => {
    const app = harness([{ ...switchRefund, paystack_refund_id: String(callback.id) }, ordinaryRefund], false);
    assert.deepEqual(await app.processed(callback), { received: true, updated: false });
    assert.deepEqual(app.calls, [{ table: 'payment_refunds' }, rpcCall('apply_paid_division_switch_refund', callback)]);
    assert.equal(app.tables.payment_refunds[1].status, 'pending');
});

test('an ambiguous payment reference and amount cannot settle the protected refund or its neighbour', async () => {
    const app = harness([switchRefund, ordinaryRefund]);
    assert.deepEqual(await app.processed(callback), {
        received: true, updated: false, reason: 'division_switch_refund_requires_exact_reference',
    });
    assert.equal((await app.processed({ ...callback, amount: 5000 })).updated, false);
    assert.deepEqual(app.tables.payment_refunds.map(row => row.status), ['processing', 'pending']);
    assert.ok(app.calls.every(call => call.table === 'payment_refunds'));
});

test('both legacy division-switch markers update only the refund ledger', async () => {
    for (const marker of [{ reason: 'division_switch' }, { metadata: { kind: 'division_switch_delta' } }]) {
        const app = harness([{ ...ordinaryRefund, ...marker }]);
        assert.deepEqual(await app.processed(callback), { received: true, updated: true });
        assert.equal(app.tables.payment_refunds[0].status, 'processed');
        assert.equal(app.tables.event_registrations[0].payment_status, 'paid');
        assert.ok(app.calls.every(call => call.table === 'payment_refunds'));
    }
});

test('an exact organisation refund and an ordinary withdrawal retain their existing behaviour', async () => {
    const app = harness();
    const data = { ...callback, refund_reference: 'ORGREF-' + switchId };
    assert.deepEqual(await app.processed(data), { received: true, updated: true });
    assert.deepEqual(app.calls, [rpcCall('apply_paystack_split_refund', data)]);

    const withdrawal = harness([switchRefund, { ...ordinaryRefund, amount: 200 }]);
    assert.deepEqual(await withdrawal.processed({ ...callback, amount: 20000 }), { received: true, updated: true });
    assert.equal(withdrawal.tables.payment_refunds[0].status, 'processing');
    assert.equal(withdrawal.tables.payment_refunds[1].status, 'processed');
    assert.equal(withdrawal.tables.event_registrations[0].payment_status, 'refunded');
});
