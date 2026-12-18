import { readAll as fetchAllRows } from './playersData.js';
import { verifyEventOperationAccess } from './eventOperationAccess.js';

export function partitionManagedEvents(events) {
    const activeEvents = [];
    const completedEvents = [];
    for (const event of events) {
        (event.management_completed_at ? completedEvents : activeEvents).push(event);
    }
    return { activeEvents, completedEvents };
}

const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' });
const eventDay = (value) => {
    if (!value) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : dayFormatter.format(date);
};

export function managedEventStage(event, now = new Date()) {
    if (event.cancelled_at || ['cancelled', 'canceled', 'withdrawn'].includes(event.event_status?.toLowerCase())) return event.cancellation_refund_status === 'complete' ? 'Archive' : 'Cancelled';
    const today = dayFormatter.format(now);
    const start = eventDay(event.start_date);
    const end = eventDay(event.end_date) || start;
    if (!start || end < start) return 'Check dates';
    if (start > today) return 'Upcoming';
    return end > today || (end === today && !event.management_completed_at) ? 'Live' : 'Complete';
}

export async function loadManagedEventCompletions(client, eventIds) {
    if (eventIds?.length === 0) return new Map();
    const rows = await fetchAllRows(() => {
        let query = client.from('event_management_completion').select('event_id, completed_at');
        if (eventIds) query = query.in('event_id', eventIds);
        return query.order('event_id', { ascending: true });
    });
    return new Map(rows.map((row) => [Number(row.event_id), row.completed_at]));
}


export async function setManagedEventCompleted({client,event,completed,expectedUserId,scopeId='all',verifyAccess=verifyEventOperationAccess,isCurrent=()=>true,onAttempt=()=>{}}) {
  if(typeof completed!=='boolean') throw new Error('Choose complete or reopen.');
  const access=await verifyAccess({client,eventId:event.id,expectedUserId,scopeId});
  if(!isCurrent() || String(access?.event?.id)!==String(event.id)) throw new Error('The workspace changed. Close and reopen this action.');
  onAttempt();
  const {data,error}=await client.rpc('set_event_management_completed',{p_event_id:event.id,p_completed:completed,p_expected_completed_at:event.management_completed_at || null});
  if(error) throw error;
  if(!data || String(data.event_id)!==String(event.id) || (completed ? typeof data.completed_at!=='string' || !Number.isFinite(Date.parse(data.completed_at)) : data.completed_at!==null)) throw new Error('The completion status could not be confirmed. Refresh before trying again.');
  return data;
}
