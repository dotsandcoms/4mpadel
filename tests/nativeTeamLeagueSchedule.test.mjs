import assert from 'node:assert/strict';
import test from 'node:test';
import { leagueScheduleRow, planFixtureSchedule, reviewedFixtureSchedule, reviewedTeamLeagueFixtureMove, saveNativeTeamLeague } from '../src/pages/admin-preview/nativeTeamLeague.js';

const event = { start_date: '2035-01-21', end_date: '2035-01-23' };
const season = {
  teams: ['Aces', 'Bulls', 'Cobras', 'Doves'].map((name, index) => ({ name, id: String(index + 1) })),
  fixtures: [
    { id: 'first', round: 1, homeTeamId: '1', awayTeamId: '2' },
    { id: 'second', round: 1, homeTeamId: '3', awayTeamId: '4' },
    { id: 'third', round: 2, homeTeamId: '1', awayTeamId: '3' },
  ],
};
const slots = (bookings, selectedSeason = season) => selectedSeason.fixtures.map((fixture, index) => {
  const [starts, court, duration] = bookings[index];
  return { ...leagueScheduleRow(fixture), starts, court, duration };
});

test('a booking can start when the previous block ends, while overlapping courts or teams are rejected across rounds', () => {
  const adjacent = slots([
    ['2035-01-21T09:00', 'Centre Court', '90'],
    ['2035-01-21T10:30', ' centre court ', '60'],
    ['2035-01-21T11:30', 'Show Court', '45'],
  ]);
  assert.deepEqual(reviewedFixtureSchedule(adjacent, season, event).map(row => row.durationMinutes), [90, 60, 45]);
  const courtOverlap = structuredClone(adjacent);
  courtOverlap[1].starts = '2035-01-21T10:29';
  assert.throws(() => reviewedFixtureSchedule(courtOverlap, season, event), /centre court has overlapping/i);
  const teamOverlap = structuredClone(adjacent);
  teamOverlap[2].starts = '2035-01-21T11:29';
  assert.throws(() => reviewedFixtureSchedule(teamOverlap, season, event), /Cobras has overlapping/);
});

test('existing start-only reservations keep their actual data and still conflict when a new block crosses their start', () => {
  const legacySeason = { ...season, fixtures: [
    { ...season.fixtures[0], startsAt: '2035-01-21T07:00:00.000000Z', court: 'Court A' },
    ...season.fixtures.slice(1),
  ] };
  const bookings = slots([
    ['2035-01-21T09:00', 'Court A', ''],
    ['2035-01-21T08:15', 'Court B', '60'],
    ['', '', ''],
  ], legacySeason);
  assert.deepEqual(reviewedFixtureSchedule(bookings, legacySeason, event)[0], {
    id: 'first', startsAt: '2035-01-21T07:00:00.000000Z', court: 'Court A',
  });
  bookings[1].court = 'Court A';
  assert.throws(() => reviewedFixtureSchedule(bookings, legacySeason, event), /Court A has overlapping/);
  bookings[1].court = 'Court B';
  bookings[0].starts = '2035-01-21T10:00';
  assert.throws(() => reviewedFixtureSchedule(bookings, legacySeason, event), /Enter a duration/);
});

test('autofill reserves complete blocks and protects the event end boundary', () => {
  const pattern = { date: '2035-01-21', time: '22:00', every: '1', minutes: '60', courtNames: 'One' };
  const planned = planFixtureSchedule(season.fixtures, event, pattern);
  assert.deepEqual(planned.map(row => [row.starts, row.duration]), [
    ['2035-01-21T22:00', '60'], ['2035-01-21T23:00', '60'], ['2035-01-22T22:00', '60'],
  ]);
  assert.throws(() => planFixtureSchedule(season.fixtures, event, { ...pattern, time: '22:01' }), /past the end/);
  const endBooking = slots([['2035-01-23T23:30', 'Centre', '30'], ['', '', ''], ['', '', '']]);
  assert.doesNotThrow(() => reviewedFixtureSchedule(endBooking, season, event));
  endBooking[0].duration = '31';
  assert.throws(() => reviewedFixtureSchedule(endBooking, season, event), /within the event dates/);
});

