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

const newTransfer = {
    version: 1, cover_position: 2, registration_id: advanced.id, event_id: '1',
    division: advanced.division, division_id: advanced.division_id,
    original_division: 'Intermediate', original_division_id: null, original_entry_fee: 600,
};
const originalRecipient = { ...intermediate, email: 'original-payer@example.test' };
const newCovers = [
    { type: 'entry', email: partner.email, division: partner.division },
    { type: 'license', email: advanced.email, license: 'temporary' },
    { type: 'entry', email: originalRecipient.email, division: originalRecipient.division },
];
const guardedReceipt = (rows = [newTransfer], additions = {}) => ({ ...older, metadata: {
    covers: newCovers, division_entry_fees: { Intermediate: 600, Advanced: 900 },
    reviewed_division_transfers: rows, ...additions,
} });

async function loadGatewayReaders() {
    const [web, mobile, balance] = await Promise.all([
        loadTypeScript('../supabase/functions/paystack-refund/refund-engine.ts'),
        loadTypeScript('../mobile/supabase/functions/paystack-refund/refund-engine.ts'),
        loadTypeScript('../mobile/supabase/functions/native-entry-balance/balance.ts'),
    ]);
    return { engines: [web, mobile], ...balance };
}

test('contact-free reviewed receipt uses the original exact entry slot and price for both refund gateways and balances', async () => {
    const { engines, entryBalance } = await loadGatewayReaders();
    const payment = guardedReceipt();
    const initial = JSON.stringify(payment);
    for (const engine of engines) {
        assert.equal(engine.paymentUsesVerifiedEntryTransfer(payment, advanced), true);
        assert.equal(engine.paymentUsesVerifiedEntryTransfer(payment, partner), false);
        for (const entry of [advanced, partner]) {
            const items = engine.resolveRefundableItems(entry, [payment], [], { refundLicense: false });
            assert.deepEqual(items.map(item => [item.reference, item.refund_amount_rands]), [[payment.reference, 600]]);
        }
        assert.deepEqual(engine.resolveRefundableItems(originalRecipient, [payment], [], { refundLicense: false }), []);
    }
    const balance = entryBalance(event, { entry_fee: 900 }, advanced, [{ ...payment, metadata: JSON.stringify(payment.metadata) }]);
    assert.deepEqual([balance.known, balance.paid, balance.due], [true, 600, 300]);
    assert.equal(entryBalance(event, null, partner, [payment]).paid, 600);
    assert.equal(entryBalance(event, null, originalRecipient, [payment]).known, false);
    assert.equal(JSON.stringify(payment), initial);
});

test('invalid, unguarded or ambiguous transfer proof cannot claim the original or fall back to a legacy alias', async () => {
    const { engines, entryBalance } = await loadGatewayReaders();
    const legacyAlias = { cover_position: 2, registration_id: advanced.id, event_id: 1,
        division: advanced.division, division_id: advanced.division_id, email: advanced.email };
    const samePlayerCovers = [...newCovers.slice(0, 2), { ...newCovers[2], email: advanced.email }];
    const legacyFallback = { covers: samePlayerCovers, verified_entry_transfers: [legacyAlias] };
    for (const payment of [
        guardedReceipt([{ ...newTransfer, registration_id: 'wrong-registration' }], legacyFallback),
        guardedReceipt([{ ...newTransfer, event_id: 2 }], legacyFallback),
        guardedReceipt([{ ...newTransfer, event_id: '01' }], legacyFallback),
        guardedReceipt([{ ...newTransfer, division: 'Wrong destination' }], legacyFallback),
        guardedReceipt([{ ...newTransfer, division_id: 'different-division' }], legacyFallback),
        guardedReceipt([{ ...newTransfer, original_division: 'Wrong original' }], legacyFallback),
        guardedReceipt([{ ...newTransfer, original_division_id: 'wrong-original-id' }], legacyFallback),
        guardedReceipt([{ ...newTransfer, version: 2 }], legacyFallback),
        guardedReceipt([{ ...newTransfer, cover_position: '2' }], legacyFallback),
        guardedReceipt([{ ...newTransfer, email: advanced.email }], legacyFallback),
        ...[undefined, null, -0.01, Infinity, NaN, '600'].map(original_entry_fee =>
            guardedReceipt([{ ...newTransfer, original_entry_fee }], legacyFallback)),
        guardedReceipt([newTransfer, newTransfer], legacyFallback),
        guardedReceipt(newTransfer, legacyFallback),
        { ...guardedReceipt([newTransfer], legacyFallback), event_id: 2 },
        { ...guardedReceipt([newTransfer], legacyFallback), event_id: undefined },
        guardedReceipt([newTransfer], { ...legacyFallback, covers: [...samePlayerCovers.slice(0, 2), { ...samePlayerCovers[2], event_id: 2 }] }),
        guardedReceipt([], { covers: samePlayerCovers, verified_entry_transfers: [newTransfer] }),
        guardedReceipt([newTransfer], { ...legacyFallback, covers: [...samePlayerCovers.slice(0, 2), { ...samePlayerCovers[2], division_id: 'original-id' }] }),
    ]) {
        for (const engine of engines) {
            assert.equal(engine.paymentCoversRefundEntry(payment, advanced), false);
            assert.equal(engine.paymentCoversRefundEntry(payment, intermediate), false);
        }
        assert.equal(entryBalance(event, null, advanced, [payment]).known, false);
        assert.equal(entryBalance(event, null, intermediate, [payment]).known, false);
    }
    const namedSource = guardedReceipt([{ ...newTransfer, original_division_id: 'original-id' }], {
        covers: [...newCovers.slice(0, 2), { ...newCovers[2], division_id: 'original-id' }],
    });
    for (const engine of engines) assert.equal(engine.paymentUsesVerifiedEntryTransfer(namedSource, advanced), true);
    assert.equal(entryBalance(event, null, advanced, [namedSource]).paid, 600);
});


