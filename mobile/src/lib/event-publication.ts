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
