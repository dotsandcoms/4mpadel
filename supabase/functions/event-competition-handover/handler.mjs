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
const json = (status, value) => new Response(JSON.stringify(value), {
    status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const unavailable = () => json(503, { code: 'handover_unavailable' });
const signInRequired = () => json(401, { code: 'sign_in_required' });
const changed = () => json(409, { code: 'review_changed' });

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
    if (value.action === 'review') return { action: 'review', eventId: value.eventId };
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

function rpcError(error) {
    if (error?.code === '42501') return json(403, { code: 'not_authorized' });
    if (['PGRST301', 'PGRST303'].includes(error?.code)) return signInRequired();
    if (error?.code === '40001') return changed();
    return unavailable();
}

export function createCompetitionHandoverHandler({ createClient, url, key, serviceKey, readEvidence }) {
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

                const service = createClient(url, serviceKey, { auth: authOptions });
                const clearance = await service.rpc('record_admin_competition_handover_clearance', {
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
