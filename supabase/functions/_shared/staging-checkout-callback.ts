import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { parseMetadata, requiresOrganisationPaystack } from './paystack.ts';

const project = 'cefmzkwabdqqoagxhekc';
const projectHostname = `${project}.supabase.co`;
const projectUrl = `https://${projectHostname}`;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const appReference = /^MOBILE-[a-f0-9]{8}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const gatewayReference = /^MOBILE-[A-Z0-9][A-Z0-9-]{0,35}-[0-9]{23}$/;
const refused = 'Checkout is outside the configured Staging rehearsal.';

export function stagingCheckoutConfiguration(url: string) {
    const eventId = Deno.env.get('FOURM_PAID_STAGING_EVENT_ID');
    const payerId = Deno.env.get('FOURM_PAID_STAGING_PAYER_ID');
    const deployment = Deno.env.get('DENO_DEPLOYMENT_ID');
    const deployedProject = deployment?.split('_')[0];
    if (url !== projectUrl) {
        const namedStagingHost = /^https?:\/\/cefmzkwabdqqoagxhekc\.supabase\.co(?=[/:?#]|$)/i.test(url);
        if (eventId !== undefined || payerId !== undefined || deployedProject === project || namedStagingHost) {
            throw new Error(refused);
        }
        return null;
    }
    if ((deployment !== undefined && deployedProject !== project) || !eventId || !/^[1-9]\d*$/.test(eventId)
        || !Number.isSafeInteger(Number(eventId)) || !payerId || !uuid.test(payerId)) {
        throw new Error(refused);
    }
    const secret = Deno.env.get('PAYSTACK_SECRET_KEY_TEST');
    if (!secret || !/^sk_test_[A-Za-z0-9]+$/.test(secret)) throw new Error('Staging test payment verification is unavailable.');
    return { eventId, payerId, secret };
}

type StagingCheckout = NonNullable<ReturnType<typeof stagingCheckoutConfiguration>>;

export async function assertStagingCheckoutPayment(
    client: SupabaseClient, configuration: StagingCheckout, payment: Record<string, unknown>,
    reference: string, mapping?: Record<string, unknown>,
) {
    const metadata = parseMetadata(payment.metadata);
    if (!payment.id || !payment.player_id || payment.reference !== reference || metadata.reference !== reference
        || !gatewayReference.test(reference) || String(payment.event_id) !== configuration.eventId
        || String(metadata.event_id) !== configuration.eventId || payment.is_test !== true || metadata.is_test !== true
        || payment.payment_type !== 'event_entry_fee' || payment.payment_method !== 'paystack'
        || payment.currency !== 'ZAR' || metadata.source !== 'manual_event'
        || metadata.staging_payer_auth_id !== configuration.payerId || requiresOrganisationPaystack(metadata)) {
        throw new Error(refused);
    }

    if (!mapping) {
        const saved = await client.rpc('resolve_native_checkout_reference', { p_reference: reference });
        if (saved.error) throw new Error(refused);
        mapping = saved.data;
    }
    const app = typeof mapping?.app_reference === 'string' ? mapping.app_reference : '';
    if (!appReference.test(app) || !app.startsWith(`MOBILE-${configuration.payerId.slice(0, 8)}-`)
        || mapping?.gateway_reference !== reference || String(mapping?.event_id) !== configuration.eventId) {
        throw new Error(refused);
    }

    const [eventResult, payerResult, profileResult] = await Promise.all([
        client.from('calendar').select('slug,is_manual,is_visible,sanction_status,registration_access,allow_payments,payment_method,weekly_payment_policy,is_weekly,is_quick_event,series_id,paystack_subaccount_checkout')
            .eq('id', configuration.eventId).maybeSingle(),
        client.auth.admin.getUserById(configuration.payerId),
        client.from('players').select('email').eq('id', payment.player_id).maybeSingle(),
    ]);
    const event = eventResult.data;
    const payer = payerResult.data?.user;
    const email = payer?.email;
    const namespace = typeof event?.slug === 'string'
        ? /^paid-rehearsal-([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(event.slug)?.[1] : undefined;
    const prefix = `rehearsal-${namespace}-`;
    const fixtureContact = (value: unknown) => typeof value === 'string' && value.startsWith(prefix)
        && /^(00[1-9]|0[1-9][0-9]|1[0-8][0-9]|19[0-6])@example\.test$/.test(value.slice(prefix.length));
    if (eventResult.error || payerResult.error || profileResult.error || !namespace
        || event?.is_visible !== true || event.is_manual !== true || event.sanction_status !== 'approved'
        || event.registration_access !== 'code' || event.allow_payments !== true || event.payment_method !== 'platform'
        || event.weekly_payment_policy === 'allow_reserve' || event.is_weekly || event.is_quick_event || event.series_id
        || event.paystack_subaccount_checkout === true
        || payer?.id !== configuration.payerId || !payer.email_confirmed_at || !fixtureContact(email)
        || profileResult.data?.email !== email || metadata.registrant_email !== email
        || !Array.isArray(metadata.covers) || !metadata.covers.length
        || !Array.isArray(metadata.registration_rows) || !metadata.registration_rows.length
        || !Array.isArray(metadata.solo_link_updates) || metadata.solo_link_updates.length) {
        throw new Error(refused);
    }

    if (!metadata.covers.some(cover => cover?.email === email)
        || !metadata.covers.every(cover => cover?.type === 'entry' && fixtureContact(cover.email)
            && String(cover.event_id) === configuration.eventId && !cover.payer_registration_id)
        || !metadata.registration_rows.every(row => fixtureContact(row?.email)
            && String(row.event_id) === configuration.eventId && (row.partner_email == null || fixtureContact(row.partner_email)))) {
        throw new Error(refused);
    }

    const roster = await client.from('event_registrations').select('email,partner_email,is_test')
        .eq('event_id', configuration.eventId).limit(1000);
    if (roster.error || !Array.isArray(roster.data) || roster.data.length >= 1000
        || !roster.data.every(row => row.is_test === true && fixtureContact(row.email)
            && (row.partner_email == null || fixtureContact(row.partner_email)))) throw new Error(refused);
}

export function assertStagingCheckoutBinding(binding: Record<string, unknown>, payment: Record<string, unknown>) {
    if (binding.is_test !== true || binding.reference !== payment.reference
        || binding.currency !== payment.currency || Number(binding.amount) !== Number(payment.amount)) throw new Error(refused);
}
