import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
    getPaystackSecretForPayment, requiresOrganisationPaystack, getPaystackSecretKeys, parseMetadata, resolvePaystackVerifySecrets,
} from './paystack.ts';
import { refundOrganisationPayment } from './organisation-refund.ts';
import { resolvePaystackGatewayReference, toPaystackCents, type PaymentRow } from './refund-engine.ts';

export const REVIEWED_REFUND_PREFIX = '4m-refund-';
const BASE_URL = 'https://api.paystack.co';
const readObject = (value: unknown): Record<string, unknown> => {
    const parsed = parseMetadata(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
};
const refundStatuses = new Map([
    ['pending', 'processing'], ['processing', 'processing'], ['processed', 'processed'],
    ['failed', 'failed'], ['needs-attention', 'needs_attention'], ['needs_attention', 'needs_attention'],
]);

export async function canReviewEventRefund({ bearer, serviceKey, actor, email }: {
    bearer: string; serviceKey: string; actor?: SupabaseClient; email?: string;
}): Promise<boolean> {
    // Some deployments have gateway JWT checks disabled. A decoded role claim is
    // not service authentication. Exact configured credentials remain supported.
    if (serviceKey && bearer === serviceKey) return true;
    if (!actor || !email) return false;
    const [active, admin] = await Promise.all([actor.rpc('account_is_active'), actor.rpc('is_super_admin', { user_email: email })]);
    return !active.error && active.data === true && !admin.error && admin.data === true;
}

export function reviewedRefundClaim(metadata: unknown): Record<string, unknown> {
    return readObject(readObject(metadata).reviewed_retry);
}

async function paystack(path: string, secret: string, init?: RequestInit): Promise<{ ok: boolean; body: Record<string, unknown> }> {
    try {
        const response = await fetch(`${BASE_URL}${path}`, {
            ...init, signal: AbortSignal.timeout(10000),
            headers: { Authorization: `Bearer ${secret}`, ...(init?.headers || {}) },
        });
        return { ok: response.ok, body: readObject(await response.json()) };
    } catch {
        // A POST may have reached Paystack. The saved claim remains held.
        return { ok: false, body: {} };
    }
}

async function verifyOriginalTransaction(payment: Record<string, unknown>, amountCents: number) {
    const reference = resolvePaystackGatewayReference(payment as PaymentRow);
    if (!reference) return null;
    const { secrets, mode } = resolvePaystackVerifySecrets(payment);
    const keys = getPaystackSecretKeys();
    for (const secret of secrets) {
        const response = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`, secret);
        if (!response.ok || response.body.status !== true) continue;
        const row = readObject(response.body.data);
        const id = String(row.id ?? '');
        const domain = String(row.domain ?? '');
        if (row.reference === reference && /^[1-9][0-9]*$/.test(id) && row.currency === 'ZAR'
            && ['live', 'test'].includes(domain) && (mode === 'unknown' || domain === mode)
            && (domain === 'live' ? keys.live : keys.test) === secret
            && Number.isSafeInteger(Number(row.amount)) && Number(row.amount) >= amountCents
            && ['success', 'reversed', 'reversal pending', 'reversal_pending'].includes(String(row.status))) {
            return { reference, id, domain, secret, cents: Number(row.amount) };
        }
    }
    return null;
}

export function matchReviewedRefund(raw: unknown, { reference, transactionReference, transactionId, domain, amountCents, providerId }: {
    reference?: string; transactionReference: string; transactionId: string; domain: string; amountCents: number; providerId?: string;
}) {
    const refund = readObject(raw);
    const id = String(refund.id ?? '');
    const suppliedReference = refund.refund_reference || refund.reference;
    const transaction = refund.transaction;
    const original = readObject(transaction);
    const actualTransaction = refund.transaction_reference || original.reference;
    const actualId = (typeof transaction === 'object' && transaction !== null) ? original.id : transaction;
    const status = refundStatuses.get(String(refund.status));
    if (!status || !/^[1-9][0-9]*$/.test(id) || (providerId && id !== providerId)
        || (reference && suppliedReference !== reference) || refund.currency !== 'ZAR' || refund.domain !== domain
        || Number(refund.amount) !== amountCents || (!actualTransaction && actualId == null)
        || (actualTransaction && actualTransaction !== transactionReference)
        || (actualId != null && String(actualId) !== transactionId)) return null;
    return { id, status };
}

async function findByReference(ref: string, transaction: { reference: string; id: string; domain: string; secret: string }, amountCents: number) {
    const response = await paystack(`/refund?reference=${encodeURIComponent(ref)}`, transaction.secret);
    if (!response.ok || response.body.status !== true || !Array.isArray(response.body.data) || response.body.data.length !== 1) return null;
    return matchReviewedRefund(response.body.data[0], {
        reference: ref, transactionReference: transaction.reference, transactionId: transaction.id, domain: transaction.domain, amountCents,
    });
}

export type PaidDivisionRefund = {
    id: string;
    status: string;
    amount: number;
    paystack_reference: string;
    metadata: Record<string, unknown>;
};

export async function submitPaidDivisionRefund(service: SupabaseClient, refund: PaidDivisionRefund, payment: Record<string, unknown>) {
    const amountCents = toPaystackCents(refund.amount);
    const held = async () => {
        await service.from('payment_refunds').update({ status: 'needs_attention' })
            .eq('id', refund.id).in('status', ['pending', 'processing']).is('paystack_refund_id', null);
        return false;
    };
    if (refund.status === 'processed') return true;
    if (refund.status !== 'pending' || amountCents <= 0) return false;

    if (requiresOrganisationPaystack(payment.metadata)) {
        const { data: claimed, error } = await service.from('payment_refunds').update({ status: 'processing' })
            .eq('id', refund.id).eq('status', 'pending').select('id').maybeSingle();
        if (error || !claimed) return false;
        const result = await refundOrganisationPayment(getPaystackSecretForPayment(payment),
            refund.paystack_reference, amountCents, service, refund.id);
        if (!result.refundId) return await held();
        const update = await service.from('payment_refunds').update({
            paystack_refund_id: result.refundId, status: result.status,
        }).eq('id', refund.id).eq('status', 'processing').is('paystack_refund_id', null);
        return !update.error && result.ok;
    }

    const reference = String(refund.metadata.division_switch_refund_reference || '');
    const original = reference === `4MDSREF-${refund.id}` ? await verifyOriginalTransaction(payment, amountCents) : null;
    if (!original || original.reference !== refund.paystack_reference) return await held();

    const { data: claimed, error } = await service.from('payment_refunds').update({
        status: 'processing',
        metadata: {
            ...refund.metadata,
            division_switch_transaction_id: original.id,
            division_switch_domain: original.domain,
        },
    }).eq('id', refund.id).eq('status', 'pending').select('id').maybeSingle();
    if (error || !claimed) return false;

    const exact = {
        reference, transactionReference: original.reference, transactionId: original.id, domain: original.domain, amountCents,
    };
    const response = await paystack('/refund', original.secret, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction: original.reference, amount: amountCents, currency: 'ZAR', reference }),
    });
    let record = response.ok && response.body.status === true ? response.body.data : null;
    let evidence = matchReviewedRefund(record, exact);
    if (!evidence) {
        // A timed-out POST may already have created the refund. Look up its
        // exact reference and leave the ledger held if it cannot be verified.
        const lookup = await paystack(`/refund?reference=${encodeURIComponent(reference)}`, original.secret);
        record = lookup.ok && lookup.body.status === true && Array.isArray(lookup.body.data) && lookup.body.data.length === 1
            ? lookup.body.data[0] : null;
        evidence = matchReviewedRefund(record, exact);
    }
    if (!evidence) return await held();
    const saved = await service.rpc('apply_paid_division_switch_refund', {
        p_refund_id: refund.id, p_gateway: record, p_status: evidence.status,
    });
    if (saved.error || saved.data !== true) return await held();
    return ['processing', 'processed'].includes(evidence.status);
}

export async function handleReviewedRefundRetry(service: SupabaseClient, opts: {
    refundId?: string; registrationId?: string; eventId?: string | number; email: string; review: boolean; reconcile: boolean;
    json: (status: number, body: unknown) => Response;
}) {
    const { refundId, registrationId, eventId, email, review, reconcile, json } = opts;
    if (!refundId || ((review || reconcile || eventId != null || registrationId != null)
        && (!registrationId || !Number.isSafeInteger(Number(eventId)) || Number(eventId) <= 0))) {
        return json(400, { error: 'Choose a saved refund and its exact event registration.' });
    }
    const { data: refund, error: refundError } = await service.from('payment_refunds').select('*').eq('id', refundId).maybeSingle();
    if (refundError) throw refundError;
    if (!refund?.payment_id || !refund.event_registration_id || (registrationId && refund.event_registration_id !== registrationId)) {
        return json(404, { error: 'Refund not found for this registration.' });
    }
    const [registrationResult, paymentResult] = await Promise.all([
        service.from('event_registrations').select('id,event_id').eq('id', refund.event_registration_id).maybeSingle(),
        service.from('payments').select('*').eq('id', refund.payment_id).maybeSingle(),
    ]);
    if (registrationResult.error || paymentResult.error) throw registrationResult.error || paymentResult.error;
    const registration = registrationResult.data;
    const payment = paymentResult.data;
    if (!registration || !payment || payment.status !== 'success' || String(payment.event_id) !== String(registration.event_id)
        || (eventId != null && String(eventId) !== String(registration.event_id))) {
        return json(404, { error: 'The saved payment and refund must belong to this exact event registration.' });
    }
    const amountCents = toPaystackCents(Number(refund.amount));
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || refund.currency !== 'ZAR') {
        return json(400, { error: 'Refund requires a positive recorded ZAR amount.' });
    }
    const refundMetadata = readObject(refund.metadata);
    const divisionReference = refundMetadata.division_switch_refund_reference;
    if (refund.reason === 'division_switch' && divisionReference === `4MDSREF-${refund.id}`) {
        if (!reconcile) {
            return json(409, { error: 'Use Reconcile to check this division fee refund with Paystack.', status: refund.status });
        }
        const domain = String(refundMetadata.division_switch_domain || '');
        const transactionId = String(refundMetadata.division_switch_transaction_id || '');
        const transactionReference = String(refund.paystack_reference || '');
        const keys = getPaystackSecretKeys();
        const secret = domain === 'live' ? keys.live : domain === 'test' ? keys.test : '';
        if (!secret || !transactionId || !transactionReference) {
            return json(409, { error: 'No verified Paystack transaction is available for this division fee refund.', status: refund.status });
        }
        const providerId = String(refund.paystack_refund_id || '');
        const match = { transactionReference, transactionId, domain, amountCents };
        const lookup = await paystack(`/refund?reference=${encodeURIComponent(divisionReference)}`, secret);
        let record = lookup.ok && lookup.body.status === true && Array.isArray(lookup.body.data) && lookup.body.data.length === 1
            ? lookup.body.data[0] : null;
        let evidence = matchReviewedRefund(record, { ...match, reference: divisionReference, providerId });
        if (!evidence && providerId) {
            const response = await paystack(`/refund/${encodeURIComponent(providerId)}`, secret);
            record = response.ok && response.body.status === true ? response.body.data : null;
            evidence = matchReviewedRefund(record, { ...match, providerId });
        }
        if (!evidence) {
            return json(409, { error: 'Paystack has not confirmed this division fee refund.', status: refund.status, retry_held: true });
        }
        const saved = await service.rpc('apply_paid_division_switch_refund', {
            p_refund_id: refund.id, p_gateway: record, p_status: evidence.status,
        });
        if (saved.error) throw saved.error;
        if (saved.data !== true) return json(409, { error: 'The Paystack refund differs from the saved division fee refund.' });
        const result = await service.from('payment_refunds').select('status').eq('id', refund.id).maybeSingle();
        if (result.error) throw result.error;
        return json(200, {
            status: result.data?.status, reconciled: true, paystack_reference: transactionReference,
            paystack_refund_id: evidence.id, amount_rands: amountCents / 100,
        });
    }
    if (requiresOrganisationPaystack(payment.metadata)) {
        if (reconcile && readObject(refund.metadata).organisation_paystack_refund !== true) {
            return json(409, { error: 'No Paystack reference is available for this refund.' });
        }
        if (!reconcile && refund.status !== 'failed') {
            return json(409, { error: 'Only a failed refund can start a retry.', status: refund.status });
        }
        const reference = resolvePaystackGatewayReference(payment);
        const secret = getPaystackSecretForPayment(payment);
        const result = await refundOrganisationPayment(secret, reference, amountCents, service, refund.id,
            reconcile ? 'reconcile' : 'submit');
        const update = await service.from('payment_refunds').update({
            ...(result.refundId ? { paystack_refund_id: result.refundId } : {}),
            status: result.status,
            metadata: { ...readObject(refund.metadata), ...(result.fundedBy ? { refund_funded_by: result.fundedBy } : {}),
                ...(result.ok ? {} : { paystack_error: result.message }) },
        }).eq('id', refund.id).neq('status', 'processed');
        if (update.error) throw update.error;
        return json(result.ok ? 200 : 409, {
            status: result.status, retried: result.ok && !reconcile, reconciled: result.ok && reconcile,
            paystack_reference: reference, paystack_refund_id: result.refundId, amount_rands: amountCents / 100,
            ...(result.ok ? {} : { error: result.message, retry_held: result.status === 'needs_attention' }),
        });
    }
    const prior = reviewedRefundClaim(refund.metadata);
    const method = String(payment.payment_method || 'paystack').toLowerCase();
    const held = () => json(409, {
        error: 'Refund outcome is unconfirmed. The refund remains held for Paystack reconciliation.',
        status: 'needs_attention', retry_held: true,
    });
    const apply = async (reference: string, id: string | null, status: string) => {
        const { data, error } = await service.rpc('apply_event_refund_retry_evidence', {
            p_refund_id: refund.id, p_event_id: registration.event_id, p_registration_id: registration.id,
            p_reference: reference, p_provider_id: id, p_status: status,
        });
        if (error) throw error;
        if (!data || data.id !== refund.id) return json(409, { error: 'Refund review changed. Reload this registration.' });
        return json(200, {
            status: data.status, retried: !reconcile && ['processing', 'processed'].includes(data.status), reconciled: reconcile,
            amount_rands: amountCents / 100, paystack_refund_id: data.paystack_refund_id,
            paystack_reference: method === 'paystack' ? String(prior.transaction_reference || resolvePaystackGatewayReference(payment)) : refund.paystack_reference,
            retry_reference: reference, ...(method !== 'paystack' ? { cash: true } : {}),
        });
    };
    if (reconcile) {
        const reference = String(prior.reference || '');
        const domain = String(prior.domain || '');
        const keys = getPaystackSecretKeys();
        const secret = domain === 'live' ? keys.live : domain === 'test' ? keys.test : '';
        if (!reference.startsWith(REVIEWED_REFUND_PREFIX) || prior.method !== 'paystack' || !secret) {
            return json(409, { error: 'No Paystack retry reference is available for this refund.' });
        }
        const transaction = { domain, secret, reference: String(prior.transaction_reference), id: String(prior.transaction_id) };
        let evidence = await findByReference(reference, transaction, amountCents);
        if (!evidence && prior.phase === 'verified' && refund.paystack_refund_id) {
            const response = await paystack(`/refund/${encodeURIComponent(refund.paystack_refund_id)}`, secret);
            if (response.ok && response.body.status === true) evidence = matchReviewedRefund(response.body.data, {
                providerId: refund.paystack_refund_id, transactionReference: transaction.reference, transactionId: transaction.id, domain, amountCents,
            });
        }
        if (!evidence) return held();
        return await apply(reference, evidence.id, evidence.status);
    }
    if (prior.phase === 'held') return held();
    if (refund.status !== 'failed') return json(409, { error: 'Only a failed refund can start a retry.', status: refund.status });
    const cash = method === 'cash' || method === 'manual';
    if (!cash && method !== 'paystack') return json(409, { error: 'This refund method requires a manual review.' });
    if (cash && refund.paystack_refund_id) return json(409, { error: 'This cash refund has a Paystack record and requires a manual review.' });

    const metadata = readObject(refund.metadata);
    if (!cash && !refund.paystack_refund_id && !(metadata.verify_failed === true && !metadata.retried_at)) {
        return json(409, { error: 'The earlier refund has no Paystack ID or confirmed pre-submission failure. Verify it manually before a new attempt.' });
    }
    const transaction = cash ? null : await verifyOriginalTransaction(payment, amountCents);
    if (!cash && !transaction) return json(409, { error: 'The original Paystack payment could not be verified in its recorded environment.' });
    let previous = null;
    if (transaction && refund.paystack_refund_id) {
        const response = await paystack(`/refund/${encodeURIComponent(refund.paystack_refund_id)}`, transaction.secret);
        previous = response.ok && response.body.status === true ? matchReviewedRefund(response.body.data, {
            providerId: refund.paystack_refund_id, transactionReference: transaction.reference,
            transactionId: transaction.id, domain: transaction.domain, amountCents,
        }) : null;
        if (!previous) return json(409, { error: 'The previous Paystack refund could not be matched exactly. Review it before retrying.' });
    }

    const { data: claim, error: claimError } = await service.rpc('claim_event_refund_retry', {
        p_refund_id: refund.id, p_event_id: registration.event_id, p_registration_id: registration.id, p_payment_id: payment.id,
        p_amount: Number(refund.amount), p_previous_id: refund.paystack_refund_id || null, p_previous_retry: prior.reference || null,
        p_method: method, p_transaction_ref: transaction?.reference || null, p_transaction_id: transaction?.id || null,
        p_transaction_cents: transaction?.cents || null, p_domain: transaction?.domain || null,
        p_actor: email === 'service-role' ? email : `admin:${email}`, p_reconcile_only: Boolean(previous && previous.status !== 'failed'),
    });
    if (claimError) throw claimError;
    if (claim?.unavailable) return json(409, { error: 'The saved refund exceeds the remaining allowance on its original payment.' });
    const reference = String(claim?.reference || '');
    if (!reference.startsWith(REVIEWED_REFUND_PREFIX)) return json(409, { error: 'Another reviewer already changed this refund. Reload its status.' });
    if (!transaction) return await apply(reference, null, 'processed');
    if (previous && previous.status !== 'failed') return await apply(reference, previous.id, previous.status);

    const response = await paystack('/refund', transaction.secret, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction: transaction.reference, amount: amountCents, currency: 'ZAR', reference }),
    });
    const direct = response.ok && response.body.status === true ? matchReviewedRefund(response.body.data, {
        reference, transactionReference: transaction.reference, transactionId: transaction.id, domain: transaction.domain, amountCents,
    }) : null;
    const evidence = direct || await findByReference(reference, transaction, amountCents);
    if (!evidence) return held();
    return await apply(reference, evidence.id, evidence.status);
}
