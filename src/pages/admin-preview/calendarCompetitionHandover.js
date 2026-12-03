import { dayKey, eventPhase } from './calendarData.js';
import { calendarRankedinId, verifyCalendarPlatformActor } from './calendarRecordActions.js';

const exactId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const states = ['ready', 'blocked', 'complete', 'unlinked'];

export const hasTournamentHandoverSource = event => event?.is_manual === true && !event._demo
  && !event.is_weekly && !event.series_id && !event.is_quick_event && !event.is_league;

export const canReviewCompetitionHandover = event => hasTournamentHandoverSource(event)
  && exactId(calendarRankedinId(event)) && eventPhase(event) === 'Upcoming';

export class CompetitionHandoverUnavailable extends Error {
  constructor() { super('Competition handover is unavailable on this connection.'); }
}

async function callHandover({ client, event, expectedUserId, scopeId, isCurrent, signal, approved, onAttempt }) {
  const eventId = String(event.id);
  if (!exactId(eventId) || typeof event.id === 'number' && !Number.isSafeInteger(event.id)) {
    throw new Error('Choose an exact Calendar event first.');
  }
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  if (approved) onAttempt();
  const request = approved
    ? client.rpc('confirm_admin_event_competition_handover', { p_event: eventId, p_review_token: approved.reviewToken })
    : client.rpc('review_admin_event_competition_handover', { p_event: eventId });
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  if (!isCurrent()) throw new Error('The workspace changed. Open the Calendar record again.');
  if (['PGRST202', '42883'].includes(error?.code)) throw new CompetitionHandoverUnavailable();
  if (error?.code === '42501') throw new Error('A verified super-admin account is required.');
  if (error?.code === '40001') throw new Error('This event changed after review.');
  if (error) throw new Error(error.message || 'The competition source could not be confirmed.');
  if (data?.eventId !== eventId || typeof data.eventName !== 'string' || !data.eventName.trim()
      || !states.includes(data.state) || data.startDate !== null && (!dayKey(data.startDate) || dayKey(data.startDate) !== data.startDate)
      || data.providerId !== null && !exactId(data.providerId)
      || data.reason !== null && typeof data.reason !== 'string'
      || (data.state === 'ready' ? !exactId(data.providerId) || typeof data.reviewToken !== 'string' || !data.reviewToken
        : data.reviewToken !== null)
      || (data.state === 'complete' ? !exactId(data.providerId) || !timestamp(data.handedOverAt) : data.handedOverAt !== null)
      || approved && (data.state !== 'complete' || data.providerId !== approved.providerId
        || data.eventName !== approved.eventName || data.startDate !== approved.startDate)) {
    throw new Error('The server did not confirm this exact event handover.');
  }
  if (data.state === 'ready' && (data.providerId !== calendarRankedinId(event)
      || data.eventName !== event.event_name?.trim() || data.startDate !== dayKey(event.start_date))) {
    throw new Error('The Calendar event or RankedIn source changed. Refresh the event before reviewing again.');
  }
  return data;
}

export const reviewCompetitionHandover = access => callHandover(access);

export async function confirmCompetitionHandover({ review, ...access }) {
  if (review?.state !== 'ready' || !review.reviewToken || review.eventId !== String(access.event.id)
      || !canReviewCompetitionHandover(access.event) || review.providerId !== calendarRankedinId(access.event)) {
    throw new Error('Review the exact competition source before confirming the move.');
  }
  return callHandover({ ...access, approved: review });
}
