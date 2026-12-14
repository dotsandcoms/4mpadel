const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const authOptions = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const exactId = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
const reviewHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const timestamp = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const providerReasons = {
    blocked: new Set(['draw_published', 'draw_exists', 'schedule_exists', 'results_exist', 'external_entries', 'export_mismatch', 'source_started',
        'registration_open', 'registration_unverified']),
    unavailable: new Set(['identity_unverified', 'source_unavailable', 'evidence_incomplete', 'registration_unverified']),
};
const classStatuses = new Set(['mapped', 'missing_division', 'ambiguous_division']);
const teamStatuses = new Set(['matched', 'invalid_class_link', 'partial_team', 'missing_player_identity',
    'ambiguous_player_identity', 'duplicate_provider_entry', 'missing_native_pair', 'conflicting_native_pair']);
const rosterIssues = new Set(['invalid_row', 'withdrawn', 'missing_entry_id', 'missing_player',
    'conflicting_player_link', 'duplicate_membership', 'duplicate_entry_id', 'unconfirmed_player']);
const guestActions = { guest_review: 'review', guest_link: 'link', guest_revoke: 'revoke' };
const savedGuestActions = { guest_saved_review: 'review', guest_saved_revoke: 'revoke' };
const guestKinds = new Set(['registration_record', 'organiser_confirmation', 'original_event_record']);
const guestStates = new Set(['ready', 'linked', 'blocked']);
const guestReasons = new Set(['division_unavailable', 'local_pair_unavailable', 'assignment_changed', 'player_already_assigned']);
const providerPlayerId = value => typeof value === 'string' && /^R[0-9]{9}$/.test(value);
const possibleIdentity = value => providerPlayerId(value) && value !== 'R000000000';
const maxIdentitySlots = 16;
const maxHandoverClasses = 24;
const maxHandoverPairs = 4000;
const maxRequestBytes = 2048;
const maxDivisionSetupBytes = 4096;
const maxReceiptLinkBytes = 8192;
const maxExportRequestBytes = 160 * 1024;
const transferActions = new Set(['transfer_review', 'transfer_confirm']);
const receiptLinkActions = new Set(['paid_receipt_review', 'paid_receipt_confirm']);
const maxReceiptLinks = 100;
const paidPairActions = new Set(['paid_pair_review', 'paid_pair_confirm']);
const maxPaidPairs = 50;
const divisionSetupActions = new Set(['division_setup_review', 'division_setup_confirm']);
const divisionSetupStatuses = new Set(['mapped', 'create', 'link', 'blocked']);
const maxDivisionSetupDestinations = 64;
const divisionSetupSourceReasons = new Set(['source_started', 'results_exist', 'draw_published', 'draw_exists', 'schedule_exists',
    'source_canceled', 'unsupported_class_type', 'identity_unverified', 'evidence_incomplete', 'source_unavailable']);
const count = value => Number.isSafeInteger(value) && value >= 0;
const json = (status, value) => new Response(JSON.stringify(value), {
    status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const unavailable = () => json(503, { code: 'handover_unavailable' });
const signInRequired = () => json(401, { code: 'sign_in_required' });
const changed = () => json(409, { code: 'review_changed' });
const rosterUnavailable = () => json(503, { code: 'roster_review_unavailable' });
const rosterSourceUnavailable = () => json(502, { code: 'roster_source_unavailable' });
const rosterChanged = () => json(409, { code: 'roster_source_changed' });
const guestUnavailable = () => json(503, { code: 'guest_review_unavailable' });
const guestSourceUnavailable = () => json(502, { code: 'guest_source_unavailable' });
const guestChanged = () => json(409, { code: 'guest_source_changed' });
const invalidRequest = () => json(400, { code: 'invalid_request' });

// Auth must verify this exact bearer before its signed session claim is used.
function sessionId(token, actorId) {
    try {
        const payload = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
        const bytes = Uint8Array.from(atob(payload), character => character.charCodeAt(0));
        const claims = JSON.parse(new TextDecoder().decode(bytes));
        if (claims.sub === actorId && claims.role === 'authenticated' && claims.is_anonymous !== true && uuid(claims.session_id)) {
            return claims.session_id;
        }
    } catch { /* Invalid or missing JWT claims. */ }
    return null;
}

async function readRequest(request) {
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json' || !request.body
        || Number(request.headers.get('content-length')) > maxExportRequestBytes) return null;
    let size = 0;
    const body = request.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            size += chunk.byteLength;
            if (size > maxExportRequestBytes) controller.error(new RangeError('Request body too large'));
            else controller.enqueue(chunk);
        },
    }));
    const value = await new Response(body).json().catch(() => null);
    if (typeof value?.action !== 'string' || !exactId(value.eventId)) return null;
    const { action, eventId, transferToken } = value;
    if (divisionSetupActions.has(action)) return divisionSetupRequest(value, size);
    const isTransfer = transferActions.has(action);
    const transferKeys = action === 'transfer_confirm' ? ['action', 'eventId', 'transferToken', 'rosterExport']
        : ['action', 'eventId', 'rosterExport'];
    if (isTransfer && (Object.keys(value).some(key => !transferKeys.includes(key))
        || (action === 'transfer_confirm' && !reviewHash(transferToken)))) return null;
    const isReceiptLink = receiptLinkActions.has(action);
    const isPaidPair = paidPairActions.has(action);
    let receiptIds;
    let pairs;
    if (isReceiptLink) {
        const confirmation = action === 'paid_receipt_confirm';
        const allowed = ['action', 'eventId', 'rosterExport', ...(confirmation ? ['reviewToken', 'receiptIds'] : [])];
        if (Object.keys(value).some(key => !allowed.includes(key))) return null;
        if (confirmation) {
            if (!reviewHash(value.reviewToken) || !Array.isArray(value.receiptIds)
                || !value.receiptIds.length || value.receiptIds.length > maxReceiptLinks
                || !value.receiptIds.every(uuid)) return null;
            receiptIds = value.receiptIds.map(id => id.toLowerCase());
            if (new Set(receiptIds).size !== receiptIds.length) return null;
        }
    }
    if (isPaidPair) {
        const confirmation = action === 'paid_pair_confirm';
        const allowed = ['action', 'eventId', 'rosterExport', ...(confirmation ? ['reviewToken', 'pairs'] : [])];
        if (Object.keys(value).some(key => !allowed.includes(key))) return null;
        if (confirmation) {
            if (!reviewHash(value.reviewToken) || !Array.isArray(value.pairs)
                || !value.pairs.length || value.pairs.length > maxPaidPairs) return null;
            pairs = [];
            const seen = new Set();
            for (const pair of value.pairs) {
                if (!pair || Object.keys(pair).length !== 2 || !exactId(pair.classId) || !exactId(pair.entryId)) return null;
                const key = `${pair.classId}:${pair.entryId}`;
                if (seen.has(key)) return null;
                seen.add(key);
                pairs.push({ classId: pair.classId, entryId: pair.entryId });
            }
        }
    }
    let rosterExport;
    if (Object.hasOwn(value, 'rosterExport')) {
        if (!isTransfer && !isReceiptLink && !isPaidPair && (!['review', 'confirm'].includes(action)
            || Object.keys(value).some(key => !['action', 'eventId', 'reviewToken', 'rosterToken', 'rosterExport'].includes(key)))) return null;
        rosterExport = normalizeRosterExport(value.rosterExport);
        if (!rosterExport) return null;
    } else if (size > (isReceiptLink || isPaidPair ? maxReceiptLinkBytes : maxRequestBytes)) return null;
    if (isReceiptLink) return { action, eventId, rosterExport, reviewToken: value.reviewToken, receiptIds };
    if (isPaidPair) return { action, eventId, rosterExport, reviewToken: value.reviewToken, pairs };
    if (isTransfer) return { action, eventId, transferToken, rosterExport };
    if (['review', 'roster', 'guest_list'].includes(value.action)) return { action: value.action, eventId: value.eventId, rosterExport };
    if (value.action === 'confirm' && reviewHash(value.reviewToken)) {
        if (Object.hasOwn(value, 'rosterToken') && !reviewHash(value.rosterToken)) return null;
        if (rosterExport && !value.rosterToken) return null;
        return { action: 'confirm', eventId: value.eventId, reviewToken: value.reviewToken, rosterToken: value.rosterToken, rosterExport };
    }
    const savedGuest = Object.hasOwn(savedGuestActions, value.action);
    if ((Object.hasOwn(guestActions, value.action) || savedGuest) && exactId(value.classId) && exactId(value.entryId)) {
        const { action, eventId, classId, entryId, decisionId, reviewToken, evidenceKind } = value;
        if (savedGuest && !uuid(decisionId)) return null;
        const target = { action, eventId, classId, entryId, ...(savedGuest ? { decisionId: decisionId.toLowerCase() } : {}) };
        if (action === 'guest_review' || action === 'guest_saved_review') return target;
        const evidenceReference = typeof value.evidenceReference === 'string' ? value.evidenceReference.trim() : '';
        if (uuid(reviewToken) && guestKinds.has(evidenceKind) && validGuestReference(evidenceReference)) {
            return { ...target, reviewToken: reviewToken.toLowerCase(), evidenceKind, evidenceReference };
        }
    }
    return null;
}

