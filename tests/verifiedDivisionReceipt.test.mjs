import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import { buildFinanceAllocations } from '../src/utils/eventFinanceReconciliation.js';
import { calculateEventSettlement } from '../src/utils/eventSettlement.js';
import { paymentMatchesRegistration, paymentHasEntryCoverForRegistration } from '../src/utils/paymentRegistrationMatch.js';
import { buildFinanceOverviewSummaries } from '../supabase/functions/event-finance-summary/summary.mjs';

async function loadTypeScript(path) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    const { code } = await transform(source, { loader: 'ts', format: 'esm' });
    return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const registration = (id, email, division) => ({
    id, email, division, division_id: division, event_id: 1, status: 'registered', payment_status: 'paid',
});
const advanced = registration('moved', 'player@example.test', 'Advanced');
const intermediate = registration('new', advanced.email, 'Intermediate');
const partner = registration('partner', 'partner@example.test', 'Intermediate');
const originalCovers = [intermediate, partner].map(row => ({ type: 'entry', email: row.email, division: row.division }));
const receipt = (id, amount, metadata) => ({
    id, event_id: 1, reference: id, amount, status: 'success', payment_type: 'event_entry_fee', payment_method: 'paystack', metadata,
});
const older = receipt('team', 1200, {
    covers: originalCovers, division_entry_fees: { Intermediate: 600 },
    line_items: [{ label: 'Intermediate — Player', amount: 600 }, { label: 'Intermediate — Partner', amount: 600 }],
    original_trx: { metadata: { covers: originalCovers } },
    verified_entry_transfers: [{
        cover_position: 1, registration_id: advanced.id, event_id: 1, email: advanced.email,
        division: advanced.division, division_id: advanced.division_id,
    }],
});
const newer = receipt('new-intermediate', 600, { covers: [originalCovers[0]], division_entry_fees: { Intermediate: 600 } });
const event = { id: 1, is_manual: true, entry_fee: 600 };
const registrations = [advanced, intermediate, partner];
const payments = [older, newer];

test('a transferred share reconciles its destination while the partner and later entry keep their own shares', () => {
    const before = JSON.stringify(older.metadata);
    const allocations = buildFinanceAllocations(registrations, payments);
    assert.deepEqual(allocations.map(row => [row.registration.id, row.payment.id, row.amount]),
        [[advanced.id, older.id, 600], [partner.id, older.id, 600], [intermediate.id, newer.id, 600]]);
    const settlement = calculateEventSettlement({ event, registrations, payments });
    assert.deepEqual(settlement.issues, []);
    assert.equal(settlement.dueToOrg, 1710);
    assert.equal(settlement.unallocatedCash4M, 0);
    const [summary] = buildFinanceOverviewSummaries({ events: [event], registrations, payments });
    assert.equal(summary.settlement.dueToOrg, settlement.dueToOrg);
    assert.equal(JSON.stringify(older.metadata), before);
});

test('a verified transfer cannot be reused through a matching email or the original checkout snapshot', () => {
    assert.equal(paymentMatchesRegistration(older, advanced), true);
    for (const record of [intermediate, { ...advanced, id: 'another-entry' },
        { ...advanced, event_id: 2 }, { ...advanced, division_id: 'another-division' }]) {
        assert.equal(paymentMatchesRegistration(older, record), false);
        assert.equal(paymentHasEntryCoverForRegistration(older, record, { requireDivision: false }), false);
    }
});

test('refund and installed-app balance readers use the quoted R600 for the exact transferred entry', async () => {
    const [{ resolveRefundableItems }, { entryBalance }] = await Promise.all([
        loadTypeScript('../supabase/functions/paystack-refund/refund-engine.ts'),
        loadTypeScript('../mobile/supabase/functions/native-entry-balance/balance.ts'),
    ]);
    for (const [entry, payment] of [[advanced, older], [intermediate, newer], [partner, older]]) {
        const refunds = resolveRefundableItems(entry, payments, [], { refundLicense: false });
        assert.deepEqual(refunds.map(row => [row.reference, row.refund_amount_rands]), [[payment.reference, 600]]);
        const balance = entryBalance(event, null, entry, payments);
        assert.deepEqual([balance.known, balance.paid, balance.due], [true, 600, 0]);
    }
    assert.deepEqual(resolveRefundableItems({ ...advanced, id: 'another-entry' }, payments, []), []);
    assert.equal(entryBalance(event, null, intermediate, [older]).known, false);
});
