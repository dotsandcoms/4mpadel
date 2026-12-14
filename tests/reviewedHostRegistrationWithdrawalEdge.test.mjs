import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transform } from 'esbuild';

const edgeDirectory = new URL('../supabase/functions/paystack-refund/', import.meta.url);
const [edgeCode, engineCode] = await Promise.all(['index.ts', 'refund-engine.ts'].map(async file =>
    (await transform(await readFile(new URL(file, edgeDirectory), 'utf8'), { loader: 'ts', format: 'cjs' })).code,
));
const eventId = 920;
const organisationId = '41000000-0000-4000-8000-000000000001';
const actorId = '31000000-0000-4000-8000-000000000001';
const operationId = '51000000-0000-4000-8000-000000000001';
const registrationId = '61000000-0000-4000-8000-000000000001';
const divisionId = '71000000-0000-4000-8000-000000000001';
const playerEmail = 'player@example.invalid';
const token = 'a'.repeat(64);

function evaluate(code, imports, environment, fetch) {
    const module = { exports: {} };
    const load = key => {
        assert.ok(Object.hasOwn(imports, key), `Unexpected import ${key}`);
        return imports[key];
    };
    new Function('module', 'exports', 'require', 'Deno', 'fetch', code)(module, module.exports, load, environment, fetch);
    return module.exports;
}
const engine = evaluate(engineCode, {});

function fixture({ cash = false, duplicate = false, ambiguous = false, isTest = false, wrongDomain = false, busy = false } = {}) {
    const mode = cash ? 'cash_refund' : 'refund';
    const ledgerRow = {
        id: 'payment', event_id: eventId, amount: 600, status: 'success', payment_type: 'event_entry_fee',
        payment_method: cash ? 'cash' : 'paystack', reference: cash ? 'MANUAL-ADMIN-rehearsal' : 'PAYSTACK-rehearsal',
        is_test: isTest,
        metadata: cash ? { source: 'manual_event_admin', registration_id: registrationId, division: 'Open', division_id: divisionId, email: playerEmail }
            : { source: 'manual_event', covers: [{ type: 'entry', division: 'Open', email: playerEmail }], division_entry_fees: { Open: 600 } },
    };
    const registration = { id: registrationId, event_id: eventId, division: 'Open', division_id: divisionId, email: playerEmail,
        status: 'withdrawn', payment_status: 'paid', is_test: isTest };
    const tables = {
        calendar: [{ id: eventId, organisation_id: organisationId }],
        tournament_divisions: [{ id: divisionId, event_id: eventId, name: 'Open' }],
        event_registrations: [registration],
        payments: [ledgerRow, ...(duplicate ? [{ ...ledgerRow, id: 'payment-copy', reference: 'another-receipt' }] : [])],
        payment_refunds: [],
    };
    const calls = [];
    let claimed = false;
    let finished = null;
    const receipt = { eventId: String(eventId), organisationId, entries: [registrationId], totalRefunded: 0, warnings: [], state: 'processing' };
    const actor = {
        auth: { getUser: async () => ({ data: { user: { id: actorId, email: 'host@example.invalid' } } }) },
        async rpc(name, args) {
            if (name === 'account_is_active') return { data: true };
            if (name === 'is_super_admin') return { data: false };
            assert.equal(name, 'confirm_host_registration_withdrawal');
            assert.deepEqual(args, { p_event: eventId, p_organisation: organisationId, p_entries: [registrationId], p_mode: mode, p_review_token: token });
            return busy ? { error: { code: '55P03' } } : { data: finished || receipt };
        },
    };
    const worker = {
        async rpc(name, args) {
            assert.equal(args.p_actor, actorId);
            assert.equal(args.p_token, token);
            if (name === 'claim_host_registration_withdrawal_refunds') {
                if (claimed) return { data: null };
                claimed = true;
                return { data: { ...receipt, operationId, mode, entries: [structuredClone(registration)] } };
            }
            assert.equal(name, 'finish_host_registration_withdrawal_refunds');
            finished = { ...receipt, state: args.p_state, totalRefunded: args.p_refunded, warnings: args.p_warnings };
            return { data: finished };
        },
        from(table) {
            assert.ok(Object.hasOwn(tables, table));
            const filters = [];
            let changes;
            let additions;
            function execute() {
                if (additions) tables[table].push(...additions.map(row => ({ id: 'refund', ...row })));
                const rows = (additions ? tables[table].slice(-additions.length) : tables[table]).filter(row => filters.every(check => check(row)));
                if (changes) rows.forEach(row => Object.assign(row, changes));
                return { data: structuredClone(rows), error: null };
            }
            return {
                select() { return this; },
                eq(key, value) { filters.push(row => row[key] === value); return this; },
                neq(key, value) { filters.push(row => row[key] !== value); return this; },
                in(key, values) { filters.push(row => values.includes(row[key])); return this; },
                insert(rows) { additions = rows; return this; },
                update(patch) { changes = patch; return this; },
                single: async () => ({ data: execute().data[0] || null }),
                maybeSingle: async () => ({ data: execute().data[0] || null }),
                then: resolve => resolve(execute()),
            };
        },
    };
    const fetch = async (url, init) => {
        assert.ok(url.startsWith('https://api.paystack.co/'));
        assert.equal(init.headers.Authorization, isTest ? 'Bearer sk_test_fixture' : 'Bearer sk_live_fixture');
        calls.push(init.method || 'GET');
        if (init.method === 'POST') {
            assert.deepEqual(JSON.parse(init.body), { transaction: ledgerRow.reference, amount: 60000 });
            if (ambiguous) throw new Error('Synthetic gateway timeout');
            return Response.json({ status: true, data: { id: 'gateway-refund', status: 'pending' } });
        }
        assert.ok(url.endsWith(`/verify/${ledgerRow.reference}`));
        return Response.json({ data: { reference: ledgerRow.reference, currency: 'ZAR', amount: 60000,
            domain: isTest && !wrongDomain ? 'test' : 'live', status: 'success' } });
    };
    let handler;
    evaluate(edgeCode, {
        './refund-engine.ts': engine,
        './organisation-refund.ts': {},
        './reviewed-refund-retry.ts': {},
        './division-cancellation.js': {},
        './paystack.ts': {
            requiresOrganisationPaystack: () => false,
            resolvePaystackVerifySecrets: () => ({ secrets: ['sk_live_fixture', 'sk_test_fixture'] }),
        },
        'https://deno.land/std@0.168.0/http/server.ts': { serve: callback => { handler = callback; } },
        'https://esm.sh/@supabase/supabase-js@2': { createClient: (_url, key) => key === 'fixture-worker' ? worker : actor },
    }, { env: { get: name => name === 'SUPABASE_SERVICE_ROLE_KEY' ? 'fixture-worker' : 'fixture' } }, fetch);
    return {
        calls, registration, refunds: tables.payment_refunds,
        async confirm() {
            const response = await handler(new Request('https://fixture.invalid', { method: 'POST', headers: { Authorization: 'Bearer fixture' },
                body: JSON.stringify({ action: 'host_remove_reviewed', event_id: eventId, organisation_id: organisationId,
                    registration_ids: [registrationId], mode, review_token: token }) }));
            return { status: response.status, data: await response.json() };
        },
    };
}

