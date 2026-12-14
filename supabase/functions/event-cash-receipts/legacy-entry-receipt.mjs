function record(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function profileId(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  const id = String(value);
  return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
}

// The old event checkout put the Calendar ID in both the provider reference
// and checkout metadata. Project only the selected entry divisions and any
// exact partner the checkout explicitly paid for.
export function legacyEntryReceipt(reference, eventId, checkoutMetadata) {
  const event = String(eventId);
  const match = /^REGEV-([1-9]\d*)-\d+$/.exec(reference);
  const checkout = record(checkoutMetadata);
  if (match?.[1] !== event || !checkout || String(checkout.event_id) !== event || checkout.is_test === true) return [];

  let selections;
  if (checkout.division_partners !== undefined) {
    selections = checkout.division_partners;
    if (typeof selections === 'string') {
      try { selections = JSON.parse(selections); } catch { return []; }
    }
  } else {
    selections = [{ division: checkout.division, pay_for_partner: checkout.paying_for_partner, partner_id: checkout.partner_id }];
  }
  if (!Array.isArray(selections) || selections.length === 0 || selections.length > 50) return [];

  const divisions = new Set();
  const entries = [];
  for (const selection of selections) {
    const division = typeof selection?.division === 'string' ? selection.division.trim() : '';
    const key = division.toLowerCase();
    if (!division || division.length > 240 || divisions.has(key)) return [];
    const paysForPartner = selection.pay_for_partner ?? false;
    if (typeof paysForPartner !== 'boolean') return [];
    const paidPartnerId = paysForPartner ? profileId(selection.partner_id) : null;
    if (paysForPartner && !paidPartnerId) return [];
    divisions.add(key);
    entries.push({ division, paid_partner_id: paidPartnerId });
  }
  return entries;
}
