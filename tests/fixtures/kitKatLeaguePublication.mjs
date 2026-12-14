export function kitKatLeaguePublication() {
    const order = Array.from({ length: 8 }, (_, index) => index);
    const teams = order.map(index => ({
        Id: String(300 + index),
        Name: 'Fixture Team ' + index,
        Players: [0, 1].map(player => ({
            Name: 'Fixture Player ' + index + '.' + player,
            Url: '/en/player/R' + String(index * 10 + player + 1).padStart(9, '0'),
            IsCaptain: player === 0,
        })),
    }));
    const standings = teams.map((team, index) => ({
        ParticipantId: team.Id, ParticipantName: team.Name, Standing: index + 1,
        Played: 7, Wins: 7 - index, Draws: 0, Losses: index, MatchPoints: (7 - index) * 3,
    }));
    const games = {};
    const rounds = Array.from({ length: 7 }, (_, index) => {
        const round = index + 1;
        const matches = order.slice(0, 4).map((home, position) => {
            const away = order[7 - position];
            const matchId = 10000 + round * 10 + position;
            const side = (team, result) => ({ Id: teams[team].Id, Name: teams[team].Name, Result: result });
            const pair = team => ({ Name: teams[team].Players[0].Name, Player2Name: teams[team].Players[1].Name });
            games[matchId] = Array.from({ length: 4 }, (_, game) => ({
                Id: String(matchId * 10 + game),
                Challenger: pair(home),
                Challenged: pair(away),
                MatchResult: {
                    IsFirstParticipantWinner: true,
                    Score: {
                        FirstParticipantScore: 2,
                        SecondParticipantScore: 0,
                        DetailedScoring: [{ FirstParticipantScore: 6, SecondParticipantScore: 4 }],
                    },
                },
            }));
            return {
                MatchId: String(matchId), Team1: side(home, 4), Team2: side(away, 0),
                Details: { Date: '08/06/2026', Time: '08/06/2026 10:00', LocationName: 'Fixture Courts' },
            };
        });
        order.splice(1, 0, order.pop());
        return { RoundNumber: round, Matches: matches };
    });
    return {
        source: 'archive', version: 1, leagueId: '940', poolId: '12616', coverage: 'complete-published-season',
        teams, board: { Standings: { ScoresViewModels: standings }, MatchesSectionModel: { Rounds: rounds } }, games,
    };
}

export const kitKatCalendarEvent = {
    id: 365, slug: 'kit-kat-elite-padel-league', event_name: 'Kit Kat Elite Padel League',
    is_league: true, is_manual: false, is_visible: true, event_status: 'completed',
    rankedin_id: '940', rankedin_url: 'https://www.rankedin.com/en/teamleague/940/kit-kat-elite-padel-league?pool=12616',
    start_date: '2026-04-14', end_date: '2026-06-30', registration_access: 'public', sanction_status: 'approved',
};
