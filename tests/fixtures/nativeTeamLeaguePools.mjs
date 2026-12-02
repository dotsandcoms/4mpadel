const uuid = (series, member) => `${series}0000000-0000-4000-8000-${String(member).padStart(12, '0')}`;
const pools = ['Pool A', 'Pool B'].map((name, index) => ({ id: uuid(1, index + 1), name }));
const teams = ['Aces', 'Bulls', 'Cobras', 'Doves', 'Eagles'].map((name, index) => ({
    id: uuid(2, index + 1), name, poolId: pools[index < 2 ? 0 : 1].id, captainId: String(2 * index + 1),
    players: [1, 2].map(player => ({ id: String(2 * index + player), name: `${name} player ${player}` })),
}));
const fixtures = [[0, 1, 1], [2, 3, 1], [3, 4, 2], [2, 4, 3]].map(([home, away, round], index) => ({
    id: uuid(3, index + 1), round, homeTeamId: teams[home].id, awayTeamId: teams[away].id, poolId: teams[home].poolId,
    startsAt: `2035-02-0${round}T1${index}:30:00.000000Z`, court: 'Main court',
    games: index < 2 ? [{ homePlayerIds: teams[home].players.map(player => player.id), awayPlayerIds: teams[away].players.map(player => player.id),
        sets: index === 0 ? [[6, 1], [6, 2]] : [[1, 6], [2, 6]] }] : [],
}));

export const pooledSeason = { eventId: '65', revision: 7, state: 'published', pools, teams, fixtures,
    rules: { gamesPerFixture: 1, winPoints: 3, drawPoints: 1, lossPoints: 0 } };