test('a published move sends one exact booking and still accounts for fixtures in every round', () => {
  const saved = { ...season, state: 'published', fixtures: season.fixtures.map((fixture, index) => ({
    ...fixture, games: index === 1 ? [{}] : [], startsAt: `2035-01-21T0${7 + index}:00:00.000000Z`,
    court: 'Court A', durationMinutes: 60,
  })) };
  const booking = { ...leagueScheduleRow(saved.fixtures[0]), starts: '2035-01-21T09:01' };
  assert.throws(() => reviewedTeamLeagueFixtureMove(booking, saved, event), /Court A has overlapping/);
  assert.throws(() => reviewedTeamLeagueFixtureMove({ ...booking, id: 'second' }, saved, event), /unscored/);
  assert.throws(() => reviewedTeamLeagueFixtureMove({ ...booking, id: 'foreign' }, saved, event), /unscored/);
  assert.throws(() => reviewedTeamLeagueFixtureMove(booking, { ...saved, state: 'completed' }, event), /unscored/);
  assert.throws(() => reviewedTeamLeagueFixtureMove(leagueScheduleRow(saved.fixtures[0]), saved, event), /Change the start time/);
  assert.deepEqual(reviewedTeamLeagueFixtureMove({ ...booking, court: 'Court B', duration: '55' }, saved, event), {
    fixtureId: 'first', startsAt: '2035-01-21T07:01:00.000Z', court: 'Court B', durationMinutes: 55,
  });
});

test('the confirmation requires the exact published fixture booking in the returned revision', async () => {
  const fixtureId = '00000000-0000-4000-8000-000000000073';
  const booking = { fixtureId, startsAt: '2035-01-21T07:01:00.000Z', court: 'Court B', durationMinutes: 55 };
  const receipt = { eventId: 71, revision: 5, state: 'published', teams: season.teams,
    rules: { gamesPerFixture: 1, winPoints: 2, drawPoints: 1, lossPoints: 0 },
    fixtures: [{ ...season.fixtures[0], id: fixtureId, startsAt: '2035-01-21T07:01:00.000000Z', court: 'Court B', durationMinutes: 55, games: [] }],
  };
  const context = { actorId: 'host', scopeId: 'all', event: { ...event, id: 71, is_manual: true, is_league: true },
    client: { auth: { getUser: async () => ({ data: { user: { id: 'host' } } }) },
      rpc: async (fn, args) => {
        assert.equal(fn, 'manage_native_team_league');
        assert.deepEqual(args, { p_event: 71, p_expected_revision: 4, p_action: 'move_fixture', p_data: booking });
        return { data: receipt };
      },
    },
  };
  const save = () => saveNativeTeamLeague(context, 4, 'move_fixture', booking, () => {});
  assert.equal(await save(), receipt);
  assert.equal(Object.hasOwn(receipt, 'notifications'), false);

  for (const queued of [0, 1, 3]) {
    receipt.notifications = { fixtureId, queued };
    assert.deepEqual((await save()).notifications, { fixtureId, queued });
  }
  for (const notifications of [null, { queued: 1 }, { fixtureId, queued: '1' }, { fixtureId, queued: -1 },
    { fixtureId, queued: 1.5 }, { fixtureId, queued: Number.MAX_SAFE_INTEGER + 1 },
    { fixtureId: '00000000-0000-4000-8000-000000000074', queued: 1 }]) {
    receipt.notifications = notifications;
    await assert.rejects(save(), /notification receipt could not be verified/);
  }
  receipt.notifications = { fixtureId, queued: 1 };
  receipt.revision = 4;
  await assert.rejects(save(), /notification receipt could not be verified/);
  receipt.revision = 5;
  receipt.fixtures[0].court = 'Different court';
  await assert.rejects(save(), /saved league change could not be verified/);
});
