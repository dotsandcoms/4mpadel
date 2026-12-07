import { getTeamLeagueGameResult, hasVerifiedNativeLeaguePools } from '../../utils/nativeTeamLeagueStandings.js';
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
const writeState = { save_setup: 'draft', generate: 'draft', reset: 'draft', save_schedule: 'draft', publish: 'published', move_fixture: 'published', save_result: 'published', complete: 'completed' };
const exactFields = (items, fields) => items.map(item => fields.map(key => item?.[key]));
const equal = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const fullStamp = value => value?.replace(/\.(\d{3})Z$/, (_, milliseconds) => `.${milliseconds}000Z`) ?? null;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const requestStatuses = ['pending', 'approved', 'declined', 'withdrawn'];
const poolFields = ['id', 'name'];
const scoreGameFields = ['homePlayerIds', 'awayPlayerIds', 'sets'];

function validLeaguePools(season) {
  if (!season.pools?.length || season.state !== 'draft' || season.fixtures.length) return hasVerifiedNativeLeaguePools(season);
  const pools = season.pools;
  if (!Array.isArray(pools) || pools.length > 32 || pools.some(pool => !uuid(pool?.id) || typeof pool.name !== 'string'
      || pool.name !== pool.name.trim() || !pool.name || pool.name.length > 120)) return false;
  const ids = new Set(pools.map(pool => pool.id));
  const names = new Set(pools.map(pool => pool.name.toLowerCase()));
  return ids.size === pools.length && names.size === pools.length
    && season.teams.every(team => team && (team.poolId == null || ids.has(team.poolId)));
}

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

export { verifyActor as verifyNativeLeagueActor };

function confirmSeason(data, event) {
  if (String(data?.eventId) !== String(event.id) || !Number.isInteger(data.revision) || data.revision < 0
      || !leagueStates.includes(data.state) || !Array.isArray(data.teams) || !Array.isArray(data.fixtures)
      || !leagueRuleFields.every(([key, , min, max]) => Number.isInteger(data.rules?.[key])
        && data.rules[key] >= min && data.rules[key] <= max) || !validLeaguePools(data)) {
    throw new Error('The saved team league could not be verified.');
  }
  return data;
}

