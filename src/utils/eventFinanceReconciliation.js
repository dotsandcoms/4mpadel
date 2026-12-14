import {
    findPaymentForRegistration, getRegistrationEntryFeePaid, isLicensePaymentRow,
    isCompedEntryPayment, isEntryFeeRefund, normalizePaymentMetadata, paymentMatchesRegistration, paymentStrictlyCoversRegistration,
    guardedEntryReceiptMatches, isHostMoveBalancePayment, verifiedHostMoveBalanceAmount,
} from './paymentRegistrationMatch.js';
import { fetchAllRows } from './fetchAllRows.js';

const fullyRefundedForAnotherRegistration = (payment, reg, refunds) => {
    const entryRefunds = refunds.filter((refund) => refund.payment_id === payment.id
        && isEntryFeeRefund(refund, payment));
    if (entryRefunds.some((refund) => refund.event_registration_id === reg.id)) return false;
    const refunded = entryRefunds.reduce((total, refund) => total + Number(refund.amount || 0), 0);
    return Number(payment.amount) > 0 && refunded >= Number(payment.amount) - 0.01;
};

// Financial reports must not attach an old checkout to a replacement registration.
export function findFinancePayment(payments, reg, refunds = [], registrations = []) {
    if (reg.status === 'withdrawn') {
        const refund = refunds.find((r) => r.event_registration_id === reg.id && r.status !== 'failed'
            && normalizePaymentMetadata(r.metadata).cover_type !== 'license');
        const original = refund && payments.find((p) => p.id === refund.payment_id && p.status === 'success' && !isLicensePaymentRow(p) && !isHostMoveBalancePayment(p));
        if (original) return original;
    }
    const candidates = (payments || []).filter((p) => {
        const meta = normalizePaymentMetadata(p.metadata);
        return p.status === 'success' && !isLicensePaymentRow(p) && !isHostMoveBalancePayment(p)
            && (!meta.registration_id || meta.registration_id === reg.id || guardedEntryReceiptMatches(p, reg))
            && !(Number(meta.unallocated_credit_amount) > 0 && Number(meta.unallocated_credit_amount) >= Number(p.amount))
            // Email + division also match a later re-entry. A fully refunded
            // receipt stays with its original entry, even if the re-entry is pending.
            && !fullyRefundedForAnotherRegistration(p, reg, refunds);
    });
    const latest = (rows) => [...rows].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0] || null;
    const direct = latest(candidates.filter((p) => normalizePaymentMetadata(p.metadata).registration_id === reg.id));
    if (direct) return direct;
    const strict = latest(candidates.filter((p) => paymentStrictlyCoversRegistration(p, reg)));
    if (strict) return strict;
    // An unpaid withdrawn row cannot borrow a different division's payment.
    if (reg.status === 'withdrawn' || reg.payment_status === 'pending') return null;
    // Email-only fallback can carry a legacy receipt across a division move.
    // With multiple active divisions, keep receipts that match the current entry.
    const email = String(reg.email || '').trim().toLowerCase();
    const division = reg.division || reg.class_name;
    const hasOtherDivision = email && registrations.some((other) => other.id !== reg.id
        && !['withdrawn', 'cancelled'].includes(other.status)
        && (other.division || other.class_name) !== division
        && String(other.email || '').trim().toLowerCase() === email);
    const fallbackCandidates = hasOtherDivision
        ? candidates.filter((payment) => paymentMatchesRegistration(payment, reg))
        : candidates;
    return findPaymentForRegistration(fallbackCandidates, reg);
}

export function buildFinanceAllocations(registrations, payments, refunds = []) {
    const byPayment = new Map();
    for (const reg of registrations) {
        const historicalRefund = reg.status === 'withdrawn'
            ? refunds.find((r) => r.event_registration_id === reg.id && r.status !== 'failed'
                && normalizePaymentMetadata(r.metadata).cover_type !== 'license') : null;
        const payment = (historicalRefund && payments.find((p) => p.id === historicalRefund.payment_id))
            || findFinancePayment(payments, reg, refunds, registrations);
        if (!payment || isLicensePaymentRow(payment) || isCompedEntryPayment(payment)) continue;
        const amount = getRegistrationEntryFeePaid(payment, reg, 0);
        if (amount <= 0) continue;
        const list = byPayment.get(payment.id) || [];
        list.push({ registration: reg, payment, amount });
        byPayment.set(payment.id, list);
    }
    for (const payment of payments.filter(isHostMoveBalancePayment)) {
        const meta = normalizePaymentMetadata(payment.metadata);
        const registration = registrations.find(row => row.id === meta.registration_id);
        const amount = verifiedHostMoveBalanceAmount(payment, registration);
        if (amount > 0) byPayment.set(payment.id, [{ registration, payment, amount }]);
    }
    const allocations = [];
    for (const payment of payments) {
        if (payment.status !== 'success' || payment.payment_type !== 'event_entry_fee'
            || isLicensePaymentRow(payment) || isCompedEntryPayment(payment)) continue;
        const rows = byPayment.get(payment.id) || [];
        const assigned = rows.reduce((s, row) => s + row.amount, 0);
        if (assigned > Number(payment.amount) + 0.01) {
            throw new Error(`Payment ${payment.reference || payment.id} is allocated more than once. Review its registrations before exporting.`);
        }
        allocations.push(...rows);
        const remainder = Math.round((Number(payment.amount) - assigned) * 100) / 100;
        if (remainder > 0) allocations.push({ registration: null, payment, amount: remainder });
    }
    return allocations;
}

// Keep URLs bounded and fail explicitly instead of turning failed/hidden refunds into zero.
export async function loadEventRefunds(client, registrations, payments) {
    const found = new Map();
    const references = payment => {
        const meta = normalizePaymentMetadata(payment.metadata);
        return [payment.reference, meta.paystack_ref, ...(`${meta.note || ''} ${meta.payment_note || ''}`.match(/\bT\d{10,}\b/g) || [])].filter(Boolean);
    };
    for (const [column, ids] of [
        ['event_registration_id', registrations.map((r) => r.id)],
        ['payment_id', payments.map((p) => p.id)],
        ['paystack_reference', payments.flatMap(references)],
    ]) {
        const unique = [...new Set(ids.filter(Boolean))];
        for (let i = 0; i < unique.length; i += 30) {
            let data;
            try {
                data = await fetchAllRows(() => client.from('payment_refunds').select('*')
                    .in(column, unique.slice(i, i + 30)).order('id', { ascending: true }));
            } catch (error) { throw new Error(`Refunds could not be loaded: ${error.message}`); }
            for (const row of data || []) found.set(row.id, row);
        }
    }
    const rows = [...found.values()];
    for (const reg of registrations.filter((r) => r.payment_status === 'refunded')) {
        if (!rows.some((r) => r.status !== 'failed' && (r.event_registration_id === reg.id
            || payments.some(p => (p.id === r.payment_id || references(p).includes(r.paystack_reference))
                && paymentStrictlyCoversRegistration(p, reg))))) {
            throw new Error('Refund records are missing for a refunded entry. Reload with finance access before exporting.');
        }
    }
    return rows;
}
