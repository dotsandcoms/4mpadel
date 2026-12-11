import { readSavedPublicPlayerHistory } from '../../mobile/src/lib/saved-player-history.ts';

export async function readPublicProfileHistory({ client, playerId, rankedinId, signal }) {
    const { past, historyCoverage } = await readSavedPublicPlayerHistory(client, playerId, rankedinId, signal);
    return { upcoming: [], history: past, historyCoverage };
}
