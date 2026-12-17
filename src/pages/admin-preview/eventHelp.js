import { canOpenPreviewEventRecord, canReadHelpEvents, restrictPreviewEvents } from './access.js';
import { readAll } from './playersData.js';

const unavailable = () => Object.assign(new Error('This help request is unavailable for this event.'), { code: '42501' });

function eventQuery(client, permissions, scope) {
  const query = client.from('calendar').select('id,event_name,start_date,organisation_id,club_id');
  return restrictPreviewEvents(query, permissions, scope);
}

export async function readHelpEvents(client, permissions, scope, signal, { fixedEventId, platformAdmin } = {}) {
  if (!canReadHelpEvents(permissions, scope, Boolean(fixedEventId && platformAdmin))) return [];
  if (fixedEventId) {
    const { data, error } = await eventQuery(client, permissions, scope).eq('id', fixedEventId).abortSignal(signal).maybeSingle();
    if (error) throw error;
    return String(data?.id) === fixedEventId && canOpenPreviewEventRecord(permissions, scope, data) ? [data] : [];
  }
  const events = await readAll(() => eventQuery(client, permissions, scope)
    .order('start_date', { ascending: false, nullsFirst: false }).order('id'), signal);
  return events.filter(event => canOpenPreviewEventRecord(permissions, scope, event));
}

// The server identifies the signed-in staff member. Narrow that access before
// requesting a queue or opening a ticket, including links pasted into the URL.
export function eventHelpApi({ client, permissions, scope, eventId, request, checkPlayerAccess, signal }) {
  const belongs = row => row?.canManage === true && String(row.eventId) === eventId;
  return async (action, data) => {
    if (!eventId || signal.aborted) throw unavailable();
    // Recheck the selected player's current grants even on timed queue refreshes.
    await checkPlayerAccess?.(signal);
    const { data: event, error } = await eventQuery(client, permissions, scope)
      .eq('id', eventId).abortSignal(signal).maybeSingle();
    if (error || signal.aborted || String(event?.id) !== eventId || !canOpenPreviewEventRecord(permissions, scope, event)) throw unavailable();
    if (action === 'list') {
      const page = await request('list', { ...data, staff: true, eventId });
      return { ...page, rows: page.rows.filter(belongs) };
    }
    if (!data.id) throw unavailable();
    const matches = await request('list', { staff: true, eventId, query: data.id });
    if (signal.aborted || !matches.rows.some(row => row.id === data.id && belongs(row))) throw unavailable();
    const result = await request(action, data);
    if (action === 'read' && (result?.request?.id !== data.id || !belongs(result.request))) throw unavailable();
    return result;
  };
}
