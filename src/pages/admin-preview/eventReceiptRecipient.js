import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { verifyEventOperationAccess } from './eventOperationAccess.js';

const manualMethods = ['manual', 'eft', 'cash', 'external'];
const protectedReference = /^(T\d{10,}$|MOBILE-|PAYSTACK-|LIC-)/i;
export const gatewayNote = /\bT\d{10,}\b/;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function receiptMetadata(value) {
  if (value == null) return {};
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

export function reviewableEventReceipts(data) {
  const payments = new Map(data.payments.map(payment => [payment.id, payment]));
  const registrations = new Map(data.registrations.map(entry => [String(entry.id).toLowerCase(), entry]));
  const links = data.event.organiser_settlement_confirmation?.receipt_links;
  const settlementLinks = new Set(Array.isArray(links) ? links.map(link => link?.payment_id) : []);
  return new Map(data.settlement.receiptRows.flatMap(receipt => {
    const payment = payments.get(receipt.id);
    if (!payment || !uuid.test(payment.id) || receipt.paymentIds.length !== 1 || receipt.refunded || receipt.reserved
      || receipt.gateway || receipt.organisationPaystack || settlementLinks.has(payment.id)
      || payment.status !== 'success' || payment.is_test || !Number.isFinite(Number(payment.amount)) || Number(payment.amount) <= 0
      || !manualMethods.includes(payment.payment_method) || protectedReference.test(payment.reference || '')
      || payment.reference?.startsWith('MANUAL-ADMIN-COMP-')) return [];
    const meta = receiptMetadata(payment.metadata);
    if (!meta || ['is_test', 'free_entry', 'comp_entry'].some(field => String(meta[field] ?? false) !== 'false')
      || ['admin_add_player', 'manual_event', 'division_switch', 'native_event', 'native_entry_balance'].includes(meta.source)
      || String(meta.paystack_ref ?? '').trim() || Object.hasOwn(meta, 'organisation_paystack')
      || ['full', 'temporary'].includes(meta.license_type) || (Array.isArray(meta.covers) && meta.covers.some(cover => cover?.type === 'license'))
      || gatewayNote.test(`${meta.note || ''} ${meta.payment_note || ''}`)) return [];
    const entryId = meta.registration_id || payment.reference?.match(/^MANUAL-ADMIN-([\da-f-]{36})$/i)?.[1];
    const entry = entryId ? registrations.get(String(entryId).toLowerCase()) : null;
    if ((entryId && (!uuid.test(entryId) || !entry)) || entry?.refunded_at || Number(entry?.refund_amount) > 0
      || entry?.payment_status === 'refunded' || data.refunds.some(refund => refund.status !== 'failed'
        && (refund.payment_id === payment.id || (payment.reference && refund.paystack_reference === payment.reference)
          || (entry && refund.event_registration_id === entry.id)))) return [];
    const note = meta.payment_note || meta.note;
    return [[payment.id, { payment, recipient: receipt.recipient || '', note: typeof note === 'string' ? note : '' }]];
  }));
}

export async function saveEventReceiptRecipient({ client, session, scopeId, event, payment, recipient, note, isCurrent, onAttempt }) {
  const actor = session?.user?.id;
  const paymentNote = note.trim();
  if (!['4m', 'organiser'].includes(recipient) || !paymentNote || paymentNote.length > 2000) {
    throw new Error('Choose who received the payment and enter a note of up to 2,000 characters.');
  }
  if (gatewayNote.test(paymentNote)) throw new Error('Review Paystack references in Payments.');
  if (String(payment.event_id) !== String(event.id) || !uuid.test(payment.id)) throw new Error('Choose a receipt from this event.');
  const authority = { client, expectedUserId: actor, scopeId, isCurrent };
  await verifyCalendarPlatformActor(authority);
  const { event: current } = await verifyEventOperationAccess({ ...authority, eventId: event.id });
  if (current.is_manual !== true || !isCurrent()) throw new Error('The workspace changed. Reopen this receipt.');
  onAttempt();
  const { data, error } = await client.rpc('admin_correct_event_receipt_recipient', {
    p_event: Number(event.id), p_payment: payment.id, p_actor: actor, p_recipient: recipient, p_note: paymentNote,
    p_expected: { amount: Number(payment.amount), method: payment.payment_method, reference: payment.reference ?? null,
      is_test: payment.is_test ?? null, metadata: payment.metadata ?? null },
  });
  if (['PGRST202', '42883'].includes(error?.code)) throw new Error('Receipt recipient corrections are temporarily unavailable.');
  if (error) throw error;
  if (String(data?.eventId) !== String(event.id) || data.paymentId !== payment.id || data.recipient !== recipient || data.note !== paymentNote) {
    throw new Error('The receipt correction could not be confirmed.');
  }
  return data;
}
