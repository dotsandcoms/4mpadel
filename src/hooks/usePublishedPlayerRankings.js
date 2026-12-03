import { useEffect, useState } from 'react';
import { readNativeCircuitRankingPlayer, readNativeSapaMainRankingPlayer } from '../../mobile/src/lib/sapa-main-ranking-edition.ts';
import { supabase } from '../supabaseClient';
import useVisibleRefresh from './useVisibleRefresh';

export default function usePublishedPlayerRankings(playerId, includeSapa) {
    const id = typeof playerId === 'string' || Number.isSafeInteger(playerId) ? String(playerId) : '';
    const key = id ? `${id}:${includeSapa}` : '';
    const [refresh] = useVisibleRefresh(Boolean(key));
    const [state, setState] = useState(null);

    useEffect(() => {
        if (!key) return;
        const controller = new AbortController();
        Promise.allSettled([
            includeSapa ? readNativeSapaMainRankingPlayer(supabase, id, controller.signal) : Promise.resolve(null),
            readNativeCircuitRankingPlayer(supabase, id, controller.signal),
        ]).then(([sapa, circuits]) => {
            if (!controller.signal.aborted) setState({
                key, editions: sapa.value, circuitEditions: circuits.value,
                error: sapa.status === 'rejected' || circuits.status === 'rejected',
            });
        });
        return () => controller.abort();
    }, [id, key, includeSapa, refresh]);

    return key && state?.key === key ? state : { loading: Boolean(key) };
}
