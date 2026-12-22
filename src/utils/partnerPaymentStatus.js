import { resolveDivisionEntryFee } from './eventEntryFee.js';
import { isRegistrationPaymentClosed } from './registrationClose.js';
import { isDummyEventPlayerEmail } from '../../supabase/functions/_shared/dummyEventPlayer.js';

/**
 * Whether the partner on a registration has paid.
 *
 * Prefer the partner's own registration row (`payment_status`) — that is the
 * source of truth. The denormalized `partner_payment_status` on the viewer's
 * row can go stale (e.g. booker paid for themselves only, but the flag was
 * incorrectly left/set to "paid"), which made paid players see unpaid partners
 * as confirmed.
 *
 * @param {{ partner_payment_status?: string|null }} reg — viewer's registration
 * @param {{ payment_status?: string|null }|null|undefined} partnerReg — partner's own row, if any
 * @returns {boolean}
 */
export function resolvePartnerPaid(reg, partnerReg) {
    if (partnerReg) {
        return partnerReg.payment_status === 'paid';
    }
    return reg?.partner_payment_status === 'paid';
}

export function pendingPartnerEntryFee(reg, partner, division, event) {
    if (reg?.status !== 'registered' || reg.payment_status !== 'paid'
        || partner?.status !== 'registered' || !partner.id || partner.id === reg.id || isDummyEventPlayerEmail(partner.email)
        || !['pending', 'unpaid', 'failed'].includes(partner.payment_status)) return null;

    const email = (value) => value?.trim().toLowerCase();
    if (!email(reg.email) || !email(partner.email)
        || email(reg.email) === email(partner.email)
        || email(reg.partner_email) !== email(partner.email)
        || email(partner.partner_email) !== email(reg.email)) return null;
    if (reg.division_id && partner.division_id
        ? reg.division_id !== partner.division_id
        : reg.division !== partner.division) return null;

    const method = event?.payment_method || (event?.allow_payments === false ? 'free' : 'platform');
    if (method !== 'platform' || event?.allow_payments === false || event?.event_status === 'cancelled'
        || (!division && !event?.is_weekly) || isRegistrationPaymentClosed(division, event)) return null;
    const fee = resolveDivisionEntryFee(division, event);
    return fee > 0 ? fee : null;
}

/** Booking attribution, rather than reciprocal partner links, identifies the inviter. */
export function isPartnerBookingOwner(reg, viewerEmail) {
    const email = String(viewerEmail || '').trim().toLowerCase();
    return !!email
        && String(reg?.email || '').trim().toLowerCase() === email
        && String(reg?.registered_by || '').trim().toLowerCase() === email;
}

/**
 * Whether the viewer has paid for their own entry on this registration row.
 * Only the viewer's registrant row (`email`) is authoritative — never the
 * denormalized `partner_payment_status` on someone else's row.
 * @param {{ email?: string, payment_status?: string }} reg
 * @param {string} viewerEmail
 * @returns {boolean}
 */
export function viewerRegistrationIsPaid(reg, viewerEmail) {
    const email = String(viewerEmail || '').trim().toLowerCase();
    if (!email || !reg) return false;
    if (String(reg.email || '').trim().toLowerCase() !== email) return false;
    return String(reg.payment_status || '').toLowerCase() === 'paid';
}
