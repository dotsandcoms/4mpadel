import { resolveSapaMainRanking, sapaPlayerGender } from '../../mobile/src/lib/sapa-main-ranking.ts';
import { formatSapaRankingEdition } from '../utils/sapaRankingEditionDisplay.js';

export default function PublishedSapaMainRanking({ player, editions }) {
    if (!editions) return null;
    const category = sapaPlayerGender(player) || resolveSapaMainRanking(player)?.gender;
    const covered = Object.entries(editions).filter(([key, record]) => record && (record.row || !category || key === category));
    if (!covered.length) return null;

    return <section aria-label="Published SAPA Main standings" className="space-y-3">
        {covered.map(([key, { edition, row }]) => <div key={key} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/5 p-4">
            <div>
                <h4 className="text-sm font-bold text-white">SAPA {key === 'men' ? 'Men' : 'Women'}-Main</h4>
                <time dateTime={edition} className="text-xs text-gray-400">{formatSapaRankingEdition({ source: 'native', edition })}</time>
            </div>
            {row ? <dl className="flex gap-4 text-right">
                <div><dt className="text-xs text-gray-400">Rank</dt><dd className="font-bold text-white">#{row.rank}</dd></div>
                <div><dt className="text-xs text-gray-400">Points</dt><dd className="font-bold text-padel-green">{row.points.toLocaleString('en-ZA')}</dd></div>
            </dl> : <p className="text-sm text-gray-300">No standing in this edition.</p>}
        </div>)}
    </section>;
}