function normalizeRosterExport(value) {
    if (!value || Object.keys(value).length !== 1 || !Array.isArray(value.classes)
        || value.classes.length < 1 || value.classes.length > maxHandoverClasses) return null;
    const names = new Set();
    let memberships = 0;
    const classes = [];
    for (const row of value.classes) {
        if (!row || Object.keys(row).length !== 2 || typeof row.name !== 'string' || !Array.isArray(row.players)
            || row.players.length === 0) return null;
        const name = row.name.trim().normalize('NFC');
        memberships += row.players.length;
        if (!name || name.length > 160 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name) || names.has(name)
            || memberships > maxHandoverPairs * 2 || new Set(row.players).size !== row.players.length
            || row.players.some(id => typeof id !== 'string' || !/^[RF]\d{9}$/.test(id) || /^[RF]0{9}$/.test(id))) return null;
        names.add(name);
        classes.push({ name, players: [...row.players].sort() });
    }
    classes.sort((left, right) => left.name < right.name ? -1 : Number(left.name > right.name));
    return { classes };
}

async function evidenceDigest(parts) {
    const bytes = new TextEncoder().encode(JSON.stringify(parts));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function validGuestReference(reference) {
    return /^[A-Za-z0-9][A-Za-z0-9 ._:/#-]{3,119}$/.test(reference) && !reference.includes('://')
        && !/(?:tel|mailto):/i.test(reference) && !/^[0-9][0-9 .-]{6,}$/.test(reference);
}

function projectReview(data, exactEvent) {
    if (!data || data.eventId !== exactEvent) return null;
    const { eventId, eventName, startDate, state, providerId, reason, reviewToken, handedOverAt, registrationSource } = data;
    if (typeof eventName !== 'string' || !eventName.trim() || !['ready', 'blocked', 'complete', 'unlinked'].includes(state)
        || (startDate !== null && (typeof startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)))
        || (providerId !== null && !exactId(providerId)) || (reason !== null && typeof reason !== 'string')
        || (registrationSource == null ? registrationSource === null && ['ready', 'complete'].includes(state)
            : !['4m', 'rankedin'].includes(registrationSource))
        || (state === 'ready' ? !exactId(providerId) || !reviewHash(reviewToken) : reviewToken !== null)
        || (state === 'complete' ? !exactId(providerId) || !timestamp(handedOverAt) : handedOverAt !== null)) return null;
    return { eventId, eventName, startDate, state, providerId, reason, reviewToken, handedOverAt,
        ...(registrationSource && { registrationSource }) };
}

function handoverRosterInput(roster) {
    if (!count(roster?.totalPeople) || roster.totalPeople === 0 || !Array.isArray(roster.classes)
        || roster.classes.length === 0 || roster.classes.length > maxHandoverClasses) return null;

    const classes = [];
    const classIds = new Set();
    let pairs = 0;
    let reviewedGuests = 0;
    for (const item of roster.classes) {
        const { classId, totalEntries, entries } = item || {};
        if (!exactId(classId) || classIds.has(classId) || !Array.isArray(entries) || totalEntries !== entries.length
            || pairs + totalEntries > maxHandoverPairs) return null;
        classIds.add(classId);
        const projected = [];
        const entryIds = new Set();
        for (const entry of entries) {
            const { entryId, players, guestProof, guestIdentity } = entry || {};
            if (!exactId(entryId) || entryIds.has(entryId) || !Array.isArray(players) || players.length !== 2) return null;
            const [first, second] = players;
            const guest = guestProof !== null;
            if (guest ? !reviewHash(guestProof) || !reviewHash(guestIdentity)
                    || !(possibleIdentity(first) && second === null || first === null && possibleIdentity(second))
                : guestIdentity !== null || !possibleIdentity(first) || !possibleIdentity(second) || first === second) return null;
            entryIds.add(entryId);
            if (guest) reviewedGuests++;
            projected.push({ entryId, players: [first, second], guestProof, guestIdentity });
        }
        pairs += totalEntries;
        classes.push({ classId, totalEntries, entries: projected });
    }
    if (!pairs || roster.totalPeople > pairs * 2) return null;
    return { roster: { totalPeople: roster.totalPeople, classes }, pairs, reviewedGuests };
}

function rosterMismatch(error) {
    return error?.code === '40001' && error.hint === 'roster_mismatch';
}

function rejectedHandoverReason(error, external) {
    if (rosterMismatch(error)) return 'roster_mismatch';
    if (external && error?.code === '40001'
        && ['registration_payment_review', 'registration_roster_review'].includes(error.hint)) return error.hint;
    return null;
}

function blockedSourceCheck({ providerId, checkedAt, registrationClosed }, reason = 'roster_mismatch') {
    return { state: 'blocked', reason, providerId, checkedAt, ...(registrationClosed && { registrationClosed }) };
}

async function checkSource(readEvidence, providerId, signal, rosterExport, external, includeReceiptMembers = false) {
    try {
        const result = await readEvidence(providerId, { signal, allowRegisteredRoster: true, rosterExport,
            ...(external && { requireClosedRegistration: true }), ...(includeReceiptMembers && { includeReceiptMembers: true }) });
        if (result?.providerId === providerId && timestamp(result.checkedAt)) {
            const { state, reason, checkedAt } = result;
            if (state === 'clear' ? reason === null : Object.hasOwn(providerReasons, state) && providerReasons[state].has(reason)) {
                const sourceCheck = { state, reason, providerId, checkedAt };
                if (state !== 'clear') return { sourceCheck };
                if (external && result.registrationClosed !== true) return { sourceCheck: blockedSourceCheck(sourceCheck, 'registration_unverified') };
                if (external) sourceCheck.registrationClosed = true;
                if (!Object.hasOwn(result, 'roster')) return { sourceCheck: rosterExport
                    ? { ...sourceCheck, state: 'blocked', reason: 'export_mismatch' } : sourceCheck };
                const input = handoverRosterInput(result.roster);
                if (input) return { sourceCheck, input, ...(includeReceiptMembers && { receiptMembers: result.receiptMembers }) };
                return { sourceCheck: { ...sourceCheck, state: 'unavailable', reason: 'evidence_incomplete' } };
            }
        }
    } catch { /* A failed source check cannot clear a handover. */ }
    return { sourceCheck: { state: 'unavailable', reason: 'source_unavailable', providerId, checkedAt: new Date().toISOString() } };
}

async function checkHandoverSource({ readEvidence, serviceClient, context, signal, rosterExport, exportDigest, external }) {
    const providerId = context.p_expected_provider_id;
    const { sourceCheck, input } = await checkSource(readEvidence, providerId, signal, rosterExport, external);
    if (signal.aborted) return { error: { code: 'source_check_aborted' } };
    if (!input) return { sourceCheck };

    const { data, error } = await serviceClient().rpc('review_admin_competition_handover_roster', {
        ...context, p_checked_at: sourceCheck.checkedAt, p_roster: input.roster,
    });
    if (rosterMismatch(error)) return { sourceCheck: blockedSourceCheck(sourceCheck) };
    if (error) return { error };
    if (data?.eventId !== context.p_event || data.providerId !== providerId || data.pairs !== input.pairs
        || data.reviewedGuests !== input.reviewedGuests || !reviewHash(data.rosterToken)) return { error: { code: 'invalid_roster_review' } };
    const roster = { pairs: data.pairs, reviewedGuests: data.reviewedGuests, rosterToken: data.rosterToken };
    if (exportDigest) {
        roster.exportDigest = exportDigest;
        roster.rosterToken = await evidenceDigest(['rankedin-export-handover-v1', data.rosterToken, exportDigest]);
    }
    return {
        sourceCheck: { ...sourceCheck, roster },
        privateRosterToken: data.rosterToken,
        privateRoster: input.roster,
    };
}

function transferReceipt(data, { p_event: eventId, p_expected_provider_id: providerId }) {
    const { transferred, remaining } = data || {};
    if (data?.eventId !== eventId || data.providerId !== providerId || !count(transferred) || transferred < 1
        || !count(remaining) || transferred + remaining > maxHandoverPairs) return null;
    return { eventId, providerId, state: 'complete', transferred, remaining };
}

function transferPlan(data, { providerId, checkedAt }, eventId, source) {
    const { transferToken, existing, blocked, entries } = data || {};
    if (data?.eventId !== eventId || data.providerId !== providerId || !reviewHash(transferToken)
        || !count(existing) || !count(blocked) || !Array.isArray(entries)
        || existing + blocked + entries.length !== source.pairs) return null;
    const allowed = new Set(source.roster.classes.flatMap(({ classId, entries: sourceEntries }) =>
        sourceEntries.filter(entry => entry.guestProof === null).map(entry => `${classId}:${entry.entryId}`)));
    const projection = [];
    for (const entry of entries) {
        const { classId, entryId, divisionName, players } = entry || {};
        if (!exactId(classId) || !exactId(entryId) || !allowed.delete(`${classId}:${entryId}`)
            || typeof divisionName !== 'string' || !divisionName.trim() || !Array.isArray(players) || players.length !== 2
            || players.some(name => typeof name !== 'string' || !name.trim())) return null;
        projection.push({ classId, entryId, divisionName, players });
    }
    return { eventId, providerId, state: 'ready', checkedAt, transferToken, existing, blocked, entries: projection };
}

async function handleRosterTransfer({ body, review, context, exportDigest, signal, readEvidence, serviceClient }) {
    const { action, eventId, rosterExport, transferToken } = body;
    const { providerId } = review;
    const external = review.registrationSource === 'rankedin';
    if (!providerId) return changed();
    const blocked = (reason, checkedAt = new Date().toISOString()) =>
        json(200, { eventId, providerId, state: 'blocked', reason, checkedAt });
    const confirmation = action === 'transfer_confirm';
    const transferScope = { ...context, p_export_digest: exportDigest };
    if (confirmation) {
        const { data, error } = await serviceClient().rpc('read_admin_competition_roster_transfer_receipt', {
            ...transferScope, p_transfer_token: transferToken,
        });
        if (error) return rpcError(error);
        if (data !== null) {
            const receipt = transferReceipt(data, context);
            return receipt ? json(200, receipt) : unavailable();
        }
    }
    if (review.state !== 'ready') return blocked('event_ineligible');
    const { sourceCheck, input } = await checkSource(readEvidence, providerId, signal, rosterExport, external);
    if (signal.aborted) return unavailable();
    if (sourceCheck.state !== 'clear') return blocked(sourceCheck.reason, sourceCheck.checkedAt);
    if (!input) return blocked('no_rankedin_pairs', sourceCheck.checkedAt);

    const args = { ...transferScope, p_roster: input.roster, p_checked_at: sourceCheck.checkedAt,
        ...(external && { p_registration_closed_at: sourceCheck.checkedAt }) };
    const operation = `${confirmation ? 'apply' : 'review'}_admin_${external ? 'external_' : ''}competition_roster_transfer`;
    const { data, error } = await serviceClient().rpc(operation, confirmation ? { ...args, p_transfer_token: transferToken } : args);
    if (error) return rpcError(error);
    const response = confirmation ? transferReceipt(data, context) : transferPlan(data, sourceCheck, eventId, input);
    return response ? json(200, response) : unavailable();
}

const shortLabel = (value, maxLength = 160) => typeof value === 'string' && [...value].length <= maxLength
    && value.trim().length > 0 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value);

