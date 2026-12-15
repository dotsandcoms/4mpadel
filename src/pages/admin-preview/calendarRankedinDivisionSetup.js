import { canReviewCompetitionHandover } from './calendarCompetitionHandover.js';
import { calendarRankedinId, verifyCalendarPlatformActor } from './calendarRecordActions.js';

const exactId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const reviewToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const label = (value, limit = 160) => typeof value === 'string' && value.trim().length > 0 && [...value].length <= limit
  && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value);
const maxClasses = 24;
const maxAvailableDivisions = 64;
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

  const hasChoices = Object.hasOwn(data, 'availableDivisions');
  const availableDivisions = hasChoices ? data.availableDivisions : [];
  const truncated = data.availableDivisionsTruncated ?? false;
  if (!Array.isArray(availableDivisions) || availableDivisions.length > maxAvailableDivisions
      || typeof truncated !== 'boolean' || (truncated && availableDivisions.length !== maxAvailableDivisions)) throw invalidResponse();
  const eligibleDivisions = new Map();
  for (const candidate of availableDivisions) {
    const { divisionId, divisionName } = candidate || {};
    if (!uuid(divisionId) || eligibleDivisions.has(divisionId.toLowerCase()) || !label(divisionName, 512)) throw invalidResponse();
    eligibleDivisions.set(divisionId.toLowerCase(), divisionName);
  }

  const classIds = new Set();
  const destinations = new Set();
  for (const row of data.classes) {
    const { classId, name, status, divisionId, divisionName, reason, canLinkExisting } = row || {};
    if (!exactId(classId) || classIds.has(classId) || !label(name) || !statuses.includes(status)) throw invalidResponse();
    if (hasChoices && (typeof canLinkExisting !== 'boolean' || (status === 'mapped' && canLinkExisting)
        || (isDivisionSetupAction(status) && !canLinkExisting))) throw invalidResponse();
    classIds.add(classId);
    if (status === 'link' || status === 'mapped') {
      if (!uuid(divisionId) || !label(divisionName, 512) || reason !== null) throw invalidResponse();
      const key = divisionId.toLowerCase();
      if (destinations.has(key) || (eligibleDivisions.has(key) && (status === 'mapped' || eligibleDivisions.get(key) !== divisionName))) throw invalidResponse();
      destinations.add(key);
    } else if (divisionId !== null || (divisionName !== null && divisionName !== name)
        || (status === 'blocked' ? !label(reason) : reason !== null)) throw invalidResponse();
  }
  return { ...data, availableDivisions };
}

export function duplicateDivisionTargets(divisionIds) {
  const taken = new Set();
  const duplicates = new Set();
  for (const id of divisionIds) {
    if (!id) continue;
    const key = id.toLowerCase();
    if (taken.has(key)) duplicates.add(key);
    taken.add(key);
  }
  return duplicates;
}

export async function confirmRankedinDivisionSetup({ event, review, classIds, divisionSelections = [], ...access }) {
  const source = exactSource(event);
  if (review?.state !== 'ready' || review.eventId !== source.eventId || review.providerId !== source.providerId
      || !reviewToken(review.reviewToken) || !classIds.length || new Set(classIds).size !== classIds.length
      || !Array.isArray(divisionSelections) || divisionSelections.length > classIds.length) {
    throw new Error('Review the exact classes and their proposed divisions again.');
  }
  const reviewedClasses = new Map(review.classes.map(row => [row.classId, row]));
  const eligibleDivisions = new Map((review.availableDivisions || []).map(row => [row.divisionId, row]));
  const selected = new Set(classIds);
  const overrides = new Map();
  const verifiedSelections = [];
  for (const selection of divisionSelections) {
    const { classId, divisionId } = selection || {};
    if (!selected.has(classId) || overrides.has(classId) || reviewedClasses.get(classId)?.canLinkExisting !== true
        || !eligibleDivisions.has(divisionId)) throw new Error('Choose an available 4M division from this review.');
    overrides.set(classId, eligibleDivisions.get(divisionId));
    verifiedSelections.push({ classId, divisionId });
  }
  const plans = new Map();
  for (const classId of classIds) {
    const reviewed = reviewedClasses.get(classId);
    const override = overrides.get(classId);
    if (override) plans.set(classId, { ...override, status: 'link' });
    else if (reviewed && isDivisionSetupAction(reviewed.status)) plans.set(classId, reviewed);
    else throw new Error('Review the exact classes and their proposed divisions again.');
  }
  if (duplicateDivisionTargets([...plans.values()].map(row => row.divisionId)).size) {
    throw new Error('Choose a different 4M division for each selected RankedIn class.');
  }

  const data = await requestDivisionSetup(access, source, { action: 'division_setup_confirm', eventId: source.eventId,
    reviewToken: review.reviewToken, classIds, ...(overrides.size && { divisionSelections: verifiedSelections }) });
  if (validBlock(data)) return data;
  const remainingMaximum = review.classes.filter(row => row.status !== 'mapped').length - classIds.length;
  const expectedDefaultRemaining = review.classes.filter(row => isDivisionSetupAction(row.status)).length - classIds.length;
  if (data.state !== 'complete' || !Number.isSafeInteger(data.remaining) || data.remaining < 0 || data.remaining > remainingMaximum
      || (!overrides.size && data.remaining !== expectedDefaultRemaining)
      || !Array.isArray(data.saved) || data.saved.length !== classIds.length) throw invalidResponse();

  const knownDestinations = new Set([...review.classes, ...(review.availableDivisions || [])]
    .map(row => row.divisionId?.toLowerCase()).filter(Boolean));
  const savedDestinations = new Set();
  for (const row of data.saved) {
    const { classId, action, divisionId, divisionName } = row || {};
    const plan = plans.get(classId);
    if (!selected.delete(classId) || action !== plan.status || !uuid(divisionId) || savedDestinations.has(divisionId.toLowerCase())
        || divisionName !== (plan.divisionName || plan.name)
        || (action === 'link' ? divisionId !== plan.divisionId : knownDestinations.has(divisionId.toLowerCase()))) throw invalidResponse();
    savedDestinations.add(divisionId.toLowerCase());
  }
  return data;
}
