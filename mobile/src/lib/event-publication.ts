// Only calendar listings and their details may show a pending host invitation.
// Checkout, draws and rankings keep their normal approval requirements.
export const calendarPublicationFilter = [
  'sanction_status.eq.approved',
  'sanction_status.is.null',
  'and(sanction_status.eq.draft,sapa_rules_status.eq.pending,is_visible.eq.true,cancelled_at.is.null,or(event_status.eq.active,event_status.is.null))',
].join(',');

type EventPublication = {
  event_status?: string | null;
  sanction_status?: string | null;
  is_visible?: boolean | null;
  registration_access?: string | null;
};

export function eventPublicationLabel(event: EventPublication) {
  if (event.event_status === 'cancelled') return 'Cancelled';
  if (event.sanction_status === 'pending') return 'Pending approval';
  if (event.sanction_status === 'rejected') return 'Declined';
  if (event.is_visible === false) return event.sanction_status === 'approved' ? 'Approved · Hidden' : 'Hidden';
  return event.registration_access === 'code' ? 'Published · Code required' : 'Published';
}

const dayMs = 24 * 60 * 60 * 1000;
const eventDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function southAfricanEventDay(now = Date.now()) {
  return eventDay.format(new Date(now));
}

/** Keep the event's final day and the next two days in the promotion window. */
export function eventPromotionCutoff(now = Date.now()) {
  return southAfricanEventDay(now - 2 * dayMs);
}

export function eventPromotionFilter(cutoff: string) {
  return `end_date.gte.${cutoff},and(end_date.is.null,start_date.gte.${cutoff})`;
}

export function isEventPromotionCurrent(event: { start_date?: string | null; end_date?: string | null }, cutoff: string) {
  return (event.end_date || event.start_date || '') >= cutoff;
}

export function subscribeToEventPromotionCutoff(onChange: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    const now = Date.now();
    const localMidnight = Date.parse(`${southAfricanEventDay(now)}T00:00:00+02:00`);
    timer = setTimeout(() => {
      schedule();
      onChange();
    }, localMidnight + dayMs - now);
  }
  schedule();
  return () => clearTimeout(timer);
}