function receiptMembersInput(members, roster) {
    if (!Array.isArray(members) || members.length > maxHandoverPairs) return null;
    const available = new Map(roster.classes.flatMap(({ classId, entries }) => entries.filter(row => row.guestProof === null)
        .map(({ entryId, players }) => [`${classId}:${entryId}`, players])));
    const names = new Map();
    const reviewed = [];
    for (const row of members) {
        const { classId, entryId, className, players } = row || {};
        if (!exactId(classId) || !exactId(entryId)) return null;
        const key = `${classId}:${entryId}`;
        const pair = available.get(key);
        if (!pair || !shortLabel(className) || (names.has(classId) && names.get(classId) !== className)
            || !Array.isArray(players) || players.length !== 2 || players[0]?.participantId === players[1]?.participantId
            || players.some((member, index) => member?.providerPlayerId !== pair[index] || !exactId(member.participantId))) return null;
        available.delete(key);
        names.set(classId, className);
        reviewed.push({ classId, entryId, className, players: players.map(({ providerPlayerId, participantId }) => ({ providerPlayerId, participantId })) });
    }
    return reviewed;
}

function projectReceiptLinks(data, { eventId, providerId, receiptIds, maxRows }) {
    if (data?.eventId !== eventId || data.providerId !== providerId) return null;
    const rows = receiptIds ? data.linked : data.links;
    const expected = new Set(receiptIds);
    const seen = new Set();
    if (!Array.isArray(rows) || rows.length > maxRows || (receiptIds && rows.length !== receiptIds.length)
        || (!receiptIds && (!reviewHash(data.reviewToken) || (data.moreAvailable !== undefined && typeof data.moreAvailable !== 'boolean')
            || (data.moreAvailable && rows.length !== maxReceiptLinks)))) return null;
    const projected = [];
    for (const row of rows) {
        const { receiptId, receiptReference, playerName, divisionName, amount, currency } = row || {};
        if (!uuid(receiptId) || !shortLabel(receiptReference, 160) || !shortLabel(playerName, 200)
            || !shortLabel(divisionName, 512) || !validZarAmount(amount, currency)) return null;
        const key = receiptId.toLowerCase();
        if (seen.has(key) || (receiptIds && !expected.delete(key))) return null;
        seen.add(key);
        projected.push({ receiptId: key, receiptReference, playerName, divisionName, amount, currency });
    }
    return receiptIds ? { eventId, providerId, state: 'complete', linked: projected }
        : { eventId, providerId, state: 'ready', reviewToken: data.reviewToken, links: projected,
            ...(data.moreAvailable !== undefined && { moreAvailable: data.moreAvailable }) };
}

