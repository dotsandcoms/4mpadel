import { assertStagingCheckoutBinding, assertStagingCheckoutPayment, stagingCheckoutConfiguration } from '../_shared/staging-checkout-callback.ts';
import { matchReviewedRefund, reviewedRefundClaim, REVIEWED_REFUND_PREFIX } from '../paystack-refund/reviewed-refund-retry.ts';
import { traceEdgeRequest } from '../_shared/sentry-performance.ts';
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { assertPaystackPayment, parseMetadata, requiresOrganisationPaystack, resolvePaystackVerifySecrets, verifyOrganisationPayment, verifyPaystackReference, verifyPaystackWebhookSignature } from './paystack.ts';
import { persistManualEventRegistrations, recordLicensePaymentSplit, markManualEventEntryCoversPaid } from './manual-event-payment.ts';
import { fetchCommerceConfig, matchLicenseTypeByAmount } from './commerce.ts';
import { confirmHostMoveBalance, findHostMoveBalance, isEntryBalanceReference, isStagingHostMoveBalance } from '../_shared/host-move-balance.mjs';

async function sendEmailViaEdge(payload: {
    to: string;
    template: string;
    variables: Record<string, unknown>;
}): Promise<void> {
    const url = Deno.env.get('SUPABASE_URL') ?? '';
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const res = await fetch(`${url}/functions/v1/send-email`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
    });
    if (!res.ok) {
        const text = await res.text();
        console.error(`send-email [${payload.template}] failed:`, text);
    }
}

