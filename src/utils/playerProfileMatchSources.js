import { readArchivedPlayerHistory } from '../../mobile/src/lib/player-match-archive.ts';

export function profileMatchOutcome(match, archived) {
    const info = match.Info || {};
    if (typeof info.IsWinner === 'boolean' || archived) return info.IsWinner;
    return info.Challenger?.IsWinner;
}

export async function loadProfilePastMatches({ client, playerId, rankedinId, getPlayerMatches, onArchive, signal, take }) {
    if (!rankedinId) return { matches: [], archived: false };
    const archive = await readArchivedPlayerHistory(client, playerId, rankedinId, signal, take);
    if (signal?.aborted) return { matches: [], archived: false };
    if (archive) {
        onArchive?.(archive.matches);
        return { matches: archive.matches, archived: true };
    }
    return { matches: await getPlayerMatches(rankedinId, true, take, signal) || [], archived: false };
}

export async function loadProfileMatchSources({ client, playerId, rankedinId, getPlayerMatches, getPlayerEvents, onArchive, signal }) {
    if (!rankedinId) return { upcoming: [], history: [], events: [], archived: false };
    const [upcoming, past, events] = await Promise.all([
        Promise.resolve().then(() => getPlayerMatches(rankedinId, false, undefined, signal)).catch(() => []),
        loadProfilePastMatches({ client, playerId, rankedinId, getPlayerMatches, onArchive, signal }),
        getPlayerEvents ? Promise.resolve().then(() => getPlayerEvents(rankedinId, signal)).catch(() => []) : [],
    ]);
    return { upcoming: upcoming || [], history: past.matches, events: events || [], archived: past.archived };
}
