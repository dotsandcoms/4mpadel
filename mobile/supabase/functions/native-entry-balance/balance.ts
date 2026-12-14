const norm = (v: unknown) => String(v || '').trim().toLowerCase();
const cents = (v: unknown) => Math.round(Number(v) * 100);
const eventKey = (value: unknown): string | null => {
  const id = typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : '';
  return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
};
type VerifiedTransfer = {
  cover_position: number;
  email: string;
  registration_id: string;
  event_id: number;
  division: string;
  division_id: string | null;
};

type ReviewedTransfer = {
  version: number;
  cover_position: number;
  registration_id: string;
  event_id: string | number;
  division: string;
  division_id: string;
  original_division: string;
  original_division_id: string | null;
  original_entry_fee: number;
};

/** Entry credit only: never treat a partner's fee, licence or service fee as this player's payment. */
export function entryBalance(event: any, division: any, reg: any, payments: any[]) {
  let fee = Number(division?.entry_fee ?? event.entry_fee ?? 0);
  let original: number | null = null, additions = 0;
  let reviewedDivisionMove = false;
  const registrationEvent = eventKey(reg.event_id);
  for (const p of payments) {
    if (p.status !== 'success' || p.is_test === true) continue;
    const m = typeof p.metadata === 'string' ? JSON.parse(p.metadata) : p.metadata || {};
    if (m.source === 'native_entry_balance') {
      const exactEntry = m.registration_id === reg.id && m.division === reg.division && m.verified_balance === true;
      const protectedCredit = m.host_move_balance !== true || (m.host_move_balance_review_required !== true
        && p.payment_type === 'event_entry_fee' && p.payment_method === 'paystack'
        && registrationEvent !== null && eventKey(m.event_id) === registrationEvent
        && eventKey(p.event_id) === registrationEvent && Boolean(reg.division_id) && m.division_id === reg.division_id);
      if (exactEntry && protectedCredit) additions += cents(p.amount);
      continue;
    }
    const transfers: VerifiedTransfer[] = Array.isArray(m.verified_entry_transfers) ? m.verified_entry_transfers : [];
    const reviewedTransfers: ReviewedTransfer[] = Array.isArray(m.reviewed_division_transfers) ? m.reviewed_division_transfers : [];
    if (Object.hasOwn(m, 'reviewed_division_transfers') && (!Array.isArray(m.reviewed_division_transfers)
      || reviewedTransfers.some(row => !Number.isSafeInteger(row?.cover_position) || row.cover_position < 1))) continue;
    const claimCount = reviewedTransfers.filter(row => row.registration_id === reg.id).length;
    if (claimCount > 1) continue;
    let entryPosition = 0;
    let reviewedFee: number | undefined;
    const covered = (m.covers || []).find((cover: any) => {
      if (cover?.type !== 'entry') return false;
      const position = ++entryPosition;
      // The reviewed slot owns this original cover even when its proof is invalid.
      const reviewed = reviewedTransfers.filter(row => row.cover_position === position);
      if (reviewed.length) {
        const [transfer] = reviewed;
        const matches = reviewed.length === 1 && transfer.version === 1
          && !Object.hasOwn(transfer, 'email') && !!reg.id && transfer.registration_id === reg.id
          && registrationEvent !== null && eventKey(transfer.event_id) === registrationEvent
          && eventKey(p.event_id) === registrationEvent
          && (cover.event_id == null || eventKey(cover.event_id) === registrationEvent)
          && typeof transfer.division_id === 'string' && !!transfer.division_id && transfer.division_id === reg.division_id
          && !!transfer.division && transfer.division === reg.division
          && !!transfer.original_division && transfer.original_division === cover.division
          && transfer.original_division_id === (cover.division_id ?? null)
          && typeof transfer.original_entry_fee === 'number' && Number.isFinite(transfer.original_entry_fee)
          && transfer.original_entry_fee >= 0;
        if (matches) reviewedFee = transfer.original_entry_fee;
        return matches;
      }
      if (claimCount) return false;
      if (norm(cover.email) !== norm(reg.email)) return false;
      const transfer = transfers.find(row => row?.cover_position === position);
      if (!transfer) return cover.division === reg.division;
      return !!norm(transfer.email) && norm(transfer.email) === norm(reg.email) && transfer.registration_id === reg.id
        && String(transfer.event_id) === String(reg.event_id)
        && (transfer.division_id ? transfer.division_id === reg.division_id : transfer.division === reg.division);
    });
    if (!covered) continue;
    if (reviewedFee !== undefined) reviewedDivisionMove = true;
    const value = reviewedFee ?? m.division_entry_fees?.[covered.division];
    if (value != null && Number.isFinite(Number(value)) && Number(value) >= 0) original = Math.max(original ?? 0, cents(value));
  }
  // Expiry of an advertised early-bird offer must not create a retrospective debt.
  if (event.early_bird_ends_at && event.early_bird_fee != null) {
    if (new Date(event.early_bird_ends_at).getTime() > Date.now()) fee = Number(event.early_bird_fee);
    else if (original === cents(event.early_bird_fee)) fee = original / 100;
  }
  // Old/manual payments without an itemised allocation are not guessed.
  const known = original !== null || reg.payment_status !== 'paid' || fee === 0;
  const paid = (original ?? 0) + additions;
  return { registrationId: reg.id, division: reg.division, known, paid: known ? paid / 100 : null, price: fee,
    due: known ? Math.max(0, cents(fee) - paid) / 100 : null,
    ...(reviewedDivisionMove && { reviewedDivisionMove: true, canPayBalance: false }) };
}