async function finalizeManualEventPayment(
    supabaseAdmin: SupabaseClient,
    payment: Record<string, unknown>,
) {
    let meta = parseMetadata(payment.metadata);
    if (meta.source !== 'manual_event') {
        return { processed: false, skipped: true, reason: 'not_manual_event' };
    }
    if (meta.registration_review_required) return { processed: false, needsReview: true, message: 'Payment received. Contact support to confirm the entry before paying again.' };
    const paymentId = payment.id as string;
    const reference = payment.reference as string;
    const amount = Number(payment.amount || 0);
    const eventId = (meta.event_id as string) || (payment.event_id as string);
    const covers: Array<{ type: string; email: string; division?: string; license?: string }> =
        Array.isArray(meta.covers) ? meta.covers : [];

    // Atomically claim this payment. The browser-triggered confirm-manual-payment
    // function and this webhook both run identical persist + email logic, and
    // Paystack may deliver/retry the webhook more than once. They race on this
    // single conditional UPDATE: only the caller that flips status from
    // non-'success' -> 'success' gets a row back and proceeds. The losers return
    // immediately, which stops the duplicate registration/payment confirmation emails.
    const { data: claimed, error: claimError } = await supabaseAdmin
        .from('payments')
        .update({ status: 'success' })
        .eq('id', paymentId)
        .neq('status', 'success')
        .select('*');
    if (claimError) throw claimError;
    let receipt = claimed?.[0];
    if (!receipt) {
        const { data, error } = await supabaseAdmin.from('payments').select('*').eq('id', paymentId).maybeSingle();
        if (error || !data) throw error || new Error('Verified receipt could not be loaded.');
        receipt = data;
    }
    meta = parseMetadata(receipt.metadata);
    payment = receipt;
    const partnerOnly = Array.isArray(meta.covers) && !!meta.covers[0]?.payer_registration_id;
    try {
    const { savedRows, persisted, needsReview } = await persistManualEventRegistrations(
        supabaseAdmin,
        payment,
        meta,
        covers,
    );

    if (needsReview) return { processed: false, needsReview: true, message: 'Payment received. Contact support to confirm the entry before paying again.' };

    if (!partnerOnly) await markManualEventEntryCoversPaid(supabaseAdmin, payment, meta, covers);

    // Annual and temporary licenses are finalized atomically by the verified payment ledger trigger.

    // Split a bundled license into its own ledger row so it shows as a separate
    // entry in the User Ledger and reconciles per type. Idempotent.
    await recordLicensePaymentSplit(supabaseAdmin, payment, meta);
    if (!persisted) return { processed: false, alreadyProcessed: true };
    // The stored receipt determines mode even when a test covers an older entry.
    if (payment.is_test === true) return { processed: true };

    const lineItems = Array.isArray(meta.line_items)
        ? (meta.line_items as Array<{ label: string; amount: number }>)
            .map((li) => `${li.label}: ${fmtR(li.amount)}`)
            .join('\n')
        : '';

    const registrantEmail = String(meta.registrant_email || '').toLowerCase();
    const eventUrl = (meta.event_url as string) || 'https://4mpadel.co.za/calendar';
    const divisionEntryFees = (meta.division_entry_fees || {}) as Record<string, number>;
    const fmtRWhole = (n: number) => `R ${Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 0 })}`;

    if (!partnerOnly && meta.registrant_email) {
        await sendEmailViaEdge({
            to: meta.registrant_email as string,
            template: 'event_registration',
            variables: {
                eventId: eventId,
                playerName: meta.registrant_name || 'Player',
                eventName: meta.event_name || 'Tournament',
                division: meta.division_names || '',
                partnerName: meta.primary_partner_name || 'TBD',
                eventDates: meta.event_dates || '',
                venue: meta.event_venue || '',
                paid: true,
                amount: fmtR(amount),
                amountDue: 'R 0.00',
                eventUrl,
            },
        });
    }

    if (meta.registrant_email) {
        await sendEmailViaEdge({
            to: meta.registrant_email as string,
            template: 'payment_confirmation',
            variables: {
                eventId: eventId,
                playerName: meta.registrant_name || 'Player',
                eventName: meta.event_name || 'Tournament',
                amount: fmtR(amount),
                lineItems,
                reference,
                eventUrl: meta.event_url || 'https://4mpadel.co.za/calendar',
            },
        });
    }

    const partnerDivisions = new Map<string, string[]>();
    for (const c of covers.filter((c) => c.type === 'entry')) {
        const email = String(c.email || '').toLowerCase();
        if (!email || email === registrantEmail) continue;
        if (!partnerDivisions.has(email)) partnerDivisions.set(email, []);
        if (c.division) partnerDivisions.get(email)!.push(c.division);
    }

    for (const [partnerEmail, divs] of partnerDivisions) {
        const { data: reg } = await supabaseAdmin
            .from('event_registrations')
            .select('full_name')
            .eq('event_id', eventId)
            .ilike('email', partnerEmail)
            .limit(1)
            .maybeSingle();

        await sendEmailViaEdge({
            to: partnerEmail,
            template: 'partner_entry_paid',
            variables: {
                eventId: eventId,
                playerName: reg?.full_name || 'Player',
                payerName: meta.registrant_name || 'Your partner',
                eventName: meta.event_name || 'Tournament',
                division: divs.join(', '),
                eventUrl: meta.event_url || 'https://4mpadel.co.za/calendar',
            },
        });
    }

    for (const row of savedRows) {
        const email = String(row.email || '').toLowerCase();
        if (email === registrantEmail || row.payment_status === 'paid') continue;
        const division = String(row.division || '');
        const fee = Number(divisionEntryFees[division] || 0);
        if (fee <= 0) continue;
        const payUrl = row.pay_token ? `${eventUrl}?pay_token=${row.pay_token}` : eventUrl;
        await sendEmailViaEdge({
            to: row.email as string,
            template: 'partner_invite',
            variables: {
                eventId: eventId,
                playerName: row.full_name || 'Player',
                inviterName: meta.registrant_name || 'Your partner',
                eventName: meta.event_name || 'Tournament',
                division,
                eventDates: meta.event_dates || '',
                amountDue: fmtRWhole(fee),
                payUrl,
            },
        });
    }

    return { processed: true };
    } catch (err) {
        // Side-effects failed after we claimed the payment. Release the claim by
        // reverting status to 'pending' so a retry (webhook or browser) can safely
        // reprocess instead of leaving the registration half-finished.
        // The gateway payment is verified. Keep that financial fact intact;
        // webhook retries can finish the idempotent registration/receipt work.
        throw err;
    }
}

