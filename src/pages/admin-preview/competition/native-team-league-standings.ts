export type LeaguePlayer = { id: string; name: string };
export type LeaguePool = { id: string; name: string };
export type LeagueTeam = { id: string; name: string; captainId?: string | null; poolId?: string | null; players: LeaguePlayer[] };
export type LeagueRules = { gamesPerFixture: number; winPoints: number; drawPoints: number; lossPoints: number };
export type LeagueGame = { homePlayerIds: string[]; awayPlayerIds: string[]; sets: [number, number][] };
export type LeagueFixture = {
  id: string; round: number; homeTeamId: string; awayTeamId: string; poolId?: string | null;
  startsAt: string | null; court: string | null; games: LeagueGame[];
};
export type LeagueSeason = {
  eventId: number | string; revision: number; state: 'published' | 'completed' | 'draft';
  pools?: LeaguePool[]; teams: LeagueTeam[]; rules: LeagueRules; fixtures: LeagueFixture[];
};
type GameResult = { winner: 'home' | 'away'; homeSets: number; awaySets: number };
type FixtureResult = {
  winner: 'home' | 'away' | 'draw'; homeGames: number; awayGames: number; homeSets: number; awaySets: number; games: GameResult[];
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const poolId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export function hasVerifiedNativeLeaguePools(value: unknown): boolean {
  if (!object(value) || !Array.isArray(value.teams) || !Array.isArray(value.fixtures)) return false;
  const { pools, teams, fixtures } = value;
  if (pools === undefined || (Array.isArray(pools) && !pools.length)) {
    return [...teams, ...fixtures].every(item => object(item) && item.poolId == null);
  }
  if (!Array.isArray(pools) || pools.length > 32) return false;
  const counts = new Map<string, number>();
  const names = new Set<string>();
  for (const pool of pools) {
    if (!object(pool) || !poolId(pool.id) || counts.has(pool.id) || typeof pool.name !== 'string'
      || !pool.name.trim() || pool.name.trim() !== pool.name || pool.name.length > 120 || names.has(pool.name.toLowerCase())) return false;
    names.add(pool.name.toLowerCase());
    counts.set(pool.id, 0);
  }

  const assignments = new Map<string, string>();
  for (const team of teams) {
    if (!object(team) || typeof team.id !== 'string' || !team.id || assignments.has(team.id) || !poolId(team.poolId)) return false;
    const count = counts.get(team.poolId);
    if (count === undefined) return false;
    counts.set(team.poolId, count + 1);
    assignments.set(team.id, team.poolId);
  }
  const sizes = [...counts.values()];
  if (sizes.some(count => count < 2) || teams.length > 64
    || fixtures.length !== sizes.reduce((pairs, size) => pairs + (size * (size - 1)) / 2, 0)) return false;

  const fixtureIds = new Set<string>();
  const pairs = new Set<string>();
  const rounds = new Set<string>();
  for (const fixture of fixtures) {
    if (!object(fixture) || typeof fixture.id !== 'string' || !fixture.id || fixtureIds.has(fixture.id)
      || typeof fixture.homeTeamId !== 'string' || typeof fixture.awayTeamId !== 'string' || fixture.homeTeamId === fixture.awayTeamId
      || !poolId(fixture.poolId) || assignments.get(fixture.homeTeamId) !== fixture.poolId
      || assignments.get(fixture.awayTeamId) !== fixture.poolId) return false;
    const size = counts.get(fixture.poolId)!;
    if (typeof fixture.round !== 'number' || !Number.isInteger(fixture.round) || fixture.round < 1
      || fixture.round > size - 1 + size % 2) return false;
    const teamIds = [fixture.homeTeamId, fixture.awayTeamId].sort();
    const pair = JSON.stringify(teamIds);
    const roundKeys = teamIds.map(teamId => JSON.stringify([fixture.round, teamId]));
    if (pairs.has(pair) || roundKeys.some(key => rounds.has(key))) return false;
    fixtureIds.add(fixture.id);
    pairs.add(pair);
    roundKeys.forEach(key => rounds.add(key));
  }
  return true;
}

function wholeScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 32767;
}

