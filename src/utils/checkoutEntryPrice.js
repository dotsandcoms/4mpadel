import { reviewedReceiptMatchesEvent } from './reviewedDivisionTransfers.js';

const normaliseCheckoutText = value => String(value || '').trim().toLowerCase();
const parseCheckoutEntryAmount = value => {
    if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return undefined;
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric >= 0 ? numeric : undefined;
};

/** Use the receipt's own evidence before consulting the editable roster name. */
export function exactCheckoutEntryPrice({ payment, metadata, registration, covers, entryItems, registrationRows }) {
    const division = registration.division || registration.class_name;
    const email = normaliseCheckoutText(registration.email);
    if (!division || !email || !reviewedReceiptMatchesEvent(payment, registration)) return undefined;

    const matchesEntry = row => row && normaliseCheckoutText(row.email) === email && row.division === division
        && (row.event_id == null || reviewedReceiptMatchesEvent(row, registration))
        && (row.division_id == null || registration.division_id == null || row.division_id === registration.division_id)
        && (row.registration_id == null || row.registration_id === registration.id);
    if (!covers.some(matchesEntry)) return undefined;

    // Native receipts and historic web receipts put the name and division in
    // opposite orders. Web covers can also be ordered differently from lines.
    const names = new Set(registrationRows.filter(matchesEntry).map(row => normaliseCheckoutText(row.full_name)).filter(Boolean));
    if (names.size === 0 && normaliseCheckoutText(metadata.registrant_email) === email && normaliseCheckoutText(metadata.registrant_name)) {
        names.add(normaliseCheckoutText(metadata.registrant_name));
    }
    if (names.size === 1) {
        const [name] = names;
        const labels = new Set([' — ', ' - '].flatMap(separator => [
            name + separator + normaliseCheckoutText(division), normaliseCheckoutText(division) + separator + name,
        ]));
        const lines = entryItems.filter(item => labels.has(normaliseCheckoutText(item?.label))).map(item => parseCheckoutEntryAmount(item.amount));
        if (lines.length > 0 && lines.every(value => value !== undefined && value === lines[0])) return lines[0];
    }
    return parseCheckoutEntryAmount(metadata.division_entry_fees?.[division]);
}
