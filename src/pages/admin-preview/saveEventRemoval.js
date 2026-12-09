import { supabase } from '../../supabaseClient';
import { logEventActivity } from '../../utils/eventActivityLog';
import { invokeEventRefund, removeEventEntries } from '../../utils/removeEventEntries';

export async function saveEventRemoval({ event, team, mode }) {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth?.user?.email) throw new Error('Sign in before removing entries.');
  const { data: permission, error } = await supabase.from('admin_sidebar_permissions').select('role').eq('email', auth.user.email).maybeSingle();
  if (error || permission?.role !== 'super_admin') throw new Error('A verified super-admin account is required.');
  const { data: rows, error: readError } = await supabase.from('event_registrations').select('*').eq('event_id', event.id).in('id', team.map(row => row.id));
  if (readError || rows?.length !== team.length) throw new Error('Entries could not be verified.');
  const entries = team.map(original => rows.find(row => row.id === original.id));
  if (entries.some((row, i) => !row || row.status === 'withdrawn' || row.division !== team[i].division || row.payment_status !== team[i].payment_status || row.partner_email !== team[i].partner_email)) throw new Error('Entries have changed. Close and review the refreshed event.');
  return removeEventEntries({ event, entries, mode, invoke: body => invokeEventRefund(supabase, body), logEventActivity });
}

const allowedModes = new Set(['no_refund', 'cash_refund', 'refund']);
const terminalStates = new Set(['completed', 'processing', 'needs_review']);
const withdrawnStates = new Set(['withdrawn', 'cancelled', 'canceled', 'removed']);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const reviewedToken = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const sameIds = (ids, expected) => Array.isArray(ids) && ids.length === expected.length
  && [...ids].sort().every((id, index) => id === expected[index]);

function hostWithdrawalScope({ event, team, scopeId, mode }) {
  const eventId = String(event?.id ?? ''), organisationId = event?.organisation_id;
  if (!/^[1-9]\d{0,18}$/.test(eventId) || event.is_manual !== true || event.is_league || event.cancelled_at
      || !uuid(organisationId) || scopeId !== 'org:' + organisationId || !allowedModes.has(mode)
      || !Array.isArray(team) || team.length < 1 || team.length > 2 || team.some(entry => !uuid(entry?.id)
        || String(entry.event_id) !== eventId || withdrawnStates.has(String(entry.status ?? '').toLowerCase()))) {
    throw new Error('Select the active entries in the organisation that hosts this event.');
  }
  const entries = team.map(entry => entry.id).sort();
  if (new Set(entries).size !== entries.length) throw new Error('Select each entry only once.');
  return { eventId, organisationId, entries, mode };
}

function verifyReview(review, scope) {
  return review?.eventId === scope.eventId && review.organisationId === scope.organisationId
    && review.mode === scope.mode && reviewedToken(review.reviewToken) && Array.isArray(review.entries)
    && sameIds(review.entries.map(row => row?.id), scope.entries)
    && review.entries.every(entry => typeof entry.name === 'string' && entry.name.trim()
      && typeof entry.division === 'string' && entry.division.trim()
      && (entry.paymentStatus === null || typeof entry.paymentStatus === 'string'));
}

async function verifyHostWithdrawalActor({ client, session, signal, isCurrent = () => true }) {
  const checkCurrent = () => {
    if (signal?.aborted || !isCurrent()) throw new Error('The workspace changed. Reopen the withdrawal.');
  };
  checkCurrent();
  const actorId = session?.user?.id;
  const { data, error } = await client.auth.getUser();
  checkCurrent();
  if (error || !actorId || actorId !== data?.user?.id) throw new Error('The signed-in account changed. Reopen the withdrawal.');
  return checkCurrent;
}

export async function reviewHostEntryWithdrawal(context) {
  const { client, signal } = context;
  const scope = hostWithdrawalScope(context);
  const checkCurrent = await verifyHostWithdrawalActor(context);
  const request = client.rpc('review_host_registration_withdrawal', {
    p_organisation: scope.organisationId, p_event: scope.eventId, p_entries: scope.entries, p_mode: scope.mode,
  });
  const { data, error } = await (signal && request.abortSignal ? request.abortSignal(signal) : request);
  checkCurrent();
  if (['PGRST202', '42883'].includes(error?.code)) throw new Error('Organiser withdrawals are unavailable on this connection.');
  if (error) throw new Error(error.message || '4M could not review these entries.');
  if (!verifyReview(data, scope)) throw new Error('The review did not match the selected entries and refund option.');
  return { eventId: data.eventId, organisationId: data.organisationId, mode: data.mode, reviewToken: data.reviewToken,
    entries: data.entries.map(({ id, name, division, paymentStatus }) => ({ id, name, division, paymentStatus })) };
}

export class HostEntryWithdrawalUnconfirmed extends Error {
  constructor() {
    super('4M could not confirm whether the withdrawal was saved.');
  }
}

export async function confirmHostEntryWithdrawal(context) {
  const { client, signal, review, onAttempt } = context;
  const scope = hostWithdrawalScope(context);
  if (!verifyReview(review, scope)) throw new Error('The approved entries or refund option changed. Review the withdrawal again.');
  const checkCurrent = await verifyHostWithdrawalActor(context);
  onAttempt();
  let response;
  try {
    // Keep only the whole-team IDs here. Legacy refund handlers expect a
    // singular registration_id for their player withdrawal actions.
    response = await client.functions.invoke('paystack-refund', { body: {
      action: 'host_remove_reviewed', event_id: scope.eventId, organisation_id: scope.organisationId,
      registration_ids: scope.entries, mode: scope.mode, review_token: review.reviewToken,
    }, signal });
  } catch {
    checkCurrent();
    throw new HostEntryWithdrawalUnconfirmed();
  }
  checkCurrent();
  const { data, error } = response || {};
  if (error) {
    const status = error.context?.status;
    if (!Number.isInteger(status) || status >= 500) throw new HostEntryWithdrawalUnconfirmed();
    let detail;
    try { detail = await error.context?.json(); } catch { /* The endpoint may return no JSON. */ }
    checkCurrent();
    throw new Error(typeof detail?.error === 'string' ? detail.error : '4M could not approve this withdrawal.');
  }
  if (data?.eventId !== scope.eventId || data?.organisationId !== scope.organisationId
      || !sameIds(data.entries, scope.entries) || !terminalStates.has(data.state)
      || !Number.isFinite(data.totalRefunded) || data.totalRefunded < 0
      || scope.mode === 'no_refund' && data.totalRefunded !== 0
      || !Array.isArray(data.warnings) || data.warnings.some(warning => typeof warning !== 'string')) {
    throw new HostEntryWithdrawalUnconfirmed();
  }
  return { state: data.state, totalRefunded: data.totalRefunded, needsFollowUp: data.warnings.length > 0 };
}
