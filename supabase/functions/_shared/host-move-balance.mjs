const referencePattern = /^MBAL-[a-f0-9]{48}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const reservationError = 'The saved entry balance could not be verified.';
const providerError = 'Online payments are currently unavailable for this entry. Contact the organiser.';
const nativeReturn = 'fourmpadel://events/pay-balance?reference=';

export function isEntryBalanceReference(reference) {
    return typeof reference === 'string' && referencePattern.test(reference);
}

function isMissingRoutine(error, name) {
    return ['PGRST202', '42883'].includes(error?.code)
        && new RegExp(`(?:^|[^\\w.])public\\.${name}(?:\\(|\\b)`).test(String(error?.message || ''));
}

async function optionalRpc(rpc, name, args) {
    try {
        return await rpc(name, args);
    } catch (error) {
        if (isMissingRoutine(error, name)) return null;
        throw error;
    }
}

function isCents(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

export function isEntryBalanceCheckoutUrl(value) {
    if (typeof value !== 'string' || !value.startsWith('https://checkout.paystack.com/')) return false;
    try {
        const url = new URL(value);
        return url.origin === 'https://checkout.paystack.com' && !url.username && !url.password && url.pathname !== '/';
    } catch {
        return false;
    }
}

function requireReceipt(row, expected = {}) {
    const eventId = Number(row?.eventId);
    if (!row || !Number.isSafeInteger(eventId) || eventId <= 0 || !/^[1-9]\d*$/.test(String(row.eventId))
        || typeof row.registrationId !== 'string' || !row.registrationId || typeof row.division !== 'string'
        || typeof row.eventName !== 'string' || !['due', 'pending', 'paid', 'review'].includes(row.state)
        || typeof row.isTest !== 'boolean' || typeof row.verified !== 'boolean'
        || typeof row.requiresSplit !== 'boolean' || typeof row.canPayBalance !== 'boolean'
        || ![row.priceCents, row.paidCents, row.dueCents, row.amountCents].every(value => value == null || isCents(value))
        || (row.reference != null && !isEntryBalanceReference(row.reference))
        || (row.authorizationUrl != null && !isEntryBalanceCheckoutUrl(row.authorizationUrl))
        || (row.reference && (!['native', 'web'].includes(row.platform) || !isCents(row.amountCents) || row.amountCents < 100))
        || (row.split != null && (!/^ACCT_[a-z0-9]{6,60}$/i.test(row.split.code || '')
            || !Number.isSafeInteger(row.split.providerId) || row.split.providerId <= 0
            || !isCents(row.split.retainedCents) || row.split.retainedCents >= row.amountCents))
        || (row.reference && row.requiresSplit !== (row.split != null))
        || (typeof expected.requiresSplit === 'boolean' && expected.requiresSplit !== row.requiresSplit)
        || (expected.registrationId && expected.registrationId !== row.registrationId)
        || (expected.eventId && Number(expected.eventId) !== eventId)
        || (expected.divisionId && expected.divisionId !== row.divisionId)
        || (expected.reference && expected.reference !== row.reference)
        || (expected.platform && expected.platform !== row.platform)
        || (isCents(expected.amountCents) && expected.amountCents !== row.amountCents)
        || (typeof expected.isTest === 'boolean' && expected.isTest !== row.isTest)) {
        throw new Error(reservationError);
    }
    return { ...row, eventId };
}

export async function reviewHostMoveBalance(rpc, registration, actor) {
    const row = await optionalRpc(rpc, 'review_host_division_move_balance', {
        p_registration: registration.id, p_actor: actor.id, p_email: actor.email,
        p_is_test: registration.is_test === true,
    });
    return row === null ? null : requireReceipt(row, {
        registrationId: registration.id, eventId: registration.event_id, isTest: registration.is_test === true,
    });
}

/** @param {{id: string, email: string} | null} actor */
export async function findHostMoveBalance(rpc, reference, actor = null) {
    if (!isEntryBalanceReference(reference)) return null;
    const name = actor ? 'get_host_division_move_balance_checkout' : 'get_host_division_move_balance_checkout_by_reference';
    const row = await optionalRpc(rpc, name, { p_reference: reference, ...(actor ? { p_actor: actor.id, p_email: actor.email } : {}) });
    return row === null ? null : requireReceipt(row, { reference });
}

export function hostMoveBalanceSummary(row) {
    const paymentReference = ['pending', 'review'].includes(row.state) && isEntryBalanceReference(row.reference) ? row.reference : null;
    const actionable = !paymentReference || row.initialize === true || isEntryBalanceCheckoutUrl(row.authorizationUrl);
    return {
        registrationId: row.registrationId, division: row.division, reviewedDivisionMove: true,
        ...(paymentReference ? { paymentReference } : {}),
        canPayBalance: row.canPayBalance && actionable && (
            (row.state === 'due' || row.state === 'pending') && isCents(row.dueCents) && row.dueCents >= 100
        ),
        known: isCents(row.priceCents) && isCents(row.paidCents) && isCents(row.dueCents),
        paid: row.paidCents == null ? null : row.paidCents / 100,
        price: row.priceCents == null ? null : row.priceCents / 100,
        due: row.dueCents == null ? null : row.dueCents / 100,
    };
}

export function hostMoveBalanceQuote(row, platform) {
    const balance = hostMoveBalanceSummary(row);
    const otherPlatform = row.reference && row.platform !== platform;
    return {
        quote: { ...balance, canPayBalance: balance.canPayBalance && !otherPlatform,
            eventId: row.eventId, eventName: row.eventName, total: balance.due },
        reference: row.reference ?? null,
        authorizationUrl: row.state === 'pending' && !otherPlatform ? row.authorizationUrl ?? null : null,
        ...(otherPlatform ? { message: 'This payment was started on another device or browser. Check its status before retrying.' } : {}),
    };
}

async function saveHostMoveBalanceUrl(rpc, row, nonce, checkout) {
    if (typeof nonce !== 'string' || !uuidPattern.test(nonce)) throw new Error(reservationError);
    const saved = await rpc('save_host_division_move_balance_url', { p_reference: row.reference, p_nonce: nonce, p_url: checkout });
    return requireReceipt(saved, row);
}

export async function readHostMoveBalanceQuote(row, platform, rpc) {
    const quote = hostMoveBalanceQuote(row, platform);
    if (!quote.authorizationUrl) return quote;
    const saved = await saveHostMoveBalanceUrl(rpc, row, row.nonce, quote.authorizationUrl);
    return hostMoveBalanceQuote(saved, platform);
}

export function hostMoveBalanceStagingWebOrigin(value) {
    if (typeof value !== 'string') return null;
    const input = value.trim();
    try {
        const url = new URL(input);
        const host = url.hostname.replace(/\.+$/, '');
        if (url.protocol !== 'https:' || (input !== url.origin && input !== url.origin + '/')
            || host === '4mpadel.co.za' || host.endsWith('.4mpadel.co.za')
            || ['4mpadel.vercel.app', '4madmin.vercel.app'].includes(host)) return null;
        return url.origin;
    } catch {
        return null;
    }
}

export function isStagingHostMoveBalance(row, staging) {
    return row?.isTest === true && String(row.eventId) === String(staging.eventId) && row.requiresSplit === false;
}

/** @param {{ staging?: {eventId: number | string} | null, webOrigin?: string | null }} [options] */
export async function hostMoveBalanceReturn(params, rpc, options = {}) {
    const { staging = null, webOrigin = 'https://4mpadel.co.za' } = options;
    const platform = params.get('platform') || 'native';
    const reference = params.get('reference') || params.get('trxref') || '';
    if (!isEntryBalanceReference(reference) || !['native', 'web'].includes(platform)
        || (params.get('trxref') && params.get('trxref') !== reference)) return null;
    if (platform === 'native' && !staging) return nativeReturn + reference;

    const row = await findHostMoveBalance(rpc, reference);
    if (!row || row.platform !== platform || (staging && !isStagingHostMoveBalance(row, staging))) return null;
    if (platform === 'native') return nativeReturn + reference;
    const origin = staging ? hostMoveBalanceStagingWebOrigin(webOrigin) : webOrigin;
    return origin ? `${origin}/calendar/${row.eventId}?balanceReference=${reference}` : null;
}

export async function startHostMoveBalance(review, actor, platform, acceptedTotal, dependencies) {
    const { rpc, functionOrigin, settlementMode, refundFundingConfirmed, getSecrets, readSubaccount, fetchGateway = fetch } = dependencies;
    const acceptedCents = Math.round(acceptedTotal * 100);
    if (typeof acceptedTotal !== 'number' || !isCents(acceptedCents) || acceptedCents / 100 !== acceptedTotal
        || acceptedCents < 100 || review.dueCents !== acceptedCents) {
        throw new Error('The entry balance changed. Refresh the payment review.');
    }
    if (!hostMoveBalanceSummary(review).canPayBalance) throw new Error('This entry balance needs review. Contact the organiser.');
    const row = requireReceipt(await rpc('prepare_host_division_move_balance', {
        p_registration: review.registrationId, p_actor: actor.id, p_email: actor.email,
        p_is_test: review.isTest, p_accepted_cents: acceptedCents, p_platform: platform,
        p_funding_confirmed: refundFundingConfirmed,
    }), review);
    if (row.state !== 'pending') return hostMoveBalanceQuote(row, platform);
    if (!row.reference || row.amountCents !== acceptedCents || row.payerEmail !== actor.email) throw new Error(reservationError);
    if (row.platform !== platform) return hostMoveBalanceQuote(row, platform);

    const domain = row.isTest ? 'test' : 'live';
    const { secrets } = getSecrets({ is_test: row.isTest });
    if (secrets.length !== 1 || !secrets[0]?.startsWith(`sk_${domain}_`)
        || (row.requiresSplit && (settlementMode !== domain || (!row.isTest && !refundFundingConfirmed)))) throw new Error(providerError);
    if (row.authorizationUrl || row.initialize !== true) return readHostMoveBalanceQuote(row, platform, rpc);

    if (row.split) {
        const account = await readSubaccount({ code: row.split.code, domain, secret: secrets[0], requireVerified: true, fetchGateway });
        if (account.providerId !== row.split.providerId) throw new Error(providerError);
    }
    const begin = await rpc('begin_host_division_move_balance', { p_reference: row.reference, p_actor: actor.id,
        p_email: actor.email, p_funding_confirmed: refundFundingConfirmed });
    const awaitingVerification = { ...row, initialize: false, canPayBalance: false };
    if (begin === null) return hostMoveBalanceQuote(awaitingVerification, platform);
    if (typeof begin.nonce !== 'string' || !uuidPattern.test(begin.nonce)) throw new Error(reservationError);

    const callback = new URL('/functions/v1/native-entry-balance/return', functionOrigin);
    if (row.platform === 'web') callback.searchParams.set('platform', 'web');
    const body = {
        email: row.payerEmail, reference: row.reference, amount: row.amountCents, currency: 'ZAR',
        metadata: { source: 'native_entry_balance', host_move_balance: true, user_id: actor.id,
            registration_id: row.registrationId, event_id: row.eventId, nonce: begin.nonce },
        callback_url: callback.toString(), channels: ['card', 'eft', 'bank_transfer', 'apple_pay'],
        ...(row.split ? { subaccount: row.split.code, bearer: 'subaccount',
            ...(row.split.retainedCents > 0 ? { transaction_charge: row.split.retainedCents } : {}) } : {}),
    };

    // A timeout can follow acceptance. Keep the same claim and reference for verification.
    let checkout;
    try {
        const response = await fetchGateway('https://api.paystack.co/transaction/initialize', {
            method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${secrets[0]}`, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(15000), body: JSON.stringify(body),
        });
        const result = await response.json();
        if (response.ok && result?.status === true && result?.data?.reference === row.reference) checkout = result.data.authorization_url;
    } catch {
        return hostMoveBalanceQuote(awaitingVerification, platform);
    }
    if (!isEntryBalanceCheckoutUrl(checkout)) return hostMoveBalanceQuote(awaitingVerification, platform);
    const saved = await saveHostMoveBalanceUrl(rpc, row, begin.nonce, checkout);
    return hostMoveBalanceQuote(saved, platform);
}

export async function confirmHostMoveBalance(row, { rpc, getSecrets, verifyGateway, assertBinding, parseMetadata }) {
    if (!row.reference) throw new Error(reservationError);
    if (row.verified && (row.state === 'paid' || row.state === 'review')) return row;
    const binding = { reference: row.reference, amount: row.amountCents / 100, currency: 'ZAR', is_test: row.isTest };
    const { secrets } = getSecrets(binding);
    const domain = row.isTest ? 'test' : 'live';
    if (secrets.length !== 1 || !secrets[0]?.startsWith(`sk_${domain}_`)) throw new Error(providerError);
    const verification = await verifyGateway(row.reference, secrets);
    if (!verification.ok) return null;
    const gateway = verification.data;
    assertBinding(binding, gateway);
    const metadata = parseMetadata(gateway.metadata);
    if (String(metadata?.event_id) !== String(row.eventId)) throw new Error('The verified payment does not match the event.');
    const settled = requireReceipt(await rpc('confirm_host_division_move_balance', {
        p_reference: row.reference,
        p_gateway: {
            id: gateway.id, reference: gateway.reference, status: gateway.status, amount: gateway.amount, domain: gateway.domain,
            currency: gateway.currency,
            ...(gateway.split !== undefined ? { split: gateway.split } : {}),
            ...(gateway.subaccount !== undefined ? { subaccount: gateway.subaccount } : {}),
            ...(gateway.subaccount_code !== undefined ? { subaccount_code: gateway.subaccount_code } : {}),
            ...(gateway.fees_split !== undefined ? { fees_split: gateway.fees_split } : {}),
            customer: { email: gateway.customer?.email },
            metadata: { source: metadata.source, host_move_balance: metadata.host_move_balance,
                registration_id: metadata.registration_id, user_id: metadata.user_id, event_id: metadata.event_id, nonce: metadata.nonce },
        },
    }), row);
    if (settled.amountCents !== row.amountCents || !['paid', 'review'].includes(settled.state)
        || (settled.state === 'paid' && !settled.verified)) throw new Error(reservationError);
    return settled;
}
