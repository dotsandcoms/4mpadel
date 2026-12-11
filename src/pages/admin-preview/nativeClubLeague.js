import { getTeamLeagueGameResult } from '../../utils/nativeTeamLeagueStandings.js';
import { leagueScheduleRow, loadNativeTeamLeague, reviewedFixtureSchedule, verifyNativeLeagueActor } from './nativeTeamLeague.js';

const validUuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const playerId = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const named = value => typeof value === 'string' && Boolean(value.trim());
const stateAfter = {
  save_setup: 'draft', generate: 'draft', reset: 'draft', publish: 'published', save_result: 'published',
  complete: 'completed', next_round: 'draft',
};
const same = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const setsOf = fixture => fixture?.sets?.map(set => [set.home, set.away]);

export function canOfferClubLeague(event) {
  return !String(event.rankedin_id ?? '').trim() && !String(event.rankedin_url ?? '').trim();
}

function checkedClubLeague(data, event) {
  if (data?.source !== 'native' || data.eventId !== String(event.id) || !Number.isSafeInteger(data.revision) || data.revision < 0
      || !Number.isInteger(data.promoteCount) || data.promoteCount < 0 || data.promoteCount > 3 || !Array.isArray(data.rounds)
      || (data.revision > 0 && !data.rounds.length)) throw new Error('The saved Club League could not be verified.');
  for (const [index, round] of data.rounds.entries()) {
    if (round?.number !== index + 1 || !['draft', 'published', 'completed'].includes(round.state) || !Array.isArray(round.pools)
        || (index < data.rounds.length - 1 && round.state !== 'completed')) throw new Error('The saved Club League round could not be verified.');
    const fixtures = new Set(), poolIds = new Set(), playerIds = new Set();
    for (const pool of round.pools) {
      if (!validUuid(pool?.id) || poolIds.has(pool.id) || !named(pool.name) || !Array.isArray(pool.entries)
          || !Array.isArray(pool.fixtures) || !Array.isArray(pool.standings)) throw new Error('A saved Club League pool could not be verified.');
      poolIds.add(pool.id);
      const entries = new Set(), positions = new Set();
      for (const entry of pool.entries) {
        if (!validUuid(entry?.id) || entries.has(entry.id) || !named(entry.name) || !Array.isArray(entry.players)
            || ![1, 2].includes(entry.players.length)) throw new Error('A saved Club League entry could not be verified.');
        entries.add(entry.id);
        for (const player of entry.players) {
          if (!playerId(player?.id) || !named(player.name) || playerIds.has(player.id)) throw new Error('A saved league player could not be verified.');
          playerIds.add(player.id);
        }
      }
      for (const row of pool.standings) {
        if (!entries.has(row?.entryId) || positions.has(row.entryId) || !Number.isInteger(row.position) || row.position < 1
            || !['wins', 'losses', 'played', 'setsFor', 'setsAgainst', 'gamesFor', 'gamesAgainst'].every(key => Number.isInteger(row[key]) && row[key] >= 0))
          throw new Error('A saved Club League standing could not be verified.');
        positions.add(row.entryId);
      }
      for (const fixture of pool.fixtures) {
        if (!validUuid(fixture?.id) || fixtures.has(fixture.id) || !entries.has(fixture.homeId) || !entries.has(fixture.awayId)
            || fixture.homeId === fixture.awayId || !['played', 'unplayed'].includes(fixture.status)
            || (fixture.status === 'played' && (!Array.isArray(fixture.sets) || !setsOf(fixture).every(set =>
              set.every(score => Number.isInteger(score) && score >= 0)))))
          throw new Error('A saved Club League fixture could not be verified.');
        fixtures.add(fixture.id);
      }
    }
  }
  return data;
}

