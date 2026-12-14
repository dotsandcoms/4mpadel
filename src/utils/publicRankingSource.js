import { rankingProviderId } from './sapaRankingEditionDisplay.js';

// Vite embeds this setting in public web builds. Existing deployments keep their fallback.
export const rankedInPublicRankingsEnabled = import.meta.env?.VITE_PUBLIC_RANKEDIN_RANKINGS !== 'false';

export const unpublishedRankingMessage = 'No ranking edition has been published in 4M for this category.';

function homeRankingGender(value) {
    const label = String(value ?? '').toLowerCase();
    if (/\b(women|woman|ladies|lady|female)\b/.test(label)) return 'women';
    if (/\b(men|man|male)\b/.test(label)) return 'men';
    return null;
}

export async function readPublishedHomeRanking(player, readNativePlayer, readSavedEdition) {
    const id = typeof player.id === 'string' || Number.isSafeInteger(player.id) ? String(player.id) : '';
    if (!/^[1-9]\d*$/.test(id)) return null;
    const gender = homeRankingGender(player.gender) || homeRankingGender(player.category);
    const categories = gender ? [gender] : ['men', 'women'];
    const native = await readNativePlayer(id);
    const nativeMatches = categories.map(category => native[category]?.row).filter(Boolean);
    if (nativeMatches.length) {
        const [row] = nativeMatches;
        return nativeMatches.length === 1 && row.playerId === id
            ? { rank_label: String(row.rank), points: row.points, rankingChange: row.change }
            : null;
    }
    const providerId = rankingProviderId(player.rankedin_id);
    if (!providerId) return null;
    const snapshots = await Promise.all(categories.filter(category => !native[category]).map(readSavedEdition));
    const savedMatches = snapshots.flatMap(edition => edition?.rows.filter(row =>
        row.providerId === providerId) ?? []);
    if (savedMatches.length !== 1) return null;
    const [row] = savedMatches;
    return { rank_label: String(row.rank), points: row.points, rankingChange: row.change };
}
