import { isHostDivisionMoveEvent } from './hostDivisionMove.js';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const sameId = (left, right) => String(left ?? '') === String(right ?? '');
const key = value => String(value ?? '').trim().toLowerCase();
const lockedDraws = new Set(['published', 'in_progress', 'completed']);
const inactiveEntries = new Set(['withdrawn', 'cancelled', 'canceled', 'removed']);
const eligiblePaymentStatuses = new Set(['', 'pending', 'failed', 'unpaid']);
const methods = new Set(['eft', 'cash', 'comp']);

export function hostEntryDivision(event, registration, divisions) {
  if (!isHostDivisionMoveEvent(event) || !uuid(registration?.id)
    || !sameId(registration.event_id, event.id) || !key(registration.email)
    || inactiveEntries.has(key(registration.status))) return null;
  const matching = divisions.filter(division => uuid(division?.id)
    && (!division.event_id || sameId(division.event_id, event.id))
    && (registration.division_id ? sameId(registration.division_id, division.id) : division.name === registration.division));
  const [division] = matching;
  if (matching.length !== 1 || division.is_active === false || division.cancelled_at) return null;
  return division;
}

export function canRecordHostEntryPayment(registration) {
  return eligiblePaymentStatuses.has(key(registration?.payment_status));
}

export function hostPaymentChangeFor(event, registration, divisions, draws, method) {
  const division = hostEntryDivision(event, registration, divisions);
  if (!division || key(registration.payment_status) !== 'paid' || !methods.has(method)) return null;
  if (method === 'comp' && draws.some(draw => sameId(draw.division_id, division.id)
    && (!draw.event_id || sameId(draw.event_id, event.id))
    && (draw.status !== 'archived' || draw.published_at || draw.completed_at))) return null;
  return { division, method, type: method === 'comp' ? 'remove-comp' : 'correct' };
}

export function hostWithdrawalDivision(event, team, divisions, draws) {
  if (team?.length !== 1 && team?.length !== 2) return null;
  const [first, second] = team;
  const division = hostEntryDivision(event, first, divisions);
  if (!division || draws.some(draw => sameId(draw.division_id, division.id)
    && (!draw.event_id || sameId(draw.event_id, event.id))
    && (lockedDraws.has(key(draw.status)) || draw.published_at || draw.completed_at))) return null;
  if (!second) return key(first.partner_email) || key(first.partner_name) || first.partner_player_id ? null : division;
  if (sameId(first.id, second.id) || key(first.email) === key(second.email)
    || key(first.partner_email) !== key(second.email) || key(second.partner_email) !== key(first.email)
    || !sameId(division.id, hostEntryDivision(event, second, divisions)?.id)) return null;
  return division;
}

export class HostEntryPaymentUnconfirmed extends Error {
  constructor() {
    super('4M could not verify whether the payment was recorded.');
  }
}

function checkedReceipt(data, args, division, review, previousMethod) {
  if (!data || !sameId(data.eventId, args.p_event) || data.organisationId !== args.p_organisation
    || data.registrationId !== args.p_registration || data.divisionId !== division.id
    || data.method !== args.p_method || (previousMethod != null && data.previousMethod !== previousMethod) || typeof data.playerName !== 'string' || !data.playerName.trim()
    || typeof data.division !== 'string' || !data.division.trim()
    || !Number.isSafeInteger(data.amountCents) || (['comp', 'remove_comp'].includes(data.method) ? data.amountCents !== 0 : data.amountCents <= 0)
    || typeof data.reviewToken !== 'string' || !/^[a-f0-9]{64}$/.test(data.reviewToken)
    || (review ? data.recorded !== true || data.reviewToken !== review.reviewToken
      || data.amountCents !== review.amountCents || data.playerName !== review.playerName || data.division !== review.division
      : data.recorded != null)) {
    if (review) throw new HostEntryPaymentUnconfirmed();
    throw new Error('4M could not verify the selected player, division and fee. Refresh the event before trying again.');
  }
  return data;
}

export async function sendHostEntryPayment({ client, event, session, scopeId, registration, division, method, previousMethod, note,
  isCurrent = () => true, signal, onAttempt }, review) {
  const checkCurrent = () => {
    if (signal?.aborted || !isCurrent()) throw new Error('The workspace changed. Reopen the payment.');
  };
  checkCurrent();
  const eventId = String(event?.id ?? '');
  const organisation = event?.organisation_id;
  const userId = session?.user?.id;
  const cleanNote = note?.trim();
  const isChange = previousMethod != null;
  const eligible = isChange ? key(registration?.payment_status) === 'paid'
    && (previousMethod === 'comp' ? method === 'remove_comp'
      : ['eft', 'cash'].includes(previousMethod) && ['eft', 'cash'].includes(method) && previousMethod !== method)
    : methods.has(method) && canRecordHostEntryPayment(registration);
  if (!/^[1-9]\d{0,18}$/.test(eventId) || !uuid(organisation) || scopeId !== 'org:' + organisation || !userId
    || !eligible || !cleanNote || cleanNote.length > 2000
    || !hostEntryDivision(event, registration, [division])) {
    throw new Error('Choose the eligible entry in the hosting organisation and enter a payment note.');
  }
  const { data: auth, error: authError } = await client.auth.getUser();
  checkCurrent();
  if (authError || auth?.user?.id !== userId) throw new Error('The signed-in account changed. Reopen this payment.');
  const args = { p_event: eventId, p_organisation: organisation, p_registration: registration.id, p_method: method };
  if (review) {
    args.p_review_token = review.reviewToken;
    args.p_note = cleanNote;
    onAttempt?.();
  }
  let response;
  try {
    const rpc = isChange
      ? review ? 'confirm_host_manual_payment_change' : 'review_host_manual_payment_change'
      : review ? 'record_host_manual_payment' : 'review_host_manual_payment';
    let request = client.rpc(rpc, args);
    if (signal) request = request.abortSignal(signal);
    response = await request;
  } catch (error) {
    if (review) throw new HostEntryPaymentUnconfirmed();
    throw error;
  }
  checkCurrent();
  if (response.error) {
    if (review && (!response.error.code || response.status === 0 || response.status >= 500)) throw new HostEntryPaymentUnconfirmed();
    if (review && response.error.code === '55P03') throw new HostEntryPaymentUnconfirmed();
    if (!isChange && review && response.error.code === '40001') throw new Error('The entry or fee changed. Review the payment again.');
    throw new Error(response.error.message || '4M could not verify this payment.');
  }
  return checkedReceipt(response.data, args, division, review, previousMethod);
}
