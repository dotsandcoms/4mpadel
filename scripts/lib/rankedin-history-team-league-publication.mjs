import { done, fingerprint, label, numericId, record } from './rankedin-history-source.mjs';
import { KIT_KAT_LEAGUE_ID, KIT_KAT_POOL_ID, leaguePlayerId } from '../../src/utils/kitKatLeagueData.js';

const league = String(KIT_KAT_LEAGUE_ID);
const pool = String(KIT_KAT_POOL_ID);
const archiveKey = 'published-team-league:' + league + ':' + pool;
const publicText = value => {
    const text = label(value);
    return text?.length <= 200 ? text : undefined;
};
const integer = value => Number.isSafeInteger(value) && value >= 0;
const teamUrl = value => typeof value === 'string'
    ? value.match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?team\/(?:[a-z0-9_-]+\/)?([1-9]\d*)(?:[/?#]|$)/i)?.[1]
    : undefined;

function pastDate(value) {
    const iso = typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/)?.[1];
    const date = iso && new Date(iso + 'T23:59:59+02:00');
    return date && Number.isFinite(+date) && date.toISOString().slice(0, 10) === iso && +date < Date.now() ? iso : null;
}

function projectTeams(input) {
    if (!Array.isArray(input) || input.length !== 8) return null;
    const teams = new Map();
    const paths = new Set();
    for (const team of input) {
        const Id = numericId(team.Id);
        const Name = publicText(team.Name);
        const path = teamUrl(team.TeamUrl);
        if (!Id || !Name || !path || teams.has(Id) || paths.has(path) || !Array.isArray(team.Players) || !team.Players.length) return null;
        const players = new Map();
        for (const row of team.Players) {
            const id = leaguePlayerId(row.Url);
            const name = publicText(row.Name);
            if (!id || !name || players.has(id) || typeof row.IsCaptain !== 'boolean') return null;
            players.set(id, { Name: name, Url: '/en/player/' + id, IsCaptain: row.IsCaptain });
        }
        paths.add(path);
        teams.set(Id, { path, roster: players, row: { Id, Name, Players: [...players.values()] } });
    }
    return teams;
}

function projectStandings(input, teams) {
    if (numericId(input?.poolId) !== pool || input.eventType !== 3 || !Array.isArray(input.scoresViewModels)
        || input.scoresViewModels.length !== teams.size) return null;
    const ids = new Set();
    const standings = [];
    const byPath = new Map([...teams.values()].map(team => [team.path, team.row]));
    for (const standing of input.scoresViewModels) {
        const team = byPath.get(teamUrl(standing.participantUrl));
        const { standing: rank, played, wins, losses, draws, matchPoints } = standing;
        if (!team || ids.has(team.Id) || team.Name !== publicText(standing.participantName)
            || ![rank, played, wins, losses, draws, matchPoints].every(integer) || rank < 1 || rank > teams.size
            || played !== teams.size - 1 || wins + losses + draws !== played) return null;
        ids.add(team.Id);
        standings.push({ ParticipantId: team.Id, ParticipantName: team.Name, Standing: rank, Played: played,
            Wins: wins, Losses: losses, Draws: draws, MatchPoints: matchPoints });
    }
    return standings.sort((first, second) => first.Standing - second.Standing);
}

function projectRounds(section, teams) {
    if (section?.areDrawsPublished !== true || !Array.isArray(section.rounds) || section.rounds.length !== teams.size - 1) return null;
    const rounds = [];
    const all = new Set();
    const pairings = new Set();
    const roundIds = new Set();
    let endDate;
    for (const round of section.rounds) {
        const RoundNumber = round.roundNumber;
        if (!integer(RoundNumber) || RoundNumber < 1 || RoundNumber > teams.size - 1 || roundIds.has(RoundNumber)
            || !Array.isArray(round.matches) || round.matches.length !== teams.size / 2) return null;
        roundIds.add(RoundNumber);
        const seen = new Set();
        const Matches = [];
        for (const fixture of round.matches) {
            const MatchId = numericId(fixture.matchId);
            const sides = [fixture.team1, fixture.team2];
            const teamIds = sides.map(side => numericId(side?.id));
            const pair = [...teamIds].sort().join(':');
            const date = pastDate(fixture.teamLeagueEndDate);
            if (!MatchId || all.has(MatchId) || !date || (endDate && endDate !== date)
                || !fixture.url?.match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?team\/matchresults\/[1-9]\d*(?:[?#].*)?$/i)
                || fixture.url.split(/[?#]/)[0].split('/').at(-1) !== MatchId
                || fixture.showResults !== true || fixture.showCanceledInfoText === true || pairings.has(pair)
                || teamIds[0] === teamIds[1] || !teamIds.every((id, i) => teams.has(id) && !seen.has(id)
                    && teams.get(id).row.Name === publicText(sides[i]?.name) && integer(sides[i]?.result))) return null;
            endDate = date;
            all.add(MatchId);
            pairings.add(pair);
            teamIds.forEach(id => seen.add(id));
            const [Team1, Team2] = sides.map((side, i) => ({ Id: teamIds[i], Name: teams.get(teamIds[i]).row.Name, Result: side.result }));
            const details = fixture.details;
            Matches.push({ MatchId, Team1, Team2, Details: {
                Date: publicText(details?.date), Time: publicText(details?.time), LocationName: publicText(details?.locationName),
            } });
        }
        rounds.push({ RoundNumber, Matches });
    }
    return rounds.sort((a, b) => a.RoundNumber - b.RoundNumber);
}

function projectSide(side, team) {
    const ids = [leaguePlayerId(side?.player1Url), leaguePlayerId(side?.player2Url)];
    const names = [publicText(side?.name), publicText(side?.player2Name)];
    if (!ids.every(id => team.roster.has(id)) || ids[0] === ids[1] || !names.every(Boolean)) return null;
    return { Name: names[0], Player2Name: names[1] };
}

function projectScore(score) {
    const FirstParticipantScore = score?.firstParticipantScore;
    const SecondParticipantScore = score?.secondParticipantScore;
    if (![FirstParticipantScore, SecondParticipantScore].every(integer)
        || !Array.isArray(score.detailedScoring ?? [])) return null;
    const DetailedScoring = (score.detailedScoring ?? []).map(set => ({
        FirstParticipantScore: set?.firstParticipantScore, SecondParticipantScore: set?.secondParticipantScore,
    }));
    return DetailedScoring.every(set => Object.values(set).every(integer))
        ? { FirstParticipantScore, SecondParticipantScore, DetailedScoring } : null;
}

function projectGames(slices, fixture, teams, seen) {
    const section = slices?.[0]?.matches;
    if (!Array.isArray(slices) || slices.length !== 1 || numericId(section?.eventId) !== league || section.eventType !== 3
        || slices[0].settings?.matchesCount !== 4 || !Array.isArray(section.matches) || section.matches.length !== 4) return null;
    const games = [];
    for (const game of section.matches) {
        const Id = numericId(game.id);
        const Challenger = projectSide(game.challenger, teams.get(fixture.Team1.Id));
        const Challenged = projectSide(game.challenged, teams.get(fixture.Team2.Id));
        const MatchResult = game.matchResult;
        const Score = projectScore(MatchResult?.score);
        if (!Id || seen.has(Id) || game.showResult !== true || MatchResult?.isPlayed !== true
            || typeof MatchResult.isFirstParticipantWinner !== 'boolean' || !Score || !Challenger || !Challenged) return null;
        seen.add(Id);
        games.push({ Id, Challenger, Challenged, MatchResult: { IsFirstParticipantWinner: MatchResult.isFirstParticipantWinner, Score } });
    }
    return games;
}

export async function captureTeamLeaguePublication(task, source) {
    const { event_id: id, event_key: key, pool_id: poolId } = task.args;
    const gap = issue => done([], [], 7, issue);
    if (id !== league || poolId !== pool || key !== 'teamleague:' + league) return gap('league_publication_outside_scope');
    const catalogue = await source.get('teamleague/GetPoolsInfoAsync', { id });
    if (catalogue?.arePoolsPublished !== true || catalogue.areDrawsPublished !== true || catalogue.effectiveDrawsPublished !== true
        || catalogue.pools?.length !== 1 || numericId(catalogue.pools[0]?.id) !== pool) return gap('league_publication_unavailable');
    const teams = projectTeams(await source.get('teamleague/GetPoolTeamsAsync', { poolid: pool, language: 'en' }));
    if (!teams) return gap('league_publication_incomplete_roster');
    const boardArgs = { teamleagueId: id, poolid: pool, language: 'en' };
    const board = await source.get('teamleague/GetStandingsSectionAsync', boardArgs);
    const standings = projectStandings(board?.standings, teams);
    const rounds = projectRounds(board?.matchesSectionModel, teams);
    if (!standings || !rounds) return gap('league_publication_incomplete_board');
    const games = {};
    const seen = new Set();
    for (const fixture of rounds.flatMap(round => round.Matches)) {
        const slices = await source.get('teamleague/GetTeamLeagueTeamsMatchesAsync', { teamMatchId: fixture.MatchId, language: 'en' });
        const rows = projectGames(slices, fixture, teams, seen);
        if (!rows) return gap('league_publication_incomplete_games');
        games[fixture.MatchId] = rows;
    }
    const finalBoard = await source.get('teamleague/GetStandingsSectionAsync', boardArgs);
    if (fingerprint([standings, rounds]) !== fingerprint([projectStandings(finalBoard?.standings, teams), projectRounds(finalBoard?.matchesSectionModel, teams)])) {
        return gap('league_publication_changed_during_capture');
    }
    return done([record('event', archiveKey, { publication: {
        version: 1, leagueId: id, poolId, coverage: 'complete-published-season',
        teams: [...teams.values()].map(team => team.row),
        board: { Standings: { ScoresViewModels: standings }, MatchesSectionModel: { Rounds: rounds } },
        games,
    } }, key)], [], 30);
}