export async function loadClubLeague(context) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event, signal } = context;
  let request = client.rpc('get_native_club_league', { p_event: event.id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  check();
  if (['PGRST202', '42883'].includes(error?.code)) return { supported: false };
  if (error) throw new Error(error.message || 'The Club League could not be loaded.', { cause: error });
  return { supported: true, season: checkedClubLeague(data, event) };
}

const teamClaimed = season => season.revision > 0 || season.teams.length > 0 || season.fixtures.length > 0 || season.state !== 'draft';

async function fallbackTeamMode(context) {
  const team = await loadNativeTeamLeague(context).catch(() => null);
  return team ? { mode: 'team', team, teamClaimed: teamClaimed(team) } : { mode: 'team' };
}

export async function discoverAdminLeague(context) {
  if (!canOfferClubLeague(context.event)) return fallbackTeamMode(context);
  let club;
  try {
    club = await loadClubLeague(context);
  } catch (error) {
    if (error.cause?.code !== '42501') throw error;
    const team = await loadNativeTeamLeague(context);
    if (!teamClaimed(team)) throw error;
    return { mode: 'team', team };
  }
  if (!club.supported) return fallbackTeamMode(context);
  if (club.season.rounds.length) return { mode: 'club', club: club.season };
  const team = await loadNativeTeamLeague(context);
  if (teamClaimed(team)) return { mode: 'team', team };
  return { mode: 'choice', club: club.season, team };
}

const fixtureRows = round => round.pools.flatMap(pool => pool.fixtures);
const scoreReportsChanged = () => new Error('The Club League changed. Refresh the round to show current score reports.', { cause: 'club-season-changed' });
const endpointUnavailable = error => ['PGRST202', '42883'].includes(error?.code);
const signupChanged = () => new Error('The saved Club League or its registration requests changed. Refresh before continuing.', { cause: 'club-signup-changed' });
const signupStatuses = ['invited', 'pending', 'approved', 'declined', 'withdrawn'];
export const clubRequestName = request => request.players.map(player => player.name).join(' / ');

function checkedClubSignup(data, season, revision = season.revision) {
  const round = season.rounds.at(-1)?.number ?? 1;
  if (data?.eventId !== season.eventId || !Number.isSafeInteger(data.seasonRevision)
      || !Number.isSafeInteger(data.signupRevision) || data.signupRevision < 0
      || typeof data.configured !== 'boolean' || typeof data.open !== 'boolean' || typeof data.editable !== 'boolean'
      || (data.configured ? data.signupRevision < 1 || ![1, 2].includes(data.entrySize)
        : data.signupRevision !== 0 || data.entrySize !== null || data.open)
      || !Array.isArray(data.requests) || (!data.configured && data.requests.length > 0)) {
    throw new Error('The Club League registration list could not be verified.');
  }
  if (data.round !== round || data.seasonRevision !== revision) throw signupChanged();
  const seen = new Set(), activePlayers = new Set();
  for (const request of data.requests) {
    if (!validUuid(request?.id) || seen.has(request.id) || !Number.isSafeInteger(request.revision) || request.revision < 1
        || !signupStatuses.includes(request.status) || !playerId(request.inviterId) || !Array.isArray(request.players)
        || request.players.length < 1 || request.players.length > data.entrySize
        || request.players.some(player => !playerId(player?.id) || !named(player.name))
        || new Set(request.players.map(player => player.id)).size !== request.players.length
        || !request.players.some(player => player.id === request.inviterId)
        || (request.status === 'invited' && request.players.length !== 2)
        || (request.status === 'approved' && request.players.length !== data.entrySize)) {
      throw new Error('A Club League registration request could not be verified.');
    }
    seen.add(request.id);
    if (['invited', 'pending', 'approved'].includes(request.status)) {
      for (const player of request.players) {
        if (activePlayers.has(player.id)) throw new Error('A player already has a request for this round.');
        activePlayers.add(player.id);
      }
    }
  }
  return data;
}

export async function loadClubRegistration(context, season) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event, signal } = context;
  if (season.eventId !== String(event.id)) throw signupChanged();
  let request = client.rpc('get_native_club_league_registration', { p_event: event.id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  check();
  if (endpointUnavailable(error)) return null;
  if (error?.code === '40001') throw signupChanged();
  if (error) throw new Error(error.message || 'Club League registration could not be loaded.');
  return checkedClubSignup(data, season);
}

const registrationPlayerIds = entry => entry.players.map(player => player.id).sort();

function verifiesClubRegistrationChange(saved, previous, action, payload) {
  if (action === 'configure') return saved.configured && saved.open === payload.open && saved.entrySize === payload.entrySize;
  const request = saved.requests.find(item => item.id === payload.id);
  const original = previous.requests.find(item => item.id === payload.id);
  if (request?.revision !== payload.revision + 1 || original?.revision !== payload.revision
      || request.inviterId !== original.inviterId) return false;
  if (action === 'approve' || action === 'decline') return request.status === (action === 'approve' ? 'approved' : 'declined')
    && same(registrationPlayerIds(request), registrationPlayerIds(original));
  if (action !== 'pair' || request.status !== 'pending') return false;
  const partner = previous.requests.find(item => item.id === payload.partnerRequestId);
  return partner?.revision === payload.partnerRevision
    && same(registrationPlayerIds(request), [original, partner].flatMap(registrationPlayerIds).sort())
    && !saved.requests.some(item => item.id === partner.id);
}

export async function saveClubRegistration(context, season, signup, action, payload, onAttempt) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event } = context;
  if (!signup?.editable || signup.eventId !== String(event.id) || signup.seasonRevision !== season.revision
      || signup.round !== (season.rounds.at(-1)?.number ?? 1) || !['configure', 'approve', 'decline', 'pair'].includes(action)) {
    throw signupChanged();
  }
  onAttempt();
  const { data, error } = await client.rpc('manage_native_club_league_registration', {
    p_event: event.id, p_round: signup.round, p_expected_season_revision: season.revision,
    p_expected_signup_revision: signup.signupRevision, p_action: action, p_data: payload,
  });
  check();
  if (error?.code === '40001') throw signupChanged();
  if (error) throw new Error(error.message || 'The registration change could not be confirmed.');
  const claiming = season.revision === 0 && action === 'configure';
  const expectedSeasonRevision = claiming ? 1 : season.revision;
  const receipt = checkedClubSignup(data, season, expectedSeasonRevision);
  if (receipt.signupRevision !== signup.signupRevision + Number(action === 'configure')
      || !verifiesClubRegistrationChange(receipt, signup, action, payload)) {
    throw new Error('The registration change receipt could not be verified.');
  }
  if (!claiming) return { receipt, season };
  const { season: claimed } = await loadClubLeague(context);
  const initial = claimed?.rounds[0];
  if (claimed?.revision !== expectedSeasonRevision || initial?.number !== 1 || initial.state !== 'draft' || initial.pools.length) {
    throw new Error('The first private Club League round could not be verified.');
  }
  return { receipt, season: claimed };
}

