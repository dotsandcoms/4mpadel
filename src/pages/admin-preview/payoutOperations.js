import { calculateEventSettlement, eventPayoutRequestLimit, loadEventCashVerification } from '../../utils/eventSettlement.admin.js';
import { clearOverviewCache } from '../../utils/eventFinanceOverviewCache.js';
import { fetchAllRows } from '../../utils/fetchAllRows.js';
import { isActivePayoutRequest } from '../../utils/organisationBanking.js';
import { organisationBanking } from './reviewOrganisationBanking.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { verifyEventOperationAccess } from './eventOperationAccess.js';

import { loadSettlementStates, payoutHold } from './settlementReview.js';

const PAYOUT_ADMIN_EMAIL = 'markstillerman@gmail.com';
const accountRoles = ['owner', 'admin'];
export function payoutScope(session, permissions, scopeId) {
  if (!session?.user?.id) return null;
  const platform = permissions?.role === 'super_admin';
  const organisationId = scopeId?.startsWith('org:') ? scopeId.slice(4) : '';
  const authorised = permissions?.orgs?.find(org => org.id === organisationId && accountRoles.includes(org.member_role));
  if (organisationId && (authorised || platform)) return { platform, organisationId, organisation: authorised };
  return platform && scopeId === 'all' ? { platform } : null;
}

export async function verifyPayoutIdentity(client, session, signal) {
  const auth = await client.auth.getUser();
  signal?.throwIfAborted();
  if (!session?.user?.id || auth.error || auth.data?.user?.id !== session.user.id) throw new Error('Sign in again to manage payouts.');
}

export async function loadPayoutWorkspace(client, session, organisationId, signal) {
  await verifyPayoutIdentity(client, session, signal);
  // The banking RPC validates the current session and the organisation's owner/admin role.
  const banking = await organisationBanking('summary', organisationId, {}, client);
  signal?.throwIfAborted();
  if (typeof banking?.saved !== 'boolean') throw new Error('Banking access could not be verified.');
  const [requests, events] = await Promise.all([
    organisationBanking('list', organisationId, {}, client),
    fetchAllRows(() => {
      signal?.throwIfAborted();
      return client.from('calendar').select('id, event_name, start_date')
        .eq('organisation_id', organisationId).eq('is_manual', true).order('start_date', { ascending: false }).order('id');
    }),
  ]);
  signal?.throwIfAborted();
  if (!Array.isArray(requests?.requests)) throw new Error('Payout requests could not be verified.');
  const canProcess = requests.can_process === true;
  const pendingIds = canProcess ? [...new Set(requests.requests.filter(row => isActivePayoutRequest(row.status)).map(row => Number(row.event_id)))] : [];
  // Keep cancellation and the recorded history available if a check fails.
  const checks = await loadSettlementStates(client, pendingIds, signal).catch(() => new Map());
  signal?.throwIfAborted();
  return { banking, requests: requests.requests, canProcess, events, checks };
}

