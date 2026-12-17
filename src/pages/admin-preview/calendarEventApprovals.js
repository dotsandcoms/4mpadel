import { pendingOrganisationEvents } from '../../utils/organisationPortal.admin.js';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { exactEventApprovalId } from './entityDecisions.js';

const projection = 'id,event_id_text:id::text,event_name,organisation_id,start_date,end_date,event_dates,venue,city,sapa_status,entry_fee,federation_sanction_status,sanction_status,event_status,cancelled_at,organisations(id,name)';
const organisationIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const calendarApprovalPageSize = 30;

function reviewedEvent(row) {
  const id = exactEventApprovalId(row?.event_id_text ?? row?.id);
  if (!id || !organisationIdPattern.test(row.organisation_id || '')
      || row.sanction_status !== 'pending' || row.event_status === 'cancelled' || row.cancelled_at != null
      || (row.organisations?.id && row.organisations.id !== row.organisation_id)) {
    throw new Error('A pending event could not be verified. Refresh the queue.');
  }
  return { ...row, id };
}

export async function loadCalendarEventApprovals({ client, userId, scopeId, requestedEventId, page, sort, signal }) {
  const isCurrent = () => !signal.aborted;
  await verifyCalendarPlatformActor({ client, expectedUserId: userId, scopeId, isCurrent });

  const requested = exactEventApprovalId(requestedEventId);
  const query = () => pendingOrganisationEvents(client, projection, sort).is('cancelled_at', null);
  const first = (page - 1) * calendarApprovalPageSize;
  const [list, target] = await Promise.all([
    query().range(first, first + calendarApprovalPageSize - 1).abortSignal(signal),
    requested ? query().eq('id', requested).abortSignal(signal).maybeSingle() : null,
  ]);
  if (!isCurrent()) throw new DOMException('Cancelled', 'AbortError');
  if (list.error || target?.error || !Array.isArray(list.data) || !Number.isSafeInteger(list.count) || list.count < 0) {
    throw new Error('Event approvals couldn’t load. Refresh to try again.');
  }
  const rows = list.data.map(reviewedEvent);
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('The approval queue contains an ambiguous event.');
  const selected = target?.data ? reviewedEvent(target.data) : null;
  if (selected && selected.id !== requested) throw new Error('The selected event could not be verified.');

  return { rows, count: list.count, selected };
}