export function clubRegistrationPlacements(signup, pools) {
  const existing = pools.flatMap(pool => pool.entries.map(entry => ({ playerIds: registrationPlayerIds(entry), pool })));
  return (signup?.requests ?? []).filter(request => request.status === 'approved').map(request => {
    const ids = registrationPlayerIds(request);
    const exact = existing.find(entry => same(entry.playerIds, ids));
    return { request, pool: exact?.pool, conflict: !exact && existing.some(entry => entry.playerIds.some(id => ids.includes(id))) };
  });
}

export function clubSignupBlocker(signup, savedPools) {
  if (!signup?.configured) return '';
  if (signup.open) return 'Close registration before generating fixtures.';
  if (signup.requests.some(request => ['invited', 'pending'].includes(request.status))) return 'Resolve the remaining registration requests before generating fixtures.';
  if (clubRegistrationPlacements(signup, savedPools).some(item => !item.pool)) return 'Save every approved entry in a pool before generating fixtures.';
  return '';
}

export async function refreshClubRegistration(context, before, preserveDraft) {
  const { season } = await loadClubLeague(context);
  if (!season) throw new Error('The saved Club League could not be refreshed.');
  const oldRound = before.rounds.at(-1);
  const round = season.rounds.at(-1);
  if (preserveDraft && ((oldRound?.number ?? 1) !== (round?.number ?? 1)
      || (round?.state ?? 'draft') !== 'draft' || !same(oldRound?.pools ?? [], round?.pools ?? [])
      || before.promoteCount !== season.promoteCount)) {
    throw new Error('The saved pool setup changed. Discard your local draft before loading the new setup.');
  }
  const receipt = await loadClubRegistration(context, season);
  if (!receipt) throw new Error('The registration list could not be refreshed.');
  return { receipt, season };
}
const pendingReport = report => validUuid(report?.id) && validUuid(report.fixtureId)
  && Number.isSafeInteger(report.revision) && report.revision >= 1 && report.status === 'pending'
  && named(report.playerName) && getTeamLeagueGameResult(report.sets);

