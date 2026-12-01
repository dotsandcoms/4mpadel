import React, { useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { sastDay } from '../../utils/publicTournament';

export function PublicEventPoints({ event, preview, draws, refreshTick }) {
    const [expanded, setExpanded] = useState(false);
    const tier = event.sapa_status?.trim().toLowerCase();
    if (preview || !event.is_manual || !/^[1-9]\d*$/.test(String(event.id)) || !tier || tier === 'none'
        || event.is_visible === false || event.event_status === 'cancelled'
        || (event.sanction_status != null && event.sanction_status !== 'approved')
        || (event.registration_access ?? 'public') !== 'public') return null;

    const endDay = (event.end_date ?? event.start_date)?.slice(0, 10);
    const ended = ['finished', 'completed'].includes(event.event_status) || (endDay && endDay < sastDay(new Date()));
    const ready = ended && draws.some(draw => draw.status === 'completed');
    return <details className="pt-result-matches pt-awarded-points" onToggle={toggle => setExpanded(toggle.currentTarget.open)}>
        <summary>Awarded ranking points <span>All divisions</span></summary>
        {expanded && <div className="pt-results-body">{ready
            ? <AwardedPoints key={`${event.id}:${refreshTick}`} eventId={event.id} />
            : <p role="status">Awards will appear after results are finalised and ranking points are published.</p>}</div>}
    </details>;
}

function AwardedPoints({ eventId }) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);

    useEffect(() => {
        let active = true;
        async function load() {
            try {
                const { data, error } = await supabase.rpc('get_event_points_sheet', { p_event: eventId });
                const divisions = data == null ? [] : data.divisions;
                if (error || !Array.isArray(divisions) || divisions.some(division => typeof division?.name !== 'string'
                    || !Array.isArray(division.rows) || division.rows.some(row => typeof row?.position !== 'string'
                        || !Array.isArray(row.players) || !Number.isFinite(row.points)))) throw new Error('Could not load awarded points');
                if (active) setResult({ divisions: divisions.filter(division => division.rows.length) });
            } catch {
                if (active) setResult({ failed: true });
            }
        }
        load();
        return () => { active = false; };
    }, [eventId, attempt]);

    if (!result) return <p role="status">Loading awarded ranking points…</p>;
    if (result.failed) return <><p role="alert">Couldn’t load awarded ranking points.</p><button type="button" onClick={() => {
        setResult(null);
        setAttempt(value => value + 1);
    }}>Try again</button></>;
    if (!result.divisions.length) return <p role="status">No ranking points have been published for this event yet.</p>;

    return <div className="pt-table-scroll"><table className="pt-table">
        <caption className="sr-only">Published ranking points by division</caption>
        <thead><tr><th scope="col">Position</th><th scope="col">Players</th><th scope="col">Awarded points<small>per player</small></th></tr></thead>
        {result.divisions.map((division, index) => <tbody key={index}>
            <tr className="pt-award-division"><th scope="rowgroup" colSpan={3}>{division.name}</th></tr>
            {division.rows.map((row, index) => <tr key={index}>
                <td>{row.position}</td><th scope="row">{row.players.join(' / ')}</th><td>{row.points.toLocaleString('en-ZA')}</td>
            </tr>)}
        </tbody>)}
    </table></div>;
}
