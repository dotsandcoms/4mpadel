import { eventTier } from './eventManagerData.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { organiserPayoutLimit } from '../../utils/registrationFinance.js';

export const eventStages = ['Upcoming', 'Live', 'Complete', 'Cancelled', 'Archive', 'Check dates'];
export const sapaStages = ['Complete – In Review', 'Complete – Pending Payout', 'Complete – Paid'];

export function eventLifecycleStage(event, state, settlement) {
  if (state?.stage === 'Cancelled' || event.cancelled_at || event.event_status === 'cancelled') {
    return event.cancellation_refund_status === 'complete' ? 'Archive' : 'Cancelled';
  }
  if (!state?.sapa || state.stage !== 'Complete' || !state.finished_at) return state?.stage;
  if (state.hold === 'rankings' || state.hold === 'signoff') return sapaStages[0];
  if (state.hold || !state.signed_at || !settlement) return state.stage;
  const cleared = settlement.dueToOrg === 0 && settlement.pendingAmount === 0
    && settlement.refundReserve === 0 && settlement.issues?.length === 0;
  if (!cleared) return sapaStages[1];
  // Direct receipts and zero-fee entries are not evidence of a bank transfer.
  return settlement.interimPaid > 0 ? sapaStages[2] : state.stage;
}

export async function loadSettlementStates(client, eventIds, signal) {
  const results = new Map();
  for (let offset = 0; offset < eventIds.length; offset += 25) {
    signal?.throwIfAborted();
    const ids = eventIds.slice(offset, offset + 25);
    const { data, error } = await client.rpc('event_settlement_status', { p_event_ids: ids });
    signal?.throwIfAborted();
    if (error) throw new Error('Could not check event settlement. Refresh before paying.');
    if (!Array.isArray(data) || data.length !== ids.length || data.some(state => !ids.includes(Number(state?.event_id))
        || !eventStages.includes(state.stage) || typeof state.sapa !== 'boolean'
        || ![null, 'event', 'results', 'rankedin', 'finish', 'rankings', 'signoff'].includes(state.hold)
        || (state.stage === 'Complete' && (!Number.isInteger(state.days) || state.days < 0))
        || (state.sapa && !state.hold && (state.stage !== 'Complete' || !Number.isFinite(Date.parse(state.signed_at)))))) {
      throw new Error('Incomplete settlement checks. Refresh before paying.');
    }
    for (const state of data) results.set(Number(state.event_id), state);
    if (ids.some(id => !results.has(id))) throw new Error('Missing settlement checks. Refresh before paying.');
  }
  return results;
}

export async function loadSettlementState(client, eventId, signal) {
  const id = Number(eventId);
  return (await loadSettlementStates(client, [id], signal)).get(id);
}

export function payoutRequestRules(state, settlement) {
  return organiserPayoutLimit(settlement, state?.stage === 'Complete', payoutHold(state));
}

export function payoutHold(state) {
  if (!state) return 'Settlement eligibility is unavailable.';
  switch (state.hold) {
    case null: return '';
    case 'results': return state.draws ? 'Complete all scores and draws before payment.' : 'Confirm the results and mark the event complete in Event Manager.';
    case 'rankedin': return 'Publish and sync the RankedIn results before payment.';
    case 'finish': return 'Finalise each division and finish the tournament before payment.';
    case 'rankings': return state.missing_setup ? 'Set the ranking tier and category for every eligible division before review.' : 'Ranking points are outstanding. Review them before SAPA sign-off.';
    case 'signoff': return 'A Super Admin must sign off the SAPA results and ranking points before payment.';
    default: return state.sapa ? 'Payment requires a completed SAPA event and Super Admin sign-off.' : 'This event is not eligible for payment.';
  }
}

export async function signOffSettlement({ client, session, event, state, isCurrent, onAttempt }) {
  if (state.hold !== 'signoff' || !state.review_key || Number(event.id) !== Number(state.event_id)) {
    throw new Error('Refresh the event review.');
  }
  await verifyCalendarPlatformActor({ client, expectedUserId: session.user.id, scopeId: 'all', isCurrent });
  onAttempt();
  const { data, error } = await client.rpc('sign_off_event_settlement', {
    p_event_id: Number(event.id), p_review_key: state.review_key,
  });
  if (error) throw error;
  if (Number(data?.event_id) !== Number(event.id) || !Number.isFinite(Date.parse(data?.signed_at))) {
    throw new Error('Sign-off could not be confirmed.');
  }
  return data;
}