export async function loadClubScoreSubmissions(context, season) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event, signal } = context;
  const round = season.rounds.at(-1);
  if (round?.state !== 'published' || season.eventId !== String(event.id)) throw scoreReportsChanged();
  let request = client.rpc('get_native_club_score_submissions', { p_event: event.id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  check();
  if (endpointUnavailable(error)) return null;
  if (error?.code === '40001') throw scoreReportsChanged();
  if (error) throw new Error(error.message || 'Score reports could not be loaded.');
  if (data?.eventId !== season.eventId || !Number.isSafeInteger(data.revision)
      || !Array.isArray(data.submissions)) throw new Error('The score reports could not be verified for this event.');
  if (data.revision !== season.revision) throw scoreReportsChanged();
  if (data.round === null && data.submissions.length === 0) return null;
  if (data.round !== round.number) throw scoreReportsChanged();
  const unplayed = new Set(fixtureRows(round).filter(fixture => fixture.status === 'unplayed').map(fixture => fixture.id));
  const ids = new Set();
  for (const report of data.submissions) {
    if (!pendingReport(report) || ids.has(report.id) || !unplayed.has(report.fixtureId)) {
      throw new Error('A score report could not be verified for a fixture in this round.');
    }
    ids.add(report.id);
  }
  return data.submissions;
}

export async function reviewClubScoreSubmission(context, season, report, decision, onAttempt) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event } = context;
  const round = season.rounds.at(-1);
  const approved = decision === 'approve';
  if ((!approved && decision !== 'decline') || !pendingReport(report) || season.eventId !== String(event.id)
      || round?.state !== 'published' || !fixtureRows(round).some(fixture => fixture.id === report.fixtureId && fixture.status === 'unplayed')) {
    throw scoreReportsChanged();
  }
  onAttempt();
  const { data, error } = await client.rpc('review_native_club_score_submission', {
    p_event: event.id, p_submission: report.id, p_expected_revision: report.revision,
    p_expected_season_revision: season.revision, p_decision: decision,
  });
  check();
  if (error?.code === '40001') throw scoreReportsChanged();
  if (error) throw new Error(error.message || 'The score review could not be confirmed.');
  const receipt = data?.submission;
  const revision = season.revision + (approved ? 1 : 0);
  if (data?.eventId !== season.eventId || data.seasonRevision !== revision || receipt?.id !== report.id
      || receipt.fixtureId !== report.fixtureId || receipt.revision !== report.revision + 1
      || receipt.status !== (approved ? 'approved' : 'declined') || !same(receipt.sets, report.sets)) {
    throw new Error('The score review receipt could not be verified.');
  }
  const { season: refreshed } = await loadClubLeague(context);
  const refreshedRound = refreshed?.rounds.find(item => item.number === round.number);
  const fixture = refreshedRound && fixtureRows(refreshedRound).find(item => item.id === report.fixtureId);
  if (!fixture || refreshed.revision < revision
      || (refreshed.revision === revision && (approved
        ? fixture.status !== 'played' || !same(setsOf(fixture), report.sets)
        : fixture.status !== 'unplayed'))) {
    throw new Error('The official round could not be refreshed after review.');
  }
  return refreshed;
}

const proposalsChanged = () => new Error('The Club League booking or proposed time changed. Refresh the round.', { cause: 'club-season-changed' });
const validProposal = proposal => validUuid(proposal?.fixtureId) && Number.isSafeInteger(proposal.revision) && proposal.revision > 0
  && ['pending', 'agreed'].includes(proposal.status) && ['home', 'away'].includes(proposal.side)
  && typeof proposal.startsAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(proposal.startsAt)
  && Number.isFinite(Date.parse(proposal.startsAt));

