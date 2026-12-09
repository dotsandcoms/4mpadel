import { invokeEventRefund } from '../../utils/removeEventEntries.js';

const countFields = ['pendingEntries', 'approvedEntries', 'paidFees', 'startedFees', 'legacyEntries'];
const count = value => Number.isSafeInteger(value) && value >= 0;
const roundNumber = value => count(value) && value > 0;
const exactEventId = value => /^[1-9]\d{0,18}$/.test(String(value))
  && (String(value).length < 19 || String(value) <= '9223372036854775807')
  && (typeof value !== 'number' || Number.isSafeInteger(value));

export const isNativeLeagueCancellationEvent = event => event?.is_manual === true && event.is_league === true
  && !event.is_weekly && !event.is_quick_event && exactEventId(event.id);

async function verifyActor({ client, event, session, scopeId, signal, isCurrent }) {
  const check = () => {
    if (signal?.aborted || !isCurrent()) throw new Error('The workspace changed. Reopen the league cancellation.');
  };
  check();
  const organisation = scopeId === 'all' ? null : event?.organisation_id;
  if (!isNativeLeagueCancellationEvent(event) || !session?.user?.id
      || (scopeId !== 'all' && (!organisation || scopeId !== `org:${organisation}`))) {
    throw new Error('Open the league in the workspace of its approved host or in All 4M Padel.');
  }
  const { data, error } = await client.auth.getUser();
  check();
  if (error || data?.user?.id !== session.user.id) throw new Error('Your signed-in account changed. Reopen the league.');
  return { check, organisation };
}

function verifyReceipt(data, event, expected) {
  if (data?.eventId !== String(event.id) || typeof data.eventName !== 'string' || !data.eventName.trim()
      || !['team', 'club'].includes(data.kind) || (data.kind === 'club' ? !roundNumber(data.round) : data.round !== null)
      || !['ready', 'blocked', 'cancelled'].includes(data.state) || !countFields.every(key => count(data[key]))
      || (data.reason !== null && typeof data.reason !== 'string')
      || (data.state === 'ready' ? typeof data.reviewToken !== 'string' || !/^[a-f0-9]{64}$/.test(data.reviewToken) : data.reviewToken !== null)
      || (data.state === 'cancelled' ? typeof data.cancelledAt !== 'string' || !Number.isFinite(Date.parse(data.cancelledAt)) : data.cancelledAt !== null)
      || (expected && (data.kind !== expected.kind || data.round !== expected.round))
      || (data.state === 'ready' && data.eventName !== (event.event_name?.trim() || 'League'))) {
    throw new Error('The server did not return the exact league and round. Refresh the event before reviewing again.');
  }
  return data;
}

async function requestCancellation(context, approved) {
  const { client, event, expected, signal, onAttempt } = context;
  const { check, organisation } = await verifyActor(context);
  const args = { p_event: String(event.id), ...(organisation ? { p_organisation: organisation } : {}) };
  if (approved) onAttempt();
  const request = approved ? client.rpc('confirm_native_league_cancellation', {
    ...args, p_review_token: approved.review.reviewToken, p_reason: approved.reason,
  }) : client.rpc('review_native_league_cancellation', args);
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  check();
  if (['PGRST202', '42883'].includes(error?.code)) throw new Error('League cancellation is unavailable on this connection.');
  if (error?.code === '40001') throw new Error('The league changed after review. Review the current entries and fees before confirming again.');
  if (error) throw new Error(error.message || 'The league cancellation could not be checked.');
  const receipt = verifyReceipt(data, event, expected);
  if (approved && (receipt.state !== 'cancelled' || receipt.eventName !== approved.review.eventName
      || receipt.reason !== approved.reason || !countFields.every(key => receipt[key] === approved.review[key]))) {
    throw new Error('The reviewed league cancellation could not be confirmed. Check the saved event for its current status.');
  }
  return receipt;
}

export const reviewNativeLeagueCancellation = context => requestCancellation(context);

export async function confirmNativeLeagueCancellation({ review, reason, ...context }) {
  verifyReceipt(review, context.event, context.expected);
  if (review.state !== 'ready' || context.event.event_status === 'cancelled') throw new Error('Review the current league before confirming cancellation.');
  return requestCancellation({ ...context, expected: review }, { review, reason: reason.trim() || null });
}

export async function processLeagueCancellationRefunds({ receipt, onAttempt, ...context }) {
  verifyReceipt(receipt, context.event, context.expected);
  const eventId = receipt.eventId;
  if (receipt.state !== 'cancelled' || receipt.kind !== 'club') {
    throw new Error('Choose the saved cancellation for this Club League round.');
  }
  const { check, organisation } = await verifyActor(context);
  const request = {
    action: 'process_club_league_cancellation_refunds', event_id: eventId, round_number: receipt.round,
    ...(organisation ? { expected_organisation_id: organisation } : {}),
  };
  onAttempt();
  let result;
  do {
    check();
    result = await invokeEventRefund(context.client, request);
    check();
    if (result?.eventId !== eventId || result.roundNumber !== receipt.round
        || !['complete', 'processing', 'needs_attention'].includes(result.status)
        || !['processed', 'processing', 'needsAttention', 'pending'].every(key => count(result[key]))
        || (result.hasMore !== undefined && typeof result.hasMore !== 'boolean')) {
      throw new Error('The refund service did not confirm this Club League round.');
    }
  } while (result.hasMore === true);
  return result;
}