function matchesUnchangedSeason(season, action, payload) {
  switch (action) {
    case 'save_setup': {
      const teams = items => items.map(team => [team.id, team.name, team.captainId || null, team.poolId ?? null, team.players.map(player => player.id)]);
      return equal(teams(season.teams), teams(payload.teams))
        && equal(exactFields(season.pools || [], poolFields), exactFields(payload.pools || [], poolFields))
        && leagueRuleFields.every(([key]) => season.rules[key] === payload.rules[key]);
    }
    case 'reset': return season.fixtures.length === 0;
    case 'save_schedule': {
      const schedule = fixtures => fixtures.map(row => [row.id, fullStamp(row.startsAt), row.court, row.durationMinutes ?? null]);
      return equal(schedule(season.fixtures), schedule(payload.fixtures));
    }
    case 'move_fixture': {
      const fixture = season.fixtures.find(row => row.id === payload.fixtureId);
      return canMoveTeamLeagueFixture(season, fixture) && sameFixtureBooking(fixture, payload);
    }
    case 'save_result': {
      const fixture = season.fixtures.find(row => row.id === payload.fixtureId);
      return Array.isArray(fixture?.games) && equal(exactFields(fixture.games, scoreGameFields), exactFields(payload.games, scoreGameFields));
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

export const canReviewLeagueSignup = season => season?.state === 'draft' && season.fixtures.length === 0;

function confirmLeagueRegistration(data, event) {
  if (String(data?.eventId) !== String(event.id) || !Number.isInteger(data.seasonRevision) || data.seasonRevision < 0
      || typeof data.open !== 'boolean' || typeof data.configured !== 'boolean' || (data.open && !data.configured)
      || !Array.isArray(data.requests) || new Set(data.requests.map(request => request?.id)).size !== data.requests.length
      || data.requests.some(request => !uuid(request?.id) || !Number.isInteger(request.revision) || request.revision < 1
        || !playerId(request.playerId) || !uuid(request.teamId) || !requestStatuses.includes(request.status)
        || typeof request.name !== 'string' || !request.name.trim() || typeof request.teamName !== 'string' || !request.teamName.trim())) {
    throw new Error('The saved league signups could not be verified for this event.');
  }
  return data;
}

export async function loadLeagueRegistration(context) {
  const check = await verifyActor(context);
  const { client, event, signal } = context;
  const { data, error } = await client.rpc('get_native_team_league_registration', { p_event: event.id }).abortSignal(signal);
  check();
  if (['PGRST202', '42883'].includes(error?.code)) return { supported: false };
  if (error) throw new Error(error.message || 'League signup could not be checked.');
  return { supported: true, data: data === null ? null : confirmLeagueRegistration(data, event) };
}

export async function saveLeagueRegistration(context, season, action, request, onAttempt) {
  const decision = { approve: 'approved', decline: 'declined' }[action];
  const canDecide = request?.status === 'pending' || (action === 'decline' && request?.status === 'approved');
  if (!canReviewLeagueSignup(season) || (decision && !canDecide)
      || (!decision && !['open', 'close'].includes(action))) throw new Error('Choose a current league signup action.');
  const check = await verifyActor(context);
  onAttempt();
  const { client, event } = context;
  const { data, error } = await client.rpc('manage_native_team_league_registration', {
    p_event: event.id, p_expected_revision: season.revision, p_action: action,
    p_request: request?.id ?? null, p_expected_request_revision: request?.revision ?? null,
  });
  check();
  if (error) throw new Error(error.message || 'The league signup change could not be confirmed.');
  const saved = confirmLeagueRegistration(data, event);
  const reviewed = decision && saved.requests.find(row => row.id === request.id);
  if (saved.seasonRevision !== season.revision + 1 || (decision
    ? !reviewed || reviewed.revision !== request.revision + 1 || reviewed.status !== decision
      || String(reviewed.playerId) !== String(request.playerId) || reviewed.teamId !== request.teamId
    : !saved.configured || saved.open !== (action === 'open'))) {
    throw new Error('The reviewed league signup change could not be verified.');
  }
  return saved;
}

export function rebaseLeagueSignupDraft(season, refreshed, localTeams, localRules, localPools) {
  const cleanTeams = localTeams === season.teams;
  const cleanRules = localRules === season.rules;
  const cleanPools = localPools === season.pools;
  if (cleanTeams && cleanRules && cleanPools) return { teams: refreshed.teams, rules: refreshed.rules, pools: refreshed.pools };

  // Rebase roster decisions onto the form without replacing unsaved setup fields.
  const sameSetup = canReviewLeagueSignup(refreshed) && refreshed.teams.length === season.teams.length
    && equal(exactFields(refreshed.pools || [], poolFields), exactFields(season.pools || [], poolFields))
    && leagueRuleFields.every(([key]) => refreshed.rules[key] === season.rules[key]);
  if (!sameSetup) throw new Error('The saved league setup changed. Your unsaved team edits are still here.');
  const rosterChanges = new Map();
  for (const [index, updated] of refreshed.teams.entries()) {
    const original = season.teams[index];
    if (updated.id !== original.id || updated.name !== original.name || updated.captainId !== original.captainId
        || (updated.poolId ?? null) !== (original.poolId ?? null)) {
      throw new Error('The saved league setup changed. Your unsaved team edits are still here.');
    }
    const originalIds = new Set(original.players.map(player => player.id));
    const updatedIds = new Set(updated.players.map(player => player.id));
    const added = updated.players.filter(player => !originalIds.has(player.id));
    const removed = new Set(original.players.filter(player => !updatedIds.has(player.id)).map(player => player.id));
    if (added.length || removed.size) rosterChanges.set(updated.id, { added, removed });
  }
  if (!cleanTeams) {
    for (const [teamId, { added }] of rosterChanges) {
      if (!added.length) continue;
      if (!localTeams.some(team => team.id === teamId)) {
        throw new Error('Signup added a player to a team you removed in this draft. Restore that team or discard the unsaved edits before refreshing.');
      }
      if (localTeams.some(team => team.id !== teamId && team.players.some(player => added.some(member => member.id === player.id)))) {
        throw new Error('Signup added a player you placed on a different team. Update your draft placement before refreshing.');
      }
    }
  }
  const rebasedTeams = cleanTeams ? refreshed.teams : localTeams.map(team => {
    const change = rosterChanges.get(team.id);
    if (!change) return team;
    if (change.removed.has(team.captainId)) throw new Error('Signup changed the roster of your draft captain. Choose another captain before refreshing.');
    const kept = team.players.filter(player => !change.removed.has(player.id));
    const added = change.added.filter(player => !kept.some(local => local.id === player.id));
    return { ...team, players: [...kept, ...added] };
  });
  return { teams: rebasedTeams, rules: cleanRules ? refreshed.rules : localRules, pools: cleanPools ? refreshed.pools : localPools };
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

function requirePublishedScoreReview(event, season) {
  if (season.state !== 'published' || String(season.eventId) !== String(event.id)) {
    throw new Error('Choose a published team league in this event.');
  }
}

function validScoreReport(report, fixture, season) {
  if (!uuid(report?.id) || !uuid(report.fixtureId) || !uuid(report.teamId) || !Number.isSafeInteger(report.revision) || report.revision < 1
      || report.status !== 'pending' || typeof report.playerName !== 'string' || !report.playerName.trim()
      || !fixture || !Array.isArray(fixture.games) || fixture.games.length !== 0
      || ![fixture.homeTeamId, fixture.awayTeamId].includes(report.teamId)
      || !Array.isArray(report.games) || report.games.length !== season.rules.gamesPerFixture) return false;

  const [home, away] = [fixture.homeTeamId, fixture.awayTeamId].map(teamId =>
    new Set(season.teams.find(team => team.id === teamId)?.players.map(player => player.id)));
  const isPair = (ids, roster) => Array.isArray(ids) && ids.length === 2 && ids[0] !== ids[1]
    && ids.every(id => roster.has(id));
  return report.games.every(game => isPair(game?.homePlayerIds, home) && isPair(game.awayPlayerIds, away)
    && getTeamLeagueGameResult(game.sets));
}

export async function loadNativeTeamLeagueScoreSubmissions(context, season) {
  const { client, event, signal } = context;
  requirePublishedScoreReview(event, season);
  const check = await verifyActor(context);
  const { data, error } = await client.rpc('get_native_team_league_score_submissions', { p_event: event.id }).abortSignal(signal);
  check();
  if (['PGRST202', '42883'].includes(error?.code)) return null;
  if (error) throw new Error('Captain score reports could not be loaded.');
  if (data?.eventId !== String(event.id) || !Number.isSafeInteger(data.revision) || data.revision < 0 || !Array.isArray(data.submissions)) {
    throw new Error('Captain score reports could not be verified for this event.');
  }
  if (data.revision !== season.revision) {
    throw new Error('The saved league changed. Refresh it to review current reports.', { cause: 'league-revision' });
  }
  const fixtures = new Map(season.fixtures.map(fixture => [fixture.id, fixture]));
  if (new Set(data.submissions.map(report => report?.id)).size !== data.submissions.length
      || !data.submissions.every(report => validScoreReport(report, fixtures.get(report?.fixtureId), season))) {
    throw new Error('Captain score reports could not be verified for this event.');
  }
  return data.submissions;
}

export async function reviewNativeTeamLeagueScoreSubmission(context, season, report, decision, onAttempt) {
  const { client, event } = context;
  requirePublishedScoreReview(event, season);
  const fixture = season.fixtures.find(row => row.id === report?.fixtureId);
  const approving = decision === 'approve';
  if ((!approving && decision !== 'decline') || !validScoreReport(report, fixture, season)) {
    throw new Error('Choose a current captain score report.');
  }
  const check = await verifyActor(context);
  onAttempt();
  const { data, error } = await client.rpc('review_native_team_league_score_submission', {
    p_event: event.id, p_submission: report.id, p_expected_revision: report.revision,
    p_expected_season_revision: season.revision, p_decision: decision,
  });
  check();
  if (error) throw new Error(error.code === '40001' ? 'This report or fixture changed.' : 'The score report decision could not be confirmed.');
  const expectedRevision = season.revision + (approving ? 1 : 0);
  const submission = data?.submission;
  const saved = confirmSeason(data?.season, event);
  const savedFixture = saved.fixtures.find(row => row.id === fixture.id);
  if (data?.eventId !== String(event.id) || data.seasonRevision !== expectedRevision || saved.revision !== expectedRevision
      || saved.state !== 'published' || savedFixture?.homeTeamId !== fixture.homeTeamId || savedFixture?.awayTeamId !== fixture.awayTeamId
      || submission?.id !== report.id || submission.fixtureId !== report.fixtureId || submission.teamId !== report.teamId
      || submission.revision !== report.revision + 1 || submission.status !== (approving ? 'approved' : 'declined')
      || !Array.isArray(submission.games) || !equal(exactFields(submission.games, scoreGameFields), exactFields(report.games, scoreGameFields))
      || !matchesUnchangedSeason(saved, 'save_result', { fixtureId: fixture.id, games: approving ? report.games : fixture.games })) {
    throw new Error('The score report decision could not be verified.');
  }
  return { season: saved, approved: approving };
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
  const verifyPayload = ['save_schedule', 'move_fixture'].includes(action) || (action === 'save_setup' && Object.hasOwn(payload, 'pools'));
  if (saved.state !== writeState[action] || (action === 'save_setup' && verifyPayload && !Object.hasOwn(saved, 'pools'))
      || (verifyPayload && !matchesUnchangedSeason(saved, action, payload))
      || (saved.revision !== revision + 1
      && !(saved.revision === revision && matchesUnchangedSeason(saved, action, payload)))) {
    throw new Error('The saved league change could not be verified.');
  }
  if (action === 'move_fixture' && Object.hasOwn(saved, 'notifications')) {
    const { notifications } = saved;
    if (saved.revision !== revision + 1 || !uuid(notifications?.fixtureId) || notifications.fixtureId !== payload.fixtureId
        || !Number.isSafeInteger(notifications.queued) || notifications.queued < 0) {
      throw new Error('The player notification receipt could not be verified.');
    }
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

export function reviewedSetup(teams, rules, pools) {
  if (teams.length < 2 || teams.length > 64) throw new Error('Set up between 2 and 64 teams.');
  const checkedRules = {};
  for (const [key, label, min, max] of leagueRuleFields) {
    const value = Number(rules[key]);
    if (String(rules[key]).trim() === '' || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
    }
    checkedRules[key] = value;
  }
  const poolIds = new Set(), poolNames = new Set();
  if (pools?.length > 32) throw new Error('Use up to 32 pools.');
  const checkedPools = pools?.map(pool => {
    const name = pool.name.trim();
    if (!uuid(pool.id) || poolIds.has(pool.id) || !name || name.length > 120 || poolNames.has(name.toLowerCase())) {
      throw new Error('Give each pool a unique name of 1–120 characters.');
    }
    poolIds.add(pool.id);
    poolNames.add(name.toLowerCase());
    return { id: pool.id, name };
  });
  const names = new Set(), assigned = new Set();
  const checkedTeams = teams.map(team => {
    const name = team.name.trim();
    if (!name || name.length > 120) throw new Error('Give each team a name of 1–120 characters.');
    if (names.has(name.toLowerCase())) throw new Error('Use a different name for each team.');
    names.add(name.toLowerCase());
    if (team.players.length > 64) throw new Error(`Add up to 64 players to ${name}.`);
    const captainId = team.captainId || null;
    if (captainId && !team.players.some(player => player.id === captainId)) throw new Error(`Choose a captain from the ${name} roster.`);
    const players = team.players.map(player => {
      if (!playerId(player.id) || assigned.has(player.id)) throw new Error('Each player can belong to one team.');
      assigned.add(player.id);
      return { id: player.id, name: player.name };
    });
    if (poolIds.size && team.poolId != null && !poolIds.has(team.poolId)) throw new Error(`Choose a league pool for ${name}.`);
    return { id: team.id, name, players, captainId, ...(poolIds.size ? { poolId: team.poolId ?? null } : {}) };
  });
  return { teams: checkedTeams, rules: checkedRules, ...(checkedPools ? { pools: checkedPools } : {}) };
}

export function leagueFixtureReadiness(teams, pools) {
  return teams.map(team => ({
    team,
    missingPlayers: Math.max(0, 2 - team.players.length),
    missingCaptain: !team.captainId || !team.players.some(player => player.id === team.captainId),
    missingPool: Boolean(pools?.length && !pools.some(pool => pool.id === team.poolId)),
  })).filter(item => item.missingPlayers || item.missingCaptain || item.missingPool);
}

export const leagueScheduleRow = ({ id, startsAt, court, durationMinutes }) => ({
  id, startsAt, starts: startsAt ? `${localDay(startsAt)}T${localTime(startsAt)}` : '',
  court: court ?? '', duration: durationMinutes == null ? '' : String(durationMinutes),
});

export function reviewedFixtureSchedule(rows, season, event) {
  const saved = new Map(season.fixtures.map(fixture => [fixture.id, fixture]));
  const teams = new Map(season.teams.map(team => [team.id, team.name]));
  const endDate = event.end_date ? Date.parse(`${event.end_date}T00:00+02:00`) + 86400000 : Infinity;
  const schedule = rows.map(({ id, startsAt, starts, court, duration }) => {
    if (!starts && !court.trim()) return { id, startsAt: null, court: null };
    const time = Date.parse(`${starts}+02:00`);
    if (!Number.isFinite(time) || !court.trim() || court.trim().length > 120) {
      throw new Error('For each scheduled fixture, enter both a South Africa start time and a court.');
    }
    const originalTimeMatches = startsAt && starts === leagueScheduleRow({ id, startsAt, court }).starts;
    const original = saved.get(id);
    const stamp = originalTimeMatches ? startsAt : new Date(time).toISOString();
    const legacyBooking = fullStamp(stamp) === fullStamp(original?.startsAt) && original?.durationMinutes == null && court.trim() === original?.court;
    const minutes = Number(duration);
    if ((!legacyBooking || duration) && (!/^\d+$/.test(duration) || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
      throw new Error('Enter a duration of 1–1440 minutes for each new or changed court booking.');
    }
    const day = localDay(stamp);
    if ((event.start_date && day < event.start_date) || (event.end_date && day > event.end_date)
      || Date.parse(stamp) + minutes * 60000 > endDate) throw new Error('Keep each fixture’s entire booking within the event dates.');
    return { id, startsAt: stamp, court: court.trim(), ...(duration ? { durationMinutes: minutes } : {}) };
  });
  const resources = new Map();
  const booked = schedule.filter(row => row.startsAt).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  for (const row of booked) {
    const starts = Date.parse(row.startsAt);
    const ends = starts + (row.durationMinutes || 0) * 60000;
    const { homeTeamId, awayTeamId } = saved.get(row.id);
    const bookingResources = [[`court:${row.court.toLowerCase()}`, row.court],
      [`team:${homeTeamId}`, teams.get(homeTeamId)], [`team:${awayTeamId}`, teams.get(awayTeamId)]];
    for (const [key, name] of bookingResources) {
      const previous = resources.get(key);
      if (previous && (starts === previous.starts || starts < previous.ends)) {
        throw new Error(`${name} has overlapping fixture bookings. Change the time, duration or court before saving.`);
      }
      resources.set(key, { starts, ends });
    }
  }
  return schedule;
}

export function canMoveTeamLeagueFixture(season, fixture) {
  return season.state === 'published' && Array.isArray(fixture?.games) && fixture.games.length === 0;
}

function sameFixtureBooking(first, second) {
  return fullStamp(first.startsAt) === fullStamp(second.startsAt)
    && first.court === second.court && first.durationMinutes === second.durationMinutes;
}

export function reviewedTeamLeagueFixtureMove(booking, season, event) {
  const fixture = season.fixtures.find(row => row.id === booking.id);
  if (!canMoveTeamLeagueFixture(season, fixture)) throw new Error('Choose an unscored fixture in the published league.');
  const rows = season.fixtures.map(row => row.id === fixture.id ? booking : leagueScheduleRow(row));
  const changed = reviewedFixtureSchedule(rows, season, event).find(row => row.id === fixture.id);
  if (!changed.startsAt || !changed.court || !Number.isInteger(changed.durationMinutes)) {
    throw new Error('Enter the start time, court and duration for the new booking.');
  }
  if (sameFixtureBooking(fixture, changed)) throw new Error('Change the start time, court or duration before reviewing.');
  return { fixtureId: fixture.id, startsAt: changed.startsAt, court: changed.court, durationMinutes: changed.durationMinutes };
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
    const lastMinute = new Date(Date.parse(startsAt) + slot * 60000 - 1).toISOString();
    if (day !== localDay(new Date(roundStart).toISOString()) || day !== localDay(lastMinute) || (event.start_date && day < event.start_date)
        || (event.end_date && day > event.end_date)) {
      throw new Error('The plan extends outside the event dates or past the end of a round’s day. Adjust the dates, spacing or courts.');
    }
    return leagueScheduleRow({ id: fixture.id, startsAt, court: courts[index % courts.length], durationMinutes: slot });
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
