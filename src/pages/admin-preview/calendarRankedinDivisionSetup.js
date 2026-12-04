import { canReviewCompetitionHandover } from './calendarCompetitionHandover.js';
import { calendarRankedinId, verifyCalendarPlatformActor } from './calendarRecordActions.js';

const exactId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const reviewToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const label = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 160;
const maxClasses = 24;
const statuses = ['mapped', 'create', 'link', 'blocked'];

export const isDivisionSetupAction = status => status === 'create' || status === 'link';

function exactSource(event) {
  const eventId = String(event.id);
  if (!canReviewCompetitionHandover(event) || !exactId(eventId)
      || typeof event.id === 'number' && !Number.isSafeInteger(event.id)) {
    throw new Error('Choose an upcoming Calendar tournament linked to RankedIn.');
  }
  return { eventId, providerId: calendarRankedinId(event) };
}

const invalidResponse = () => new Error('4M could not verify the division setup for this exact tournament.');

async function requestDivisionSetup({ client, expectedUserId, scopeId, isCurrent, signal, onAttempt }, source, body) {
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  signal?.throwIfAborted();
  if (!client.functions?.invoke) throw new Error('Division setup is unavailable on this connection.');
  onAttempt?.();
  const { data, error } = await client.functions.invoke('event-competition-handover', { body, signal, timeout: 29_000 });
  if (!isCurrent()) throw new Error('The workspace changed. Open the Calendar event again.');
  const status = error?.context?.status;
  if (status === 401 || status === 403) throw new Error('A verified super-admin account is required.');
  if (status === 409) throw new Error('The RankedIn classes or 4M divisions changed after review.');
  if (error) throw new Error('Division setup is unavailable on this connection.');
  if (data?.eventId !== source.eventId || data.providerId !== source.providerId) throw invalidResponse();
  return data;
}

const validBlock = data => data.state === 'blocked' && timestamp(data.checkedAt) && label(data.reason);

export async function reviewRankedinDivisionSetup({ event, ...access }) {
  const source = exactSource(event);
  const data = await requestDivisionSetup(access, source, { action: 'division_setup_review', eventId: source.eventId });
  if (validBlock(data)) return data;
  if (data.state !== 'ready' || !timestamp(data.checkedAt) || !reviewToken(data.reviewToken)
      || !Array.isArray(data.classes) || !data.classes.length || data.classes.length > maxClasses) throw invalidResponse();

  const classIds = new Set();
  const destinations = new Set();
  for (const row of data.classes) {
    const { classId, name, status, divisionId, divisionName, reason } = row || {};
    if (!exactId(classId) || classIds.has(classId) || !label(name) || !statuses.includes(status)) throw invalidResponse();
    classIds.add(classId);
    if (status === 'link' || status === 'mapped') {
      if (!uuid(divisionId) || destinations.has(divisionId) || !label(divisionName) || reason !== null) throw invalidResponse();
      destinations.add(divisionId);
    } else if (divisionId !== null || (divisionName !== null && divisionName !== name)
        || (status === 'blocked' ? !label(reason) : reason !== null)) throw invalidResponse();
  }
  return data;
}

export async function confirmRankedinDivisionSetup({ event, review, classIds, ...access }) {
  const source = exactSource(event);
  const plans = new Map(review?.classes?.filter(row => isDivisionSetupAction(row.status)).map(row => [row.classId, row]));
  if (review?.state !== 'ready' || review.eventId !== source.eventId || review.providerId !== source.providerId
      || !reviewToken(review.reviewToken) || !classIds.length || new Set(classIds).size !== classIds.length
      || classIds.some(id => !plans.has(id))) throw new Error('Review the exact classes and their proposed divisions again.');

  const data = await requestDivisionSetup(access, source, { action: 'division_setup_confirm', eventId: source.eventId,
    reviewToken: review.reviewToken, classIds });
  if (validBlock(data)) return data;
  if (data.state !== 'complete' || data.remaining !== plans.size - classIds.length
      || !Array.isArray(data.saved) || data.saved.length !== classIds.length) throw invalidResponse();

  const selected = new Set(classIds);
  const destinations = new Set(review.classes.map(row => row.divisionId).filter(Boolean));
  for (const row of data.saved) {
    const { classId, action, divisionId, divisionName } = row || {};
    const plan = plans.get(classId);
    if (!selected.delete(classId) || action !== plan.status || !uuid(divisionId)
        || divisionName !== (plan.divisionName || plan.name)
        || (action === 'link' ? divisionId !== plan.divisionId : destinations.has(divisionId))) throw invalidResponse();
    destinations.add(divisionId);
  }
  return data;
}
