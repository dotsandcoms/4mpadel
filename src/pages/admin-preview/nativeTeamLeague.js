import { getTeamLeagueGameResult } from '../../utils/nativeTeamLeagueStandings.js';
import { localDay, localTime } from './tournament/utils/tournament/scheduling.js';

export const leagueRuleFields = [
  ['gamesPerFixture', 'Doubles games per fixture', 1, 32],
  ['winPoints', 'Points for a win', 0, 32767],
  ['drawPoints', 'Points for a draw', 0, 32767],
  ['lossPoints', 'Points for a loss', 0, 32767],
];

const playerId = value => /^[1-9][0-9]*$/.test(String(value))
  && (typeof value !== 'number' || Number.isSafeInteger(value));
const leagueStates = ['draft', 'published', 'completed'];
const writeState = { save_setup: 'draft', generate: 'draft', reset: 'draft', save_schedule: 'draft', publish: 'published', save_result: 'published', complete: 'completed' };
const exactFields = (items, fields) => items.map(item => fields.map(key => item[key]));
const equal = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const fullStamp = value => value?.replace(/\.(\d{3})Z$/, (_, milliseconds) => `.${milliseconds}000Z`) ?? null;

async function verifyActor({ client, actorId, event, scopeId, signal, isCurrent = () => true }) {
  const assertCurrent = () => {
    if (signal?.aborted || !isCurrent()) throw new Error('This event workspace changed. Reopen the league.');
  };
  assertCurrent();
  if (!actorId || !event.is_manual || !event.is_league || event.is_weekly || event.is_quick_event || event.event_status === 'cancelled'
      || !playerId(event.id)
      || (scopeId !== 'all' && (!event.organisation_id || scopeId !== `org:${event.organisation_id}`))) {
    throw new Error('Choose a team league in your authorised workspace.');
  }
  const { data, error } = await client.auth.getUser();
  assertCurrent();
  if (error || data?.user?.id !== actorId) throw new Error('Your signed-in account changed. Reopen the league.');
  return assertCurrent;
}

function confirmSeason(data, event) {
  if (String(data?.eventId) !== String(event.id) || !Number.isInteger(data.revision) || data.revision < 0
      || !leagueStates.includes(data.state) || !Array.isArray(data.teams) || !Array.isArray(data.fixtures)
      || !leagueRuleFields.every(([key, , min, max]) => Number.isInteger(data.rules?.[key])
        && data.rules[key] >= min && data.rules[key] <= max)) {
    throw new Error('The saved team league could not be verified.');
  }
  return data;
}

function matchesUnchangedSeason(season, action, payload) {
  switch (action) {
    case 'save_setup': {
      const teams = items => items.map(team => [team.id, team.name, team.captainId, team.players.map(player => player.id)]);
      return equal(teams(season.teams), teams(payload.teams))
        && leagueRuleFields.every(([key]) => season.rules[key] === payload.rules[key]);
    }
    case 'reset': return season.fixtures.length === 0;
    case 'save_schedule': {
      const schedule = fixtures => fixtures.map(row => [row.id, fullStamp(row.startsAt), row.court]);
      return equal(schedule(season.fixtures), schedule(payload.fixtures));
    }
    case 'save_result': {
      const fixture = season.fixtures.find(row => row.id === payload.fixtureId);
      const fields = ['homePlayerIds', 'awayPlayerIds', 'sets'];
      return fixture && equal(exactFields(fixture.games, fields), exactFields(payload.games, fields));
    }
    default: return false;
  }
}

export async function loadNativeTeamLeague(context) {
  const check = await verifyActor(context);
  const { client, event, signal } = context;
  const { data, error } = await client.rpc('get_native_team_league', { p_event: event.id }).abortSignal(signal);
  check();
  if (error) throw new Error(error.message || 'The team league could not be loaded.');
  return confirmSeason(data, event);
}