function validZarAmount(amount, currency) {
    return Number.isFinite(amount) && amount > 0 && currency === 'ZAR'
        && Number.isSafeInteger(Math.round(amount * 100)) && Number(amount.toFixed(2)) === amount;
}

function projectPaidPairReceipt(data, { eventId, providerId, pairs }, maxPairs) {
    if (data?.eventId !== eventId || data.providerId !== providerId || data.transferred !== pairs.length
        || !count(data.remaining) || data.remaining + data.transferred > maxPairs) return null;
    return { eventId, providerId, state: 'complete', transferred: data.transferred, remaining: data.remaining };
}

function projectPaidPairs(data, { eventId, providerId, members }) {
    if (data?.eventId !== eventId || data.providerId !== providerId) return null;
    if (!reviewHash(data.reviewToken) || !Array.isArray(data.entries) || data.entries.length > maxPaidPairs
        || typeof data.moreAvailable !== 'boolean' || (data.moreAvailable && data.entries.length !== maxPaidPairs)) return null;
    const available = new Set(members.map(({ classId, entryId }) => `${classId}:${entryId}`));
    const entries = [];
    for (const row of data.entries) {
        const { classId, entryId, divisionName, players, payments } = row || {};
        if (!exactId(classId) || !exactId(entryId) || !available.delete(`${classId}:${entryId}`) || !shortLabel(divisionName, 512)
            || !Array.isArray(players) || players.length !== 2 || players.some(name => !shortLabel(name, 200))
            || !Array.isArray(payments) || payments.length !== 2 || !payments.some(payment => payment?.status === 'paid')) return null;
        const projected = [];
        for (const payment of payments) {
            const { status, receiptReference, amount, currency } = payment || {};
            if (status === 'pending') projected.push({ status });
            else if (status === 'paid' && shortLabel(receiptReference, 160) && validZarAmount(amount, currency)) {
                projected.push({ status, receiptReference, amount, currency });
            } else return null;
        }
        entries.push({ classId, entryId, divisionName, players, payments: projected });
    }
    return { eventId, providerId, state: 'ready', reviewToken: data.reviewToken, entries, moreAvailable: data.moreAvailable };
}

async function handleManualPaymentReview({ body, review, context, signal, readEvidence, serviceClient }) {
    const { action, eventId, rosterExport, reviewToken, receiptIds, pairs } = body;
    const { providerId } = review;
    if (!providerId || review.registrationSource !== 'rankedin') return changed();
    const blocked = (reason, checkedAt = new Date().toISOString()) =>
        json(200, { eventId, providerId, state: 'blocked', reason, checkedAt });
    if (pairs) {
        const { data, error } = await serviceClient().rpc('read_admin_external_competition_paid_pair_transfer_receipt',
            { ...context, p_review_token: reviewToken, p_pairs: pairs });
        if (error) return error.code === '22023' ? invalidRequest() : rpcError(error);
        if (data !== null) {
            const receipt = projectPaidPairReceipt(data, { eventId, providerId, pairs }, maxHandoverPairs);
            return receipt ? json(200, receipt) : unavailable();
        }
    }
    if (review.state !== 'ready') return blocked('event_ineligible');

    const { sourceCheck, input, receiptMembers } = await checkSource(readEvidence, providerId, signal, rosterExport, true, true);
    if (signal.aborted) return unavailable();
    const { checkedAt } = sourceCheck;
    if (sourceCheck.state !== 'clear') return blocked(sourceCheck.reason === 'export_mismatch' && !rosterExport
        ? 'evidence_incomplete' : sourceCheck.reason, checkedAt);
    if (!input) return blocked('no_rankedin_pairs', checkedAt);
    const members = receiptMembersInput(receiptMembers, input.roster);
    if (!members) return blocked('evidence_incomplete', checkedAt);
    const transferringPairs = paidPairActions.has(action);
    const confirming = Boolean(receiptIds || pairs);
    const resource = transferringPairs ? 'paid_pair_transfer' : 'receipt_links';
    const maxRows = Math.min(members.length * 2, maxReceiptLinks);
    if (receiptIds && receiptIds.length > maxRows) return changed();
    if (pairs) {
        const available = new Set(members.map(({ classId, entryId }) => `${classId}:${entryId}`));
        if (pairs.some(({ classId, entryId }) => !available.has(`${classId}:${entryId}`))) return changed();
    }
    const method = `${confirming ? 'apply' : 'review'}_admin_external_competition_${resource}`;
    const { data, error } = await serviceClient().rpc(method, { ...context, p_checked_at: checkedAt, p_registration_closed_at: checkedAt,
        p_roster: input.roster, p_members: members, ...(confirming && { p_review_token: reviewToken }),
        ...(receiptIds && { p_receipt_ids: receiptIds }), ...(pairs && { p_pairs: pairs }) });
    if (error) return error.code === '22023' ? invalidRequest() : rpcError(error);
    let response;
    if (pairs) response = projectPaidPairReceipt(data, { eventId, providerId, pairs }, members.length);
    else if (transferringPairs) response = projectPaidPairs(data, { eventId, providerId, members });
    else response = projectReceiptLinks(data, { eventId, providerId, receiptIds, maxRows });
    return response ? json(200, { ...response, checkedAt }) : unavailable();
}

function divisionSetupRequest(value, size) {
    const { action, eventId, reviewToken, classIds, divisionSelections } = value;
    if (size > maxDivisionSetupBytes) return null;
    if (action === 'division_setup_review') return Object.keys(value).length === 2 ? { action, eventId } : null;
    const expectedKeys = Object.hasOwn(value, 'divisionSelections') ? 5 : 4;
    if (Object.keys(value).length !== expectedKeys || !reviewHash(reviewToken) || !Array.isArray(classIds)
        || !classIds.length || classIds.length > maxHandoverClasses || !classIds.every(exactId)) return null;
    const selected = new Set(classIds);
    if (selected.size !== classIds.length) return null;
    if (expectedKeys === 4) return { action, eventId, reviewToken, classIds };
    if (!Array.isArray(divisionSelections) || !divisionSelections.length || divisionSelections.length > selected.size) return null;

    const destinations = new Set();
    const overrides = [];
    for (const entry of divisionSelections) {
        const { classId, divisionId } = entry || {};
        if (!entry || Object.keys(entry).length !== 2 || !selected.delete(classId) || !uuid(divisionId)) return null;
        const target = divisionId.toLowerCase();
        if (destinations.has(target)) return null;
        destinations.add(target);
        overrides.push({ classId, divisionId: target });
    }
    return { action, eventId, reviewToken, classIds, divisionSelections: overrides };
}

