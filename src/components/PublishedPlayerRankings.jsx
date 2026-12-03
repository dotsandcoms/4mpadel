import { useState } from 'react';
import { resolveSapaMainRanking, sapaPlayerGender } from '../../mobile/src/lib/sapa-main-ranking.ts';
import { nativeCircuitRankingCategoryFromStoredRanking, NATIVE_CIRCUIT_RANKINGS } from '../../mobile/src/lib/sapa-main-ranking-edition.ts';
import { formatSapaRankingEdition } from '../utils/sapaRankingEditionDisplay.js';
import NativeRankingResultsDialog from './NativeRankingResultsDialog';

function EditionList({ name, standings, onResults }) {
    if (!standings.length) return null;
    return <section aria-label={name} className="space-y-3">
        {standings.map(({ key, label, edition, revision, row }) => <div key={key} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/5 p-4">
            <div>
                <h4 className="text-sm font-bold text-white">{label}</h4>
                <time dateTime={edition} className="text-xs text-gray-400">{formatSapaRankingEdition({ source: 'native', edition })}</time>
            </div>
            {row ? <dl className="flex gap-4 text-right">
                <div><dt className="text-xs text-gray-400">Rank</dt><dd className="font-bold text-white">#{row.rank}</dd></div>
                <div><dt className="text-xs text-gray-400">Points</dt><dd className="font-bold text-padel-green">{row.points.toLocaleString('en-ZA')}</dd></div>
            </dl> : <p className="text-sm text-gray-300">No standing in this edition.</p>}
            {row && revision && onResults && <button type="button" aria-label={`View ${label} results`}
                className="min-h-11 rounded-lg border border-white/15 px-3 text-sm font-semibold text-gray-100 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-padel-green"
                onClick={() => onResults({ edition, name: row.name, categoryLabel: label,
                    scope: { category: key, revision, playerId: row.playerId } })}>View results</button>}
        </div>)}
    </section>;
}

export default function PublishedPlayerRankings({ player, editions, circuitEditions, readOnly = false }) {
    const [results, setResults] = useState(null);
    const category = sapaPlayerGender(player) || resolveSapaMainRanking(player)?.gender;
    const sapa = Object.entries(editions || {}).filter(([key, record]) => record && (record.row || !category || key === category))
        .map(([key, record]) => ({ ...record, key, label: `SAPA ${key === 'men' ? 'Men' : 'Women'}-Main` }));
    const priorCircuits = new Set(Array.isArray(player.rankings) ? player.rankings.map(nativeCircuitRankingCategoryFromStoredRanking) : []);
    const circuits = Object.entries(circuitEditions || {}).filter(([key, record]) => record && (record.row || priorCircuits.has(key)))
        .map(([key, record]) => {
            const { organisation, label } = NATIVE_CIRCUIT_RANKINGS[key];
            return { ...record, key, label: `${organisation} · ${label}` };
        });
    return <>
        <EditionList name="Published SAPA Main standings" standings={sapa} onResults={readOnly ? null : setResults} />
        <EditionList name="Published circuit standings" standings={circuits} onResults={readOnly ? null : setResults} />
        {results && results.scope.playerId === String(player.id) && <NativeRankingResultsDialog {...results} onClose={() => setResults(null)} />}
    </>;
}