export async function loadPayoutSettlement(client, organisationId, eventId, signal) {
  const id = Number(eventId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Select an event.');
  const eventPromise = client.from('calendar')
    .select('id, organisation_id, is_manual, finance_managed, event_name, start_date, end_date, entry_fee, category_fees, early_bird_fee, early_bird_ends_at, organiser_interim_payments, organiser_settlement_confirmation')
    .eq('organisation_id', organisationId).eq('is_manual', true).eq('id', id).single();
  const { data: event, error: eventError } = await eventPromise;
  signal?.throwIfAborted();
  if (eventError || !event || event.organisation_id !== organisationId || Number(event.id) !== id) throw new Error('This event is unavailable for this organisation.');
  const [{ data: recorded, error }, checks] = await Promise.all([
    client.rpc('event_finance_overview_source', { p_event_ids: [id] }),
    loadSettlementStates(client, [id], signal),
  ]);
  signal?.throwIfAborted();
  if (error || recorded?.events?.length !== 1 || Number(recorded.events[0].id) !== id
      || ['registrations', 'payments', 'divisions', 'refunds'].some(key => !Array.isArray(recorded[key]))) {
    throw new Error('Current event finances could not be verified.');
  }
  const verification = await loadEventCashVerification(client, id);
  signal?.throwIfAborted();
  if (!verification.complete) throw new Error('Paystack verification is incomplete. Refresh before requesting a payout.');
  const snapshot = { ...event, ...recorded.events[0] };
  const settlement = calculateEventSettlement({ ...recorded, event: snapshot, verification });
  const rules = eventPayoutRequestLimit(snapshot, settlement);
  const state = checks.get(id);
  const hold = payoutHold(state);
  const historical = snapshot.finance_managed === true && state?.stage === 'Complete' && state.days > 0
    && state.draws === 0 && !state.finished_at && [null, 'results', 'rankedin', 'signoff'].includes(state.hold);
  return { event: snapshot, settlement, hold, historical, rules: hold
    ? { ...rules, blockedReason: hold, helperText: '', maxRequestable: 0, canRequest: false } : rules };
}

// A historical transfer is a ledger entry only. Never route it through
// organisation_banking or the payout request email handler.
export async function saveHistoricalPayment({ client, session, event, amount, paidAt, reference, isCurrent, onAttempt }) {
  await verifyPayoutIdentity(client, session);
  if (!isCurrent()) throw new Error('The selected event changed.');
  const previous = event.organiser_interim_payments ?? [];
  onAttempt();
  clearOverviewCache();
  const { data, error } = await client.rpc('record_historical_organiser_payment', {
    p_event_id: Number(event.id), p_organisation_id: event.organisation_id, p_amount: amount,
    p_paid_at: paidAt, p_reference: reference, p_expected_payments: previous,
  });
  if (error) {
    if (error.code === '42501') throw new Error('Active Super Admin access is required.');
    if (error.code === '40001') throw new Error('Payout history changed. Check the latest payments.');
    if (error.code === 'P0001' && /^(This event |This transfer reference |Enter a valid )/.test(error.message)) {
      throw new Error(error.message);
    }
  }
  if (error || !data?.id || data.source !== 'historical' || Number(data.amount) !== amount
      || data.paid_at !== paidAt || previous.some(row => row.id === data.id)) {
    throw new Error('Payment could not be confirmed. Check Recorded payouts before trying again.');
  }
  clearOverviewCache();
  return data;
}

export const canRemoveRecordedPayout = row => Boolean(row?.id) && row.source !== 'historical'
  && !row.request_id && !String(row.note || '').startsWith('Manual payout request ');

export function canRecordEventPayout(event) {
  return [true, false, null].includes(event.is_manual) && Number.isSafeInteger(Number(event.id)) && Number(event.id) > 0
    && typeof event.event_name === 'string'
    && (event.organisation_id === null || Boolean(event.organisation_id))
    && (event.organiser_interim_payments === null || Array.isArray(event.organiser_interim_payments));
}

export async function saveStatementPayout({ client, session, scopeId, event, action, isCurrent, onAttempt }) {
  const eventId = Number(event.id);
  const imported = event.is_manual === false || event.is_manual === null;
  if (!canRecordEventPayout(event) || !['record_interim', 'remove_interim'].includes(action.kind)) {
    throw new Error('Choose an event with a verified payout history.');
  }
  const authority = { client, scopeId, expectedUserId: session?.user?.id, isCurrent };
  const verifyActor = () => verifyCalendarPlatformActor(authority);
  await verifyActor();
  const { event: current } = await verifyEventOperationAccess({ ...authority, eventId });
  if (!isCurrent() || current.is_manual !== event.is_manual || current.organisation_id !== event.organisation_id) {
    throw new Error('This event changed. Reopen the statement before saving.');
  }
  if (action.kind === 'record_interim') {
    const state = (await loadSettlementStates(client, [eventId])).get(eventId);
    if (payoutHold(state)) throw new Error(payoutHold(state));
    if (imported && state.stage !== 'Complete') throw new Error('Complete the event before recording a transfer.');
  }
  return updateRecordedPayout({ client, session, organisationId: event.organisation_id,
    action: { ...action, input: { ...action.input, eventId } }, review: { event, verifyActor, onAttempt } });
}

async function updateRecordedPayout({ client, session, organisationId, action, signal, review }) {
  if (!organisationId && !review) throw new Error('Select an organisation.');
  if (!review) {
    const auth = await client.auth.getUser();
    signal?.throwIfAborted();
    const user = auth.data?.user;
    if (auth.error || !user?.email || user.id !== session.user.id) throw new Error('Sign in again to edit recorded payouts.');
    const access = await client.rpc('is_super_admin', { user_email: user.email });
    signal?.throwIfAborted();
    if (access.error || access.data !== true) throw new Error('Platform super-admin access is required to edit recorded payouts.');
  }

  const { eventId } = action.input;
  const scope = query => {
    query = query.eq('id', eventId);
    query = organisationId === null ? query.is('organisation_id', null) : query.eq('organisation_id', organisationId);
    if (!review) return query;
    query = query.eq('event_name', review.event.event_name);
    return review.event.is_manual === null ? query.is('is_manual', null) : query.eq('is_manual', review.event.is_manual);
  };
  const { data: event, error } = await scope(client.from('calendar').select('organiser_interim_payments')).maybeSingle();
  signal?.throwIfAborted();
  if (error || !event) throw new Error('The selected event payout history is unavailable.');
  const original = event.organiser_interim_payments;
  if (original !== null && !Array.isArray(original)) throw new Error('The event payout history needs review.');
  if (review && JSON.stringify(original) !== JSON.stringify(review.event.organiser_interim_payments)) {
    throw new Error('Payout history changed. Review the current statement.');
  }
  const rows = original || [];
  let next, row;
  if (action.kind === 'record_interim') {
    const { amount, paidAt, note } = action.input;
    const date = new Date(`${paidAt}T00:00:00Z`);
    if (!Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) / 100 !== amount
      || !/^\d{4}-\d{2}-\d{2}$/.test(paidAt) || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== paidAt) {
      throw new Error('Enter a valid amount and payment date.');
    }
    row = { id: crypto.randomUUID(), amount, paid_at: paidAt, note: note.trim() || null, created_at: new Date().toISOString() };
    next = [...rows, row].sort((a,b) => String(a.paid_at || '').localeCompare(String(b.paid_at || '')));
  } else {
    const matching = rows.filter(item => item.id === action.input.recordId);
    [row] = matching;
    if (matching.length !== 1 || !canRemoveRecordedPayout(row)) {
      throw new Error('This record is unavailable or linked to a processed payout request.');
    }
    next = rows.filter(item => item.id !== row.id);
  }
  if (review) await review.verifyActor();
  else await verifyPayoutIdentity(client, session, signal);
  let query = scope(client.from('calendar').update({ organiser_interim_payments: next }));
  query = original == null ? query.is('organiser_interim_payments', null) : query.eq('organiser_interim_payments', JSON.stringify(original));
  review?.onAttempt();
  const saved = await query.select(review ? 'id,organiser_interim_payments' : 'organiser_interim_payments').maybeSingle();
  if (saved.error?.code === 'P0001') throw new Error(saved.error.message);
  if (saved.error || !saved.data) throw new Error('Payout history changed. Refresh before retrying.');
  if (review) {
    const history = saved.data.organiser_interim_payments;
    const savedRow = Array.isArray(history) && history.find(item => item.id === row.id);
    const matches = action.kind === 'record_interim'
      ? savedRow?.amount === row.amount && savedRow?.paid_at === row.paid_at && savedRow?.note === row.note
      : !savedRow;
    if (Number(saved.data.id) !== eventId || !Array.isArray(history) || !matches) throw new Error('The payout change could not be confirmed.');
  }
  clearOverviewCache();
  if (!signal?.aborted) {
    try {
      await client.rpc('log_event_activity', {
        p_event_id: Number(eventId), p_category: 'FINANCE', p_actor_role: 'ADMIN',
        p_action: action.kind === 'record_interim' ? 'interim_payment_added' : 'interim_payment_removed',
        p_summary: `${action.kind === 'record_interim' ? 'Recorded' : 'Removed'} interim payment of R ${Number(row.amount).toFixed(2)}`,
        p_details: row,
      });
    } catch { /* The payout history is already saved. */ }
  }
  return saved.data;
}