export async function loadClubTimeProposals(context, season) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event, signal } = context;
  const round = season.rounds.at(-1);
  if (round?.state !== 'published' || season.eventId !== String(event.id)) throw proposalsChanged();
  let request = client.rpc('get_native_club_time_proposals', { p_event: event.id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  check();
  if (endpointUnavailable(error)) return null;
  if (error?.code === '40001') throw proposalsChanged();
  if (error) throw new Error(error.message || 'Proposed match times could not be loaded.');
  if (data?.eventId !== season.eventId || !Number.isSafeInteger(data.seasonRevision) || !Array.isArray(data.proposals)) {
    throw new Error('The proposed match times could not be verified for this event.');
  }
  if (data.seasonRevision !== season.revision) throw proposalsChanged();
  if (data.round === null && data.proposals.length === 0) return null;
  if (data.round !== round.number) throw proposalsChanged();
  const eligible = new Set(fixtureRows(round).filter(fixture => fixture.status === 'unplayed').map(fixture => fixture.id));
  const seen = new Set();
  for (const proposal of data.proposals) {
    if (!validProposal(proposal) || !eligible.has(proposal.fixtureId) || seen.has(proposal.fixtureId)) {
      throw new Error('A proposed match time could not be verified for a fixture in this round.');
    }
    seen.add(proposal.fixtureId);
  }
  return data.proposals;
}

export function reviewClubProposedBooking(input, round, event) {
  if (!input.starts || !input.court.trim() || !input.duration) throw new Error('Enter a start time, court and duration.');
  const rows = fixtureRows(round).map(fixture => fixture.id === input.id ? input : leagueScheduleRow(fixture));
  const booking = checkedClubBookings(rows, round, event).find(item => item.id === input.id);
  if (!booking) throw proposalsChanged();
  return booking;
}

export async function bookClubTimeProposal(context, season, proposal, input, onAttempt) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event } = context;
  const round = season.rounds.at(-1);
  const original = round?.state === 'published' && fixtureRows(round).find(fixture => fixture.id === proposal?.fixtureId && fixture.status === 'unplayed');
  if (!validProposal(proposal) || proposal.fixtureId !== input.id || season.eventId !== String(event.id) || round?.state !== 'published'
      || !original) {
    throw proposalsChanged();
  }
  const booking = reviewClubProposedBooking(input, round, event);
  const matchesBooking = receipt => receipt?.court === booking.court && receipt.durationMinutes === booking.durationMinutes
    && Date.parse(receipt.startsAt) === Date.parse(booking.startsAt);
  const revision = season.revision + Number(!matchesBooking(original));
  onAttempt();
  const { data, error } = await client.rpc('book_native_club_time_proposal', {
    p_event: event.id, p_fixture: proposal.fixtureId, p_expected_revision: proposal.revision,
    p_expected_season_revision: season.revision, p_starts_at: booking.startsAt,
    p_court: booking.court, p_duration_minutes: booking.durationMinutes,
  });
  check();
  if (error?.code === '40001') throw proposalsChanged();
  if (error) throw new Error(error.message || 'The court booking could not be confirmed.');
  if (data?.eventId !== season.eventId || data.round !== round.number || data.fixtureId !== proposal.fixtureId
      || data.seasonRevision !== revision || data.proposalRevision !== proposal.revision + 1 || !matchesBooking(data)) {
    throw new Error('The court booking receipt could not be verified.');
  }
  const { season: refreshed } = await loadClubLeague(context);
  const refreshedRound = refreshed?.rounds.find(item => item.number === round.number);
  const fixture = refreshedRound && fixtureRows(refreshedRound).find(item => item.id === proposal.fixtureId);
  if (!fixture || refreshed.revision < data.seasonRevision || (refreshed.revision === data.seasonRevision && !matchesBooking(fixture))) {
    throw new Error('The official round could not be refreshed after booking.');
  }
  return refreshed;
}

const setupOf = round => round.pools.map(pool => ({ id: pool.id, name: pool.name,
  entries: pool.entries.map(entry => ({ id: entry.id, playerIds: entry.players.map(player => player.id) })) }));

function matchesAction(saved, previous, action, payload) {
  const current = saved.rounds.at(-1), old = previous.rounds.at(-1);
  if (!current) return false;
  if (action === 'next_round') return current.number === old?.number + 1 && current.state === 'draft';
  if (current.number !== (old?.number ?? 1) || current.state !== (stateAfter[action] ?? old?.state)) return false;
  const fixtures = fixtureRows(current);
  switch (action) {
    case 'save_setup': return saved.promoteCount === payload.promoteCount && same(setupOf(current), payload.pools);
    case 'generate': return fixtures.length > 0 && current.pools.every(pool => pool.fixtures.length === pool.entries.length * (pool.entries.length - 1) / 2);
    case 'reset': return fixtures.length === 0;
    case 'save_schedule': return payload.fixtures.every(booking => {
      const row = fixtures.find(fixture => fixture.id === booking.id);
      return row && (booking.startsAt ? Date.parse(row.startsAt) === Date.parse(booking.startsAt) : !row.startsAt)
        && (row.court ?? null) === booking.court && (row.durationMinutes ?? null) === booking.durationMinutes;
    });
    case 'save_result': return same(setsOf(fixtures.find(fixture => fixture.id === payload.fixtureId)), payload.sets);
    default: return true;
  }
}

