import { loadEventAdvancedSnapshot, verifyEventAdvancedAccess } from './eventAdvancedGuard.js';

function assertQuick(snapshot) {
  if (!snapshot.event.is_quick_event || snapshot.event.is_weekly) throw new Error('This is not a quick event. Close and reopen it from Calendar.');
}

export function primaryQuickDivision(divisions) {
  const sorted = [...divisions].sort((a, b) => (a.sort_order ?? Infinity) - (b.sort_order ?? Infinity) || String(a.id).localeCompare(String(b.id)));
  return sorted.find(row => row.is_active !== false && !row.cancelled_at) ?? sorted[0] ?? null;
}

export async function loadQuickEventSnapshot(client, eventId) {
  const snapshot = await loadEventAdvancedSnapshot(client, eventId);
  assertQuick(snapshot);
  return snapshot;
}

export async function verifyQuickEventAccess(client, snapshot, context = {}) {
  assertQuick(snapshot);
  if (String(context.event?.id) !== String(snapshot.event.id)
    || String(context.event?._quickDivision?.id) !== String(primaryQuickDivision(snapshot.divisions)?.id)) {
    throw new Error('The event or division identity changed. Close and reload before saving.');
  }
  return verifyEventAdvancedAccess({ client, original: snapshot.event, divisions: snapshot.divisions, siblings: snapshot.siblings, expectedUserId: snapshot.actorId, scopeId: snapshot.scopeId || 'all' });
}
