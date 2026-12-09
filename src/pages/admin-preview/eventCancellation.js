import { invokeEventRefund } from '../../utils/removeEventEntries.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { verifyEventOperationAccess } from './eventOperationAccess.js';
import { verifyOrganisationHostBuilder } from './organisationHostEvents.js';

const sameId = (first, second) => String(first ?? '') === String(second ?? '');
const refundStatuses = new Set(['processing', 'complete', 'needs_attention']);

export async function verifyEventCancellationAccess({ client, event, session, scopeId = 'all', signal, isCurrent = () => true }) {
  const current = () => !signal?.aborted && isCurrent();
  const expectedUserId = session?.user?.id;
  const organisationId = scopeId.startsWith('org:') ? scopeId.slice(4) : null;

  if (!expectedUserId || !event?.id || !current()) throw new Error('Sign in and open the event again.');
  if (scopeId === 'all') {
    await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent: current });
  } else if (!organisationId || !sameId(event.organisation_id, organisationId)) {
    throw new Error('Open this event in the organisation workspace that hosts it.');
  }

  const { event: fresh } = await verifyEventOperationAccess({ client, eventId: event.id, expectedUserId, scopeId, signal });
  if (fresh.is_manual !== true) throw new Error('Choose a 4M-hosted event.');
  if (fresh.event_status === 'cancelled') throw new Error('This event is already cancelled. Review its refund status.');
  if (!sameId(fresh.organisation_id, event.organisation_id) || !current()) throw new Error('The event or workspace changed. Reopen the event.');

  if (organisationId) await verifyOrganisationHostBuilder({ client, organisationId, event: fresh, scopeId,
    actorId: expectedUserId, isCurrent: current });
  if (!current()) throw new Error('The workspace changed. Reopen the event.');
  return { event: fresh, organisationId };
}

export async function cancelEventScope({ client, event, divisionId, reviewedDivision, reason = '', session, scopeId, isCurrent, onAttempt }) {
  const access = await verifyEventCancellationAccess({ client, event, session, scopeId, isCurrent });
  const { event: fresh, organisationId } = access;
  let division;
  if (divisionId) {
    const { data, error } = await client.from('tournament_divisions')
      .select('id,event_id,name,is_active,cancelled_at,cancellation_refund_status').eq('id', divisionId).eq('event_id', fresh.id).single();
    if (error || !data || !sameId(data.id, divisionId) || !sameId(data.event_id, fresh.id)) {
      throw new Error('The selected division could not be verified.');
    }
    if (data.cancelled_at) throw new Error('This division is already cancelled. Review its refund status.');
    if (!sameId(reviewedDivision?.id, divisionId) || data.name !== reviewedDivision.name || data.is_active !== reviewedDivision.is_active) {
      throw new Error('The division changed after review. Open it again to confirm the current details.');
    }
    division = data;
  }

  const { data: actor, error: actorError } = await client.auth.getUser();
  if (actorError || actor?.user?.id !== session?.user?.id || !isCurrent()) {
    throw new Error('The signed-in account or workspace changed. Reopen the event.');
  }
  const scope = division ? 'division' : 'event';
  onAttempt();
  const result = await invokeEventRefund(client, {
    action: organisationId ? `cancel_managed_${scope}` : `cancel_${scope}`,
    event_id: fresh.id,
    ...(organisationId ? { expected_organisation_id: organisationId } : {}),
    ...(division ? { division_id: division.id, expected_division_name: division.name } : {}),
    cancellation_reason: reason.trim() || undefined,
  });

  const verifiesEvent = organisationId || result?.event_id != null ? sameId(result?.event_id, fresh.id) : true;
  if (!verifiesEvent || result?.processed !== true || result?.cancelled !== true
    || (division ? !sameId(result.division_id, division.id) : result.division_id != null)
    || !Number.isSafeInteger(result.registrations_processed) || result.registrations_processed < 0
    || !refundStatuses.has(result.refund_status)) {
    throw new Error('Cancellation could not be confirmed. Check the event and refund records for its outcome.');
  }
  return result;
}
