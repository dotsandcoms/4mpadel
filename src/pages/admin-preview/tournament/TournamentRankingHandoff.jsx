import { useEffect, useEffectEvent, useId, useState } from 'react';
import { rankingHandoffStates } from './rankingHandoff.js';

export default function TournamentRankingHandoff({ client, data, selectedDivision, readbackRevision }) {
    const [retry, setRetry] = useState(0);
    const [result, setResult] = useState({ loading: true });
    const heading = useId();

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

    if (typeof client.readRankingHandoff !== 'function' || result.rows === null) return null;
    const rows = result.rows?.filter(row => !selectedDivision || row.divisionId === String(selectedDivision));
    if (rows?.length === 0) return null;

    return <section className="tm-panel tm-stack" aria-labelledby={heading}>
        <div className="tm-between">
            <h3 id={heading}>Ranking points review</h3>
            <button type="button" className="tm-button quiet" disabled={result.loading} onClick={() => setRetry(attempt => attempt + 1)}>
                {result.error ? 'Retry ranking status' : 'Refresh ranking status'}
            </button>
        </div>
        {result.loading && <p className="muted" role="status">Checking ranking points…</p>}
        {result.error && <p role="alert" className="tm-notice">{result.error}</p>}
        {rows?.some(row => ['awaiting_review', 'needs_review'].includes(row.state))
            && <p className="muted">A platform administrator reviews and confirms points for these divisions.</p>}
        {rows?.length > 0 && <ul className="tm-list tm-finish-divisions" aria-label="Ranking points by division">
            {rows.map(row => {
                const status = rankingHandoffStates[row.state];
                return <li key={row.divisionId} className="tm-list-item">
                    <span>{row.divisionName}</span><strong className={'tm-status ' + status.tone}>{status.label}</strong>
                </li>;
            })}
        </ul>}
    </section>;
}