/**
 * Finalize a standalone web license / membership purchase (LicensePaymentModal).
 *
 * The browser flow only calls the mark_player_paid RPC (which sets license_type +
 * paid_registration on the profile) and, for temporary licenses, inserts a
 * temporary_licenses row. It never writes a `payments` ledger row — and on mobile
 * / Apple Pay the tab can close before even that runs. So we finalize entirely
 * server-side here off the charge.success webhook, which Paystack delivers
 * regardless of what the browser does.
 *
 * Fully idempotent:
 *   - payments row is upserted on `reference` (keyed on the Paystack transaction
 *     id so a later admin "Paystack sync" backfill collides on the same row
 *     instead of creating a duplicate),
 *   - the profile update is naturally idempotent,
 *   - the temporary_licenses insert is guarded by an existence check (the browser
 *     may have already inserted it on the happy path).
 */
async function finalizeWebLicensePayment(
    supabaseAdmin: SupabaseClient,
    data: Record<string, unknown>,
    meta: Record<string, unknown>,
) {
    const txnId = data.id != null ? String(data.id) : '';
    const clientRef = String(data.reference || '');
    // Use the Paystack transaction id as the ledger reference so the admin
    // backfill (which keys standalone membership rows on trx.id) reconciles to
    // this same row instead of duplicating it.
    const reference = txnId || clientRef;
    if (!reference) return { processed: false, skipped: true, reason: 'no_reference' };

    const customer = data.customer as Record<string, unknown> | undefined;
    const email = String(meta.email || customer?.email || data.email || '').toLowerCase();
    if (!email) return { processed: false, skipped: true, reason: 'no_email' };

    const isFull = meta.license_type !== 'temporary';
    const amountRands = Number(data.amount || 0) / 100;
    const eventId = meta.event_id ?? null;
    const eventName = (meta.event_name as string) || null;
    const isTest = String(data.domain || '').toLowerCase() === 'test' || meta.is_test === true;

    let { data: player } = await supabaseAdmin
        .from('players')
        .select('id')
        .ilike('email', email)
        .maybeSingle();

    const { data: licenseCheckout } = await supabaseAdmin.from('native_license_checkouts').select('player_id').eq('reference', clientRef).maybeSingle();
    if (licenseCheckout) player = { id: licenseCheckout.player_id };

    // 1) Ledger row — idempotent on `reference`. Mirrors the admin Paystack-sync
    //    shape: payment_type 'membership' for full, 'temp_license' for temporary.
    const { error: payErr } = await supabaseAdmin
        .from('payments')
        .upsert({
            player_id: player?.id ?? null,
            event_id: isFull ? null : eventId,
            amount: amountRands,
            currency: 'ZAR',
            status: 'success',
            payment_type: isFull ? 'membership' : 'temp_license',
            payment_method: 'paystack',
            reference,
            is_test: isTest,
            metadata: {
                source: 'web_license_modal',
                verified_paid_at: data.paid_at || null,
                license_type: isFull ? 'full' : 'temporary',
                client_reference: clientRef,
                paystack_ref: txnId,
                event_id: eventId,
                event_name: eventName,
            },
        }, { onConflict: 'reference' });
    if (payErr) throw payErr;

    // Canonical license issuance and profile projections are owned by the payment ledger trigger.

    return { processed: true, licenseType: isFull ? 'full' : 'temporary', playerFound: !!player };
}

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-paystack-signature',
};

const fmtR = (n: number) => `R ${Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 0 })}`;

// ---------------------------------------------------------------------------
// Refund webhook handling
// ---------------------------------------------------------------------------

const REFUND_STATUS_BY_EVENT: Record<string, string> = {
    'refund.pending': 'pending',
    'refund.processing': 'processing',
    'refund.processed': 'processed',
    'refund.failed': 'failed',
    'refund.needs-attention': 'needs_attention',
};

