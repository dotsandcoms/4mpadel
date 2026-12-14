import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { NativeDrawRankingDialog } from '../NativeDrawRankingReview.jsx';
import { rankingHandoffStates } from './rankingHandoff.js';

const finishDateFormat = new Intl.DateTimeFormat('en-ZA', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg',
});

function resultPath(row) {
    const params = new URLSearchParams({ event: row.eventId });
    if (row.state !== 'recorded') {
        params.set('workspace', 'results');
        params.set('division', row.divisionId);
    }
    return '/admin-preview/tournaments?' + params;
}

export default function TournamentRankingQueue({ rankingAccess, loadPage, onBack }) {
    const userId = rankingAccess?.session?.user?.id;
    if (!userId || rankingAccess.scopeId !== 'all' || typeof loadPage !== 'function') return null;
    return <RankingQueue key={userId} {...{ rankingAccess, loadPage, onBack }} />;
}

function RankingQueue({ rankingAccess, loadPage, onBack }) {
    const titleId = useId();
    const heading = useRef(null);
    const [query, setQuery] = useState({ cursors: [null] });
    const [received, setReceived] = useState(null);
    const [selected, setSelected] = useState(null);
    const result = received?.query === query && received.loadPage === loadPage ? received : null;
    const page = result?.page;
    const loading = result === null;
    const pageNumber = query.cursors.length;

    useEffect(() => { heading.current?.focus(); }, []);
    useEffect(() => {
        const controller = new AbortController();
        const read = async () => {
            try {
                const page = await loadPage(query.cursors.at(-1), controller.signal);
                if (!controller.signal.aborted) setReceived({ query, loadPage, page });
            } catch (issue) {
                if (!controller.signal.aborted) setReceived({ query, loadPage, error: issue?.message || 'The ranking points queue couldn’t load.' });
            }
        };
        void read();
        return () => controller.abort();
    }, [loadPage, query]);

    const goToPage = cursors => {
        heading.current?.focus();
        setQuery({ cursors });
    };
    const openReview = (row, trigger) => setSelected({
        query, loadPage, trigger,
        event: { id: row.eventId, event_name: row.eventName },
        division: { id: row.divisionId, name: row.divisionName },
        draw: { id: row.drawId, event_id: row.eventId, division_id: row.divisionId,
            draw_kind: 'main', status: 'completed', format: row.format },
    });
    const closeReview = ({ refresh } = {}) => {
        const trigger = selected?.trigger;
        setSelected(null);
        if (refresh) setQuery({ cursors: query.cursors });
        requestAnimationFrame(() => (refresh || !trigger?.isConnected ? heading.current : trigger)?.focus());
    };
    const review = selected?.query === query && selected.loadPage === loadPage ? selected : null;

    return <section className="tm-panel tm-stack" aria-labelledby={titleId}>
        <div className="tm-between">
            <h2 id={titleId} ref={heading} tabIndex={-1}>Tournament ranking points</h2>
            <div className="tm-actions">
                <button type="button" className="tm-button quiet" onClick={onBack}>Back to tournaments</button>
                <button type="button" className="tm-button quiet" disabled={loading} onClick={() => goToPage([null])}>
                    {result?.error ? 'Retry queue' : 'Refresh queue'}
                </button>
            </div>
        </div>
        <p className={loading || page?.rows.length === 0 ? 'muted' : 'tm-sr-only'} role="status">{loading ? 'Loading ranking points queue…'
            : page?.rows.length === 0 ? (pageNumber === 1 ? 'No tournament divisions in the ranking queue.' : 'No more tournament divisions.')
                : page ? `Page ${pageNumber}. ${page.rows.length} ${page.rows.length === 1 ? 'division' : 'divisions'} shown.` : ''}</p>
        {result?.error && <p className="tm-notice" role="alert">{result.error}</p>}
        {page?.rows.length > 0 && <ul className="tm-list tm-finish-divisions">
            {page.rows.map(row => {
                const { label, tone } = rankingHandoffStates[row.state];
                const rowName = `${row.divisionName} at ${row.eventName}`;
                const reviewable = row.state === 'awaiting_review' || row.state === 'needs_review';
                const linkLabel = row.state === 'recorded' ? 'View event' : 'Review results';
                return <li key={row.divisionId} className="tm-list-item tm-between">
                    <div><h3 className="tm-division-name">{row.eventName}</h3><p className="tm-division-name muted">
                        {row.divisionName} · Finished <time dateTime={row.finishedAt}>{finishDateFormat.format(new Date(row.finishedAt))}</time>
                    </p></div>
                    <div className="tm-actions">
                        <span className={`tm-status ${tone}`}>{label}</span>
                        {reviewable ? <button type="button" className="tm-button primary" aria-label={`Review points for ${rowName}`}
                            onClick={event => openReview(row, event.currentTarget)}>Review points</button>
                            : <Link className="tm-button quiet" aria-label={`${linkLabel} for ${rowName}`} to={resultPath(row)}>{linkLabel}</Link>}
                    </div>
                </li>;
            })}
        </ul>}
        {(pageNumber > 1 || page?.nextCursor) && <nav className="tm-actions" aria-label="Ranking queue pages">
            <button type="button" className="tm-button" disabled={loading || pageNumber === 1}
                onClick={() => goToPage(query.cursors.slice(0, -1))}>Previous</button>
            <span>Page {pageNumber}</span>
            <button type="button" className="tm-button" disabled={!page?.nextCursor}
                onClick={() => goToPage([...query.cursors, page.nextCursor])}>Next</button>
        </nav>}
        {review && <NativeDrawRankingDialog {...rankingAccess} event={review.event} division={review.division}
            draw={review.draw} onClose={closeReview} />}
    </section>;
}