export function settlementAction(state, settlement) {
  if (!state) return { label: 'Checking…' };
  if (state.stage === 'Cancelled') return { label: 'Cancelled' };
  if (state.stage === 'Check dates') return { label: 'Check dates', target: 'event' };
  if (state.stage !== 'Complete') return { label: state.stage === 'Upcoming' ? 'Not yet due' : 'In progress', detail: state.sapa ? 'SAPA sign-off required' : null };
  if (state.hold === 'rankedin') return { label: 'Results outstanding', target: 'calendar', detail: 'Sync RankedIn results' };
  if (state.hold === 'results' || state.hold === 'finish') {
    const missing = state.outstanding;
    const detail = missing ? `${missing} ${missing === 1 ? 'score' : 'scores'} missing`
      : !state.draws ? 'Confirm completion' : state.hold === 'finish' ? 'Finish tournament' : 'Check draws';
    return { label: 'Results outstanding', target: 'results', detail };
  }
  if (state.missing_setup) return { label: 'Check ranking setup', target: 'results', detail: 'Missing tier or category' };
  if (state.hold === 'rankings') return { label: 'Points outstanding', target: 'results', detail: 'Review ranking points' };
  if (state.hold === 'signoff') return { label: state.profile_awards != null ? 'Finalise SAPA event' : 'Review & sign off', target: 'signoff', detail: 'SAPA' };
  if (!settlement) return { label: 'Checking…' };
  if (state.hold) return { label: 'Check finances', target: 'statement' };
  if (settlement.issues.length || settlement.dueToOrg < 0 || settlement.refundReserve > 0 || settlement.pendingAmount > 0) {
    const detail = settlement.dueToOrg < 0 ? 'Overpayment' : settlement.issues.length ? 'Reconcile receipts'
      : settlement.refundReserve > 0 ? 'Refund pending' : 'Unpaid entries';
    return { label: 'Review finances', detail, target: 'statement' };
  }
  if (settlement.dueToOrg > 0) return { label: 'Pay organiser', target: 'pay' };
  return { label: settlement.interimPaid || settlement.organiserRetained ? 'Settled' : 'Nothing due' };
}

export const amountFields = ['entries', 'paid', 'billed', 'collected', 'commission', 'owing', 'paidOut', 'balance'];

export function lifecycleAction(event, state, settlement, stage = eventLifecycleStage(event, state, settlement)) {
  if (stage === 'Archive') return { label: 'Refunds complete' };
  if (stage === 'Cancelled') return event.cancellation_refund_status === 'needs_attention'
    ? { label: 'Review refunds', target: 'statement' } : { label: 'Cancelled' };
  if (event.sapa_review_key) {
    if (event.sapa_rules_status === 'pending') return { label: 'Organiser acceptance', target: 'event' };
    if (event.sanction_status === 'pending') return { label: 'SAPA review', target: 'event' };
    if (event.sanction_status === 'rejected' && event.rejection_notes?.startsWith('Changes requested:')) return { label: 'Changes requested', target: 'event' };
    if (event.sanction_status !== 'approved') return { label: event.sanction_status === 'draft' ? 'Draft' : 'Declined', target: 'event' };
    if (!event.sapa_entries_reviewed_at && Date.parse(event.registration_closes_at) <= Date.now()) return { label: 'Review entries', target: 'event' };
  }
  return settlementAction(state, settlement);
}

export function financialRow(event, snapshot, state) {
  const s = snapshot?.settlement;
  const figures = s && {
    entries: s.activeEntries, paid: s.paid4M + s.paidClub, billed: s.totalAmountBilled,
    collected: s.grossEntryFees, commission: s.commission,
    // Direct collections already belong to the organiser. The statement
    // deducts them and reserves refunds before computing the balance from 4M.
    owing: Math.round((s.dueToOrg + s.interimPaid) * 100) / 100,
    paidOut: s.interimPaid, balance: Math.max(0, s.dueToOrg),
  };
  const stage = eventLifecycleStage(event, state, s);
  const action = lifecycleAction(event, state, s, stage);
  return { event, state, stage, ...figures, action,
    organiser: event.organisations?.name || event.organiser_name || '',
    tier: eventTier(event), date: event.start_date?.slice(0, 10) || '' };
}

export function financialTotals(rows) {
  if (rows.some(row => row.entries == null)) return null;
  return Object.fromEntries(amountFields.map(key => [key, rows.reduce((sum, row) => sum + Math.round(row[key] * 100), 0) / 100]));
}
