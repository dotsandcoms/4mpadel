import { useCallback, useEffect, useState } from 'react';
import { canPayReviewedDivisionBalance, entryBalanceCheckoutUrl, entryBalanceReference }
    from '../../mobile/src/lib/entry-balance-contract.ts';
export { canPayReviewedDivisionBalance, entryBalanceCheckoutUrl, entryBalanceReference };

const emptyEntries = [];
const states = new Set(['due', 'pending', 'paid', 'review']);
const registrationId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const amount = value => typeof value === 'number' && value >= 0
    && Number.isSafeInteger(Math.round(value * 100)) && Math.round(value * 100) / 100 === value;

export function decodeReviewedBalanceRows(value) {
    if (!Array.isArray(value) || value.some(row => !registrationId(row?.registrationId) || !states.has(row.state)
        || typeof row.canPayBalance !== 'boolean' || row.canPayBalance && !['due', 'pending'].includes(row.state))
        || new Set(value.map(row => row.registrationId)).size !== value.length) {
        throw new Error('Could not verify your entry balances.');
    }
    return value.map(({ registrationId, state, canPayBalance }) => ({ registrationId, state, canPayBalance }));
}

export function checkedReviewedBalance(row, id) {
    if (!registrationId(row?.registrationId) || id && row.registrationId !== id
        || row.reviewedDivisionMove !== true || typeof row.known !== 'boolean'
        || typeof row.division !== 'string' || !row.division.trim() || typeof row.canPayBalance !== 'boolean'
        || [row.paid, row.price, row.due].some(value => value !== null && !amount(value))
        || row.paymentReference != null && !entryBalanceReference(row.paymentReference)
        || row.known && (![row.paid, row.price, row.due].every(amount)
            || Math.round(row.due * 100) !== Math.max(0, Math.round(row.price * 100) - Math.round(row.paid * 100)))
        || row.canPayBalance && (!canPayReviewedDivisionBalance(row) || row.due < 1)) {
        throw new Error('The balance review did not match this entry. Refresh before trying again.');
    }
    return row;
}

export function checkedEntryBalanceQuote(row, registrationId, eventId) {
    const balance = checkedReviewedBalance(row, registrationId);
    if (String(balance.eventId) !== String(eventId) || balance.total !== balance.due) {
        throw new Error('The balance review did not match this event. Refresh before trying again.');
    }
    return balance;
}

async function verifyActor(client, actorId, signal) {
    const { data, error } = await client.auth.getSession();
    if (signal?.aborted || error || !actorId || data?.session?.user?.id !== actorId) {
        throw new Error('The signed-in account changed. Reopen your entry.');
    }
}

export async function callEntryBalance(client, actorId, action, payload, signal, onAttempt) {
    await verifyActor(client, actorId, signal);
    onAttempt?.();
    const { data, error } = await client.functions.invoke('native-entry-balance', {
        body: { action, ...payload, platform: 'web' }, signal,
    });
    await verifyActor(client, actorId, signal);
    if (error) {
        const detail = await error.context?.json?.().catch(() => null);
        throw new Error(detail?.error || 'Could not check the entry balance. Please try again.');
    }
    if (!data || data.error) throw new Error(data?.error || 'The entry balance could not be verified.');
    return data;
}

export function useReviewedDivisionBalances(client, eventId, actorId) {
    const [snapshot, setSnapshot] = useState(null), [attempt, setAttempt] = useState(0);
    const scope = eventId && actorId ? String(eventId) + ':' + actorId : null;
    useEffect(() => {
        if (!scope) return;
        const controller = new AbortController();
        const signal = controller.signal;
        const setResult = (status, entries = emptyEntries) => setSnapshot({ client, scope, attempt, status, entries });
        const timeout = setTimeout(() => {
            controller.abort();
            setResult('unavailable');
        }, 15000);
        async function load() {
            try {
                await verifyActor(client, actorId, signal);
                const query = client.rpc('get_my_host_division_move_balances', { p_event: eventId, p_is_test: false });
                const { data, error } = await (query.abortSignal ? query.abortSignal(signal) : query);
                await verifyActor(client, actorId, signal);
                if (error) throw error;
                const entries = decodeReviewedBalanceRows(data);
                if (!signal.aborted) setResult('ready', entries);
            } catch {
                if (!signal.aborted) setResult('unavailable');
            } finally {
                clearTimeout(timeout);
            }
        }
        void load();
        return () => { clearTimeout(timeout); controller.abort(); };
    }, [client, eventId, actorId, scope, attempt]);
    const refresh = useCallback(() => setAttempt(value => value + 1), []);
    const scoped = snapshot?.scope === scope && snapshot.client === client ? snapshot : null;
    const status = scoped?.attempt === attempt ? scoped.status : scope ? 'loading' : 'idle';
    const entries = scoped?.entries || emptyEntries;
    const canPayRegularEntryFee = useCallback(id => !eventId || (status === 'ready'
        && !entries.some(entry => entry.registrationId === String(id))), [eventId, status, entries]);
    return { status, entries, refresh, canPayRegularEntryFee };
}
