import { dayKey, eventPhase } from './calendarData.js';
import { calendarRankedinId, verifyCalendarPlatformActor } from './calendarRecordActions.js';

const exactId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const reviewToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const states = ['ready', 'blocked', 'complete', 'unlinked'];
const sourceStates = ['clear', 'blocked', 'unavailable'];

function validRosterReview(roster) {
  return Number.isSafeInteger(roster?.pairs) && roster.pairs > 0 && Number.isSafeInteger(roster.reviewedGuests)
    && roster.reviewedGuests >= 0 && roster.reviewedGuests <= roster.pairs && reviewToken(roster.rosterToken)
    && (roster.exportDigest === undefined || reviewToken(roster.exportDigest));
}

export const hasTournamentHandoverSource = event => event?.is_manual === true && !event._demo
  && !event.is_weekly && !event.series_id && !event.is_quick_event && !event.is_league;

export const canReviewCompetitionHandover = event => hasTournamentHandoverSource(event)
  && exactId(calendarRankedinId(event)) && eventPhase(event) === 'Upcoming';

export class CompetitionHandoverUnavailable extends Error {
  constructor() { super('Competition handover is unavailable on this connection.'); }
}

function exactEventId(event) {
  const eventId = String(event.id);
  if (!exactId(eventId) || typeof event.id === 'number' && !Number.isSafeInteger(event.id)) {
    throw new Error('Choose an exact Calendar event first.');
  }
  return eventId;
}

function decodeHandover(data, event, { requireSource, approved, hasRosterExport = false } = {}) {
  const check = data?.sourceCheck;
  if (data?.eventId !== String(event.id) || typeof data.eventName !== 'string' || !data.eventName.trim()
      || !states.includes(data.state) || data.startDate !== null && (!dayKey(data.startDate) || dayKey(data.startDate) !== data.startDate)
      || data.providerId !== null && !exactId(data.providerId)
      || data.reason !== null && typeof data.reason !== 'string'
      || (data.state === 'ready' ? !exactId(data.providerId) || !reviewToken(data.reviewToken)
        : data.reviewToken !== null)
      || (data.state === 'complete' ? !exactId(data.providerId) || !timestamp(data.handedOverAt) : data.handedOverAt !== null)
      || (requireSource && (data.state === 'ready' ? !check || !sourceStates.includes(check.state)
        || check.providerId !== data.providerId || !timestamp(check.checkedAt)
        || (check.state === 'clear' ? check.reason !== null : typeof check.reason !== 'string' || !/^[a-z_]{1,60}$/.test(check.reason))
        || (check.roster != null && (check.state !== 'clear' || !validRosterReview(check.roster)))
        || (check.state === 'clear' && hasRosterExport !== Boolean(check.roster?.exportDigest))
        : check !== null))
      || (approved && (data.providerId !== approved.providerId || data.eventName !== approved.eventName || data.startDate !== approved.startDate
        || (data.state !== 'complete' && (data.state !== 'ready' || check?.state === 'clear' || data.reviewToken !== approved.reviewToken))))) {
    throw new Error('The server did not confirm this exact event handover.');
  }
  if (data.state === 'ready' && (data.providerId !== calendarRankedinId(event)
      || data.eventName !== event.event_name?.trim() || data.startDate !== dayKey(event.start_date))) {
    throw new Error('The Calendar event or RankedIn source changed. Refresh the event before reviewing again.');
  }
  return data;
}

export async function readCompetitionHandoverHistory({ client, event, expectedUserId, scopeId, isCurrent, signal }) {
  const eventId = exactEventId(event);
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  signal?.throwIfAborted();
  const request = client.rpc('review_admin_event_competition_handover', { p_event: eventId });
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  if (!isCurrent()) throw new Error('The workspace changed. Open the Calendar record again.');
  if (error) throw new CompetitionHandoverUnavailable();
  return decodeHandover(data, event);
}

async function callHandover({ client, event, expectedUserId, scopeId, isCurrent, signal, approved, rosterExport, onAttempt }) {
  const eventId = exactEventId(event);
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  signal?.throwIfAborted();
  if (!client.functions?.invoke) throw new CompetitionHandoverUnavailable();
  if (approved) onAttempt?.();
  const body = approved ? { action: 'confirm', eventId, reviewToken: approved.reviewToken,
    ...(approved.sourceCheck.roster && { rosterToken: approved.sourceCheck.roster.rosterToken }) } : { action: 'review', eventId };
  if (rosterExport) {
    body.rosterExport = { classes: rosterExport.classes.map(({ name, players }) => ({ name, players })) };
  }
  const { data, error } = await client.functions.invoke('event-competition-handover', { body, signal, timeout: 24_000 });
  if (!isCurrent()) throw new Error('The workspace changed. Open the Calendar record again.');
  const status = error?.context?.status;
  if (status === 401 || status === 403) throw new Error('A verified super-admin account is required.');
  if (status === 409) throw new Error('This event or its roster changed after review.');
  if (error) throw new CompetitionHandoverUnavailable();
  return decodeHandover(data, event, { requireSource: true, approved, hasRosterExport: Boolean(rosterExport) });
}

export const reviewCompetitionHandover = access => callHandover(access);

export async function confirmCompetitionHandover({ review, ...access }) {
  if (review?.state !== 'ready' || review.sourceCheck?.state !== 'clear' || !reviewToken(review.reviewToken)
      || review.eventId !== String(access.event.id) || !canReviewCompetitionHandover(access.event)
      || review.providerId !== calendarRankedinId(access.event) || review.sourceCheck.providerId !== review.providerId
      || (review.sourceCheck.roster != null && !validRosterReview(review.sourceCheck.roster))
      || Boolean(access.rosterExport) !== Boolean(review.sourceCheck.roster?.exportDigest)) {
    throw new Error('Review the exact competition source before confirming the move.');
  }
  return callHandover({ ...access, approved: review });
}
