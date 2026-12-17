/**
 * Computes the persisted group-table values from completed native matches.
 * Ordering follows the agreed tournament convention: match points, head-to-head
 * (for two-way ties), set difference, game difference, games won, then seed.
 */
export const calculateGroupStandings = ({ entries = [], matches = [], matchSets = [], groupId, timedGames = false }) => {
    const groupEntries = entries.filter((entry) => entry.group_id === groupId);
    const rows = new Map(groupEntries.map((entry) => [entry.id, {
        draw_id: entry.draw_id,
        group_id: groupId,
        entry_id: entry.id,
        played: 0,
        won: 0,
        lost: 0,
        sets_for: 0,
        sets_against: 0,
        games_for: 0,
        games_against: 0,
        standings_points: 0,
        position: null,
        requires_manual_resolution: false,
        seed_number: entry.seed_number || 9999,
    }]));
    const completed = matches.filter((match) => (
        match.group_id === groupId
        && ['completed', 'walkover', 'retired'].includes(match.status)
        && match.entry_one_id
        && match.entry_two_id
        && match.winner_entry_id
    ));
    const headToHead = new Map();
    completed.forEach((match) => {
        const one = rows.get(match.entry_one_id);
        const two = rows.get(match.entry_two_id);
        if (!one || !two) return;
        one.played += 1; two.played += 1;
        const winner = rows.get(match.winner_entry_id);
        const loser = rows.get(match.winner_entry_id === match.entry_one_id ? match.entry_two_id : match.entry_one_id);
        winner.won += 1; winner.standings_points += 2; loser.lost += 1;
        headToHead.set(`${match.entry_one_id}:${match.entry_two_id}`, match.winner_entry_id);
        headToHead.set(`${match.entry_two_id}:${match.entry_one_id}`, match.winner_entry_id);
        const scores = matchSets.filter(set => set.match_id === match.id);
        const [oneSets, twoSets] = Array.isArray(match.result_summary)
            ? match.result_summary
            : [
                scores.filter(set => set.entry_one_games > set.entry_two_games).length,
                scores.filter(set => set.entry_two_games > set.entry_one_games).length,
            ];
        one.sets_for += oneSets; two.sets_against += oneSets;
        two.sets_for += twoSets; one.sets_against += twoSets;
        scores.forEach(set => {
            one.games_for += set.entry_one_games; one.games_against += set.entry_two_games;
            two.games_for += set.entry_two_games; two.games_against += set.entry_one_games;
        });
    });
    if (timedGames) {
        // Only a pair still level on wins AND game difference has a direct decider.
        const difference = row => row.games_for - row.games_against;
        const peers = new Map();
        for (const row of rows.values()) {
            const key = row.won + ':' + difference(row);
            if (!peers.has(key)) peers.set(key, []);
            peers.get(key).push(row);
        }
        const ordered = [...peers.values()].sort(([a], [b]) => b.won - a.won || difference(b) - difference(a));
        return ordered.flatMap(group => {
            const [a, b] = group;
            const winner = group.length === 2 && headToHead.get(`${a.entry_id}:${b.entry_id}`);
            if (winner === b?.entry_id) group.reverse();
            if (!winner && group.length > 1) {
                group.sort((x, y) => x.seed_number - y.seed_number);
                for (const row of group) row.requires_manual_resolution = true;
            }
            return group;
        }).map((row, index) => ({ ...row, position: index + 1 }));
    }
    const tiedCounts = new Map();
    for (const row of rows.values()) tiedCounts.set(row.standings_points, (tiedCounts.get(row.standings_points) || 0) + 1);
    const directMatch = (a, b) => tiedCounts.get(a.standings_points) === 2 && headToHead.get(`${a.entry_id}:${b.entry_id}`);
    const sorted = [...rows.values()].sort((a, b) => {
        if (b.standings_points !== a.standings_points) return b.standings_points - a.standings_points;
        const aVsB = directMatch(a, b);
        if (aVsB) return aVsB === a.entry_id ? -1 : 1;
        const aSetDiff = a.sets_for - a.sets_against;
        const bSetDiff = b.sets_for - b.sets_against;
        if (bSetDiff !== aSetDiff) return bSetDiff - aSetDiff;
        const aGameDiff = a.games_for - a.games_against;
        const bGameDiff = b.games_for - b.games_against;
        if (bGameDiff !== aGameDiff) return bGameDiff - aGameDiff;
        if (b.games_for !== a.games_for) return b.games_for - a.games_for;
        return a.seed_number - b.seed_number;
    });
    return sorted.map((row, index) => {
        const prior = sorted[index - 1];
        const tiedWithoutHeadToHead = prior
            && row.standings_points === prior.standings_points
            && row.sets_for - row.sets_against === prior.sets_for - prior.sets_against
            && row.games_for - row.games_against === prior.games_for - prior.games_against
            && row.games_for === prior.games_for
            && !directMatch(row, prior);
        return { ...row, position: index + 1, requires_manual_resolution: Boolean(tiedWithoutHeadToHead) };
    });
};

export const areGroupMatchesComplete = (matches = [], groupId) => {
    const groupMatches = matches.filter((match) => match.group_id === groupId);
    return groupMatches.length > 0 && groupMatches.every((match) => (
        ['completed', 'walkover', 'retired'].includes(match.status)
    ));
};
