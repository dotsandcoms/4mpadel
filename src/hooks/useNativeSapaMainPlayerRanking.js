import { useEffect, useState } from 'react';
import { readNativeSapaMainRankingPlayer } from '../../mobile/src/lib/sapa-main-ranking-edition.ts';
import { supabase } from '../supabaseClient';
import useVisibleRefresh from './useVisibleRefresh';

export default function useNativeSapaMainPlayerRanking(playerId, visible = true) {
    const key = visible && (typeof playerId === 'string' || Number.isSafeInteger(playerId)) ? String(playerId) : '';
    const [refresh] = useVisibleRefresh(Boolean(key));
    const [state, setState] = useState(null);

    useEffect(() => {
        if (!key) return;
        const controller = new AbortController();
        readNativeSapaMainRankingPlayer(supabase, key, controller.signal)
            .then(editions => { if (!controller.signal.aborted) setState({ key, editions }); })
            .catch(() => { if (!controller.signal.aborted) setState({ key, error: true }); });
        return () => controller.abort();
    }, [key, refresh]);

    return key && state?.key === key ? state : { loading: Boolean(key) };
}
