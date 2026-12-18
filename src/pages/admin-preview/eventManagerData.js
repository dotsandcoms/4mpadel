// Pure presentation helpers; no database mutations or inferred financial totals.
const MANAGED_TIERS = new Set(['silver', 'gold', 'super gold', 's gold', 'major']);

export function eventTier(event) {
  const tier = String(event.sapa_status || '').trim();
  if (!tier) return 'None';
  if (tier.toLowerCase() === 's gold') return 'Super Gold';
  return tier.toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

export function eventManagerListed(event, showBronze) {
  if (event.finance_managed !== true) return false;
  const tier = String(event.sapa_status || '').trim().toLowerCase();
  return MANAGED_TIERS.has(tier)
    || (showBronze && tier === 'bronze')
    || tier === '' || tier === 'none';
}

export function compareEventDates(a, b) {
  const left = String(a.start_date || '');
  const right = String(b.start_date || '');
  if (!left || !right) return left ? -1 : right ? 1 : 0;
  return left.localeCompare(right);
}

export function activeEventEntries(registrations) {
  const selected = new Map();
  const withoutEmail = [];
  const score = row => (String(row.payment_status).toLowerCase() === 'paid' ? 100 : 0)
    + (row.partner_email || row.partner_name ? 10 : 0)
    + (row.phone || row.contact_number ? 1 : 0)
    + (Date.parse(row.created_at || '') || 0) / 1e15;
  registrations.filter(row => String(row.status).toLowerCase() !== 'withdrawn').forEach(row => {
    const email = String(row.email || '').trim().toLowerCase();
    if (!email) { withoutEmail.push(row); return; }
    const key = `${row.event_id}::${email}::${row.division || ''}`;
    if (!selected.has(key) || score(row) > score(selected.get(key))) selected.set(key, row);
  });
  return [...selected.values(), ...withoutEmail];
}

export async function loadRegistrationShortcuts(client, events, signal) {
  const limit = 8;
  const ids = events.map(event => event.id);
  const rows = [];
  for (let offset = 0; offset < ids.length && rows.length < limit; offset += 50) {
    signal.throwIfAborted();
    const { data, error } = await client.from('event_registrations').select('id,event_id,full_name,email')
      .in('event_id', ids.slice(offset, offset + 50)).order('id').limit(limit - rows.length).abortSignal(signal);
    if (error) throw error;
    rows.push(...(data || []));
  }
  return rows;
}
