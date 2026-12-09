import { getTeamLeagueGameResult } from '../../utils/nativeTeamLeagueStandings.js';
import { verifyNativeLeagueActor } from './nativeTeamLeague.js';
import { safeCsvCell } from './registrationExports.js';

const positiveId = value => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const exact = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const invalidReport = () => new Error('The participation report could not be matched to this completed league. Reload the league and try again.');
const exportLimit = 500;
const columns = [
  'Event ID', 'Season revision', 'Fixture ID', 'Pool ID', 'Pool', 'Round', 'Game', 'Player ID', 'Player',
  'Team ID', 'Team', 'Side', 'Player slot', 'Opponent team ID', 'Opponent team', 'Outcome', 'Set scores (home–away)',
];

function reportScope(context, season) {
  const eventId = String(context.event?.id);
  const gamesPerFixture = season?.rules?.gamesPerFixture;
  if (season?.state !== 'completed' || !positiveId(eventId) || String(season.eventId) !== eventId
    || !Number.isSafeInteger(season.revision) || season.revision < 1
    || !Number.isInteger(gamesPerFixture) || gamesPerFixture < 1 || gamesPerFixture > 32
    || !Array.isArray(season.fixtures) || season.fixtures.length < 1 || season.fixtures.length > 2016
    || !Array.isArray(season.teams)) throw new Error('Open a completed team league to review participation.');
  const fixtureCount = season.fixtures.length;
  if (season.fixtures.some(fixture => typeof fixture?.id !== 'string' || !fixture.id
      || !Array.isArray(fixture.games) || fixture.games.length !== gamesPerFixture)
    || new Set(season.fixtures.map(fixture => fixture.id)).size !== fixtureCount) throw invalidReport();
  const teams = new Map(), playerIds = new Set();
  for (const team of season.teams) {
    if (typeof team?.id !== 'string' || !team.id || teams.has(team.id) || typeof team.name !== 'string' || !team.name.trim()
      || !Array.isArray(team.players)) throw invalidReport();
    const roster = new Map();
    for (const player of team.players) {
      if (!positiveId(player?.id) || playerIds.has(player.id) || typeof player.name !== 'string' || !player.name.trim()) throw invalidReport();
      roster.set(player.id, player);
      playerIds.add(player.id);
    }
    teams.set(team.id, { id: team.id, name: team.name, poolId: team.poolId, roster });
  }
  const pools = new Map((season.pools || []).map(pool => [pool.id, pool.name]));
  return { eventId, seasonRevision: season.revision, gamesPerFixture, fixtureCount, totalGames: fixtureCount * gamesPerFixture, teams, pools };
}

function gameRow(source, fixture, gameNumber, scope) {
  const expected = fixture.games[gameNumber - 1];
  const poolId = fixture.poolId ?? null;
  const home = scope.teams.get(fixture.homeTeamId), away = scope.teams.get(fixture.awayTeamId);
  const result = getTeamLeagueGameResult(expected?.sets);
  if (!source || source.fixtureId !== fixture.id || source.poolId !== poolId || source.round !== fixture.round
    || source.gameNumber !== gameNumber || !Number.isInteger(source.round) || source.round < 1
    || !home || !away || home.id === away.id || (home.poolId ?? null) !== poolId || (away.poolId ?? null) !== poolId
    || (poolId !== null && !scope.pools.has(poolId)) || !result
    || !Array.isArray(source.homePlayerIds) || !Array.isArray(source.awayPlayerIds)
    || !exact(source.homePlayerIds, expected.homePlayerIds) || !exact(source.awayPlayerIds, expected.awayPlayerIds)
    || !exact(source.sets, expected.sets)) throw invalidReport();
  const ids = [...source.homePlayerIds, ...source.awayPlayerIds];
  if (source.homePlayerIds.length !== 2 || source.awayPlayerIds.length !== 2
    || !ids.every(positiveId) || new Set(ids).size !== 4) throw invalidReport();
  const people = (roster, entries) => entries.map(id => {
    const player = roster.get(id);
    if (typeof player?.name !== 'string' || !player.name.trim()) throw invalidReport();
    return { id, name: player.name };
  });
  return {
    fixtureId: fixture.id, poolId, poolName: scope.pools.get(poolId) ?? null, round: source.round, gameNumber,
    homeTeamId: home.id, homeTeamName: home.name, awayTeamId: away.id, awayTeamName: away.name,
    homePlayers: people(home.roster, source.homePlayerIds), awayPlayers: people(away.roster, source.awayPlayerIds),
    sets: expected.sets, winner: result.winner,
  };
}