function divisionSetupReview(data, classes, checkedAt, { eventId, providerId }) {
    if (data?.eventId !== eventId || data.providerId !== providerId || !reviewHash(data.reviewToken)
        || !Array.isArray(data.classes) || data.classes.length !== classes.length) return null;
    const expected = new Map(classes.map(({ classId, name }) => [classId, name]));
    const destinations = new Set();
    const projected = [];
    const available = new Map();
    const hasChoices = Object.hasOwn(data, 'availableDivisions');
    const choicesTruncated = data.availableDivisionsTruncated ?? false;
    if (hasChoices) {
        if (!Array.isArray(data.availableDivisions) || data.availableDivisions.length > maxDivisionSetupDestinations
            || typeof choicesTruncated !== 'boolean' || (choicesTruncated && data.availableDivisions.length !== maxDivisionSetupDestinations)) return null;
        for (const item of data.availableDivisions) {
            const { divisionId, divisionName } = item || {};
            if (!uuid(divisionId) || available.has(divisionId.toLowerCase()) || !shortLabel(divisionName, 512)) return null;
            available.set(divisionId.toLowerCase(), divisionName);
        }
    }
    for (const row of data.classes) {
        const { classId, name, status, divisionId, divisionName, reason, canLinkExisting } = row || {};
        if (!expected.has(classId) || expected.get(classId) !== name || !divisionSetupStatuses.has(status)) return null;
        expected.delete(classId);
        if (hasChoices && (typeof canLinkExisting !== 'boolean' || (status === 'mapped' && canLinkExisting)
            || ((status === 'link' || status === 'create') && !canLinkExisting))) return null;
        if (status === 'mapped' || status === 'link') {
            if (!uuid(divisionId) || !shortLabel(divisionName, 512) || reason !== null) return null;
            const key = divisionId.toLowerCase();
            if (destinations.has(key) || (available.has(key) && (status === 'mapped' || available.get(key) !== divisionName))) return null;
            destinations.add(key);
        } else if (divisionId !== null || (divisionName !== null && divisionName !== name)
            || (status === 'blocked' ? !shortLabel(reason) : reason !== null)) return null;
        projected.push({ classId, name, status, divisionId: divisionId?.toLowerCase() ?? null, divisionName, reason,
            ...(hasChoices && { canLinkExisting }) });
    }
    return { eventId, providerId, state: 'ready', checkedAt, reviewToken: data.reviewToken, classes: projected,
        ...(hasChoices && { availableDivisionsTruncated: choicesTruncated,
            availableDivisions: [...available].map(([divisionId, divisionName]) => ({ divisionId, divisionName })) }) };
}

function divisionSetupReceipt(data, classIds, classes, divisionSelections, { eventId, providerId }) {
    if (data?.eventId !== eventId || data.providerId !== providerId || !count(data.remaining)
        || data.remaining + classIds.length > classes.length || !Array.isArray(data.saved) || data.saved.length !== classIds.length) return null;
    const selected = new Set(classIds);
    const overrides = new Map(divisionSelections?.map(({ classId, divisionId }) => [classId, divisionId]));
    const sourceNames = new Map(classes.map(({ classId, name }) => [classId, name]));
    const destinations = new Set();
    const saved = [];
    for (const row of data.saved) {
        const { classId, action, divisionId, divisionName } = row || {};
        if (!selected.delete(classId) || !['create', 'link'].includes(action) || !uuid(divisionId)
            || !shortLabel(divisionName, 512) || (action === 'create' && divisionName !== sourceNames.get(classId))) return null;
        const key = divisionId.toLowerCase();
        if (destinations.has(key) || (overrides.has(classId) && (action !== 'link' || overrides.get(classId) !== key))) return null;
        destinations.add(key);
        saved.push({ classId, action, divisionId: key, divisionName });
    }
    return { eventId, providerId, state: 'complete', saved, remaining: data.remaining };
}

async function handleDivisionSetup({ actor, actorId, session, body, signal, readClassSetup, serviceClient }) {
    const { eventId, reviewToken, classIds, divisionSelections } = body;
    const { data: source, error: sourceError } = await actor.rpc('review_admin_event_roster_source', { p_event: eventId });
    if (sourceError) return rpcError(sourceError);
    if (source?.eventId !== eventId || !exactId(source.providerId)) return unavailable();
    const { providerId } = source;
    const blocked = (reason, checkedAt = new Date().toISOString()) => json(200, { eventId, providerId, state: 'blocked', reason, checkedAt });

    const evidence = await Promise.resolve().then(() => readClassSetup(providerId, { signal })).catch(() => null);
    if (signal.aborted) return unavailable();
    if (evidence?.providerId !== providerId || !timestamp(evidence.checkedAt)) return blocked('source_unavailable');
    const { checkedAt, reason } = evidence;
    if (evidence.state !== 'ready') {
        return blocked(divisionSetupSourceReasons.has(reason) ? reason : 'source_unavailable', checkedAt);
    }
    const classes = [];
    const seen = new Set();
    if (reason !== null || !Array.isArray(evidence.classes) || !evidence.classes.length
        || evidence.classes.length > maxHandoverClasses) return blocked('evidence_incomplete', checkedAt);
    for (const row of evidence.classes) {
        const { classId, name } = row || {};
        if (!exactId(classId) || seen.has(classId) || !shortLabel(name)) return blocked('evidence_incomplete', checkedAt);
        seen.add(classId);
        classes.push({ classId, name });
    }
    if (classIds && classIds.some(id => !seen.has(id))) return changed();

    const args = { p_event: eventId, p_actor: actorId, p_session_id: session,
        p_expected_provider_id: providerId, p_checked_at: checkedAt, p_classes: classes };
    const result = classIds
        ? await serviceClient().rpc('apply_admin_event_rankedin_divisions', { ...args, p_review_token: reviewToken, p_selected_class_ids: classIds,
            ...(divisionSelections && { p_division_selections: divisionSelections }) })
        : await serviceClient().rpc('review_admin_event_rankedin_divisions', args);
    if (result.error) {
        if (result.error.code === '40001' && result.error.hint === 'division_setup_ineligible') {
            return blocked('event_ineligible', checkedAt);
        }
        if (result.error.code === '22023') return invalidRequest();
        return rpcError(result.error);
    }
    const scope = { eventId, providerId };
    const data = classIds ? divisionSetupReceipt(result.data, classIds, classes, divisionSelections, scope)
        : divisionSetupReview(result.data, classes, checkedAt, scope);
    return data ? json(200, data) : unavailable();
}

