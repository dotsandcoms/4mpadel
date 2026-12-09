import { isSoloTeam } from './soloEntries.js';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const sameId = (left, right) => String(left ?? '') === String(right ?? '');
const emailKey = value => String(value ?? '').trim().toLowerCase();
const published = new Set(['published', 'in_progress', 'completed']);
const inactiveEntries = new Set(['withdrawn', 'cancelled', 'canceled', 'removed']);
const inactiveEvents = new Set(['withdrawn', 'cancelled', 'canceled', 'finished', 'completed']);

function exactSourceDivision(row, divisions) {
  if (row.division_id) return divisions.find(division => sameId(division.id, row.division_id));
  const matches = divisions.filter(division => division.name === row.division);
  return matches.length === 1 ? matches[0] : null;
}

export function isHostDivisionMoveEvent(event) {
  return Boolean(event?.is_manual === true && !event.is_league && !event.cancelled_at
    && !inactiveEvents.has(emailKey(event.event_status)));
}

export function hostDivisionMoveOptions(event, team, divisions, draws = []) {
  if (!isHostDivisionMoveEvent(event) || !team?.length || team.length > 2 || team.some(row =>
    !uuid(row?.id) || !sameId(row.event_id, event.id) || !emailKey(row.email)
    || inactiveEntries.has(emailKey(row.status)))) return null;
  const eventDivisions = divisions.filter(division => uuid(division?.id)
    && (!division.event_id || sameId(division.event_id, event.id)));
  const [first, second] = team;
  const source = exactSourceDivision(first, eventDivisions);
  const available = division => division?.is_active !== false && !division?.cancelled_at
    && !draws.some(draw => sameId(draw.division_id, division?.id) && (!draw.event_id || sameId(draw.event_id, event.id))
      && (published.has(emailKey(draw.status)) || draw.published_at || draw.completed_at));
  if (!source || !available(source)) return null;
  if (second) {
    if (sameId(first.id, second.id) || emailKey(first.email) === emailKey(second.email)
        || emailKey(first.partner_email) !== emailKey(second.email)
        || emailKey(second.partner_email) !== emailKey(first.email)
        || !sameId(exactSourceDivision(second, eventDivisions)?.id, source.id)) return null;
  } else if (!isSoloTeam(team)) return null;
  const targets = eventDivisions.filter(division => !sameId(division.id, source.id) && available(division));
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

export class HostDivisionMoveUnconfirmed extends Error {
  constructor() {
    super('4M could not confirm whether the move was saved.');
  }
}

async function sendHostMove({ client, event, session, scopeId, source, team, target, isCurrent = () => true, signal, onAttempt }, review) {
  const current = () => {
    if (signal?.aborted || !isCurrent()) throw new Error('The workspace changed. Reopen this division move.');
  };
  current();
  const eventId = String(event?.id ?? ''), organisationId = event?.organisation_id;
  const options = hostDivisionMoveOptions(event, team, [source, target]);
  if (!/^[1-9]\d{0,18}$/.test(eventId)
      || !uuid(organisationId) || scopeId !== `org:${organisationId}` || !session?.user?.id
      || options?.source.id !== source?.id || !options?.targets.some(division => division.id === target?.id)) {
    throw new Error('Choose the exact entries and a different division in the hosting organisation workspace.');
  }
  const ids = team.map(row => row.id).sort();
  const { data: auth, error: authError } = await client.auth.getUser();
  current();
  if (authError || auth?.user?.id !== session.user.id) throw new Error('The signed-in account changed. Reopen this event.');
  const args = { p_event: eventId, p_organisation: organisationId, p_entries: ids, p_target: target.id };
  if (review) {
    checkedReceipt(review, args, source.id, false);
    onAttempt();
  }
  let response;
  try {
    const request = review ? client.rpc('confirm_host_division_move', { ...args, p_review_token: review.reviewToken })
      : client.rpc('review_host_division_move', args);
    response = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  } catch (error) {
    current();
    throw review ? new HostDivisionMoveUnconfirmed() : error;
  }
  current();
  const { data, error, status } = response || {};
  const code = String(error?.code || '');
  if (['PGRST202', '42883'].includes(code)) throw new Error('Organiser division moves are unavailable on this connection.');
  if (code === '40001' && !error.message) throw new Error('The reviewed players, fees or draw changed. Refresh the event and review again.');
  if (review && error && (!code || code.startsWith('08') || (status >= 500 && !/^[A-Z0-9]{5}$/.test(code)))) {
    throw new HostDivisionMoveUnconfirmed();
  }
  if (error) throw new Error(error.message || 'The division move could not be confirmed.');
  try {
    const receipt = checkedReceipt(data, args, source.id, Boolean(review));
    if (review) {
      const { moved, ...confirmed } = receipt;
      if (JSON.stringify(confirmed) !== JSON.stringify(review)) throw new HostDivisionMoveUnconfirmed();
    }
    return receipt;
  } catch (error) {
    throw review ? new HostDivisionMoveUnconfirmed() : error;
  }
}

export const reviewHostDivisionMove = context => sendHostMove(context);
export const confirmHostDivisionMove = ({ review, ...context }) => sendHostMove(context, review);
