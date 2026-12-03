import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { refundOrganisationPayment } from './organisation-refund.ts';
import { getPaystackSecretKeys } from './paystack.ts';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const refundStates = new Set(['pending', 'processing', 'processed', 'failed', 'needs_attention']);
const receiptStates = new Set(['complete', 'processing', 'needs_attention']);
const dbErrorStatus: Record<string, number> = { '42501': 403, '40001': 409, '22023': 400, P0002: 404 };
const maxDispatches = 4;

export async function processClubLeagueCancellationRefunds({ service, actorId, email, eventId: suppliedEvent, roundNumber, organisationId, json }: {
    service: SupabaseClient;
    actorId: string;
    email: string;
    eventId: unknown;
    roundNumber: unknown;
    organisationId: unknown;
    json: (status: number, body: unknown) => Response;
}): Promise<Response> {
    const eventId = typeof suppliedEvent === 'string' || Number.isSafeInteger(suppliedEvent) ? String(suppliedEvent) : '';
    const round = typeof roundNumber === 'number' || (typeof roundNumber === 'string' && /^[1-9][0-9]*$/.test(roundNumber))
        ? Number(roundNumber) : 0;
    if (!/^[1-9]\d{0,18}$/.test(eventId) || (eventId.length === 19 && eventId > '9223372036854775807')
        || !uuid.test(actorId) || !Number.isInteger(round) || round < 1 || round > 2147483647
        || (organisationId !== undefined && (typeof organisationId !== 'string' || !uuid.test(organisationId)))) {
        return json(400, { error: 'Review the cancelled Club League round and host.' });
    }
    const keys = getPaystackSecretKeys();
    const args = {
        p_event: eventId,
        p_round: round,
        p_organisation: organisationId ?? null,
        p_actor: actorId,
        p_email: email,
        p_live_ready: keys.live.startsWith('sk_live_') && Deno.env.get('PAYSTACK_ORGANISATION_REFUND_FUNDING') === 'confirmed',
        p_test_ready: keys.test.startsWith('sk_test_'),
    };
    const excluded: string[] = [];
    const next = (claim: boolean) => service.rpc('next_native_club_cancellation_refund', {
        ...args, p_exclude: excluded, p_claim: claim,
    });
    const statusError = (error: { code: string; message: string }) => {
        const status = dbErrorStatus[error.code] ?? 503;
        return json(status, { error: status === 503 ? 'Refund status is unavailable. Check the saved cancellation before trying again.' : error.message });
    };

    for (let index = 0; index < maxDispatches; index++) {
        const { data, error } = await next(true);
        if (error) return statusError(error);
        if (!data || data.eventId !== eventId || data.roundNumber !== round) {
            return json(503, { error: 'The cancelled Club League refund scope could not be verified.' });
        }
        const candidate = data.candidate;
        if (candidate === null) break;
        if (!candidate || !uuid.test(candidate.refundId) || typeof candidate.originalReference !== 'string'
            || !candidate.originalReference.startsWith('CLUB-') || !uuid.test(candidate.originalReference.slice(5))
            || !Number.isSafeInteger(candidate.amountCents) || candidate.amountCents <= 0
            || !['submit', 'reconcile', 'recover'].includes(candidate.mode)
            || !((candidate.domain === 'live' && args.p_live_ready) || (candidate.domain === 'test' && args.p_test_ready))
            || excluded.includes(candidate.refundId)) {
            return json(503, { error: 'The saved Club League refund reservation needs review.' });
        }
        excluded.push(candidate.refundId);
        const gateway = await refundOrganisationPayment(keys[candidate.domain as 'live' | 'test'], candidate.originalReference,
            candidate.amountCents, service, candidate.refundId, candidate.mode, true);

        if (gateway.refundId && /^[1-9][0-9]{0,19}$/.test(gateway.refundId) && refundStates.has(gateway.status)) {
            const { data: applied, error: applyError } = await service.rpc('apply_paystack_split_refund', {
                p_refund_id: candidate.refundId,
                p_status: gateway.status,
                p_gateway: { id: gateway.refundId, reference: 'ORGREF-' + candidate.refundId,
                    transaction_reference: candidate.originalReference, currency: 'ZAR', domain: candidate.domain, amount: candidate.amountCents },
            });
            if (applyError) return statusError(applyError);
            if (applied === true) continue;
        }
        // This update is a no-op if the exact callback has already recorded the provider ID.
        const { error: noteError } = await service.rpc('note_native_club_cancellation_refund_ambiguity', { p_refund_id: candidate.refundId });
        if (noteError) return statusError(noteError);
    }

    const { data, error } = await next(false);
    if (error) return statusError(error);
    if (!data || data.eventId !== eventId || data.roundNumber !== round || !receiptStates.has(data.status)
        || typeof data.hasMore !== 'boolean'
        || [data.processed, data.processing, data.needsAttention, data.pending].some(count => !Number.isSafeInteger(count) || count < 0)) {
        return json(503, { error: 'The Club League refund receipt could not be verified.' });
    }
    return json(200, { eventId, roundNumber: round, status: data.status, processed: data.processed,
        processing: data.processing, needsAttention: data.needsAttention, pending: data.pending, hasMore: data.hasMore });
}
