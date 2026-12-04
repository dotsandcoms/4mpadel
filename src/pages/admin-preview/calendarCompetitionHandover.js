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

export const hasTournamentHandoverSource = event => Boolean(event) && (event.is_manual === true || exactId(calendarRankedinId(event))) && !event._demo
  && !event.is_weekly && !event.series_id && !event.is_quick_event && !event.is_league;

export const canReviewCompetitionHandover = event => hasTournamentHandoverSource(event)
  && exactId(calendarRankedinId(event)) && eventPhase(event) === 'Upcoming';

export class CompetitionHandoverUnavailable extends Error {
  constructor() { super('Competition handover is unavailable on this connection.'); }
}

export class CompetitionTransferChanged extends Error {
  constructor() { super('The roster or 4M entries changed. Review the pair transfer again.'); }
}

export class CompetitionReceiptLinksChanged extends Error {
  constructor() { super('The roster or receipts changed. Review the current receipt links again.'); }
}

export class CompetitionPaidPairsChanged extends Error {
  constructor() { super('The roster or receipts changed. Review the paid pairs again.'); }
}

export class CompetitionPaidPairsUnconfirmed extends Error {
  constructor() { super('4M could not confirm whether the selected pairs were added.'); }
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
  const external = data?.registrationSource === 'rankedin';
  if (data?.eventId !== String(event.id) || typeof data.eventName !== 'string' || !data.eventName.trim()
      || !states.includes(data.state) || data.startDate !== null && (!dayKey(data.startDate) || dayKey(data.startDate) !== data.startDate)
      || (data.registrationSource == null ? data.registrationSource === null && ['ready', 'complete'].includes(data.state)
        : !['rankedin', '4m'].includes(data.registrationSource))
      || data.providerId !== null && !exactId(data.providerId)
      || data.reason !== null && typeof data.reason !== 'string'
      || (data.state === 'ready' ? !exactId(data.providerId) || !reviewToken(data.reviewToken)
        : data.reviewToken !== null)
      || (data.state === 'complete' ? !exactId(data.providerId) || !timestamp(data.handedOverAt) : data.handedOverAt !== null)
      || (requireSource && (data.state === 'ready' ? !check || !sourceStates.includes(check.state)
        || check.providerId !== data.providerId || !timestamp(check.checkedAt)
        || (check.state === 'clear' ? check.reason !== null : typeof check.reason !== 'string' || !/^[a-z_]{1,60}$/.test(check.reason))
        || (check.state === 'clear' && external && check.registrationClosed !== true)
        || (check.roster != null && (check.state !== 'clear' || !validRosterReview(check.roster)))
        || (check.state === 'clear' && hasRosterExport !== Boolean(check.roster?.exportDigest))
        : check !== null))
      || (approved && (data.providerId !== approved.providerId || data.eventName !== approved.eventName || data.startDate !== approved.startDate
        || (approved.registrationSource === 'rankedin') !== external
        || (data.state !== 'complete' && (data.state !== 'ready' || check?.state === 'clear' || data.reviewToken !== approved.reviewToken))))) {
    throw new Error('The server did not confirm this exact event handover.');
  }
  if (data.state === 'ready' && (data.providerId !== calendarRankedinId(event) || external !== (event.is_manual !== true)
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

async function invokeHandover({ client, expectedUserId, scopeId, isCurrent, signal }, body, {
  onAttempt, onConflict, onUnconfirmed, rosterExport,
} = {}) {
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent });
  signal?.throwIfAborted();
  if (!client.functions?.invoke) throw new CompetitionHandoverUnavailable();
  if (rosterExport) {
    body.rosterExport = { classes: rosterExport.classes.map(({ name, players }) => ({ name, players })) };
  }
  onAttempt?.();
  let response;
  try {
    response = await client.functions.invoke('event-competition-handover', { body, signal, timeout: 24_000 });
  } catch (error) {
    if (!onUnconfirmed) throw error;
    response = { error };
  }
  if (!isCurrent()) throw new Error('The workspace changed. Open the Calendar record again.');
  const { data, error } = response;
  const status = error?.context?.status;
  if (status === 401 || status === 403) throw new Error('A verified super-admin account is required.');
  if (status === 409) throw onConflict?.() ?? new Error('This event or its roster changed after review.');
  if (error) {
    if (onUnconfirmed && (!Number.isInteger(status) || status >= 500)) throw onUnconfirmed();
    throw new CompetitionHandoverUnavailable();
  }
  return data;
}

async function callHandover({ event, approved, rosterExport, onAttempt, ...access }) {
  const eventId = exactEventId(event);
  const body = approved ? { action: 'confirm', eventId, reviewToken: approved.reviewToken,
    ...(approved.sourceCheck.roster && { rosterToken: approved.sourceCheck.roster.rosterToken }) } : { action: 'review', eventId };
  const data = await invokeHandover(access, body, { onAttempt: approved ? onAttempt : undefined, rosterExport });
  return decodeHandover(data, event, { requireSource: true, approved, hasRosterExport: Boolean(rosterExport) });
}

export const reviewCompetitionHandover = access => callHandover(access);

export async function confirmCompetitionHandover({ review, ...access }) {
  if (review?.state !== 'ready' || review.sourceCheck?.state !== 'clear' || !reviewToken(review.reviewToken)
      || review.eventId !== String(access.event.id) || !canReviewCompetitionHandover(access.event)
      || review.providerId !== calendarRankedinId(access.event) || review.sourceCheck.providerId !== review.providerId
      || (access.event.is_manual !== true && (review.registrationSource !== 'rankedin' || review.sourceCheck.registrationClosed !== true))
      || (review.sourceCheck.roster != null && !validRosterReview(review.sourceCheck.roster))
      || Boolean(access.rosterExport) !== Boolean(review.sourceCheck.roster?.exportDigest)) {
    throw new Error('Review the exact competition source before confirming the move.');
  }
  return callHandover({ ...access, approved: review });
}

const pairCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 4000;
const displayName = value => typeof value === 'string' && value.trim().length > 0;

function decodeTransfer(data, event, review) {
  const failure = 'The server did not verify this exact pair transfer.';
  if (data?.eventId !== exactEventId(event) || data.providerId !== calendarRankedinId(event)) throw new Error(failure);
  const { eventId, providerId, state } = data;
  if (state === 'blocked' && timestamp(data.checkedAt) && typeof data.reason === 'string' && /^[a-z_]{1,60}$/.test(data.reason)) {
    return { eventId, providerId, state, checkedAt: data.checkedAt, reason: data.reason };
  }
  if (review) {
    if (state !== 'complete' || data.transferred !== review.entries.length || !pairCount(data.remaining)
        || data.remaining !== review.blocked) throw new Error(failure);
    return { eventId, providerId, state, transferred: data.transferred, remaining: data.remaining };
  }
  if (state !== 'ready' || !timestamp(data.checkedAt) || !reviewToken(data.transferToken)
      || !pairCount(data.existing) || !pairCount(data.blocked) || !Array.isArray(data.entries)
      || !pairCount(data.existing + data.blocked + data.entries.length)) throw new Error(failure);

  const rows = new Set();
  const divisions = new Map();
  const entries = data.entries.map(entry => {
    if (!exactId(entry?.classId) || !exactId(entry.entryId) || !displayName(entry.divisionName)
      || !Array.isArray(entry.players) || entry.players.length !== 2 || !entry.players.every(displayName)) throw new Error(failure);
    const row = `${entry.classId}:${entry.entryId}`;
    if (rows.has(row) || (divisions.has(entry.classId) && divisions.get(entry.classId) !== entry.divisionName)) throw new Error(failure);
    rows.add(row);
    divisions.set(entry.classId, entry.divisionName);
    return { classId: entry.classId, entryId: entry.entryId, divisionName: entry.divisionName, players: entry.players };
  });
  return { eventId, providerId, state, checkedAt: data.checkedAt, transferToken: data.transferToken,
    existing: data.existing, blocked: data.blocked, entries };
}

export async function reviewCompetitionRosterTransfer({ event, rosterExport, ...access }) {
  if (!canReviewCompetitionHandover(event)) throw new Error('Choose an upcoming 4M tournament with a RankedIn roster.');
  const body = { action: 'transfer_review', eventId: exactEventId(event) };
  const data = await invokeHandover(access, body, { onConflict: () => new CompetitionTransferChanged(), rosterExport });
  return decodeTransfer(data, event);
}

export async function confirmCompetitionRosterTransfer({ event, review, rosterExport, onAttempt, ...access }) {
  if (!canReviewCompetitionHandover(event) || review?.state !== 'ready' || !reviewToken(review.transferToken)
      || review.eventId !== exactEventId(event) || review.providerId !== calendarRankedinId(event)
      || !review.entries?.length) throw new Error('Review the exact RankedIn pairs before bringing them into 4M.');
  const body = { action: 'transfer_confirm', eventId: review.eventId, transferToken: review.transferToken };
  const data = await invokeHandover(access, body, { onConflict: () => new CompetitionTransferChanged(), rosterExport, onAttempt });
  return decodeTransfer(data, event, review);
}

const receiptIdFormat = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxReceiptLinks = 100;
const receiptLabel = (value, limit) => displayName(value) && [...value].length <= limit
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const receiptAmount = amount => typeof amount === 'number' && amount > 0
  && Number.isSafeInteger(Math.round(amount * 100)) && Math.round(amount * 100) / 100 === amount;
const receiptLinkFailure = () => new Error('The server did not verify these exact receipt links.');

function decodeReceiptLinks(data, event, approvedLinks) {
  const eventId = exactEventId(event);
  const providerId = calendarRankedinId(event);
  if (data?.eventId !== eventId || data.providerId !== providerId) throw receiptLinkFailure();
  const { state, checkedAt, reason } = data;
  if (state === 'blocked' && timestamp(checkedAt) && typeof reason === 'string' && /^[a-z_]{1,60}$/.test(reason)) {
    return { eventId, providerId, state, checkedAt, reason };
  }
  const confirming = Boolean(approvedLinks);
  const rawLinks = confirming ? data.linked : data.links;
  if (!Array.isArray(rawLinks) || rawLinks.length > maxReceiptLinks || (confirming
    ? state !== 'complete' || rawLinks.length !== approvedLinks.size
    : state !== 'ready' || !timestamp(checkedAt) || !reviewToken(data.reviewToken)
      || (data.moreAvailable !== undefined && typeof data.moreAvailable !== 'boolean')
      || (data.moreAvailable && rawLinks.length !== maxReceiptLinks))) throw receiptLinkFailure();

  const seen = new Set();
  const links = rawLinks.map(row => {
    const { receiptId, receiptReference, playerName, divisionName, amount, currency } = row || {};
    if (typeof receiptId !== 'string' || !receiptIdFormat.test(receiptId) || seen.has(receiptId)
        || !receiptLabel(receiptReference, 160) || !receiptLabel(playerName, 200) || !receiptLabel(divisionName, 512)
        || !receiptAmount(amount) || currency !== 'ZAR') throw receiptLinkFailure();
    const link = { receiptId, receiptReference, playerName, divisionName, amount, currency };
    if (confirming) {
      const approved = approvedLinks.get(receiptId);
      if (!approved || Object.keys(link).some(key => link[key] !== approved[key])) throw receiptLinkFailure();
    }
    seen.add(receiptId);
    return link;
  });
  return confirming ? { eventId, providerId, state, linked: links }
    : { eventId, providerId, state, checkedAt, reviewToken: data.reviewToken, links, moreAvailable: data.moreAvailable === true };
}

function canReviewExternalReceipts(event) {
  return canReviewCompetitionHandover(event) && event.is_manual !== true;
}

export async function reviewCompetitionReceiptLinks({ event, rosterExport, ...access }) {
  if (!canReviewExternalReceipts(event)) throw new Error('Choose an upcoming tournament with RankedIn registration.');
  const body = { action: 'paid_receipt_review', eventId: exactEventId(event) };
  const data = await invokeHandover(access, body, { onConflict: () => new CompetitionReceiptLinksChanged(), rosterExport });
  return decodeReceiptLinks(data, event);
}

export async function confirmCompetitionReceiptLinks({ event, review, receiptIds, rosterExport, onAttempt, ...access }) {
  if (!canReviewExternalReceipts(event) || review?.state !== 'ready' || !reviewToken(review.reviewToken)
      || review.eventId !== exactEventId(event) || review.providerId !== calendarRankedinId(event)
      || !Array.isArray(receiptIds) || !receiptIds.length || receiptIds.length > maxReceiptLinks
      || new Set(receiptIds).size !== receiptIds.length) {
    throw new Error('Select the reviewed receipts to link to their paid 4M entries.');
  }
  const selected = new Set(receiptIds);
  const approvedLinks = new Map(review.links.filter(link => selected.has(link.receiptId)).map(link => [link.receiptId, link]));
  if (approvedLinks.size !== receiptIds.length) throw receiptLinkFailure();
  const body = { action: 'paid_receipt_confirm', eventId: review.eventId, reviewToken: review.reviewToken, receiptIds };
  const data = await invokeHandover(access, body, { onConflict: () => new CompetitionReceiptLinksChanged(), rosterExport, onAttempt });
  return decodeReceiptLinks(data, event, approvedLinks);
}

const maxPaidPairs = 50;
export const paidPairKey = ({ classId, entryId }) => `${classId}:${entryId}`;
const paidPairFailure = () => new Error('The server did not verify these exact paid pairs.');

function decodePaidPairs(data, event, selectedCount) {
  const eventId = exactEventId(event);
  const providerId = calendarRankedinId(event);
  if (data?.eventId !== eventId || data.providerId !== providerId) throw paidPairFailure();
  const { state, checkedAt, reason } = data;
  if (state === 'blocked' && timestamp(checkedAt) && typeof reason === 'string' && /^[a-z_]{1,60}$/.test(reason)) {
    return { eventId, providerId, state, checkedAt, reason };
  }
  if (selectedCount) {
    if (state !== 'complete' || data.transferred !== selectedCount || !Number.isSafeInteger(data.remaining)
      || data.remaining < 0) throw paidPairFailure();
    return { eventId, providerId, state, transferred: data.transferred, remaining: data.remaining };
  }
  if (state !== 'ready' || !timestamp(checkedAt) || !reviewToken(data.reviewToken)
      || !Array.isArray(data.entries) || data.entries.length > maxPaidPairs || typeof data.moreAvailable !== 'boolean'
      || (data.moreAvailable && data.entries.length !== maxPaidPairs)) throw paidPairFailure();
  const seen = new Set();
  const entries = data.entries.map(row => {
    const { classId, entryId, divisionName, players, payments } = row || {};
    const key = paidPairKey({ classId, entryId });
    if (!exactId(classId) || !exactId(entryId) || seen.has(key) || !receiptLabel(divisionName, 512)
      || !Array.isArray(players) || players.length !== 2 || players.some(name => !receiptLabel(name, 200))
      || !Array.isArray(payments) || payments.length !== 2 || !payments.some(payment => payment?.status === 'paid')) throw paidPairFailure();
    seen.add(key);
    return { classId, entryId, divisionName, players, payments: payments.map(payment => {
      const { status, receiptReference, amount, currency } = payment || {};
      if (status === 'pending') return { status };
      if (status !== 'paid' || !receiptLabel(receiptReference, 160) || !receiptAmount(amount) || currency !== 'ZAR') throw paidPairFailure();
      return { status, receiptReference, amount, currency };
    }) };
  });
  return { eventId, providerId, state, checkedAt, reviewToken: data.reviewToken, entries, moreAvailable: data.moreAvailable };
}

export async function reviewCompetitionPaidPairs({ event, rosterExport, ...access }) {
  if (!canReviewExternalReceipts(event)) throw new Error('Choose an upcoming tournament with RankedIn registration.');
  const data = await invokeHandover(access, { action: 'paid_pair_review', eventId: exactEventId(event) },
    { onConflict: () => new CompetitionPaidPairsChanged(), rosterExport });
  return decodePaidPairs(data, event);
}

export async function confirmCompetitionPaidPairs({ event, review, pairs, rosterExport, onAttempt, ...access }) {
  if (!canReviewExternalReceipts(event) || review?.state !== 'ready' || !reviewToken(review.reviewToken)
    || review.eventId !== exactEventId(event) || review.providerId !== calendarRankedinId(event)
    || !Array.isArray(pairs) || !pairs.length || pairs.length > maxPaidPairs) throw paidPairFailure();
  const reviewed = new Set(review.entries.map(paidPairKey));
  if (pairs.some(pair => !reviewed.delete(paidPairKey(pair)))) throw paidPairFailure();
  const body = { action: 'paid_pair_confirm', eventId: review.eventId, reviewToken: review.reviewToken,
    pairs: pairs.map(({ classId, entryId }) => ({ classId, entryId })) };
  const data = await invokeHandover(access, body, {
    onConflict: () => new CompetitionPaidPairsChanged(), onUnconfirmed: () => new CompetitionPaidPairsUnconfirmed(),
    rosterExport, onAttempt,
  });
  try {
    return decodePaidPairs(data, event, pairs.length);
  } catch {
    throw new CompetitionPaidPairsUnconfirmed();
  }
}