test('one verified Paystack entry gets one provider refund and a durable processing state', async () => {
    const context = fixture({ isTest: true });
    assert.equal((await context.confirm()).data.state, 'processing');
    assert.equal((await context.confirm()).data.state, 'processing');
    assert.deepEqual(context.calls, ['GET', 'POST']);
    assert.equal(context.refunds[0].paystack_refund_id, 'gateway-refund');
    assert.equal(context.refunds[0].metadata.host_withdrawal_operation_id, operationId);
});

test('cash withdrawal records the matched fee without a gateway call', async () => {
    const context = fixture({ cash: true });
    const result = await context.confirm();
    assert.equal(result.data.state, 'completed');
    assert.equal(result.data.totalRefunded, 600);
    assert.deepEqual(context.calls, []);
    assert.equal(context.registration.payment_status, 'refunded');
});

test('multiple paid receipts and wrong Paystack environments are held for Finance', async () => {
    const overlap = fixture({ duplicate: true });
    assert.equal((await overlap.confirm()).data.state, 'needs_review');
    assert.deepEqual(overlap.calls, []);
    assert.equal(overlap.refunds.length, 0);
    const incorrectDomain = fixture({ isTest: true, wrongDomain: true });
    assert.equal((await incorrectDomain.confirm()).data.state, 'needs_review');
    assert.deepEqual(incorrectDomain.calls, ['GET']);
});

test('an uncertain gateway response cannot start a second refund and a busy review stays retryable', async () => {
    const timeout = fixture({ ambiguous: true });
    assert.equal((await timeout.confirm()).data.state, 'needs_review');
    assert.deepEqual(await timeout.confirm(), await timeout.confirm());
    assert.deepEqual(timeout.calls, ['GET', 'POST']);
    assert.equal(timeout.refunds[0].status, 'needs_attention');
    const busy = fixture({ busy: true });
    assert.equal((await busy.confirm()).status, 503);
    assert.deepEqual(busy.calls, []);
});
