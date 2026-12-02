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
module.exports = { calendarEvent, receipt };