export function getTeamLeagueGameResult(sets: unknown): GameResult | null {
  if (!Array.isArray(sets) || sets.length < 2 || sets.length > 3) return null;
  let homeSets = 0, awaySets = 0;
  for (const [index, score] of sets.entries()) {
    if (homeSets === 2 || awaySets === 2 || !Array.isArray(score) || score.length !== 2
      || !wholeScore(score[0]) || !wholeScore(score[1])) return null;
    const [home, away] = score;
    const high = Math.max(home, away), low = Math.min(home, away);
    const decidingTiebreak = index === 2 && high >= 10;
    const complete = decidingTiebreak ? high - low === 2 || high === 10 && low <= 8
      : high === 6 && low <= 4 || high === 7 && (low === 5 || low === 6);
    if (!complete) return null;
    if (home > away) homeSets++;
    else awaySets++;
  }
  if (homeSets !== 2 && awaySets !== 2) return null;
  return { winner: homeSets === 2 ? 'home' : 'away', homeSets, awaySets };
}

/** A result is official only when every doubles game has a complete score. */
export function getTeamLeagueFixtureResult(fixture: Pick<LeagueFixture, 'games'> | null | undefined,
  rules: Pick<LeagueRules, 'gamesPerFixture'> | null | undefined): FixtureResult | null {
  const gamesPerFixture = rules?.gamesPerFixture;
  if (typeof gamesPerFixture !== 'number' || !Number.isInteger(gamesPerFixture) || gamesPerFixture < 1 || gamesPerFixture > 32
    || !Array.isArray(fixture?.games) || fixture.games.length !== gamesPerFixture) return null;

  const games: GameResult[] = [];
  for (const game of fixture.games) {
    const result = getTeamLeagueGameResult(game?.sets);
    if (!result) return null;
    games.push(result);
  }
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

function initialStanding(team: LeagueTeam) {
  return {
    teamId: team.id, teamName: team.name, played: 0,
    wins: 0, draws: 0, losses: 0, points: 0, gamesWon: 0, gamesLost: 0, setsWon: 0, setsLost: 0,
  };
}
type Standing = ReturnType<typeof initialStanding>;
type MeasuredStanding = Standing & { gameDifference: number; setDifference: number };

function recordStanding(row: Standing, outcome: 'wins' | 'draws' | 'losses', points: number,
  gamesWon: number, gamesLost: number, setsWon: number, setsLost: number) {
  row.played++;
  row[outcome]++;
  row.points += points;
  row.gamesWon += gamesWon;
  row.gamesLost += gamesLost;
  row.setsWon += setsWon;
  row.setsLost += setsLost;
}

const compareStandings = (a: MeasuredStanding, b: MeasuredStanding) => b.points - a.points
  || b.gameDifference - a.gameDifference || b.setDifference - a.setDifference;

export function buildTeamLeagueStandings(season: Pick<LeagueSeason, 'pools' | 'teams' | 'rules' | 'fixtures'> | null | undefined) {
  if (season?.pools?.length) return [];
  const byTeam = new Map<string, Standing>();
  const teams = Array.isArray(season?.teams) ? season.teams : [];
  for (const team of teams) {
    if (typeof team?.id === 'string' && team.id && !byTeam.has(team.id)) byTeam.set(team.id, initialStanding(team));
  }
  const rules = season?.rules;
  if (rules && [rules.winPoints, rules.drawPoints, rules.lossPoints].every(wholeScore)) {
    const points = { wins: rules.winPoints, draws: rules.drawPoints, losses: rules.lossPoints };
    const counted = new Set<string>();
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

export function buildTeamLeagueStandingsByPool(season: Pick<LeagueSeason, 'pools' | 'teams' | 'rules' | 'fixtures'> | null | undefined) {
  if (!hasVerifiedNativeLeaguePools(season) || !season) return [];
  if (!season.pools?.length) return [{ poolId: null, poolName: null, rows: buildTeamLeagueStandings(season) }];
  return season.pools.map(pool => ({
    poolId: pool.id, poolName: pool.name,
    rows: buildTeamLeagueStandings({ rules: season.rules,
      teams: season.teams.filter(team => team.poolId === pool.id), fixtures: season.fixtures.filter(fixture => fixture.poolId === pool.id) }),
  }));
}
