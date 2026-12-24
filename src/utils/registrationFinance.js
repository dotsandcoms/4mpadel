export const DEFAULT_ORGANISER_FEE_BPS = 500;
export const DEFAULT_REFUND_FEE_BPS = 0;
export const REGISTRATION_FINANCE_BASIS = 'current_registrations_v1';

const money = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const total = (rows, key) => money(rows.reduce((sum, row) => sum + Number(row[key] || 0), 0));

// Finance snapshots include the rates directly. Calendar queries embed the
// optional, finance-only one-to-one relation instead.
export function eventFeeBps(event) {
    return event.organiser_fee_bps ?? event.event_organiser_fees?.rate_bps ?? DEFAULT_ORGANISER_FEE_BPS;
}

export function eventRefundFeeBps(event) {
    return event.organiser_refund_fee_bps ?? event.event_organiser_fees?.refund_rate_bps ?? DEFAULT_REFUND_FEE_BPS;
}

// Use the same deduplicated, capped entry refunds as cash history, including
// withdrawals. Direct club receipts and their refunds stay outside 4M fees.
export function eventFeeInputs(event, processedRefundRows) {
    return {
        commissionBps: eventFeeBps(event),
        refundFeeBps: eventRefundFeeBps(event),
        refundFeeBase: total(processedRefundRows.filter(row => row.receipt.recipient === '4m'), 'amount'),
    };
}

export const formatEventFee = bps => `${bps / 100}%`;

// Round each fee once on its own total in cents, including exact half-cent ties.
function feeAmount(base, bps) {
    if (!Number.isInteger(bps) || bps < 0 || bps > 10000) throw new Error('Invalid 4M fee percentage.');
    return Math.round(Math.round(base * 100) * bps / 10000) / 100;
}

export function organiserPayout({ collected4M, refundFeeBase = 0, interimPaid = 0, refundFundingAdjustment = 0 },
    commissionBps, refundFeeBps = DEFAULT_REFUND_FEE_BPS) {
    const entryCommission = feeAmount(collected4M, commissionBps);
    const refundCommission = feeAmount(refundFeeBase, refundFeeBps);
    const commission = money(entryCommission + refundCommission);
    const dueBeforeInterim = money(collected4M - commission + refundFundingAdjustment);
    const dueToOrg = money(dueBeforeInterim - interimPaid);
    return { commissionBps, entryCommission, refundFeeBps, refundFeeBase, refundCommission, commission, dueBeforeInterim, dueToOrg };
}

// Calendar-only estimates use the end of the last playing day in South Africa.
// Payout forms use the verified settlement stage, which can change during that day.
export function eventPayoutRequestLimit(event, settlement, now = Date.now()) {
    const endDay = String(event.end_date || event.start_date || '').slice(0, 10);
    const eventEnded = now > new Date(`${endDay}T23:59:59.999+02:00`).getTime();
    return organiserPayoutLimit(settlement, eventEnded);
}

export function organiserPayoutLimit(settlement, eventEnded, hold = '') {
    const remainingDue = Math.max(0, money(settlement.dueToOrg || 0));
    const totalDue = Math.max(0, money(settlement.dueBeforeInterim || 0));
    const firstRequestCap = Math.floor(Math.round(totalDue * 100) / 2) / 100;
    const hasFirstPartial = settlement.interimPaid > 0;
    let blockedReason = hold || settlement.issues[0] || '';
    if (!blockedReason && remainingDue <= 0) blockedReason = 'Nothing due to organiser yet';
    if (!blockedReason && settlement.availableForPayout <= 0) blockedReason = 'No payout available while refunds or credits are reserved';
    if (!blockedReason && !eventEnded && hasFirstPartial) blockedReason = 'A partial payment has already been recorded. You can request the remaining balance once the event is complete.';
    const available = Math.min(remainingDue, settlement.availableForPayout);
    const limit = eventEnded ? available : Math.min(available, firstRequestCap);
    const maxRequestable = blockedReason ? 0 : limit;
    const helperText = eventEnded ? 'The event is complete. You can request the full available balance.'
        : 'Your first request is limited to 50% of the amount due. You can request the rest once the event is complete.';
    return { hold, remainingDue, totalDue, firstRequestCap, eventEnded, hasFirstPartial, interimPaid: settlement.interimPaid,
        maxRequestable, phase: eventEnded ? 'final' : 'first', blockedReason, canRequest: maxRequestable > 0,
        helperText: blockedReason ? '' : helperText };
}

export function eventFeeLedgerRows(settlement) {
    const { entryCommission, commissionBps, refundCommission, refundFeeBps } = settlement;
    return [
        ['platform-fee', 'entry sales', commissionBps, entryCommission, 'Current entry payments collected by 4M.'],
        ['refund-fee', 'refunds', refundFeeBps, refundCommission, 'Completed refunds of entry payments collected by 4M.'],
    ].filter(([, , , amount]) => amount > 0).map(([id, label, rate, amount, note]) => ({
        id, date: null, description: `4M fee on ${label} (${formatEventFee(rate)})`,
        category: 'Platform / commission fee', bucket: '4M retained', type: 'fee',
        player: '—', email: '', division: '', amount: -amount, status: 'processed', method: '—', reference: '', note,
    }));
}

/** The same per-entry amounts feed the finance screen and Registrations export.
 * Shares already exclude completed/pending refunds and unallocated credits. */
export function registrationFinanceAmounts(allocation) {
    const shares = allocation.shares || [];
    const received = predicate => money(shares.filter(predicate).reduce((sum, share) => sum + share.amount, 0));
    return {
        entryAmount: allocation.amount,
        paidTo4M: received(s => s.receipt.recipient === '4m'),
        paidDirectToOrganiser: received(s => s.receipt.recipient === 'organiser'),
        recipientUnconfirmed: received(s => !s.receipt.recipient),
        outstanding: allocation.outstanding || 0,
        refunded: allocation.refunded || 0,
        refundPending: allocation.refundPending || 0,
        comped: allocation.comped,
    };
}

/** Current registrations are the settlement authority. Cash history is reported
 * separately; never charge or pay out a receipt again merely because it exists. */
export function summarizeRegistrationFinance(rows, {
    interimPaid = 0, refundFundingAdjustment = 0, commissionBps = DEFAULT_ORGANISER_FEE_BPS, refundFeeBps, refundFeeBase,
} = {}) {
    const collected4M = total(rows, 'paidTo4M');
    const collectedOrganiser = total(rows, 'paidDirectToOrganiser');
    const unconfirmedCollected = total(rows, 'recipientUnconfirmed');
    const grossEntryFees = money(collected4M + collectedOrganiser + unconfirmedCollected);
    const payout = organiserPayout({ collected4M, refundFeeBase, interimPaid, refundFundingAdjustment }, commissionBps, refundFeeBps);
    return {
        basis: REGISTRATION_FINANCE_BASIS,
        totalAmountBilled: total(rows, 'entryAmount'),
        collected4M, collectedOrganiser, unconfirmedCollected, grossEntryFees,
        entryFeeBalance: grossEntryFees,
        organiserRetained: collectedOrganiser,
        commissionBase: collected4M, ...payout,
        organiserEntitlement: money(collected4M + collectedOrganiser - payout.commission),
        interimPaid, refundFundingAdjustment,
        // Refund reserves and credits were excluded before allocating the shares.
        availableForPayout: Math.max(0, payout.dueToOrg),
    };
}