test('attested Rand fee overrides mutable receipt pricing and preserves an explicit zero', async () => {
    const { engines, entryBalance } = await loadGatewayReaders();
    for (const original_entry_fee of [412.75, 0]) {
        const payment = guardedReceipt([{ ...newTransfer, original_entry_fee }], {
            division_entry_fees: { Intermediate: 725, Advanced: 900 },
            line_items: [{ type: 'entry', amount: 900 }, { type: 'entry', amount: 900 }],
        });
        assert.equal(entryBalance(event, { entry_fee: 900 }, advanced, [payment]).paid, original_entry_fee);
        for (const engine of engines) {
            assert.equal(engine.paymentUsesVerifiedEntryTransfer(payment, advanced), true);
            const items = engine.resolveRefundableItems(advanced, [payment], [], { refundLicense: false });
            assert.deepEqual(items.map(row => row.refund_amount_rands), original_entry_fee ? [original_entry_fee] : []);
        }
    }
});

test('a reviewed registration claim supersedes a historical allocation at a different position', async () => {
    const { engines, entryBalance } = await loadGatewayReaders();
    const firstCover = { ...newCovers[0], email: advanced.email, division: 'Beginner' };
    const earlierAlias = { cover_position: 1, registration_id: advanced.id, event_id: 1, email: advanced.email,
        division: advanced.division, division_id: advanced.division_id };
    const legacy = { covers: [firstCover, ...newCovers.slice(1)], verified_entry_transfers: [earlierAlias],
        division_entry_fees: { Beginner: 400, Intermediate: 725, Advanced: 900 } };
    const rawCover = { ...legacy, covers: [{ ...firstCover, division: advanced.division }, ...newCovers.slice(1)],
        verified_entry_transfers: [] };
    for (const existing of [legacy, rawCover]) {
        const legitimate = guardedReceipt([newTransfer], existing);
        const stale = guardedReceipt([{ ...newTransfer, original_entry_fee: undefined }], existing);
        const ambiguous = guardedReceipt([newTransfer, { ...newTransfer, cover_position: 1, original_division: firstCover.division }], existing);
        assert.equal(entryBalance(event, null, advanced, [legitimate]).paid, 600);
        for (const engine of engines) {
            const items = engine.resolveRefundableItems(advanced, [legitimate], [], { refundLicense: false });
            assert.deepEqual(items.map(row => row.refund_amount_rands), [600]);
            assert.equal(engine.paymentCoversRefundEntry(stale, advanced), false);
            assert.equal(engine.paymentCoversRefundEntry(ambiguous, advanced), false);
        }
        assert.equal(entryBalance(event, null, advanced, [stale]).known, false);
        assert.equal(entryBalance(event, null, advanced, [ambiguous]).known, false);
    }
});

test('a protected top-up refunds independently only for the exact verified destination', async () => {
    const { engines } = await loadGatewayReaders();
    const originalReceipt = guardedReceipt();
    const reviewedReference = 'MBAL-' + 'e'.repeat(48);
    const topUp = { id: 'paid-top-up', reference: reviewedReference, event_id: advanced.event_id,
        amount: 300, status: 'success', payment_type: 'event_entry_fee', payment_method: 'paystack',
        metadata: { source: 'native_entry_balance', host_move_balance: true, verified_balance: true,
            registration_id: advanced.id, event_id: advanced.event_id, division: advanced.division,
            division_id: advanced.division_id, parent_reference: originalReceipt.reference } };
    for (const engine of engines) {
        const refunds = receipts => engine.resolveRefundableItems(advanced, [originalReceipt, ...receipts], [], { refundLicense: false })
            .map(item => [item.reference, item.refund_amount_rands]);
        assert.deepEqual(refunds([topUp]), [[originalReceipt.reference, 600], [reviewedReference, 300]]);
        for (const update of [{ host_move_balance_review_required: true }, { division_id: partner.division_id },
            { event_id: 929 }, { registration_id: partner.id }]) {
            assert.deepEqual(refunds([{ ...topUp, metadata: { ...topUp.metadata, ...update } }]), [[originalReceipt.reference, 600]]);
        }
    }
});