function rpcError(error, operation = 'handover') {
    if (error?.code === '42501') return json(403, { code: 'not_authorized' });
    if (['PGRST301', 'PGRST303'].includes(error?.code)) return signInRequired();
    if (operation === 'guest') {
        if (['40001', '23505'].includes(error?.code)) return guestChanged();
        if (error?.code === '22023') return invalidRequest();
        return guestUnavailable();
    }
    if (operation === 'roster') return error?.code === '40001' ? rosterChanged() : rosterUnavailable();
    return error?.code === '40001' ? changed() : unavailable();
}

function rosterInput(source, exactProvider) {
    const recoveredPeople = source?.recoveredPeople ?? 0;
    if (source?.state !== 'ready' || source.providerId !== exactProvider || !timestamp(source.checkedAt)
        || !['verified', 'limited'].includes(source.coverage) || !count(source.knownPeople)
        || !count(recoveredPeople) || recoveredPeople > source.knownPeople
        || (source.reportedPeople !== null && !count(source.reportedPeople))
        || (source.coverage === 'verified' && source.reportedPeople !== source.knownPeople)
        || !Array.isArray(source.divisions) || source.divisions.length === 0) return null;

    const classes = [];
    const rowEvidence = [];
    const classIds = new Set();
    let recoveredRows = 0;
    for (const division of source.divisions) {
        const classId = division?.providerClassId;
        if (!exactId(classId) || classIds.has(classId) || typeof division.name !== 'string' || !division.name.trim()
            || !Array.isArray(division.rows)) return null;
        classIds.add(classId);
        const entries = new Set();
        const repeated = new Set();
        for (const row of division.rows) {
            if (exactId(row?.providerEntryId)) {
                if (entries.has(row.providerEntryId)) repeated.add(row.providerEntryId);
                entries.add(row.providerEntryId);
            }
        }
        const teams = [];
        const evidence = [];
        for (const row of division.rows) {
            const entryId = exactId(row?.providerEntryId) ? row.providerEntryId : null;
            const first = providerPlayerId(row?.playerA) ? row.playerA : null;
            const second = providerPlayerId(row?.playerB) ? row.playerB : null;
            // Keep ambiguous duplicates and missing identities visible. A complete-looking but
            // unverified row must lack the entry proof required for an exact match.
            const canCompareEntry = row?.matchable === true || row?.issue === 'duplicate_membership'
                || repeated.has(entryId) || !first || !second || first === second;
            const reviewedEntryId = canCompareEntry ? entryId : null;
            const sourceIssue = rosterIssues.has(row?.issue) ? row.issue : null;
            const identityEvidence = row?.identityEvidence ?? null;
            const guestReviewAvailable = row?.guestReviewAvailable ?? null;
            if ((guestReviewAvailable !== null && typeof guestReviewAvailable !== 'boolean')
                || (guestReviewAvailable && (!reviewedEntryId || identityEvidence || sourceIssue !== 'missing_player'
                    || possibleIdentity(first) === possibleIdentity(second)))) return null;
            if (identityEvidence !== null) {
                if (identityEvidence !== 'profile' || row.matchable !== true || row.issue != null || !reviewedEntryId
                    || !possibleIdentity(first) || !possibleIdentity(second) || first === second) return null;
                recoveredRows++;
            }
            teams.push({ entryId: reviewedEntryId, players: [{ providerId: first, name: null }, { providerId: second, name: null }] });
            evidence.push({ sourceIssue, identityEvidence, guestReviewAvailable });
        }
        classes.push({ classId, name: division.name, teams });
        rowEvidence.push(evidence);
    }
    if ((recoveredPeople > 0) !== (recoveredRows > 0) || recoveredPeople > recoveredRows) return null;
    return { classes, rowEvidence, checkedAt: source.checkedAt,
        sourceCoverage: { state: source.coverage, reportedPeople: source.reportedPeople, knownPeople: source.knownPeople, recoveredPeople } };
}

function projectRoster(data, eventId, providerId, input) {
    if (data?.eventId !== eventId || data.providerId !== providerId || !timestamp(data.checkedAt)
        || Date.parse(data.checkedAt) !== Date.parse(input.checkedAt)
        || !Array.isArray(data.classes) || data.classes.length !== input.classes.length) return null;

    let providerTeams = 0;
    let matched = 0;
    const classes = [];
    for (const [index, row] of data.classes.entries()) {
        const expected = input.classes[index];
        const { classId, name, status, divisionId, divisionName, teams } = row || {};
        if (classId !== expected.classId || typeof name !== 'string' || !name.trim() || !classStatuses.has(status)
            || (status === 'mapped' ? !uuid(divisionId) || typeof divisionName !== 'string' : divisionId !== null || divisionName !== null)
            || !Array.isArray(teams) || teams.length !== expected.teams.length) return null;

        const projectedTeams = [];
        for (const [teamIndex, team] of teams.entries()) {
            const { entryId, status: teamStatus, players } = team || {};
            const sent = expected.teams[teamIndex];
            if (entryId !== sent.entryId || !teamStatuses.has(teamStatus) || !Array.isArray(players)
                || players.length !== sent.players.length || (teamStatus === 'matched' && (!entryId || status !== 'mapped'))) return null;
            const projectedPlayers = [];
            for (const [position, player] of players.entries()) {
                const { providerId: playerProviderId, name: playerName, playerId } = player || {};
                if (playerProviderId !== sent.players[position].providerId || (playerName !== null && typeof playerName !== 'string')
                    || (playerId !== null && !exactId(playerId)) || (teamStatus === 'matched' && (!playerProviderId || !playerId))) return null;
                projectedPlayers.push({ providerId: playerProviderId, name: playerName, playerId });
            }
            providerTeams++;
            if (teamStatus === 'matched') matched++;
            projectedTeams.push({ entryId, status: teamStatus, players: projectedPlayers, ...input.rowEvidence[index][teamIndex] });
        }
        classes.push({ classId, name, status, divisionId, divisionName, teams: projectedTeams });
    }
    const { summary } = data;
    if (summary?.providerTeams !== providerTeams || summary.matched !== matched || summary.needsReview !== providerTeams - matched
        || (summary.localOnly !== null && !count(summary.localOnly))) return null;
    const localOnly = input.sourceCoverage.state === 'verified' ? summary.localOnly : null;
    return { eventId, providerId, checkedAt: data.checkedAt, sourceCoverage: input.sourceCoverage,
        summary: { providerTeams, matched, needsReview: providerTeams - matched, localOnly }, classes };
}

async function rosterIdentityCandidates({ service, context, slots, checkedAt, signal }) {
    if (signal?.aborted || !timestamp(checkedAt) || !Array.isArray(slots) || slots.length > maxIdentitySlots || !slots.length) return [];
    const seen = new Set();
    const exactSlots = [];
    for (const row of slots) {
        const { classId, entryId, knownProviderId, missingInternalId } = row || {};
        const key = `${classId}:${entryId}`;
        if (!exactId(classId) || !exactId(entryId) || !possibleIdentity(knownProviderId) || !exactId(missingInternalId) || seen.has(key)) return [];
        seen.add(key);
        exactSlots.push({ classId, entryId, knownProviderId, missingInternalId });
    }

    const request = service().rpc('review_admin_event_roster_identity_candidates', {
        ...context, p_checked_at: checkedAt, p_slots: exactSlots,
    });
    const { data, error } = await (signal && typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request);
    if (error || signal?.aborted || !Array.isArray(data) || data.length !== exactSlots.length) return [];
    const projected = [];
    for (const [index, row] of data.entries()) {
        const slot = exactSlots[index];
        const { classId, entryId, missingInternalId, candidates } = row || {};
        if (classId !== slot.classId || entryId !== slot.entryId || missingInternalId !== slot.missingInternalId
            || !Array.isArray(candidates) || candidates.length > 2 || new Set(candidates).size !== candidates.length
            || !candidates.every(id => possibleIdentity(id) && id !== slot.knownProviderId)) return [];
        projected.push({ classId, entryId, missingInternalId, candidates });
    }
    // Candidate hints are consumed by the live profile verifier, never sent to the browser.
    return projected;
}