function confirmCaptainProposal(proposal, roster, gamesPerFixture) {
  if (proposal === null) return null;
  if (!Number.isInteger(proposal?.revision) || proposal.revision < 1 || !Array.isArray(proposal.pairs)
      || proposal.pairs.length !== gamesPerFixture || proposal.pairs.some(pair => !Array.isArray(pair) || pair.length !== 2
        || pair[0] === pair[1] || pair.some(id => typeof id !== 'string' || !roster.has(id)))) {
    throw new Error('The captain lineups could not be verified for this fixture.');
  }
  return { revision: proposal.revision, pairs: proposal.pairs };
}

export async function loadFixtureCaptainLineups(context, season, fixtureId) {
  const { client, event, signal } = context;
  const fixture = season.fixtures.find(row => row.id === fixtureId);
  if (!fixture?.id || season.state !== 'published' || String(season.eventId) !== String(event.id)) {
    throw new Error('Choose a published fixture in this league.');
  }
  const check = await verifyActor(context);
  const { data, error } = await client.rpc('get_native_team_league_fixture_lineups', {
    p_event: event.id, p_fixture: fixtureId,
  }).abortSignal(signal);
  check();
  if (['PGRST202', '42883'].includes(error?.code)) return null;
  if (error) throw new Error('Captain lineups could not be loaded.');
  if (String(data?.eventId) !== String(event.id) || data.fixtureId !== fixtureId) {
    throw new Error('The captain lineups could not be verified for this fixture.');
  }
  return Object.fromEntries(['home', 'away'].map(side => {
    const team = season.teams.find(row => row.id === fixture[`${side}TeamId`]);
    const roster = new Set(team?.players.map(player => player.id));
    return [side, confirmCaptainProposal(data[side], roster, season.rules.gamesPerFixture)];
  }));
}

export async function saveNativeTeamLeague(context, revision, action, payload, onAttempt) {
  const check = await verifyActor(context);
  onAttempt();
  const { data, error } = await context.client.rpc('manage_native_team_league', {
    p_event: context.event.id, p_expected_revision: revision, p_action: action, p_data: payload,
  });
  check();
  if (error) throw new Error(error.message || 'The league change could not be confirmed.');
  const saved = confirmSeason(data, context.event);
  if (saved.state !== writeState[action] || (saved.revision !== revision + 1
      && !(saved.revision === revision && matchesUnchangedSeason(saved, action, payload)))) {
    throw new Error('The saved league change could not be verified.');
  }
  return saved;
}

export async function findTeamLeaguePlayers(context, input, signal, excluded) {
  const check = await verifyActor({ ...context, signal });
  const query = input.trim();
  const args = playerId(query) ? { p_ids: [query] } : { p_search: query };
  const { data, error } = await context.client.rpc('find_registration_partner', args).abortSignal(signal);
  check();
  if (error) throw new Error('Player search failed. Please try again.');
  const matching = (data || []).filter(row => playerId(row.id) && !excluded.has(String(row.id)));
  if (!matching.length) return [];
  const { data: approved, error: directoryError } = await context.client.from('players_public').select('id,name')
    .eq('approved', true).eq('account_type', 'player').in('id', matching.map(row => row.id)).abortSignal(signal);
  check();
  if (directoryError) throw new Error('Player eligibility could not be confirmed. Please try again.');
  const names = new Map((approved || []).filter(row => row.name?.trim()).map(row => [String(row.id), row.name]));
  return matching.filter(row => names.has(String(row.id))).map(row => ({ ...row, name: names.get(String(row.id)) }))
    .sort((first, second) => first.name.localeCompare(second.name)).slice(0, 12);
}