export async function saveClubLeague(context, previous, action, payload, onAttempt) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event } = context;
  onAttempt();
  const { data, error } = await client.rpc('manage_native_club_league', {
    p_event: event.id, p_expected_revision: previous.revision, p_action: action, p_data: payload,
  });
  check();
  if (error) throw new Error(error.code === '40001' ? 'The Club League changed since you opened it.' : error.message || 'The Club League change could not be confirmed.');
  const saved = checkedClubLeague(data, event);
  if (!matchesAction(saved, previous, action, payload) || (saved.revision !== previous.revision + 1
      && !(saved.revision === previous.revision && ['save_setup', 'reset', 'save_schedule', 'save_result'].includes(action)))) {
    throw new Error('The saved change could not be verified.');
  }
  return saved;
}

export function reviewClubSetup(pools, promote, playersPerEntry) {
  if (!pools.length || pools.length > 16 || pools.some(pool => !named(pool.name))) throw new Error('Add and name each pool.');
  const names = pools.map(pool => pool.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) throw new Error('Use a different name for each pool.');
  const playerIds = pools.flatMap(pool => pool.entries.flatMap(entry => entry.players.map(player => player.id)));
  if (new Set(playerIds).size !== playerIds.length) throw new Error('A player can only enter one pool per round.');
  if (pools.some(pool => pool.entries.length < 2 || pool.entries.some(entry => entry.players.length !== playersPerEntry))) {
    throw new Error(playersPerEntry === 1 ? 'Add at least two singles entries to each pool.' : 'Add at least two complete pairs to each pool.');
  }
  const promoteCount = Number(promote);
  if (!/^[0-3]$/.test(promote)) throw new Error('Choose how many entries move between adjacent pools.');
  if (pools.some(pool => pool.entries.length > 24) || pools.reduce((total, pool) => total + pool.entries.length, 0) > 128) {
    throw new Error('Use up to 24 entries per pool and 128 across the round.');
  }
  if (pools.length > 1 && pools.some(pool => pool.entries.length < promoteCount * 2)) {
    throw new Error('Every pool needs enough entries for both promotion and relegation. Add entries or lower the movement count.');
  }
  return { promoteCount, pools: setupOf({ pools: pools.map(pool => ({ ...pool, name: pool.name.trim() })) }) };
}

function checkedClubBookings(rows, round, event) {
  return reviewedFixtureSchedule(rows, {
    fixtures: fixtureRows(round).map(fixture => ({ ...fixture, homeTeamId: fixture.homeId, awayTeamId: fixture.awayId })),
    teams: round.pools.flatMap(pool => pool.entries),
  }, { ...event, end_date: event.end_date || event.start_date }).map(row => ({ ...row, durationMinutes: row.durationMinutes ?? null }));
}

export function reviewClubBookings(rows, round, event) {
  const byId = new Map(fixtureRows(round).map(fixture => [fixture.id, fixture]));
  return checkedClubBookings(rows, round, event).filter(row => {
    const original = byId.get(row.id);
    return (row.startsAt ? Date.parse(row.startsAt) !== Date.parse(original.startsAt) : original.startsAt)
      || (row.court ?? null) !== (original.court ?? null) || (row.durationMinutes ?? null) !== (original.durationMinutes ?? null);
  });
}

export function fillClubBookings(fixtures, rows, { date, time, court, minutes }) {
  const start = Date.parse(`${date}T${time}+02:00`);
  const duration = Number(minutes);
  if (!Number.isFinite(start) || !named(court) || !/^\d+$/.test(minutes) || duration < 1 || duration > 1440) {
    throw new Error('Enter a South Africa start time, court and whole-number duration.');
  }
  let slot = 0;
  const eligible = new Set(fixtures.filter(fixture => fixture.status === 'unplayed').map(fixture => fixture.id));
  return rows.map(row => eligible.has(row.id) && !row.starts && !row.court ? leagueScheduleRow({
    id: row.id, startsAt: new Date(start + slot++ * duration * 60000).toISOString(), court: court.trim(), durationMinutes: duration,
  }) : row);
}

export function reviewClubScore(scores) {
  if (scores.some(set => set.some(score => !/^\d+$/.test(score)))) throw new Error('Enter both scores for each set.');
  const sets = scores.map(set => set.map(Number));
  if (!getTeamLeagueGameResult(sets)) throw new Error('Enter two completed winning sets, with a deciding set if required.');
  return sets;
}