async function reviewRoster({ actor, actorId, session, eventId, signal, readRoster, serviceClient }) {
    const { data: source, error } = await actor.rpc('review_admin_event_roster_source', { p_event: eventId });
    if (error) return rpcError(error, 'roster');
    if (source?.eventId !== eventId || !exactId(source.providerId)) return rosterUnavailable();
    const context = { p_event: eventId, p_actor: actorId, p_session_id: session, p_expected_provider_id: source.providerId };
    let client;
    const service = () => client ??= serviceClient();
    const findIdentityCandidates = (slots, checkedAt, recoverySignal) => rosterIdentityCandidates({
        service, context, slots, checkedAt, signal: recoverySignal || signal,
    }).catch(() => []);
    const roster = await Promise.resolve().then(() => readRoster(source.providerId, { signal, findIdentityCandidates })).catch(() => null);
    const input = rosterInput(roster, source.providerId);
    if (!input || signal.aborted) return rosterSourceUnavailable();

    const { data: result, error: reconciliationError } = await service().rpc('review_admin_event_roster_reconciliation', {
        ...context, p_checked_at: input.checkedAt, p_classes: input.classes,
    });
    if (reconciliationError) return rpcError(reconciliationError, 'roster');
    const review = projectRoster(result, eventId, source.providerId, input);
    return review ? json(200, review) : rosterUnavailable();
}

function guestPlayer(value) {
    if (value === null) return null;
    if (!exactId(value?.playerId) || typeof value.name !== 'string' || !value.name.trim()) return undefined;
    return { playerId: value.playerId, name: value.name };
}

function projectGuest(data, { eventId, classId, entryId, action, decisionId: expectedDecisionId }, providerId) {
    if (data?.eventId !== eventId || data.providerId !== providerId || data.classId !== classId || data.entryId !== entryId) return null;
    const { state, reason, decisionId, allowedAction, reviewToken, expiresAt, evidenceKind, registrationId, divisionName } = data;
    const knownPlayer = guestPlayer(data.knownPlayer);
    const resolvedGuest = guestPlayer(data.guestPlayer);
    const allowedReason = action === 'guest_saved_revoke' ? reason === 'assignment_removed' : guestReasons.has(reason);
    if (!guestStates.has(state) || (state === 'blocked' ? !allowedReason : reason !== null)
        || (decisionId !== null && !uuid(decisionId)) || (evidenceKind !== null && !guestKinds.has(evidenceKind))
        || ((decisionId === null) !== (evidenceKind === null)) || (registrationId !== null && !uuid(registrationId))
        || ![null, 'link', 'revoke'].includes(allowedAction) || ((reviewToken === null) !== (allowedAction === null))
        || (allowedAction === 'link' && state !== 'ready') || (allowedAction === 'revoke' && !decisionId)
        || (reviewToken === null ? expiresAt !== null : !uuid(reviewToken) || !timestamp(expiresAt))
        || (divisionName !== null && typeof divisionName !== 'string') || knownPlayer === undefined || resolvedGuest === undefined
        || (knownPlayer && resolvedGuest && knownPlayer.playerId === resolvedGuest.playerId)
        || (state !== 'blocked' && (!registrationId || !knownPlayer || !resolvedGuest || !divisionName))
        || (state === 'ready' && decisionId) || (state === 'linked' && !decisionId)
        || (action === 'guest_link' && state !== 'linked') || (action === 'guest_revoke' && decisionId)
        || (action === 'guest_saved_review' && (state !== 'linked' || allowedAction !== 'revoke' || decisionId !== expectedDecisionId))
        || (action === 'guest_saved_revoke' && (state !== 'blocked' || decisionId !== null || allowedAction !== null))) return null;
    return { eventId, providerId, classId, entryId, state, reason, decisionId, allowedAction, reviewToken, expiresAt, evidenceKind,
        registrationId, divisionName, knownPlayer, guestPlayer: resolvedGuest };
}

function projectSavedGuestLinks(data, eventId, providerId) {
    if (data?.eventId !== eventId || data.providerId !== providerId || !Array.isArray(data.links)) return null;
    const links = [];
    const ids = new Set();
    const entries = new Set();
    for (const row of data.links) {
        const { decisionId, classId, entryId, knownName, guestName, divisionName } = row || {};
        const entry = `${classId}:${entryId}`;
        if (!uuid(decisionId) || ids.has(decisionId) || !exactId(classId) || !exactId(entryId) || entries.has(entry)
            || [knownName, guestName, divisionName].some(name => typeof name !== 'string' || !name.trim())) return null;
        ids.add(decisionId);
        entries.add(entry);
        links.push({ decisionId, classId, entryId, knownName, guestName, divisionName });
    }
    return { eventId, providerId, links };
}

async function readSavedGuest({ body, context, serviceClient, signal }) {
    const { eventId, classId, entryId, action, decisionId, reviewToken, evidenceKind, evidenceReference } = body;
    if (signal.aborted) return guestUnavailable();
    const service = serviceClient();
    const { data: sourceList, error } = await service.rpc('list_admin_event_roster_guest_links', context);
    if (error) return rpcError(error, 'guest');
    const list = projectSavedGuestLinks(sourceList, eventId, context.p_expected_provider_id);
    if (!list) return guestUnavailable();
    if (action === 'guest_list') return json(200, list);
    // The saved RPC derives class and entry from the immutable decision. Verify the caller's exact tuple
    // before requesting a review token or changing the decision.
    if (!list.links.some(link => link.decisionId === decisionId && link.classId === classId && link.entryId === entryId)) return guestChanged();
    if (signal.aborted) return guestUnavailable();

    const { data: result, error: savedError } = await service.rpc('review_admin_saved_roster_guest', {
        ...context, p_decision_id: decisionId, p_action: savedGuestActions[action],
        p_review_token: reviewToken ?? null, p_evidence_kind: evidenceKind ?? null, p_evidence_reference: evidenceReference ?? null,
    });
    if (savedError) return rpcError(savedError, 'guest');
    const review = projectGuest(result, body, context.p_expected_provider_id);
    return review ? json(200, review) : guestUnavailable();
}

