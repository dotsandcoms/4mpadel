import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Trophy, X } from 'lucide-react';
import { nativeRankingCountedLabel, nativeRankingTrophies, readNativePlayerRankingResults } from '../../mobile/src/lib/native-player-ranking-results.ts';
import { supabase } from '../supabaseClient';
import { formatSapaRankingEditionDate } from '../utils/sapaRankingEditionDisplay.js';

const points = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 8 });

export default function NativeRankingResultsDialog({ scope, edition, name, categoryLabel, onClose }) {
    const titleId = useId();
    const dialog = useRef(null);
    const [showAll, setShowAll] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [response, setResponse] = useState(null);
    const { category, revision, playerId } = scope;
    const requestKey = `${category}:${revision}:${playerId}:${edition}:${attempt}`;

    useEffect(() => {
        const node = dialog.current;
        const trigger = document.activeElement;
        node.showModal();
        return () => {
            node.close();
            if (trigger?.isConnected) trigger.focus();
        };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        readNativePlayerRankingResults(supabase, { category, revision, playerId }, controller.signal)
            .then(snapshot => {
                if (snapshot && snapshot.edition !== edition) throw new Error('The ranking results did not match this edition.');
                if (!controller.signal.aborted) setResponse({ requestKey, snapshot });
            }).catch(() => {
                if (!controller.signal.aborted) setResponse({ requestKey, error: true });
            });
        return () => controller.abort();
    }, [category, revision, playerId, edition, requestKey]);

    const current = response?.requestKey === requestKey ? response : null;
    const snapshot = current?.snapshot;
    const results = snapshot ? snapshot.results.filter(result => showAll || result.counted) : [];
    const trophies = snapshot ? nativeRankingTrophies(snapshot.results) : [];

    return <dialog ref={dialog} aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); onClose(); }}
        className="m-auto w-[calc(100%_-_1.5rem)] max-w-2xl max-h-[calc(100dvh_-_1.5rem)] overflow-y-auto rounded-2xl border border-white/15 bg-[#141414] p-0 text-white shadow-xl backdrop:bg-black/75">
        <header className="flex justify-between gap-4 border-b border-white/10 p-5 sm:p-6">
            <div className="min-w-0">
                <h2 id={titleId} className="break-words text-xl font-bold text-white">{name} · Ranking results</h2>
                <p className="mt-1 text-sm text-gray-300">{categoryLabel} · <time dateTime={edition}>{formatSapaRankingEditionDate(edition)}</time></p>
            </div>
            <button type="button" aria-label="Close ranking results" onClick={onClose}
                className="grid size-11 shrink-0 place-items-center rounded-xl border border-white/15 text-gray-200 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-padel-green"><X size={18} aria-hidden="true" /></button>
        </header>
        <div className="space-y-5 p-5 sm:p-6">
            {!current && <p role="status" className="text-sm text-gray-300">Loading published results…</p>}
            {current?.error && <div className="space-y-3">
                <p role="alert" className="text-sm text-gray-200">Could not load the published ranking results.</p>
                <button type="button" onClick={() => setAttempt(value => value + 1)} className="min-h-11 rounded-lg border border-white/15 px-4 text-sm font-semibold">Try again</button>
            </div>}
            {current && !current.error && !snapshot && <p className="text-sm text-gray-300">Result breakdown unavailable for this edition.</p>}
            {snapshot && <>
                <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
                    <div><dt className="text-gray-300">Rank</dt><dd className="font-bold tabular-nums">#{snapshot.rank}</dd></div>
                    <div><dt className="text-gray-300">Edition points</dt><dd className="font-bold tabular-nums text-padel-green">{points.format(snapshot.points)}</dd></div>
                    <div><dt className="text-gray-300">Tournament wins in this edition</dt><dd className="flex flex-wrap gap-x-3 gap-y-1">
                        {trophies.length ? trophies.map(({ tier, count }) => <span key={tier} className="inline-flex items-center gap-1.5 font-semibold"><Trophy size={14} aria-hidden="true" />{tier} {count}</span>) : '0'}
                    </dd></div>
                </dl>
                <div role="group" aria-label="Filter ranking results" className="inline-flex flex-wrap gap-1 rounded-xl border border-white/15 p-1">
                    {[nativeRankingCountedLabel(category), 'All results'].map((label, index) => <button key={label} type="button" aria-pressed={showAll === Boolean(index)}
                        onClick={() => setShowAll(Boolean(index))} className={`min-h-10 rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-padel-green ${showAll === Boolean(index) ? 'bg-padel-green text-black' : 'text-gray-200 hover:bg-white/10'}`}>{label}</button>)}
                </div>
                {results.length ? <ul aria-label="Ranking results" className="divide-y divide-white/10 border-t border-white/10">
                    {results.map(result => <li key={`${result.eventId}:${result.divisionId}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-3.5 text-sm">
                        <div className="min-w-0 space-y-1">
                            <Link to={`/calendar/${result.eventId}?tab=results`} onClick={onClose} className="break-words font-semibold text-white underline-offset-4 hover:text-padel-green hover:underline">{result.eventName}</Link>
                            <p className="break-words text-gray-300">{result.division} · <time dateTime={result.date}>{formatSapaRankingEditionDate(result.date)}</time></p>
                        </div>
                        <div className="text-right"><p className="font-semibold tabular-nums text-padel-green">{points.format(result.points)} pts</p>
                            <p className="text-gray-300">Place {result.position}</p>
                            {showAll && result.counted && <p className="text-xs text-gray-300">Counted</p>}
                        </div>
                    </li>)}
                </ul> : <p className="text-sm text-gray-300">{showAll ? 'No results in this edition.' : 'No counted results in this edition.'}</p>}
            </>}
        </div>
    </dialog>;
}
