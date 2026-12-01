import { prepareMatchResult } from './matchResult.js';

export function getTeamLeagueGameResult(sets) {
    if (!Array.isArray(sets) || sets.length < 2 || sets.length > 3) return null;
    const scores = Array.from(sets);
    if (scores.some(games => !Array.isArray(games) || games.length !== 2
        || !Number.isInteger(games[0]) || !Number.isInteger(games[1]))) return null;

    try {
        const matchTiebreak = scores.length === 3 && Math.max(...scores[2]) >= 10;
        const result = prepareMatchResult({ sets: scores.map(games => ({ games })), matchTiebreak });
        const [homeSets, awaySets] = result.summary;
        return { winner: result.winner === 1 ? 'home' : 'away', homeSets, awaySets };
    } catch {
        return null;
    }
}

/** A result is official only when every doubles game has a complete score. */
export function getTeamLeagueFixtureResult(fixture, rules) {
    const gamesPerFixture = rules?.gamesPerFixture;
    if (!Number.isInteger(gamesPerFixture) || gamesPerFixture < 1 || gamesPerFixture > 32
        || !Array.isArray(fixture?.games) || fixture.games.length !== gamesPerFixture) return null;

    const games = Array.from(fixture.games, game => getTeamLeagueGameResult(game?.sets));
    if (games.some(game => !game)) return null;
    const homeGames = games.filter(game => game.winner === 'home').length;
    const awayGames = games.length - homeGames;
    return {
        winner: homeGames === awayGames ? 'draw' : homeGames > awayGames ? 'home' : 'away',
        homeGames, awayGames,
        homeSets: games.reduce((sum, game) => sum + game.homeSets, 0),
        awaySets: games.reduce((sum, game) => sum + game.awaySets, 0),
        games,
    };
}

function initialStanding(team) {
    return {
        teamId: team.id, teamName: team.name, played: 0,
        wins: 0, draws: 0, losses: 0, points: 0, gamesWon: 0, gamesLost: 0, setsWon: 0, setsLost: 0,
    };
}

function recordStanding(row, outcome, points, gamesWon, gamesLost, setsWon, setsLost) {
    row.played++;
    row[outcome]++;
    row.points += points;
    row.gamesWon += gamesWon;
    row.gamesLost += gamesLost;
    row.setsWon += setsWon;
    row.setsLost += setsLost;
}

const compareStandings = (a, b) => b.points - a.points
    || b.gameDifference - a.gameDifference || b.setDifference - a.setDifference;

export function buildTeamLeagueStandings(season) {
    const byTeam = new Map();
    const teams = Array.isArray(season?.teams) ? season.teams : [];
    for (const team of teams) {
        if (typeof team?.id === 'string' && team.id && !byTeam.has(team.id)) byTeam.set(team.id, initialStanding(team));
    }
    const rules = season?.rules;
    const points = { wins: rules?.winPoints, draws: rules?.drawPoints, losses: rules?.lossPoints };
    if (Object.values(points).every(value => Number.isInteger(value) && value >= 0 && value <= 32767)) {
        const counted = new Set();
        const fixtures = Array.isArray(season.fixtures) ? season.fixtures : [];
        for (const fixture of fixtures) {
            if (typeof fixture?.id !== 'string' || !fixture.id || counted.has(fixture.id)) continue;
            const home = byTeam.get(fixture.homeTeamId);
            const away = byTeam.get(fixture.awayTeamId);
            if (!home || !away || home === away) continue;
            const result = getTeamLeagueFixtureResult(fixture, rules);
            if (!result) continue;

            counted.add(fixture.id);
            const homeOutcome = result.winner === 'draw' ? 'draws' : result.winner === 'home' ? 'wins' : 'losses';
            const awayOutcome = result.winner === 'draw' ? 'draws' : result.winner === 'away' ? 'wins' : 'losses';
            recordStanding(home, homeOutcome, points[homeOutcome], result.homeGames, result.awayGames, result.homeSets, result.awaySets);
            recordStanding(away, awayOutcome, points[awayOutcome], result.awayGames, result.homeGames, result.awaySets, result.homeSets);
        }
    }
    const rows = Array.from(byTeam.values(), row => ({
        ...row,
        gameDifference: row.gamesWon - row.gamesLost,
        setDifference: row.setsWon - row.setsLost,
    })).sort(compareStandings);

    // Equal scores keep the saved team order and share a competition position.
    let position = 0;
    return rows.map((row, index) => {
        const sameAsPrevious = index > 0 && compareStandings(rows[index - 1], row) === 0;
        if (!sameAsPrevious) position = index + 1;
        const sameAsNext = index < rows.length - 1 && compareStandings(row, rows[index + 1]) === 0;
        return { ...row, position, tied: sameAsPrevious || sameAsNext };
    });
}