async function reviewGuest({ actor, actorId, session, body, signal, readGuest, serviceClient }) {
    const { eventId, classId, entryId, action, reviewToken, evidenceKind, evidenceReference } = body;
    const { data: source, error } = await actor.rpc('review_admin_event_roster_source', { p_event: eventId });
    if (error) return rpcError(error, 'guest');
    if (source?.eventId !== eventId || !exactId(source.providerId)) return guestUnavailable();
    const context = { p_event: eventId, p_actor: actorId, p_session_id: session, p_expected_provider_id: source.providerId };
    if (action === 'guest_list' || Object.hasOwn(savedGuestActions, action)) {
        return readSavedGuest({ body, context, serviceClient, signal });
    }

    const official = await Promise.resolve().then(() => readGuest(source.providerId, { classId, entryId, signal })).catch(() => null);
    if (signal.aborted || official?.providerId !== source.providerId || official.classId !== classId || official.entryId !== entryId
        || !possibleIdentity(official.knownProviderId) || !reviewHash(official.sourceProof) || !timestamp(official.checkedAt)) return guestSourceUnavailable();

    const { data: result, error: guestError } = await serviceClient().rpc('review_admin_event_roster_guest', {
        ...context,
        p_class_id: classId, p_entry_id: entryId, p_known_provider_id: official.knownProviderId,
        p_source_proof: official.sourceProof, p_checked_at: official.checkedAt, p_action: guestActions[action],
        p_review_token: reviewToken ?? null, p_evidence_kind: evidenceKind ?? null, p_evidence_reference: evidenceReference ?? null,
    });
    if (guestError) return rpcError(guestError, 'guest');
    const review = projectGuest(result, body, source.providerId);
    return review ? json(200, review) : guestUnavailable();
}

export function createCompetitionHandoverHandler({ createClient, url, key, serviceKey, readEvidence, readRoster, readGuest, readClassSetup }) {
    return async request => {
        if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
        if (request.method !== 'POST') return json(405, { code: 'method_not_allowed' });
        const authorization = request.headers.get('authorization') || '';
        const token = authorization.match(/^Bearer (\S+)$/i)?.[1];
        if (!token) return signInRequired();
        if (!url || !key || !serviceKey) return unavailable();

        try {
            const body = await readRequest(request);
            if (!body) return invalidRequest();

            const actor = createClient(url, key, {
                global: { headers: { Authorization: authorization } }, auth: authOptions,
            });
            const { data: auth, error: authError } = await actor.auth.getUser(token);
            const actorId = auth?.user?.id;
            const session = !authError && uuid(actorId) && sessionId(token, actorId);
            if (!session) return signInRequired();

            const { eventId, action, reviewToken, rosterToken, rosterExport } = body;
            let service;
            const serviceClient = () => service ??= createClient(url, serviceKey, { auth: authOptions });
            if (divisionSetupActions.has(action)) {
                return await handleDivisionSetup({ actor, actorId, session, body, signal: request.signal, readClassSetup, serviceClient });
            }
            if (action === 'roster') {
                return await reviewRoster({ actor, actorId, session, eventId, signal: request.signal, readRoster, serviceClient })
                    .catch(rosterUnavailable);
            }
            if (action === 'guest_list' || Object.hasOwn(guestActions, action) || Object.hasOwn(savedGuestActions, action)) {
                return await reviewGuest({ actor, actorId, session, body, signal: request.signal, readGuest, serviceClient })
                    .catch(guestUnavailable);
            }
            const context = { p_event: eventId };
            const { data, error } = await actor.rpc('review_admin_event_competition_handover', context);
            if (error) return rpcError(error);
            const review = projectReview(data, eventId);
            if (!review) return unavailable();

            let checkedSource;
            if (action === 'review' && review.state !== 'ready') return json(200, { ...review, sourceCheck: null });
            const external = review.registrationSource === 'rankedin';
            const exportDigest = rosterExport && review.providerId
                ? await evidenceDigest(['rankedin-player-export-v1', review.providerId, rosterExport.classes]) : null;
            const sourceContext = { ...context, p_actor: actorId, p_session_id: session, p_expected_provider_id: review.providerId };
            if (transferActions.has(action)) {
                return await handleRosterTransfer({ body, review, context: sourceContext, exportDigest,
                    signal: request.signal, readEvidence, serviceClient });
            }
            if (receiptLinkActions.has(action) || paidPairActions.has(action)) {
                return await handleManualPaymentReview({ body, review, context: sourceContext,
                    signal: request.signal, readEvidence, serviceClient });
            }
            if (review.state !== 'complete') {
                if (review.state !== 'ready' || (action === 'confirm' && review.reviewToken !== reviewToken)) return changed();
                const { sourceCheck, privateRoster, privateRosterToken, error: checkError } = await checkHandoverSource({
                    readEvidence, serviceClient, context: sourceContext, signal: request.signal, rosterExport, exportDigest, external,
                });
                if (checkError) return rpcError(checkError);
                if (sourceCheck.state !== 'clear') return json(200, { ...review, sourceCheck });
                if (request.signal.aborted) return unavailable();
                if (action === 'review') {
                    if (external) {
                        const readiness = await serviceClient().rpc('review_admin_external_competition_handover_readiness', {
                            ...sourceContext, p_review_token: review.reviewToken, p_checked_at: sourceCheck.checkedAt,
                            p_registration_closed_at: sourceCheck.checkedAt, p_roster_token: privateRosterToken ?? null,
                            p_roster: privateRoster ?? null,
                        });
                        const blocked = rejectedHandoverReason(readiness.error, external);
                        if (blocked) return json(200, { ...review, sourceCheck: blockedSourceCheck(sourceCheck, blocked) });
                        if (readiness.error) return rpcError(readiness.error);
                        if (readiness.data !== true || request.signal.aborted) return unavailable();
                    }
                    return json(200, { ...review, sourceCheck });
                }
                if (rosterToken !== sourceCheck.roster?.rosterToken) return changed();
                checkedSource = sourceCheck;

                const nativeOperation = exportDigest ? 'record_admin_competition_handover_export_clearance'
                    : privateRoster ? 'record_admin_competition_handover_roster_clearance' : 'record_admin_competition_handover_clearance';
                const clearance = await serviceClient().rpc(external ? 'record_admin_external_competition_handover_clearance' : nativeOperation, {
                    ...sourceContext, p_review_token: reviewToken, p_checked_at: sourceCheck.checkedAt,
                    ...((external || privateRoster) && { p_roster_token: privateRosterToken ?? null, p_roster: privateRoster ?? null }),
                    ...((external || exportDigest) && { p_export_digest: exportDigest }),
                    ...(external && { p_registration_closed_at: sourceCheck.checkedAt }),
                });
                const blocked = rejectedHandoverReason(clearance.error, external);
                if (blocked) return json(200, { ...review, sourceCheck: blockedSourceCheck(sourceCheck, blocked) });
                if (clearance.error) return rpcError(clearance.error);
                if (clearance.data !== true || request.signal.aborted) return unavailable();
            }

            // Use the verified caller for the write and for exact receipt retries.
            const confirm = exportDigest ? 'confirm_admin_event_competition_handover_export' : 'confirm_admin_event_competition_handover';
            const receipt = await actor.rpc(confirm, { ...context, p_review_token: reviewToken,
                ...(exportDigest ? { p_roster_token: rosterToken, p_export_digest: exportDigest } : {}) });
            const blocked = rejectedHandoverReason(receipt.error, external);
            if (checkedSource && blocked) return json(200, { ...review, sourceCheck: blockedSourceCheck(checkedSource, blocked) });
            if (receipt.error) return rpcError(receipt.error);
            const handover = projectReview(receipt.data, eventId);
            if (handover?.state !== 'complete' || handover.providerId !== review.providerId
                || handover.eventName !== review.eventName || handover.startDate !== review.startDate
                || (handover.registrationSource === 'rankedin') !== external) return unavailable();
            return json(200, { ...handover, sourceCheck: null });
        } catch {
            return unavailable();
        }
    };
}
