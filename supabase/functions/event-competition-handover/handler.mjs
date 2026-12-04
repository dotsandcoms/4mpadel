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
    blocked: new Set(['draw_published', 'draw_exists', 'schedule_exists', 'results_exist', 'external_entries', 'source_started']),
    unavailable: new Set(['identity_unverified', 'source_unavailable', 'evidence_incomplete']),
};
const classStatuses = new Set(['mapped', 'missing_division', 'ambiguous_division']);
const teamStatuses = new Set(['matched', 'invalid_class_link', 'partial_team', 'missing_player_identity',
    'ambiguous_player_identity', 'duplicate_provider_entry', 'missing_native_pair', 'conflicting_native_pair']);
const rosterIssues = new Set(['invalid_row', 'withdrawn', 'missing_entry_id', 'missing_player',
    'conflicting_player_link', 'duplicate_membership', 'duplicate_entry_id', 'unconfirmed_player']);
const providerPlayerId = value => typeof value === 'string' && /^R[0-9]{9}$/.test(value);
const possibleIdentity = value => providerPlayerId(value) && value !== 'R000000000';
const maxIdentitySlots = 16;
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
        || Number(request.headers.get('content-length')) > 2048) return null;
    let size = 0;
    const body = request.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            size += chunk.byteLength;
            if (size > 2048) controller.error(new RangeError('Request body too large'));
            else controller.enqueue(chunk);
        },
    }));
    const value = await new Response(body).json().catch(() => null);
    if (!value || !exactId(value.eventId)) return null;
    if (['review', 'roster'].includes(value.action)) return { action: value.action, eventId: value.eventId };
    if (value.action === 'confirm' && reviewHash(value.reviewToken)) {
        return { action: 'confirm', eventId: value.eventId, reviewToken: value.reviewToken };
    }
    return null;
}

function projectReview(data, exactEvent) {
    if (!data || data.eventId !== exactEvent) return null;
    const { eventId, eventName, startDate, state, providerId, reason, reviewToken, handedOverAt } = data;
    if (typeof eventName !== 'string' || !eventName.trim() || !['ready', 'blocked', 'complete', 'unlinked'].includes(state)
        || (startDate !== null && (typeof startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)))
        || (providerId !== null && !exactId(providerId)) || (reason !== null && typeof reason !== 'string')
        || (state === 'ready' ? !exactId(providerId) || !reviewHash(reviewToken) : reviewToken !== null)
        || (state === 'complete' ? !exactId(providerId) || !timestamp(handedOverAt) : handedOverAt !== null)) return null;
    return { eventId, eventName, startDate, state, providerId, reason, reviewToken, handedOverAt };
}

async function checkSource(readEvidence, providerId, signal) {
    try {
        const result = await readEvidence(providerId, { signal });
        if (result?.providerId === providerId && timestamp(result.checkedAt)) {
            const { state, reason, checkedAt } = result;
            if (state === 'clear' ? reason === null : Object.hasOwn(providerReasons, state) && providerReasons[state].has(reason)) {
                return { state, reason, providerId, checkedAt };
            }
        }
    } catch { /* A failed source check cannot clear a handover. */ }
    return { state: 'unavailable', reason: 'source_unavailable', providerId, checkedAt: new Date().toISOString() };
}

function rpcError(error, roster = false) {
    if (error?.code === '42501') return json(403, { code: 'not_authorized' });
    if (['PGRST301', 'PGRST303'].includes(error?.code)) return signInRequired();
    if (error?.code === '40001') return roster ? rosterChanged() : changed();
    return roster ? rosterUnavailable() : unavailable();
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
            if (identityEvidence !== null) {
                if (identityEvidence !== 'profile' || row.matchable !== true || row.issue != null || !reviewedEntryId
                    || !possibleIdentity(first) || !possibleIdentity(second) || first === second) return null;
                recoveredRows++;
            }
            teams.push({ entryId: reviewedEntryId, players: [{ providerId: first, name: null }, { providerId: second, name: null }] });
            evidence.push({ sourceIssue, identityEvidence });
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
    if (error) return rpcError(error, true);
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
    if (reconciliationError) return rpcError(reconciliationError, true);
    const review = projectRoster(result, eventId, source.providerId, input);
    return review ? json(200, review) : rosterUnavailable();
}

export function createCompetitionHandoverHandler({ createClient, url, key, serviceKey, readEvidence, readRoster }) {
    return async request => {
        if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
        if (request.method !== 'POST') return json(405, { code: 'method_not_allowed' });
        const authorization = request.headers.get('authorization') || '';
        const token = authorization.match(/^Bearer (\S+)$/i)?.[1];
        if (!token) return signInRequired();
        if (!url || !key || !serviceKey) return unavailable();

        try {
            const body = await readRequest(request);
            if (!body) return json(400, { code: 'invalid_request' });

            const actor = createClient(url, key, {
                global: { headers: { Authorization: authorization } }, auth: authOptions,
            });
            const { data: auth, error: authError } = await actor.auth.getUser(token);
            const actorId = auth?.user?.id;
            const session = !authError && uuid(actorId) && sessionId(token, actorId);
            if (!session) return signInRequired();

            const { eventId, action, reviewToken } = body;
            const serviceClient = () => createClient(url, serviceKey, { auth: authOptions });
            if (action === 'roster') {
                return await reviewRoster({ actor, actorId, session, eventId, signal: request.signal, readRoster, serviceClient })
                    .catch(rosterUnavailable);
            }
            const context = { p_event: eventId };
            const { data, error } = await actor.rpc('review_admin_event_competition_handover', context);
            if (error) return rpcError(error);
            const review = projectReview(data, eventId);
            if (!review) return unavailable();

            if (action === 'review') {
                const sourceCheck = review.state === 'ready' ? await checkSource(readEvidence, review.providerId, request.signal) : null;
                return json(200, { ...review, sourceCheck });
            }

            if (review.state !== 'complete') {
                if (review.state !== 'ready' || review.reviewToken !== reviewToken) return changed();
                const sourceCheck = await checkSource(readEvidence, review.providerId, request.signal);
                if (sourceCheck.state !== 'clear') return json(200, { ...review, sourceCheck });
                if (request.signal.aborted) return unavailable();

                const clearance = await serviceClient().rpc('record_admin_competition_handover_clearance', {
                    ...context, p_actor: actorId, p_session_id: session,
                    p_review_token: reviewToken, p_expected_provider_id: review.providerId, p_checked_at: sourceCheck.checkedAt,
                });
                if (clearance.error) return rpcError(clearance.error);
                if (clearance.data !== true || request.signal.aborted) return unavailable();
            }

            // Use the verified caller for the write and for exact receipt retries.
            const receipt = await actor.rpc('confirm_admin_event_competition_handover', { ...context, p_review_token: reviewToken });
            if (receipt.error) return rpcError(receipt.error);
            const handover = projectReview(receipt.data, eventId);
            if (handover?.state !== 'complete' || handover.providerId !== review.providerId
                || handover.eventName !== review.eventName || handover.startDate !== review.startDate) return unavailable();
            return json(200, { ...handover, sourceCheck: null });
        } catch {
            return unavailable();
        }
    };
}
