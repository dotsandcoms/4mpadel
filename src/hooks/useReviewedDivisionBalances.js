import { useCallback, useEffect, useState } from 'react';
import { checkedEntryBalanceSummary } from '../../mobile/src/lib/entry-balance-contract.ts';

const emptyEntries = [];

export async function callEntryBalance(client, actorId, action, payload, signal) {
    const verifyActor = async () => {
        const { data, error } = await client.auth.getSession();
        if (signal?.aborted || error || !actorId || data?.session?.user?.id !== actorId) {
            throw new Error('The signed-in account changed. Reopen your entry.');
        }
    };
    await verifyActor();
    const { data, error } = await client.functions.invoke('native-entry-balance', { body: { action, ...payload }, signal });
    await verifyActor();
    if (error) {
        const detail = await error.context?.json?.().catch(() => null);
        throw new Error(detail?.error || 'Could not check the entry balance. Please try again.');
    }
    if (!data || data.error) throw new Error(data?.error || 'The entry balance could not be verified.');
    return data;
}

export function useReviewedDivisionBalances(client, eventId, actorId) {
    const [snapshot, setSnapshot] = useState(null), [attempt, setAttempt] = useState(0);
    const scope = eventId && actorId ? `${eventId}:${actorId}` : null;
    useEffect(() => {
        if (!scope) return;
        const controller = new AbortController();
        callEntryBalance(client, actorId, 'summary', { eventId }, controller.signal)
            .then(data => {
                const entries = checkedEntryBalanceSummary(data);
                if (!controller.signal.aborted) setSnapshot({ scope, status: 'ready', entries });
            }).catch(() => {
                if (!controller.signal.aborted) setSnapshot({ scope, status: 'unavailable', entries: emptyEntries });
            });
        return () => controller.abort();
    }, [client, eventId, actorId, scope, attempt]);
    const refresh = useCallback(() => setAttempt(value => value + 1), []);
    const current = snapshot?.scope === scope ? snapshot : null;
    return { status: current?.status || (scope ? 'loading' : 'idle'), entries: current?.entries || emptyEntries, refresh };
}
