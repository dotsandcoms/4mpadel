import { REGISTRATION_FINANCE_BASIS } from '../../utils/registrationFinance.js';

// Summaries are the only financial payload downloaded by the list. The worker
// batches one database snapshot and runs the shared report rules server-side.
export async function loadFinanceOverviewSummaries(client, eventIds, onBatch, { signal, accessToken } = {}) {
    for (let offset = 0; offset < eventIds.length; offset += 5) {
        signal?.throwIfAborted();
        const ids = eventIds.slice(offset, offset + 5);
        const { data, error } = await client.functions.invoke('event-finance-summary', {
            body: { event_ids: ids },
            ...(signal ? { signal } : {}),
            ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
        });
        signal?.throwIfAborted();
        if (error || data?.error) {
            let detail = data?.error;
            if (!detail && error?.context?.json) {
                try { detail = (await error.context.json())?.error; } catch { /* Network errors have no JSON response. */ }
            }
            throw new Error(detail || error?.message || 'Could not load event summaries');
        }
        if (!Array.isArray(data?.summaries) || data.summaries.length !== ids.length
            || new Set(data.summaries.map(row => Number(row.id))).size !== ids.length
            || data.summaries.some(row => !ids.includes(Number(row.id)) || !validSummary(row))) {
            throw new Error('Incomplete event summaries. Please retry.');
        }
        onBatch(data.summaries);
    }
}

function validSummary({ stats, settlement }) {
    const numeric = value => typeof value === 'number' && Number.isFinite(value);
    return stats && settlement && settlement.basis === REGISTRATION_FINANCE_BASIS
        && Number.isInteger(settlement.commissionBps) && settlement.commissionBps >= 0 && settlement.commissionBps <= 10000
        && ['entries', 'billed', 'collected', 'outstanding', 'paidCount', 'compedCount', 'uniquePlayersCount'].every(key => numeric(stats[key]))
        && ['full', 'temp', 'none'].every(key => numeric(stats.licenses?.[key]))
        && ['activeEntries', 'grossEntryFees', 'totalAmountBilled', 'pendingAmount', 'paid4M', 'paidClub', 'compedEntries',
            'commission', 'interimPaid', 'organiserRetained', 'entryFeesRefunded', 'dueToOrg'].every(key => numeric(settlement[key]))
        && Array.isArray(settlement.issues);
}
