export const KIT_KAT_LEAGUE_ID = 940;
export const KIT_KAT_POOL_ID = 12616;

export function leaguePlayerId(url) {
    const path = typeof url === 'string' && url.match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i);
    return path?.[1]?.toUpperCase() || null;
}

export async function readKitKatSeason(client) {
    try {
        const { data, error } = await client.rpc('get_public_team_league_season', {
            p_league: KIT_KAT_LEAGUE_ID, p_pool: KIT_KAT_POOL_ID,
        });
        if (error || data?.source !== 'archive' || data.leagueId !== String(KIT_KAT_LEAGUE_ID)
            || data.poolId !== String(KIT_KAT_POOL_ID) || data.coverage !== 'complete-published-season'
            || !Array.isArray(data.teams) || data.teams.length !== 8 || data.board?.Standings?.ScoresViewModels?.length !== 8
            || data.board?.MatchesSectionModel?.Rounds?.length !== 7 || !data.games) return null;
        const fixtures = data.board.MatchesSectionModel.Rounds.flatMap(round => round.Matches);
        const ids = new Set(fixtures.map(match => String(match.MatchId)));
        if (fixtures.length !== 28 || ids.size !== 28 || Object.keys(data.games).length !== ids.size
            || ![...ids].every(id => Array.isArray(data.games[id]) && data.games[id].length === 4)) return null;
        return data;
    } catch {
        return null;
    }
}