export function reviewedSetup(teams, rules) {
  if (teams.length < 2 || teams.length > 64) throw new Error('Set up between 2 and 64 teams.');
  const checkedRules = {};
  for (const [key, label, min, max] of leagueRuleFields) {
    const value = Number(rules[key]);
    if (String(rules[key]).trim() === '' || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
    }
    checkedRules[key] = value;
  }
  const names = new Set(), assigned = new Set();
  const checkedTeams = teams.map(team => {
    const name = team.name.trim();
    if (!name || name.length > 120) throw new Error('Give each team a name of 1–120 characters.');
    if (names.has(name.toLowerCase())) throw new Error('Use a different name for each team.');
    names.add(name.toLowerCase());
    if (team.players.length < 2 || team.players.length > 64) throw new Error(`Add between 2 and 64 players to ${name}.`);
    if (!team.players.some(player => player.id === team.captainId)) throw new Error(`Choose a captain for ${name}.`);
    const players = team.players.map(player => {
      if (!playerId(player.id) || assigned.has(player.id)) throw new Error('Each player can belong to one team.');
      assigned.add(player.id);
      return { id: player.id, name: player.name };
    });
    return { id: team.id, name, players, captainId: team.captainId };
  });
  return { teams: checkedTeams, rules: checkedRules };
}

export const leagueScheduleRow = ({ id, startsAt, court }) => ({
  id, startsAt, starts: startsAt ? `${localDay(startsAt)}T${localTime(startsAt)}` : '', court: court ?? '',
});

export function reviewedFixtureSchedule(rows) {
  return rows.map(({ id, startsAt, starts, court }) => {
    if (!starts && !court.trim()) return { id, startsAt: null, court: null };
    const time = Date.parse(`${starts}+02:00`);
    if (!Number.isFinite(time) || !court.trim() || court.trim().length > 120) {
      throw new Error('For each scheduled fixture, enter both a South Africa start time and a court.');
    }
    const originalTimeMatches = startsAt && starts === leagueScheduleRow({ id, startsAt, court }).starts;
    return { id, startsAt: originalTimeMatches ? startsAt : new Date(time).toISOString(), court: court.trim() };
  });
}

export function planFixtureSchedule(fixtures, event, { date, time, every, minutes, courtNames }) {
  const dayStart = Date.parse(`${date}T${time}+02:00`);
  const courts = courtNames.split(',').map(name => name.trim()).filter(Boolean);
  const step = Number(every), slot = Number(minutes);
  if (!Number.isFinite(dayStart) || !Number.isInteger(step) || step < 1 || step > 365
      || !Number.isInteger(slot) || slot < 1 || slot > 1440 || !courts.length
      || courts.some(name => name.length > 120) || new Set(courts.map(name => name.toLowerCase())).size !== courts.length) {
    throw new Error('Enter a date and time, a whole-number interval, spacing in minutes, and unique court names.');
  }
  const bookedInRound = new Map();
  return fixtures.map(fixture => {
    const index = bookedInRound.get(fixture.round) || 0;
    bookedInRound.set(fixture.round, index + 1);
    const roundStart = dayStart + (fixture.round - 1) * step * 86400000;
    const startsAt = new Date(roundStart + Math.floor(index / courts.length) * slot * 60000).toISOString();
    const day = localDay(startsAt);
    if (day !== localDay(new Date(roundStart).toISOString()) || (event.start_date && day < event.start_date)
        || (event.end_date && day > event.end_date)) {
      throw new Error('The plan extends outside the event dates or past the end of a round’s day. Adjust the dates, spacing or courts.');
    }
    return leagueScheduleRow({ id: fixture.id, startsAt, court: courts[index % courts.length] });
  });
}

export function reviewedLeagueScore(games, home, away) {
  return games.map((game, index) => {
    const number = index + 1;
    for (const [ids, team] of [[game.homePlayerIds, home], [game.awayPlayerIds, away]]) {
      if (new Set(ids).size !== 2 || ids.some(id => !team.players.some(player => player.id === id))) {
        throw new Error(`Choose two different players from each roster for game ${number}.`);
      }
    }
    const sets = game.sets.map(set => set.map(score => String(score).trim() === '' ? NaN : Number(score)));
    if (!getTeamLeagueGameResult(sets)) throw new Error(`Enter a completed best-of-three score for game ${number}.`);
    return { homePlayerIds: game.homePlayerIds, awayPlayerIds: game.awayPlayerIds, sets };
  });
}
