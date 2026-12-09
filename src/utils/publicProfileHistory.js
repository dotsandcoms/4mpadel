import { readArchivedPlayerHistory } from '../../mobile/src/lib/player-match-archive.ts';
import { playerCompletedMatchRow, readPlayerCompletedMatches } from '../../mobile/src/lib/player-completed-matches.ts';

export async function readPublicProfileHistory({ client, playerId, rankedinId, loadLegacy, signal, onNative }) {
    const native = readPlayerCompletedMatches(client, playerId, signal)
        .then(receipt => {
            const results = receipt?.matches.map(playerCompletedMatchRow) ?? [];
            if (!signal?.aborted && results.length) onNative?.(results);
            return results;
        })
        .catch(() => []);
    const historical = rankedinId ? readArchivedPlayerHistory(client, playerId, rankedinId, signal)
        .then(archive => archive?.matches ?? (signal?.aborted ? [] : loadLegacy()))
        .catch(() => []) : [];
    const [results, history] = await Promise.all([native, historical]);
    return signal?.aborted ? [] : [...results, ...(history ?? [])];
}