/**
 * Handle refund.* events. Idempotent: matches an existing payment_refunds row
 * (by paystack_refund_id, else by reference + amount among non-final rows) and
 * advances its status. On 'processed' it finalizes the registration's
 * payment_status — guarded so a replay or the client poll cannot double-apply.
 */
async function handleRefundEvent(
    supabaseAdmin: SupabaseClient,
    event: string,
    data: Record<string, unknown>,
): Promise<{ updated: boolean; reason?: string }> {
    const newStatus = REFUND_STATUS_BY_EVENT[event];
    if (!newStatus) return { updated: false, reason: 'unknown_refund_event' };

    const organisationReference = [data.refund_reference, data.reference].find(value =>
        typeof value === 'string' && /^ORGREF-[0-9a-f-]{36}$/i.test(value)) as string | undefined;
    if (organisationReference) {
        const { data: updated, error } = await supabaseAdmin.rpc('apply_paystack_split_refund', {
            p_refund_id: organisationReference.slice(7), p_gateway: data, p_status: newStatus,
        });
        if (error) throw error;
        return { updated: !!updated };
    }

    const refundId = data.id != null ? String(data.id) : null;
    const transaction = data.transaction as Record<string, unknown> | string | undefined;
    const reference = String(
        data.transaction_reference
        || (typeof transaction === 'object' ? transaction?.reference : transaction)
        || data.reference
        || '',
    );
    const amountRands = data.amount != null ? Number(data.amount) / 100 : null;

    let row: Record<string, unknown> | null = null;
    const reviewedReference = [data.refund_reference, data.reference].find(value => typeof value === 'string' && value.startsWith(REVIEWED_REFUND_PREFIX)) as string | undefined;

    if (reviewedReference) {
        const { data: byReference, error } = await supabaseAdmin.from('payment_refunds').select('*')
            .eq('metadata->reviewed_retry->>reference', reviewedReference).maybeSingle();
        if (error) throw error;
        if (!byReference) return { updated: false, reason: 'reviewed_refund_row_not_found' };
        row = byReference;
    }
    if (!row && refundId) {
        const { data: byId } = await supabaseAdmin
            .from('payment_refunds')
            .select('*')
            .eq('paystack_refund_id', refundId)
            .maybeSingle();
        row = byId || null;
    }

    if (row && parseMetadata(row.metadata).organisation_paystack_refund === true) {
        return { updated: false, reason: 'organisation_refund_requires_exact_reference' };
    }
    if (row && reviewedRefundClaim(row.metadata).reference) {
        const claim = reviewedRefundClaim(row.metadata);
        // Old webhook formats may omit the refund reference. In that case require
        // the exact provider ID which was already verified and recorded locally.
        const evidence = matchReviewedRefund({ ...data, status: newStatus }, {
            reference: reviewedReference,
            providerId: row.paystack_refund_id ? String(row.paystack_refund_id) : undefined,
            transactionReference: String(claim.transaction_reference), transactionId: String(claim.transaction_id),
            domain: String(claim.domain), amountCents: Math.round(Number(row.amount) * 100),
        });
        if (!evidence) return { updated: false, reason: 'unverified_reviewed_refund' };
        const { data: reg, error: regError } = await supabaseAdmin.from('event_registrations').select('event_id')
            .eq('id', row.event_registration_id).maybeSingle();
        if (regError) throw regError;
        if (!reg) return { updated: false, reason: 'reviewed_refund_registration_not_found' };
        const { data: saved, error } = await supabaseAdmin.rpc('apply_event_refund_retry_evidence', {
            p_refund_id: row.id, p_event_id: reg.event_id, p_registration_id: row.event_registration_id,
            p_reference: claim.reference, p_provider_id: evidence.id, p_status: evidence.status,
        });
        if (error) throw error;
        return { updated: !!saved };
    }

    if (newStatus === 'needs_attention') return { updated: false, reason: 'unreviewed_needs_attention' };

    if (!row && reference) {
        const { data: candidates } = await supabaseAdmin
            .from('payment_refunds')
            .select('*')
            .eq('paystack_reference', reference)
            .in('status', ['pending', 'processing', 'needs_attention', 'processed', 'failed']);
        const matchingAmount = (candidate: { amount: number }) => amountRands == null || Math.abs(Number(candidate.amount) - amountRands) < 0.01;
        const related = candidates || [];
        if (related.some(candidate => parseMetadata(candidate.metadata).organisation_paystack_refund === true)) {
            return { updated: false, reason: 'organisation_refund_requires_exact_reference' };
        }
        // A callback without an exact refund reference or ID might be for the
        // reviewed attempt. It must never be applied to a neighbouring refund.
        if (related.some(candidate => reviewedRefundClaim(candidate.metadata).reference && matchingAmount(candidate))) {
            return { updated: false, reason: 'reviewed_refund_requires_exact_reference' };
        }
        const list = related.filter(candidate => ['pending', 'processing'].includes(candidate.status) && !reviewedRefundClaim(candidate.metadata).reference);
        row = (amountRands != null
            ? list.find((r) => Math.abs(Number(r.amount) - amountRands) < 0.01)
            : undefined) || list[0] || null;
    }

    if (!row) return { updated: false, reason: 'refund_row_not_found' };

    // Idempotency: never regress a processed row; skip identical no-op writes.
    if (row.status === 'processed' && newStatus !== 'processed') {
        return { updated: false, reason: 'already_processed' };
    }
    if (row.status === newStatus && (row.paystack_refund_id || !refundId)) {
        return { updated: false, reason: 'no_change' };
    }

    const update: Record<string, unknown> = { status: newStatus };
    if (refundId && !row.paystack_refund_id) update.paystack_refund_id = refundId;
    if (newStatus === 'processed' || newStatus === 'failed') {
        update.processed_at = new Date().toISOString();
    }
    await supabaseAdmin.from('payment_refunds').update(update).eq('id', row.id);

    if (newStatus === 'processed' && row.event_registration_id) {
        const { data: reg } = await supabaseAdmin
            .from('event_registrations')
            .select('id, payment_status')
            .eq('id', row.event_registration_id)
            .maybeSingle();
        if (reg && reg.payment_status !== 'refunded') {
            await supabaseAdmin
                .from('event_registrations')
                .update({
                    payment_status: 'refunded',
                    refunded_at: new Date().toISOString(),
                    refund_amount: Number(row.amount),
                })
                .eq('id', row.event_registration_id);
        }
    }

    return { updated: true };
}

