import { resolveRegistrationDivision } from '../../utils/registrationDivision.js';
import { isSoloTeam } from './soloEntries.js';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const sameId = (left, right) => String(left ?? '') === String(right ?? '');
const emailKey = value => String(value ?? '').trim().toLowerCase();
const published = new Set(['published', 'in_progress', 'completed']);
const inactiveEntries = new Set(['withdrawn', 'cancelled', 'canceled', 'removed']);

export function isHostDivisionMoveEvent(event) {
  return Boolean(event?.is_manual === true && !event.is_league && !event.cancelled_at
    && !['cancelled', 'canceled', 'withdrawn', 'finished', 'completed'].includes(event.event_status));
}

export function hostDivisionMoveOptions(event, team, divisions, draws = []) {
  if (!isHostDivisionMoveEvent(event) || !team?.length || team.length > 2 || team.some(row =>
    !uuid(row?.id) || !sameId(row.event_id, event.id) || !emailKey(row.email)
    || inactiveEntries.has(String(row.status ?? '').toLowerCase()))) return null;
  const [first, second] = team;
  const source = resolveRegistrationDivision(first, divisions);
  const available = division => division?.is_active !== false && !division?.cancelled_at
    && !draws.some(draw => sameId(draw.division_id, division?.id) && published.has(draw.status));
  if (!source || !available(source)) return null;
  if (second) {
    if (sameId(first.id, second.id) || !emailKey(first.email) || !emailKey(second.email)
        || emailKey(first.email) === emailKey(second.email) || emailKey(first.partner_email) !== emailKey(second.email)
        || emailKey(second.partner_email) !== emailKey(first.email)
        || !sameId(resolveRegistrationDivision(second, divisions)?.id, source.id)) return null;
  } else if (!isSoloTeam(team)) return null;
  const targets = divisions.filter(division => !sameId(division.id, source.id) && available(division));
  return targets.length ? { source, targets } : null;
}

const verifiedDivision = division => uuid(division?.id) && typeof division.name === 'string' && Boolean(division.name.trim())
  && Number.isSafeInteger(division.feeCents) && division.feeCents >= 0;
const optionalStatus = value => value === null || typeof value === 'string';

function checkedReceipt(data, args, sourceId, moved) {
  if (data?.eventId !== args.p_event || data.organisationId !== args.p_organisation
      || !verifiedDivision(data.source) || !verifiedDivision(data.target)
      || data.source.id !== sourceId || data.target.id !== args.p_target
      || typeof data.reviewToken !== 'string' || !/^[a-f0-9]{64}$/.test(data.reviewToken)
      || (moved ? data.moved !== true : data.moved != null)
      || !Array.isArray(data.entries) || data.entries.length !== args.p_entries.length
      || data.entries.some((row, index) => row?.id !== args.p_entries[index] || typeof row.name !== 'string' || !row.name.trim()
        || ![row.status, row.paymentStatus, row.nextPaymentStatus].every(optionalStatus))) {
    throw new Error('The server did not verify the selected entries and divisions. Refresh the event before trying again.');
  }
  return { eventId: data.eventId, organisationId: data.organisationId,
    source: { id: data.source.id, name: data.source.name, feeCents: data.source.feeCents },
    target: { id: data.target.id, name: data.target.name, feeCents: data.target.feeCents },
    entries: data.entries.map(({ id, name, status, paymentStatus, nextPaymentStatus }) => ({ id, name, status, paymentStatus, nextPaymentStatus })),
    reviewToken: data.reviewToken, ...(moved && { moved: true }) };
}

async function sendHostMove({ client, event, session, scopeId, source, team, target, isCurrent, signal, onAttempt }, review) {
  const current = () => {
    if (signal?.aborted || !isCurrent()) throw new Error('The workspace changed. Reopen this division move.');
  };
  current();
  const eventId = String(event?.id ?? ''), organisationId = event?.organisation_id;
  const ids = team.map(row => row.id).sort();
  if (!isHostDivisionMoveEvent(event) || !/^[1-9]\d{0,18}$/.test(eventId)
      || !uuid(organisationId) || scopeId !== `org:${organisationId}` || !session?.user?.id
      || ids.length < 1 || ids.length > 2 || new Set(ids).size !== ids.length || !ids.every(uuid)
      || !uuid(source?.id) || !uuid(target?.id) || sameId(source.id, target.id)) {
    throw new Error('Choose the exact entries and a different division in the hosting organisation workspace.');
  }
  const { data: auth, error: authError } = await client.auth.getUser();
  current();
  if (authError || auth?.user?.id !== session.user.id) throw new Error('The signed-in account changed. Reopen this event.');
  const args = { p_event: eventId, p_organisation: organisationId, p_entries: ids, p_target: target.id };
  if (review) {
    checkedReceipt(review, args, source.id, false);
    onAttempt();
  }
  const request = review ? client.rpc('confirm_host_division_move', { ...args, p_review_token: review.reviewToken })
    : client.rpc('review_host_division_move', args);
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  current();
  if (['PGRST202', '42883'].includes(error?.code)) throw new Error('Organiser division moves are unavailable on this connection.');
  if (error?.code === '40001' && !error.message) throw new Error('The reviewed players, fees or draw changed. Refresh the event and review again.');
  if (error) throw new Error(error.message || 'The division move could not be confirmed.');
  const receipt = checkedReceipt(data, args, source.id, Boolean(review));
  if (review) {
    const { moved, ...confirmed } = receipt;
    if (!moved || JSON.stringify(confirmed) !== JSON.stringify(review)) {
      throw new Error('The server response did not match the reviewed move. Check the refreshed event to confirm the outcome.');
    }
  }
  return receipt;
}

export const reviewHostDivisionMove = context => sendHostMove(context);
export const confirmHostDivisionMove = ({ review, ...context }) => sendHostMove(context, review);
