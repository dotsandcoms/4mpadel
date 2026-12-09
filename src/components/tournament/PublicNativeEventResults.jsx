import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../supabaseClient';
import { nativeCompetitionPath } from '../../utils/publicEventArchive.js';

const pointsFormat = new Intl.NumberFormat('en-ZA');

export function PublishedPoints({ eventId }) {
    const [state, setState] = useState({
        divisions: [],
        status: 'Loading SAPA points…',
    });

    useEffect(() => {
        let active = true;
        const readPoints = async () => {
            try {
                const { data, error } = await supabase.rpc('get_event_points_sheet', { p_event: eventId });
                if (error) throw error;
                if (!active) return;
                const divisions = Array.isArray(data?.divisions) ? data.divisions : [];
                setState({ divisions, status: divisions.length ? '' : 'Points are not published yet.' });
            } catch {
                if (active) setState({ divisions: [], status: 'Ranking points could not be loaded.' });
            }
        };
        void readPoints();
        return () => { active = false; };
    }, [eventId]);

    return <PublishedPointsTable {...state} />;
}

export function PublishedPointsTable({ divisions, status = '' }) {
    return (
        <section aria-labelledby="published-points-heading" className="rounded-2xl border border-gray-100 bg-white shadow-sm">
            <h2 id="published-points-heading" className="px-6 py-4 text-sm font-semibold text-slate-900">SAPA ranking points</h2>
            <p role="status" className={status ? 'px-6 pb-4 text-sm text-slate-600' : 'sr-only'}>{status}</p>
            {divisions.map((division, index) => (
                <div key={index} className="overflow-x-auto border-t border-gray-100 px-6 py-4">
                    <table className="w-full text-left text-sm text-slate-700">
                        <caption className="mb-3 text-left font-semibold text-slate-900">{division.name}</caption>
                        <thead className="text-xs text-slate-600">
                            <tr>
                                <th className="py-2 pr-4" scope="col">Player</th>
                                <th className="py-2 pr-4" scope="col">Placement</th>
                                <th className="py-2 text-right" scope="col">Points per player</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {division.rows.map((row, rowIndex) => (
                                <tr key={rowIndex}>
                                    <th className="py-2 pr-4 font-normal text-slate-900" scope="row">{row.players.join(', ')}</th>
                                    <td className="py-2 pr-4">{row.position}</td>
                                    <td className="py-2 text-right tabular-nums">{pointsFormat.format(row.points)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ))}
        </section>
    );
}

export default function PublicNativeEventResults({ event, competition }) {
    const sapaTier = event.sapa_status?.trim().toLowerCase();
    return (
        <>
            <section aria-labelledby="native-results-heading" className="rounded-2xl border border-gray-100 bg-white px-6 py-4 shadow-sm">
                <h2 id="native-results-heading" className="mb-2 text-sm font-semibold text-slate-900">Results</h2>
                {competition.hasDraw ? (
                    <Link to={nativeCompetitionPath(event, 'results')} className="text-sm font-semibold text-slate-900 underline underline-offset-4">
                        View tournament results
                    </Link>
                ) : <p className="text-sm text-slate-600">Results will appear once the organiser publishes the draw.</p>}
            </section>
            {competition.hasDraw && sapaTier && sapaTier !== 'none' && <PublishedPoints eventId={event.id} />}
        </>
    );
}