serve(traceEdgeRequest('paystack-webhook', async (req: Request) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    let staging: ReturnType<typeof stagingCheckoutConfiguration>;
    try {
        staging = stagingCheckoutConfiguration(supabaseUrl);
    } catch {
        return new Response(JSON.stringify({ error: 'Staging checkout is unavailable' }), { status: 503, headers: corsHeaders });
    }
    const rawBody = await req.text();
    const signature = req.headers.get('x-paystack-signature') || '';

    const signatureValid = await verifyPaystackWebhookSignature(rawBody, signature, staging ? [staging.secret] : undefined);
    if (!signatureValid) {
        return new Response(JSON.stringify({ error: 'Invalid signature' }), { status: 401, headers: corsHeaders });
    }

    let payload: Record<string, unknown>;
    try {
        payload = JSON.parse(rawBody);
    } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: corsHeaders });
    }

    const eventName = String(payload?.event || '');
    const isRefundEvent = !staging && eventName.startsWith('refund.');

    if (eventName !== 'charge.success' && !isRefundEvent) {
        return new Response(JSON.stringify({ received: true }), { status: 200, headers: corsHeaders });
    }

    const data = payload.data as Record<string, unknown> | undefined;

    if (staging && data?.domain !== 'test') {
        return new Response(JSON.stringify({ error: 'Unsupported Staging receipt' }), { status: 400, headers: corsHeaders });
    }

    const supabaseAdmin = createClient(
        supabaseUrl,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    if (isRefundEvent) {
        try {
            const result = await handleRefundEvent(supabaseAdmin, eventName, data || {});
            return new Response(JSON.stringify({ received: true, ...result }), { status: 200, headers: corsHeaders });
        } catch (error) {
            console.error('paystack-webhook refund error:', error);
            return new Response(JSON.stringify({ error: (error as Error).message }), { status: 500, headers: corsHeaders });
        }
    }

    const reference = String(data?.reference || '');
    if (!reference) {
        return new Response(JSON.stringify({ received: true }), { status: 200, headers: corsHeaders });
    }

    try {
        if (isEntryBalanceReference(reference)) {
            const rpc = async (name: string, args: Record<string, unknown>) => {
                const { data, error } = await supabaseAdmin.rpc(name, args);
                if (error) throw error;
                return data;
            };
            const claim = await findHostMoveBalance(rpc, reference);
            if (claim) {
                if (staging) {
                    if (!isStagingHostMoveBalance(claim, staging)) throw new Error('Unsupported Staging balance receipt.');
                    const payer = await supabaseAdmin.auth.admin.getUserById(staging.payerId);
                    if (payer.error || payer.data.user?.id !== staging.payerId
                        || payer.data.user.email?.trim().toLowerCase() !== claim.payerEmail) {
                        throw new Error('Unsupported Staging balance payer.');
                    }
                }
                const settled = await confirmHostMoveBalance(claim, {
                    rpc, getSecrets: staging ? () => ({ secrets: [staging.secret] }) : resolvePaystackVerifySecrets,
                    verifyGateway: verifyPaystackReference, assertBinding: assertPaystackPayment, parseMetadata,
                });
                if (!settled) throw new Error('Entry balance is awaiting gateway verification.');
                return new Response(JSON.stringify({ received: true, settled: settled.state === 'paid',
                    ...(settled.state === 'review' && { needsReview: true }) }), { status: 200, headers: corsHeaders });
            }
            // Never let a missing reviewed claim become an ordinary entry or licence receipt.
            const { data: saved, error } = await supabaseAdmin.from('payments').select('*').eq('reference', reference).maybeSingle();
            if (error) throw error;
            if (parseMetadata(data?.metadata).host_move_balance === true || parseMetadata(saved?.metadata).host_move_balance === true) {
                throw new Error('The reviewed entry balance reservation is unavailable.');
            }
            if (!staging && saved && parseMetadata(saved.metadata).source === 'native_entry_balance'
                && requiresOrganisationPaystack(saved.metadata)) {
                const { secrets } = resolvePaystackVerifySecrets(saved);
                const verified = await verifyPaystackReference(reference, secrets);
                if (!verified.ok) throw new Error('Could not verify the Paystack split.');
                if (!await verifyOrganisationPayment(supabaseAdmin, reference, verified.data)) {
                    return new Response(JSON.stringify({ received: true, needsReview: true }), { status: 200, headers: corsHeaders });
                }
            }
            return new Response(JSON.stringify({ received: true, skipped: true }), { status: 200, headers: corsHeaders });
        }
        let { data: payment, error: paymentError } = await supabaseAdmin
            .from('payments')
            .select('*')
            .eq('reference', reference)
            .maybeSingle();

        if (staging) {
            if (paymentError) throw new Error('The saved checkout could not be read.');
            if (!payment) return new Response(JSON.stringify({ received: true, skipped: true }), { status: 200, headers: corsHeaders });
            await assertStagingCheckoutPayment(supabaseAdmin, staging, payment, reference);
        }
        if (!staging && payment && requiresOrganisationPaystack(payment.metadata)) {
            const { secrets } = resolvePaystackVerifySecrets(payment);
            const verified = await verifyPaystackReference(reference, secrets);
            if (!verified.ok) throw new Error('Could not verify the Paystack split.');
            if (!await verifyOrganisationPayment(supabaseAdmin, reference, verified.data)) {
                return new Response(JSON.stringify({ received: true, needsReview: true }), { status: 200, headers: corsHeaders });
            }
            if (parseMetadata(payment.metadata).source === 'division_switch') {
                // The switch handler binds the original registration and target division.
                return new Response(JSON.stringify({ received: true }), { status: 200, headers: corsHeaders });
            }
        }

        const localIsManual = !!payment && parseMetadata(payment.metadata).source === 'manual_event';

        // If there's no usable local manual_event row, reconstruct one from the
        // metadata Paystack sends in the event itself. This makes finalisation
        // resilient to flaky client flows — e.g. a long mobile 3DS where the tab
        // closed before the browser could insert/confirm the processing row — so
        // the webhook no longer depends on the browser having left a row behind.
        if (!staging && !localIsManual) {
            const eventMeta = parseMetadata(data?.metadata);

            // Standalone web license / membership purchase (LicensePaymentModal).
            // Finalize entirely server-side — the browser never writes a payments
            // row for these, so without this the ledger row only ever appears after
            // an admin Paystack-sync backfill.
            if (eventMeta.source === 'web_license_modal') {
                const result = await finalizeWebLicensePayment(supabaseAdmin, data || {}, eventMeta);
                return new Response(JSON.stringify({ received: true, ...result }), { status: 200, headers: corsHeaders });
            }

            // Apple Pay fallback: the inline popup can deliver the charge.success
            // event WITHOUT the metadata the client set, so the source check above
            // misses and the membership ledger row never gets written (until the
            // reconcile-payments cron sweeps it up). When there's no local row and
            // no source, but the amount is exactly a known license fee, treat it as
            // a standalone license and finalize now — same trx-id keying, so it
            // reconciles with the cron / admin backfill instead of duplicating.
            const fallbackAmountRands = Number(data?.amount || 0) / 100;
            const commerce = await fetchCommerceConfig(supabaseAdmin);
            const inferredLicense = matchLicenseTypeByAmount(fallbackAmountRands, commerce);
            if (!payment && !eventMeta.source && inferredLicense) {
                const inferredMeta = {
                    ...eventMeta,
                    source: 'web_license_modal',
                    license_type: inferredLicense,
                    inferred_from: 'webhook_amount_fallback',
                };
                const result = await finalizeWebLicensePayment(supabaseAdmin, data || {}, inferredMeta);
                return new Response(JSON.stringify({ received: true, ...result, fallback: 'amount' }), { status: 200, headers: corsHeaders });
            }

            if (eventMeta.source !== 'manual_event') {
                return new Response(JSON.stringify({ received: true, skipped: true }), { status: 200, headers: corsHeaders });
            }
            const amountRands = Number(data?.amount || 0) / 100;
            const { data: repaired, error: repairErr } = await supabaseAdmin
                .from('payments')
                .upsert({
                    reference,
                    event_id: eventMeta.event_id ?? payment?.event_id ?? null,
                    player_id: payment?.player_id ?? null,
                    amount: amountRands || payment?.amount || 0,
                    currency: 'ZAR',
                    status: 'pending', // finalize's atomic claim flips this to success
                    payment_type: 'event_entry_fee',
                    payment_method: 'paystack',
                    metadata: eventMeta,
                    is_test: !!eventMeta.is_test,
                }, { onConflict: 'reference' })
                .select('*')
                .maybeSingle();
            if (repairErr) throw repairErr;
            payment = repaired;
            console.log(`paystack-webhook: reconstructed manual_event payment from event metadata for ${reference}`);
        }

        const { data: binding, error: bindingError } = await supabaseAdmin.rpc('payment_verification_context', { p_reference: payment.reference });
        if (bindingError || !binding) throw new Error('The saved checkout could not be verified. Please try again.');
        if (staging) assertStagingCheckoutBinding(binding, payment);
        assertPaystackPayment(binding, data as Record<string, unknown>);
        const result = await finalizeManualEventPayment(supabaseAdmin, payment);

        return new Response(JSON.stringify({ received: true, ...result }), { status: 200, headers: corsHeaders });
    } catch (error) {
        console.error('paystack-webhook error:', error);
        return new Response(JSON.stringify({ error: (error as Error).message }), { status: 500, headers: corsHeaders });
    }
}));