async function readPage(context, season, scope, offset, limit, signal) {
  const activeSignal = signal ?? context.signal;
  const authority = { ...context, signal: activeSignal };
  const check = await verifyNativeLeagueActor(authority);
  const query = context.client.rpc('get_native_team_league_participation', {
    p_event: scope.eventId, p_expected_revision: scope.seasonRevision, p_offset: offset, p_limit: limit,
  });
  const { data, error } = await (activeSignal && typeof query.abortSignal === 'function' ? query.abortSignal(activeSignal) : query);
  check();
  await verifyNativeLeagueActor(authority);
  if (error?.code === 'PGRST202' || error?.code === '42883') throw new Error('Player participation is unavailable on this version of the league service.');
  if (error?.code === '42501') throw new Error('Your account does not have access to this league’s player participation.');
  if (error?.code === '40001') throw new Error('The league changed. Reload the completed season and try again.');
  if (error) throw new Error('Player participation could not be loaded. Try again.');
  const { eventId, seasonRevision, fixtureCount, gamesPerFixture, totalGames } = scope;
  const expectedRows = Math.min(limit, Math.max(0, totalGames - offset));
  if (!data || String(data.eventId) !== eventId || data.seasonRevision !== seasonRevision || data.fixtureCount !== fixtureCount
    || data.gamesPerFixture !== gamesPerFixture || data.totalGames !== totalGames || data.offset !== offset
    || !Array.isArray(data.games) || data.games.length !== expectedRows) throw invalidReport();
  const rows = Array.from(data.games, (game, index) => {
    const ordinal = offset + index;
    return gameRow(game, season.fixtures[Math.floor(ordinal / gamesPerFixture)], ordinal % gamesPerFixture + 1, scope);
  });
  return { eventId, seasonRevision, fixtureCount, gamesPerFixture, totalGames, offset, rows };
}

export async function loadLeagueParticipationPage(context, season, { offset = 0, limit = 25, signal } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('Choose a valid participation page.');
  }
  return readPage(context, season, reportScope(context, season), offset, limit, signal);
}

export async function exportLeagueParticipationCsv(context, season, { signal } = {}) {
  const scope = reportScope(context, season);
  const csvLine = values => values.map(safeCsvCell).join(',') + '\r\n';
  const parts = ['\uFEFF', csvLine(columns)];
  for (let offset = 0; offset < scope.totalGames; offset += exportLimit) {
    const { rows } = await readPage(context, season, scope, offset, exportLimit, signal);
    for (const row of rows) {
      const result = row.sets.map(([home, away]) => `${home}–${away}`).join(' · ');
      for (const side of ['home', 'away']) {
        const other = side === 'home' ? 'away' : 'home';
        for (const [position, player] of row[`${side}Players`].entries()) {
          parts.push(csvLine([scope.eventId, scope.seasonRevision, row.fixtureId, row.poolId, row.poolName, row.round, row.gameNumber,
            player.id, player.name, row[`${side}TeamId`], row[`${side}TeamName`], side, position + 1,
            row[`${other}TeamId`], row[`${other}TeamName`], row.winner === side ? 'Win' : 'Loss', result]));
        }
      }
    }
  }
  await verifyNativeLeagueActor({ ...context, signal: signal ?? context.signal });
  return { filename: `4m-league-participation-${scope.eventId}-v${scope.seasonRevision}.csv`,
    blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }) };
}
