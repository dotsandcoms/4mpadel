const id = (team, player) => 'R' + String(team * 10 + player + 1).padStart(9, '0');
const playerUrl = (team, player) => '/en/player/' + id(team, player) + '/fixture';
const teamPath = team => '/en/team/fixture-' + team + '/' + (900 + team);

export function teamLeagueFixture() {
    const seeds = Array.from({ length: 8 }, (_, index) => index);
    const teams = seeds.map(team => ({
        Id: 300 + team, Name: 'Fixture Team ' + team, TeamUrl: teamPath(team), BillingEmail: 'fixture-private@example.invalid',
        Players: [0, 1].map(player => ({ Name: 'Fixture Player ' + team + '.' + player, Url: playerUrl(team, player), IsCaptain: !player })),
    }));
    const details = {};
    const rounds = [];
    for (let round = 1; round <= 7; round++) {
        const matches = seeds.slice(0, 4).map((team, index) => {
            const away = seeds[7 - index];
            const matchId = 10000 + round * 10 + index;
            const side = n => ({ name: teams[n].Players[0].Name, player1Url: playerUrl(n, 0),
                player2Name: teams[n].Players[1].Name, player2Url: playerUrl(n, 1) });
            details[matchId] = [{ settings: { matchesCount: 4 }, matches: { eventId: 940, eventType: 3, matches:
                Array.from({ length: 4 }, (_, game) => ({ id: matchId * 10 + game, showResult: true,
                    challenger: side(team), challenged: side(away),
                    matchResult: { isPlayed: true, isFirstParticipantWinner: true, score: {
                        firstParticipantScore: 2, secondParticipantScore: 0,
                        detailedScoring: [{ firstParticipantScore: 6, secondParticipantScore: 4 }],
                    } } })) } }];
            return { matchId, showResults: true, url: '/en/team/matchresults/' + matchId, teamLeagueEndDate: '2025-12-01',
                team1: { id: teams[team].Id, name: teams[team].Name, result: 7 },
                team2: { id: teams[away].Id, name: teams[away].Name, result: 0 },
                details: { date: '08/11/2025', time: '08/11/2025 10:00', locationName: 'Fixture Courts', address: 'private fixture address' },
            };
        });
        rounds.push({ roundNumber: round, matches });
        seeds.splice(1, 0, seeds.pop());
    }
    const board = {
        standings: { poolId: 12616, eventType: 3, scoresViewModels: teams.map((team, index) => ({
            participantId: 700 + index, participantName: team.Name, participantUrl: team.TeamUrl, standing: index + 1,
            played: 7, wins: 7 - index, losses: index, draws: 0, matchPoints: 21 - index * 3,
        })) },
        matchesSectionModel: { areDrawsPublished: true, rounds },
    };
    const catalogue = { arePoolsPublished: true, areDrawsPublished: true, effectiveDrawsPublished: true, pools: [{ id: 12616 }] };
    const calls = [];
    const sources = {
        'teamleague/GetPoolsInfoAsync': () => catalogue,
        'teamleague/GetPoolTeamsAsync': () => teams,
        'teamleague/GetStandingsSectionAsync': () => board,
        'teamleague/GetTeamLeagueTeamsMatchesAsync': ({ teamMatchId }) => details[teamMatchId],
    };
    return { boards: board, teams, catalogue, details, calls, source: { async get(route, params) {
        calls.push([route, params]);
        return structuredClone(sources[route](params));
    } } };
}
