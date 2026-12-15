import { readAll } from './playersData.js';

// The inbox has uncapped totals but only lists the first 50 pending records.
export function reviewQueue(counts, items, page) {
  if (!counts) return null;
  const total = counts[page] ?? 0;
  const records = items.filter(item => item.page === page && item.pending);
  return {
    total,
    revision: JSON.stringify([total, ...records.map(item => item.id)]),
    records: records.length === total ? records : null,
  };
}

export function clubReviewSplit(queue) {
  if (!queue?.records) return null;
  const claims = queue.records.filter(item => item.kind === 'claim').length;
  return { claims, clubs: queue.total - claims };
}

// Match admin_live_inbox ownership. Organisation sanctions belong to Calendar.
// An event with both a sanction and an amendment has two separate decisions.
export async function pendingProfiles(client, kind, signal) {
  const federation = kind === 'federations';
  const owner = federation ? 'federation_id' : 'organisation_id';
  const active = field => client.from('calendar').select('id,' + owner)
    .not(owner, 'is', null).eq(field, 'pending').is('cancelled_at', null)
    .or('event_status.is.null,event_status.neq.cancelled').order('id');
  const [requests, changes] = await Promise.all([
    readAll(() => federation ? active('federation_sanction_status')
      : client.from('organisations').select('id').eq('status', 'pending').order('id'), signal),
    readAll(() => {
      const query = active('pending_changes_status');
      return federation ? query.is('organisation_id', null) : query;
    }, signal),
  ]);
  const counts = new Map();
  const add = id => counts.set(String(id), (counts.get(String(id)) || 0) + 1);
  requests.forEach(row => add(federation ? row[owner] : row.id));
  changes.forEach(row => add(row[owner]));
  return counts;
}
