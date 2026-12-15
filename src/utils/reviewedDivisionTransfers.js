const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const eventKey = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,18}$/.test(String(value))
    && (String(value).length < 19 || String(value) <= '9223372036854775807') ? String(value) : null;

export const hasReviewedDivisionTransfers = metadata => Object.hasOwn(metadata, 'reviewed_division_transfers');

/** Apply a server-attested allocation to the original entry-cover position. */
export function reviewedDivisionCover(metadata, cover, position, transferMarker) {
    if (!hasReviewedDivisionTransfers(metadata)) return undefined;
    const aliases = metadata.reviewed_division_transfers;
    // Keep the original ordinal for the other players' quoted line items.
    const blocked = () => ({ ...cover, email: undefined, [transferMarker]: { reviewed: true } });
    if (!Array.isArray(aliases) || aliases.some(alias => !Number.isSafeInteger(alias?.cover_position) || alias.cover_position < 1)) return blocked();
    const matches = aliases.filter(alias => alias.cover_position === position);
    if (!matches.length) {
        const legacy = Array.isArray(metadata.verified_entry_transfers) ? metadata.verified_entry_transfers : [];
        const conflicts = legacy.some(row => Number(row?.cover_position) === position
            && row.registration_id && aliases.some(alias => alias.registration_id === row.registration_id));
        return conflicts ? blocked() : undefined;
    }
    const alias = matches[0];
    if (matches.length !== 1 || aliases.filter(row => row.registration_id === alias.registration_id).length !== 1
        || alias.version !== 1 || !uuid(alias.registration_id) || !eventKey(alias.event_id)
        || (cover.event_id != null && eventKey(cover.event_id) !== eventKey(alias.event_id))
        || !Number.isFinite(alias.original_entry_fee) || alias.original_entry_fee < 0
        || !uuid(alias.division_id) || typeof alias.division !== 'string' || !alias.division.trim()
        || typeof alias.original_division !== 'string' || !alias.original_division.trim()
        || alias.original_division !== cover.division || !Object.hasOwn(alias, 'original_division_id')
        || (alias.original_division_id !== null && !uuid(alias.original_division_id))
        || alias.original_division_id !== (cover.division_id || null)) return blocked();

    return { ...cover, email: undefined, division: alias.division, division_id: alias.division_id,
        [transferMarker]: { ...alias, reviewed: true, originalEmail: cover.email, originalDivision: cover.division } };
}

export function reviewedReceiptMatchesEvent(payment, reg) {
    const event = eventKey(reg?.event_id);
    return Boolean(event && eventKey(payment?.event_id) === event);
}

export function reviewedDivisionTransferMatches(transfer, reg) {
    return Boolean(transfer.registration_id && reg?.id === transfer.registration_id
        && eventKey(reg.event_id) === eventKey(transfer.event_id) && reg.division_id === transfer.division_id
        && (reg.division || reg.class_name) === transfer.division);
}