export class PayoutSubmissionUnconfirmed extends Error {
  constructor() { super('The payout request result could not be confirmed. Check its status before retrying.'); }
}

export async function checkPayoutRequest(client, session, organisationId, action, signal) {
  await verifyPayoutIdentity(client, session, signal);
  const { event_id: eventId, request_id: requestId, amount } = action.input;
  const reply = await organisationBanking('list', organisationId, { event_id: eventId }, client);
  signal?.throwIfAborted();
  if (!Array.isArray(reply?.requests) || reply.requests.some(row => Number(row.event_id) !== eventId)) {
    throw new Error('Payout request status could not be verified.');
  }
  const saved = reply.requests.find(row => row.id === requestId);
  if (saved && (Number(saved.amount) !== amount || saved.last_four !== action.lastFour)) {
    throw new Error('The saved request does not match the original review. Check payout requests.');
  }
  return { saved, pending:reply.requests.some(row => isActivePayoutRequest(row.status)) };
}

export async function verifyPayoutRetry(client, session, organisationId, action, signal) {
  const { saved, pending } = await checkPayoutRequest(client, session, organisationId, action, signal);
  if (saved) return { saved };
  if (pending) throw new Error('This event already has a pending payout request.');
  const banking = await organisationBanking('summary', organisationId, {}, client);
  signal?.throwIfAborted();
  if (!banking?.saved || banking.version !== action.input.expected_version || banking.last_four !== action.lastFour) {
    throw new Error('The original payout destination changed. Check the original request status.');
  }
  return await verifyPayoutLimit(client, organisationId, action.input, signal);
}

