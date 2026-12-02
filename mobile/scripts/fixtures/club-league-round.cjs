const calendarEvent = {
  id: 614, slug: 'fixture-club-league', rankedin_id: '8821', is_league: true,
  rankedin_url: 'https://www.rankedin.com/en/clubleague/8821/fixture-club-league/standings?unused=1',
};
const entries = (...names) => names.map((name, index) => ({
  id: String(index + 1), name, players: [{ name: name + ' Player', ...(index === 0 ? { providerId: 'R000000001' } : {}) }],
}));
const receipt = {
  source: 'archive', eventId: '614', providerId: '8821', updatedAt: '2026-11-16T11:00:00+00:00',
  publication: {
    version: 1, leagueId: '8821', coverage: 'complete-published-round', title: 'Fixture Club League',
    startsOn: '2026-10-01', endsOn: '2026-10-30', pointsStatus: 'not_linked',
    pools: [
      {
        id: '11', name: 'Atlantic Pool', entries: entries('North', 'South', 'Harbour'),
        standings: [{ entryId: '1', position: 1, wins: 2 }, { entryId: '2', position: 2, wins: 1 }, { entryId: '3', position: 3, draws: 1 }],
        fixtures: [
          { id: '303', homeId: '1', awayId: '2', status: 'played', sets: [{ home: 6, away: 2 }, { home: 7, away: 6 }] },
          { id: '304', homeId: '1', awayId: '3', status: 'played', scoreSummary: { home: 2, away: 1 }, dateLabel: '25 October', court: 'Show Court' },
          { id: '305', homeId: '2', awayId: '3', status: 'unplayed' },
        ],
      },
      {
        id: '12', name: 'Inland Pool', entries: entries('West', 'East'),
        standings: [{ entryId: '2', position: 1 }, { entryId: '1', position: 2 }],
        fixtures: [{ id: '306', homeId: '1', awayId: '2', status: 'unplayed' }],
      },
    ],
  },
};


const nativeId = number => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
function nativePool(index, name, pairs, completed, booked = false) {
  const entries = pairs.map((name, side) => ({
    id: nativeId(index * 10 + side), name, players: [1, 2].map(player => ({
      id: String(index * 100 + side * 10 + player), name: `${name} Player ${player}`,
    })),
  }));
  const standings = entries.map((entry, side) => ({
    entryId: entry.id, position: side + 1, wins: Number(completed && side === 0), losses: Number(completed && side === 1),
    played: Number(completed), setsFor: completed && side === 0 ? 2 : 0, setsAgainst: completed && side === 1 ? 2 : 0,
    gamesFor: completed ? side === 0 ? 12 : 4 : 0, gamesAgainst: completed ? side === 1 ? 12 : 4 : 0,
  }));
  const booking = booked ? { startsAt: '2026-12-08T16:30:00Z', court: 'Main Court', durationMinutes: 90 } : {};
  const result = completed ? { status: 'played', sets: [{ home: 6, away: 2 }, { home: 6, away: 2 }] } : { status: 'unplayed' };
  return {
    id: nativeId(index), name, entries, standings, fixtures: [
      { id: nativeId(100 + index), homeId: entries[0].id, awayId: entries[1].id, ...result, ...booking },
    ],
  };
}
const nativeEvent = { id: 615, is_manual: true, is_league: true };
const nativeReceipt = {
  source: 'native', eventId: '615', revision: 4, promoteCount: 1,
  rounds: [
    { number: 1, state: 'completed', pools: [
      nativePool(21, 'Atlantic Pool', ['North', 'South'], true),
      nativePool(22, 'Inland Pool', ['East', 'West'], true),
    ] },
    { number: 2, state: 'published', pools: [nativePool(23, 'Championship Pool', ['North', 'East'], false, true)] },
  ],
};
module.exports = { calendarEvent, receipt, nativeEvent, nativeReceipt };
