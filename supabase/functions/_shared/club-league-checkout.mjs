import { readPaystackSubaccount } from './paystack-subaccount.mjs';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const REFERENCE = /^CLUB-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CHECKOUT_ORIGIN = 'https://checkout.paystack.com';
const PROVIDER_INITIALIZE = 'https://api.paystack.co/transaction/initialize';
const ROUTE = '/functions/v1/club-league-checkout/return';
const feeStates = new Set(['due', 'pending', 'paid', 'void', 'review']);
const platforms = new Set(['native', 'web']);
const eventId = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
const uuid = value => typeof value === 'string' && UUID.test(value);
const referenceId = value => typeof value === 'string' && REFERENCE.test(value);
const cents = value => Number.isSafeInteger(value) && value > 0;
const normalEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

export function isClubLeagueReference(value) {
    return typeof value === 'string' && value.toUpperCase().startsWith('CLUB-');
}

export function isClubLeagueAuthorizationUrl(value) {
    return typeof value === 'string' && value.length <= 500 && value.startsWith(CHECKOUT_ORIGIN + '/')
        && /^[A-Za-z0-9._~%-]+$/.test(value.slice(CHECKOUT_ORIGIN.length + 1));
}

function requireFee(value, expected) {
    if (!value || !eventId(value.eventId) || !uuid(value.id) || !uuid(value.requestId)
        || !eventId(value.payerId) || !cents(value.amountCents) || !feeStates.has(value.status)
        || (expected.feeId && value.id !== expected.feeId)
        || (expected.reference && value.reference !== expected.reference)) {
        throw new Error('Club League fee receipt could not be verified.');
    }
    return value;
}

function requireCheckout(value, expected) {
    const row = requireFee(value, expected);
    if ((row.reference !== null && (!referenceId(row.reference) || typeof row.isTest !== 'boolean'))
        || (row.reference === null && (row.isTest !== null || row.authorizationUrl !== null))
        || (row.authorizationUrl !== null && !isClubLeagueAuthorizationUrl(row.authorizationUrl))
        || (expected.actor && normalEmail(row.payerEmail) !== expected.actor.email)) {
        throw new Error('Club League checkout could not be verified.');
    }
    return row;
}

function playerReceipt(fee, openCheckout = false) {
    const status = fee.status === 'paid' ? 'paid'
        : fee.status === 'review' || fee.status === 'void' ? 'needs_review'
        : openCheckout && fee.authorizationUrl ? 'checkout' : 'pending';
    return {
        status, eventId: fee.eventId, feeId: fee.id,
        ...(fee.reference && { reference: fee.reference }),
        ...(status === 'checkout' && { authorizationUrl: fee.authorizationUrl }),
    };
}

function actorArgs(actor, feeId) {
    return { p_fee: feeId, p_actor: actor.id, p_email: actor.email };
}

function checkoutBody(row, platform, functionOrigin) {
    const callback = new URL(ROUTE, functionOrigin);
    callback.searchParams.set('event', row.eventId);
    callback.searchParams.set('fee', row.id);
    callback.searchParams.set('platform', platform);
    const split = row.split;
    if (!split || typeof split.code !== 'string' || !/^ACCT_[a-z0-9]{6,60}$/i.test(split.code)
        || !cents(split.providerId) || !Number.isSafeInteger(split.retainedCents)
        || split.retainedCents < 0 || split.retainedCents >= row.amountCents) {
        throw new Error('Club League settlement could not be verified.');
    }
    return {
        email: normalEmail(row.payerEmail),
        amount: row.amountCents,
        currency: 'ZAR',
        reference: row.reference,
        callback_url: callback.href,
        metadata: { source: 'native_club_league_fee', event_id: row.eventId, club_fee_id: row.id },
        subaccount: split.code,
        bearer: 'subaccount',
        ...(split.retainedCents > 0 && { transaction_charge: split.retainedCents }),
    };
}

