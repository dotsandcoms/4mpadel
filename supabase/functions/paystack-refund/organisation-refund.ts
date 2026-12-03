import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

function readPaystackId(value: unknown): string | null {
    if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) return null;
    const id = String(value);
    return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

export async function refundOrganisationPayment(
    secret: string,
    reference: string,
    amountCents: number,
    admin: SupabaseClient,
    refundRowId: string | undefined,
    mode: 'submit' | 'reconcile' | 'recover' = 'submit',
    verifyWholeTransaction = false,
): Promise<{ ok: boolean; refundId: string | null; status: string; message: string; fundedBy?: string }> {
    const failed = (message: string, status = 'failed') => ({ ok: false, refundId: null, status, message });
    const unconfirmed = () => failed('Refund outcome is unconfirmed. Check the original Paystack refund before retrying.', 'needs_attention');
    if (!refundRowId) return failed('The refund record could not be saved.');
    const { data: claim, error } = await admin.rpc('claim_paystack_split_refund', {
        p_reference: reference,
        p_refund_id: refundRowId,
        p_amount_cents: amountCents,
        p_funding_confirmed: Deno.env.get('PAYSTACK_ORGANISATION_REFUND_FUNDING') === 'confirmed',
    });
    if (error) return failed(error.message);
    if (!claim) return failed('The subaccount refund could not be verified.');
    if (!secret.startsWith(claim.domain === 'test' ? 'sk_test_' : 'sk_live_')) {
        return failed('The refund environment does not match the original payment.');
    }
    const auth = { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' };
    let originalPayment: Promise<{ id: string; status: string } | null> | undefined;
    async function readOriginalPayment(): Promise<{ id: string; status: string } | null> {
        try {
            const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
                headers: auth, signal: AbortSignal.timeout(10000),
            });
            const body = await response.json();
            const original = body?.data;
            const id = readPaystackId(original?.id);
            if (response.ok && body.status === true && id
                && original.reference === reference && original.domain === claim.domain && original.currency === 'ZAR'
                && Number(original.amount) === amountCents
                && ['success', 'reversed', 'reversal pending', 'reversal_pending'].includes(original.status)) {
                return { id, status: original.status };
            }
        } catch { /* Keep the saved refund held until the original transaction can be verified. */ }
        return null;
    }
    const readSplitRefund = async (data: Record<string, any>) => {
        const refundReference = verifyWholeTransaction ? data.refund_reference ?? data.reference : data.reference;
        const refundId = verifyWholeTransaction ? readPaystackId(data.id) : data.id != null ? String(data.id) : null;
        if (refundReference !== claim.reference || data.domain !== claim.domain
            || data.currency !== 'ZAR' || Number(data.amount) !== amountCents
            || refundId === null) return null;
        const transactionRef = data.transaction?.reference ?? data.transaction_reference;
        if (transactionRef !== reference) {
            if (transactionRef != null || !verifyWholeTransaction) return null;
            const id = readPaystackId(data.transaction?.id ?? data.transaction);
            if (!id || id !== (await (originalPayment ??= readOriginalPayment()))?.id) return null;
        }
        const status = String(data.status || 'pending').replace('-', '_');
        if (!['pending', 'processing', 'processed', 'failed', 'needs_attention'].includes(status)) return null;
        return { ok: ['pending', 'processing', 'processed'].includes(status), refundId,
            status, message: 'Paystack refund status: ' + status, fundedBy: claim.fundedBy };
    };
    async function submitRefund() {
        try {
            const res = await fetch('https://api.paystack.co/refund', {
                method: 'POST', headers: auth, signal: AbortSignal.timeout(12000),
                body: JSON.stringify({ transaction: reference, amount: amountCents, reference: claim.reference }),
            });
            const body = await res.json();
            if (body?.status === true && body?.data) {
                const direct = await readSplitRefund(body.data);
                if (direct) return direct;
            } else if (res.status !== 409 && res.status < 500) {
                return failed(String(body?.message || 'Refund failed'));
            }
        } catch { /* Check the original provider refund reference after a timeout. */ }
        return null;
    }

    async function findRefund() {
        try {
            const res = await fetch(`https://api.paystack.co/refund?reference=${encodeURIComponent(claim.reference)}`, {
                headers: auth, signal: AbortSignal.timeout(12000),
            });
            const body = await res.json();
            if (res.ok && body.status === true && Array.isArray(body.data)) {
                if (body.data.length === 0 && (body.meta?.total === undefined || body.meta.total === 0)) {
                    return { refund: null, missing: true };
                }
                const matches = (await Promise.all(body.data.map(readSplitRefund))).filter(Boolean);
                if (matches[0] && (!verifyWholeTransaction || matches.length === 1)) {
                    return { refund: matches[0], missing: false };
                }
            }
        } catch { /* An unavailable or ambiguous lookup cannot authorize another POST. */ }
        return { refund: null, missing: false };
    }

    if (mode === 'submit') {
        const submitted = await submitRefund();
        if (submitted) return submitted;
    }
    const existing = await findRefund();
    if (existing.refund) return existing.refund;
    if (mode !== 'recover' || !verifyWholeTransaction || !existing.missing) return unconfirmed();

    const original = await (originalPayment ??= readOriginalPayment());
    if (original?.status !== 'success') return unconfirmed();
    const { data: recovered, error: recoveryError } = await admin.rpc('claim_native_club_cancellation_refund_recovery', {
        p_refund_id: refundRowId, p_reference: reference,
    });
    if (recoveryError || recovered !== true) return unconfirmed();

    // Paystack deduplicates a repeated POST using this exact saved reference.
    const recoveredRefund = await submitRefund();
    return recoveredRefund ?? (await findRefund()).refund ?? unconfirmed();
}
