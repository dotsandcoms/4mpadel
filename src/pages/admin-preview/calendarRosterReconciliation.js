import { calendarRankedinId, verifyCalendarPlatformActor } from './calendarRecordActions.js';

const exactId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const uuid = value => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const text = value => typeof value === 'string' && value.trim().length > 0;
const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const nullable = (value, matches) => value === null || matches(value);

export const rosterClassLabels = {
  mapped: 'Division linked',
  missing_division: 'Division link needed',
  ambiguous_division: 'Multiple division links',
};

export const rosterTeamLabels = {
  matched: 'Pair matched',
  invalid_class_link: 'Check the division link',
  partial_team: 'Partner missing',
  missing_player_identity: '4M player link needed',
  ambiguous_player_identity: 'Multiple 4M player matches',
  duplicate_provider_entry: 'Duplicate RankedIn entry',
  missing_native_pair: '4M pair missing',
  conflicting_native_pair: 'Check 4M partner or division',
};

export const rosterSourceIssueLabels = {
  invalid_row: 'Unreadable RankedIn entry',
  withdrawn: 'Withdrawn in RankedIn',
  missing_entry_id: 'RankedIn entry ID missing',
  missing_player: 'RankedIn player identity missing',
  conflicting_player_link: 'Conflicting RankedIn player IDs',
  duplicate_membership: 'Repeated player in this pair',
  duplicate_entry_id: 'Duplicate RankedIn entry',
  unconfirmed_player: 'RankedIn player unconfirmed',
};

export function canReviewRankedinRoster(event) {
  if (!event || event._demo || event.is_weekly || event.series_id || event.is_league || event.is_quick_event) return false;
  const id = String(event.id);
  return exactId(id) && (typeof event.id !== 'number' || Number.isSafeInteger(event.id)) && exactId(calendarRankedinId(event));
}

function invalidReport() {
  return new Error('4M could not verify this exact roster comparison. Check the Calendar source and try again.');
}

function decodeTeam(team, divisionStatus) {
  const identityEvidence = team?.identityEvidence ?? null;
  if (!team || !nullable(team.entryId, exactId) || !Object.hasOwn(rosterTeamLabels, team.status)
    || !nullable(team.sourceIssue, value => Object.hasOwn(rosterSourceIssueLabels, value))
    || (identityEvidence !== null && identityEvidence !== 'profile')
    || !Array.isArray(team.players) || team.players.length > 2 || !team.players.every(player => player
      && nullable(player.providerId, value => typeof value === 'string' && /^R\d{9}$/.test(value))
      && nullable(player.name, text) && nullable(player.playerId, exactId) && (player.providerId || player.playerId === null))) {
    throw invalidReport();
  }
  if (team.status === 'matched' && (divisionStatus !== 'mapped' || team.sourceIssue || !team.entryId || team.players.length !== 2
    || team.players.some(player => !player.playerId) || team.players[0].playerId === team.players[1].playerId)) throw invalidReport();
  if (identityEvidence && (!team.entryId || team.sourceIssue || team.players.length !== 2 || team.players.some(player => !player.providerId)
    || team.players[0].providerId === team.players[1].providerId)) throw invalidReport();
  const { entryId, status, sourceIssue, players } = team;
  return { entryId, status, sourceIssue, identityEvidence, players: players.map(({ providerId, name, playerId }) => ({ providerId, name, playerId })) };
}

function decodeReport(data, eventId, providerId) {
  const { checkedAt, sourceCoverage, summary } = data || {};
  const recoveredPeople = sourceCoverage?.recoveredPeople ?? 0;
  if (data?.eventId !== eventId || data.providerId !== providerId || !timestamp(checkedAt) || !Array.isArray(data.classes)
    || !['verified', 'limited'].includes(sourceCoverage?.state) || !count(sourceCoverage.knownPeople)
    || !count(recoveredPeople) || recoveredPeople > sourceCoverage.knownPeople
    || !nullable(sourceCoverage.reportedPeople, count)
    || (sourceCoverage.state === 'verified' && sourceCoverage.knownPeople !== sourceCoverage.reportedPeople)
    || !['providerTeams', 'matched', 'needsReview'].every(key => count(summary?.[key])) || !nullable(summary.localOnly, count)) throw invalidReport();
  const seen = new Set();
  let providerTeams = 0;
  let matched = 0;
  let profileVerifiedRows = 0;
  const classes = data.classes.map(division => {
    if (!division || !exactId(division.classId) || seen.has(division.classId) || !text(division.name)
      || !nullable(division.divisionName, text) || !nullable(division.divisionId, uuid)
      || !Object.hasOwn(rosterClassLabels, division.status) || !Array.isArray(division.teams)
      || (division.status === 'mapped' ? !division.divisionId || !division.divisionName : division.divisionId !== null)) throw invalidReport();
    const { classId, name, divisionId, divisionName, status } = division;
    seen.add(classId);
    const teams = division.teams.map(team => decodeTeam(team, status));
    providerTeams += teams.length;
    matched += teams.filter(team => team.status === 'matched').length;
    profileVerifiedRows += teams.filter(team => team.identityEvidence === 'profile').length;
    return { classId, name, divisionId, divisionName, status, teams };
  });
  if (summary.providerTeams !== providerTeams || summary.matched !== matched || summary.needsReview !== providerTeams - matched
    || recoveredPeople > profileVerifiedRows || (profileVerifiedRows > 0 && recoveredPeople === 0)) throw invalidReport();
  return { eventId, providerId, checkedAt, sourceCoverage: { state: sourceCoverage.state, reportedPeople: sourceCoverage.reportedPeople,
    knownPeople: sourceCoverage.knownPeople, recoveredPeople }, summary, classes };
}

export async function loadRosterReconciliation({ client, event, expectedUserId, scopeId, signal, isCurrent }) {
  if (!canReviewRankedinRoster(event)) throw new Error('Choose a Calendar tournament with an exact RankedIn link.');
  const eventId = String(event.id);
  const providerId = calendarRankedinId(event);
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  signal?.throwIfAborted();
  if (!client.functions?.invoke) throw new Error('Roster comparison is unavailable on this connection.');
  const { data, error } = await client.functions.invoke('event-competition-handover', {
    body: { action: 'roster', eventId }, signal, timeout: 25_000,
  });
  signal?.throwIfAborted();
  if (!isCurrent()) throw new Error('The workspace changed. Open the Calendar event again.');
  const status = error?.context?.status;
  if (status === 401 || status === 403) throw new Error('A verified platform administrator is required.');
  if (status === 409) throw new Error('The Calendar source changed. Open the event again before comparing rosters.');
  if (status === 502) throw new Error('RankedIn roster evidence is unavailable. Try the comparison again.');
  if (error) throw new Error('Roster comparison is unavailable on this connection.');
  return decodeReport(data, eventId, providerId);
}
