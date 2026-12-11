import { mergePublishedTournamentResults, readArchivedPlayerHistory, readArchivedPlayerTournamentResults } from '../../mobile/src/lib/player-match-archive.ts';
import { playerCompletedMatchRow, readPlayerCompletedMatches } from '../../mobile/src/lib/player-completed-matches.ts';

export async function readPublicProfileHistory({ client, playerId, rankedinId, loadLegacy, signal, onSavedMatches }) {
    let native = [];
    let historical = [];
    const showSavedMatches = () => {
        if (!signal?.aborted && (native.length || historical.length)) onSavedMatches?.([...native, ...historical]);
    };
    const nativeRead = readPlayerCompletedMatches(client, playerId, signal)
        .then(receipt => {
            native = receipt?.matches.map(playerCompletedMatchRow) ?? [];
            if (native.length) showSavedMatches();
        })
        .catch(() => {});

    const historicalRead = async () => {
        if (!rankedinId) return;
        const archive = await readArchivedPlayerHistory(client, playerId, rankedinId, signal);
        if (signal?.aborted) return;
        if (archive) {
            historical = archive.matches;
            if (historical.length) showSavedMatches();
            return;
        }

        const savedRead = readArchivedPlayerTournamentResults(client, playerId, rankedinId, signal)
            .then(matches => {
                historical = matches;
                if (matches.length) showSavedMatches();
                return matches;
            });
        const legacyRead = loadLegacy ? Promise.resolve().then(loadLegacy).catch(() => []) : [];
        const [saved, legacy] = await Promise.all([savedRead, legacyRead]);
        historical = mergePublishedTournamentResults(Array.isArray(legacy) ? legacy : [], saved);
    };

    await Promise.all([nativeRead, historicalRead()]);
    return signal?.aborted ? [] : [...native, ...historical];
}
