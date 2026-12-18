import { useEffect, useEffectEvent, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { rankingHandoffStates } from './rankingHandoff.js';

export default function TournamentRankingHandoff({ client, data, selectedDivision, readbackRevision, onRefresh, children }) {
    const [retry, setRetry] = useState(0);
    const [result, setResult] = useState({ loading: true });

    const readStatus = useEffectEvent(async signal => {
        setResult({ loading: true });
        try {
            const rows = await client.readRankingHandoff(data, signal);
            if (!signal.aborted) setResult({ rows });
        } catch (error) {
            if (!signal.aborted) setResult({ error: error.message });
        }
    });
    useEffect(() => {
        if (typeof client.readRankingHandoff !== 'function') return;
        const abort = new AbortController();
        void readStatus(abort.signal);
        return () => abort.abort();
    }, [client, readbackRevision, retry]);

    const rows = result.rows?.filter(row => selectedDivision == null || row.divisionId === String(selectedDivision));
    const statuses = new Map(rows?.map(row => [row.divisionId, rankingHandoffStates[row.state]]));
    const showStatus = typeof client.readRankingHandoff === 'function' && result.rows !== null && rows?.length !== 0;

    return <>
        {children(statuses)}
        {showStatus && <div className="tm-rank-refresh">
            {result.loading && <p className="muted" role="status">Checking ranking points…</p>}
            {result.error && <p role="alert" className="tm-notice">{result.error}</p>}
            {rows?.some(row => ['awaiting_review', 'needs_review'].includes(row.state))
                && <p>A platform administrator needs to review the outstanding points.</p>}
            <button type="button" className="tm-button quiet" disabled={result.loading} onClick={() => { setRetry(attempt => attempt + 1); onRefresh?.(); }}>
                <RefreshCw size={14} aria-hidden="true" />{result.error ? 'Retry ranking status' : 'Refresh ranking status'}
            </button>
        </div>}
    </>;
}
