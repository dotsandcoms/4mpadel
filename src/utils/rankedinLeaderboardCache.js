export function rankedinLeaderboardCacheKey(url) {
    return url + '&_4m_cache_version=2';
}

/** Preserve the last good edition if the provider returns empty or damaged rows. */
export function rankedinLeaderboardCacheRows(url, payload, updatedAt) {
    const players = payload?.Payload;
    if (!Array.isArray(players) || !players.length
        || players.some(player => typeof player?.Name !== 'string' || !player.Name.trim())) {
        throw new Error('RankedIn did not return a valid leaderboard.');
    }
    const snapshot = { payload, updated_at: updatedAt };
    return [
        { ...snapshot, url },
        { ...snapshot, url: rankedinLeaderboardCacheKey(url) },
    ];
}