async function verifyPayoutLimit(client, organisationId, input, signal) {
  const { event_id: eventId, amount } = input;
  const { rules, settlement } = await loadPayoutSettlement(client, organisationId, eventId, signal);
  if (!rules.canRequest || !Number.isFinite(amount) || amount > rules.maxRequestable || amount <= 0) {
    throw new Error(rules.blockedReason || 'The available payout changed. Review the updated event balance.');
  }
  return { rules, settlement };
}

export async function submitPayoutAction(client, session, organisationId, action, signal) {
  await verifyPayoutIdentity(client, session, signal);
  if (['record_interim', 'remove_interim'].includes(action.kind)) return updateRecordedPayout({ client, session, organisationId, action, signal });
  if (action.kind === 'reveal_saved_account') {
    const version = action.input?.expected_version;
    if (!version || !/^\d{4}$/.test(action.lastFour)) throw new Error('Refresh payouts before viewing saved banking details.');
    const details = await organisationBanking('reveal_saved_account', organisationId, { expected_version: version }, client);
    signal?.throwIfAborted();
    if (typeof details?.account_number !== 'string' || !details.account_number.endsWith(action.lastFour)) {
      throw new Error('Banking details changed. Refresh payouts and try again.');
    }
    return details;
  }
  if (action.kind !== 'request') {
    if (!['save','remove','reveal','resolve','approve','settle'].includes(action.kind)) throw new Error('Choose a supported payout action.');
    const result = await organisationBanking(action.kind, organisationId, action.input, client);
    if (action.kind === 'approve' && (result?.status !== 'approved' || result.request_id !== action.input.request_id
        || !Number.isFinite(Date.parse(result.approved_at)))) {
      throw new Error('Approval could not be confirmed. Check the payout’s current stage before retrying.');
    }
    if (action.kind === 'settle') {
      clearOverviewCache();
      if (result?.status !== 'paid' || result.request_id !== action.input.request_id
          || Number(result.paid_amount) !== action.input.amount) {
        throw new Error('Settlement could not be confirmed. Check the payout’s current stage before retrying.');
      }
    }
    return result;
  }
  const { event_id: eventId, amount } = action.input;
  const checked = action.retry ? await verifyPayoutRetry(client, session, organisationId, action, signal)
    : await verifyPayoutLimit(client, organisationId, action.input, signal);
  if (checked.saved) return { request_id: checked.saved.id, recovered:true };
  const { rules, settlement } = checked;
  await verifyPayoutIdentity(client, session, signal);
  let saved;
  try {
    saved = await organisationBanking('request', organisationId, action.input, client);
  } catch (error) {
    if (error.rejected) throw error;
    throw new PayoutSubmissionUnconfirmed();
  }
  if (saved?.request_id !== action.input.request_id) throw new PayoutSubmissionUnconfirmed();
  let notified = false;
  try {
    await verifyPayoutIdentity(client, session, signal);
    const response = await client.functions.invoke('send-email', {
      body: { to: PAYOUT_ADMIN_EMAIL, template: 'organiser_payout_request', variables: { payoutRequestId: saved.request_id } },
    });
    notified = !response.error && !response.data?.error;
    await client.rpc('log_event_activity', {
      p_event_id: Number(eventId), p_action: 'payout_requested', p_category: 'FINANCE', p_actor_role: 'ADMIN',
      p_summary: `Payout requested: R ${amount.toFixed(2)} (${rules.phase === 'first' ? 'first request' : 'final balance'})`,
      p_details: { amountRequested: amount, maxRequestable: rules.maxRequestable, requestPhase: rules.phase, dueToOrganiser: settlement.dueToOrg },
    });
  } catch {
    // The request is already stored and is visible in the processing queue.
  }
  return { ...saved, notified };
}