async function releaseCheckoutLink(row, url, actor, rpc) {
    const saved = requireCheckout(await rpc('save_native_club_league_checkout_url', {
        p_reference: row.reference, p_url: url,
    }), { feeId: row.id, reference: row.reference, actor });
    if (saved.eventId !== row.eventId || saved.requestId !== row.requestId || saved.payerId !== row.payerId
        || saved.amountCents !== row.amountCents || saved.isTest !== row.isTest) {
        return playerReceipt(row);
    }
    return playerReceipt(saved, saved.authorizationUrl === url);
}

async function startCheckout(actor, feeId, platform, dependencies) {
    const { rpc, functionOrigin, checkoutMode, settlementMode, refundFundingConfirmed, getSecrets, fetchGateway } = dependencies;
    if (!['live', 'test'].includes(checkoutMode)) throw new Error('Club League checkout mode is unavailable.');
    const isTest = checkoutMode === 'test';
    const { secrets } = getSecrets({ is_test: isTest });
    if (secrets.length !== 1 || !secrets[0]?.startsWith(isTest ? 'sk_test_' : 'sk_live_')) {
        throw new Error('Club League checkout is unavailable.');
    }
    const data = await rpc('prepare_native_club_league_checkout', { ...actorArgs(actor, feeId), p_is_test: isTest });
    if (!data) return null;
    const row = requireCheckout(data, { feeId, actor });
    if (row.status === 'paid' || row.status === 'review' || row.status === 'void') return playerReceipt(row);
    if (row.status !== 'pending' || !row.reference || row.isTest !== isTest) {
        throw new Error('Club League checkout mode could not be verified.');
    }
    if (!row.split || settlementMode !== checkoutMode || (!isTest && !refundFundingConfirmed)) {
        throw new Error('Club League settlement is unavailable.');
    }
    const body = checkoutBody(row, platform, functionOrigin);
    if (row.initialize === true) {
        const account = await readPaystackSubaccount({
            code: row.split.code, domain: checkoutMode, secret: secrets[0], requireVerified: true, fetchGateway,
        });
        if (account.providerId !== row.split.providerId) throw new Error('Club League settlement changed.');
    }
    if (row.authorizationUrl) return releaseCheckoutLink(row, row.authorizationUrl, actor, rpc);
    if (row.initialize !== true) return playerReceipt(row);
    if (await rpc('begin_native_club_league_checkout', { p_reference: row.reference }) !== true) return playerReceipt(row);

    // A network failure may happen after Paystack accepted the reference.
    // Keep the reservation and let later requests check the same reference.
    try {
        const response = await fetchGateway(PROVIDER_INITIALIZE, {
            method: 'POST',
            headers: { Authorization: `Bearer ${secrets[0]}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15000),
        });
        const result = await response.json();
        const url = result?.data?.authorization_url;
        if (!response.ok || result?.status !== true || result?.data?.reference !== row.reference
            || !isClubLeagueAuthorizationUrl(url)) return playerReceipt(row);
        return await releaseCheckoutLink(row, url, actor, rpc);
    } catch {
        return playerReceipt(row);
    }
}

async function confirmCheckout(row, { rpc, getSecrets, verifyGateway, assertBinding }) {
    if (['paid', 'review'].includes(row.status) && row.verified === true) return { fee: row, verified: true };
    if (!row.reference || row.status === 'void') return { fee: row, verified: false };
    const binding = { reference: row.reference, amount: row.amountCents / 100, currency: 'ZAR', is_test: row.isTest };
    const { secrets } = getSecrets(binding);
    if (secrets.length !== 1) throw new Error('Club League payment verification is unavailable.');
    const verification = await verifyGateway(row.reference, secrets);
    if (!verification.ok) return { fee: row, verified: false };

    const gateway = verification.data;
    assertBinding(binding, gateway);
    const settled = requireFee(await rpc('confirm_native_club_league_checkout', {
        p_reference: row.reference,
        p_gateway: {
            reference: gateway.reference, status: gateway.status, amount: gateway.amount, currency: gateway.currency,
            domain: gateway.domain, fees_split: gateway.fees_split,
            subaccount: { subaccount_code: gateway.subaccount?.subaccount_code },
        },
    }), { feeId: row.id, reference: row.reference });
    if (!['paid', 'review'].includes(settled.status) || settled.eventId !== row.eventId
        || settled.requestId !== row.requestId || settled.payerId !== row.payerId || settled.amountCents !== row.amountCents
        || (settled.status === 'paid' && settled.verified !== true)) {
        throw new Error('Club League settlement receipt could not be verified.');
    }
    return { fee: settled, verified: settled.verified === true };
}

export async function confirmClubLeagueWebhook(reference, dependencies) {
    if (!referenceId(reference)) return null;
    const data = await dependencies.rpc('get_native_club_league_checkout_by_reference', { p_reference: reference });
    if (!data) return null;
    const row = requireCheckout(data, { reference });
    const result = await confirmCheckout(row, dependencies);
    if (!result.verified) throw new Error('Club League payment is awaiting gateway verification.');
    return playerReceipt(result.fee);
}

export async function clubLeagueReturnTarget(params, rpc) {
    if (['reference', 'trxref', 'event', 'fee', 'platform'].some(key => params.getAll(key).length > 1)) return null;
    const primary = params.get('reference');
    const alias = params.get('trxref');
    const reference = primary || alias;
    const event = params.get('event');
    const feeId = params.get('fee');
    const platform = params.get('platform');
    if (!referenceId(reference) || (primary && alias && primary !== alias)
        || !eventId(event) || !uuid(feeId) || !platforms.has(platform)) return null;
    const data = await rpc('get_native_club_league_checkout_by_reference', { p_reference: reference });
    if (!data || data.eventId !== event || data.id !== feeId || data.reference !== reference) return null;
    const native = platform === 'native';
    const url = new URL(native ? `fourmpadel://events/${event}` : `https://4mpadel.co.za/calendar/${event}`);
    url.searchParams.set(native ? 'signup' : 'section', native ? '1' : 'signup');
    url.searchParams.set('clubFee', feeId);
    return url.href;
}

const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
};
const json = (body, status = 200) => Response.json(body, { status, headers: cors });

export function createClubLeagueCheckoutHandler(dependencies) {
    return async req => {
        const url = new URL(req.url);
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        if (req.method === 'GET' && url.pathname.endsWith('/club-league-checkout/return')) {
            try {
                const target = await clubLeagueReturnTarget(url.searchParams, dependencies.rpc);
                if (target) return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store' } });
                return json({ error: 'Open your Club League entry to check this payment.' }, 400);
            } catch {
                return json({ error: 'Payment return is temporarily unavailable. Open your Club League entry to check the payment.' }, 503);
            }
        }
        if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
        const bearer = req.headers.get('Authorization') || '';
        if (!/^Bearer [^\s]+$/i.test(bearer)) return json({ error: 'Sign in again to continue.' }, 401);
        try {
            const user = await dependencies.readActor(bearer);
            const actor = { id: user?.id, email: normalEmail(user?.email) };
            if (!uuid(actor.id) || !actor.email || user.is_anonymous === true) return json({ error: 'Sign in again to continue.' }, 401);
            const input = await req.json().catch(() => null);
            if (!input || !uuid(input.feeId) || !['start', 'verify'].includes(input.action)
                || !platforms.has(input.platform) || Object.keys(input).some(key => !['feeId', 'action', 'platform'].includes(key))) {
                return json({ error: 'Choose a valid Club League fee.' }, 400);
            }
            if (input.action === 'start') {
                const result = await startCheckout(actor, input.feeId, input.platform, dependencies);
                return result ? json(result) : json({ error: 'Club League fee unavailable.' }, 404);
            }
            const data = await dependencies.rpc('get_native_club_league_checkout', actorArgs(actor, input.feeId));
            if (!data) return json({ error: 'Club League fee unavailable.' }, 404);
            const row = requireCheckout(data, { feeId: input.feeId, actor });
            const result = await confirmCheckout(row, dependencies);
            return json(playerReceipt(result.fee));
        } catch (error) {
            if (error?.code === '42501') return json({ error: 'Your account cannot pay this fee.' }, 403);
            if (error?.code === '40001') return json({ error: 'This fee changed. Reload your Club League entry.' }, 409);
            return json({ error: 'Checkout is temporarily unavailable. Check the fee status before retrying.' }, 503);
        }
    };
}
