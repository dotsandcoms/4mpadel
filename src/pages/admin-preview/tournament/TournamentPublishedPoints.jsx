import { useTableSort } from '../useTableSort.jsx';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { canShowPublicEventCompetition } from '../competition/public-event-competition.ts';

export default function TournamentPublishedPoints({ data, client, readbackRevision }) {
    const table = useTableSort([
      ['Position', 'position'], ['Players', 'players'], ['Points per player', 'points'],
    ]);
    const [result, setResult] = useState(null);
    const request = useRef(null);
    const panelId = useId();
    const headingId = useId();
    useEffect(() => () => request.current?.abort(), []);

    // The scoped finish receipt is issued only for public native events. The
    // reduced organiser snapshot can omit the event's registration and tier fields.
    const tier = data.event.sapa_status?.trim().toLowerCase();
    const canRead = tier !== '' && tier !== 'none' && data.event.is_manual !== false
        && canShowPublicEventCompetition(data.event) && typeof client.readPublishedPoints === 'function';

    const load = async () => {
        request.current?.abort();
        const abort = new AbortController();
        request.current = abort;
        setResult({ loading: true });
        try {
            const divisions = await client.readPublishedPoints(data, abort.signal);
            if (!abort.signal.aborted) setResult({ divisions });
        } catch {
            if (!abort.signal.aborted) setResult({ failed: true });
        }
    };
    const refreshOpenPanel = useEffectEvent(() => {
        if (result && canRead) void load();
    });
    useEffect(() => {
        if (readbackRevision) refreshOpenPanel();
    }, [readbackRevision]);

    if (!canRead) return null;

    const toggle = () => {
        if (!result) return load();
        request.current?.abort();
        setResult(null);
    };

    return <section className="tm-points-sheet" aria-labelledby={headingId}>
        <div className="tm-between">
            <div><h3 id={headingId}>Published ranking points</h3>
                <p className="muted">Check the points shown to players in all divisions.</p></div>
            <button type="button" className={result ? "tm-button" : "tm-button primary"} aria-expanded={Boolean(result)} aria-controls={panelId}
                onClick={toggle}>{result ? 'Hide published points' : 'View published points'}</button>
        </div>
        <div id={panelId} className="tm-published-points-content" hidden={!result}>
            {result?.loading && <p role="status">Loading published ranking points…</p>}
            {result?.failed && <p role="alert">Published ranking points couldn’t load.</p>}
            {result?.divisions?.length === 0 && <p role="status">No ranking points are currently published for this event.</p>}
            {result?.divisions?.length > 0 && <div className="tm-table-wrap"><table>
                <caption className="tm-sr-only">Published ranking points by division</caption>
                <thead><tr>{table.headers}</tr></thead>
                {result.divisions.map((division, index) => <tbody key={index}>
                    <tr><th scope="rowgroup" colSpan={3}>{division.name}</th></tr>
                    {table.order(division.rows).map((row, index) => <tr key={index}>
                        <td>{row.position}</td><th scope="row">{row.players.join(' / ')}</th><td>{row.points.toLocaleString('en-ZA')}</td>
                    </tr>)}
                </tbody>)}
            </table></div>}
            {result && <button type="button" className="tm-button quiet" aria-disabled={result.loading || undefined}
                onClick={() => { if (!result.loading) void load(); }}>{result.failed ? 'Retry published points' : 'Refresh published points'}</button>}
        </div>
    </section>;
}
