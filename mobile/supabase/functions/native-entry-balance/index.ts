import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { entryBalance } from './balance.ts';
import { assertPaystackPayment, parseMetadata, requiresOrganisationPaystack, resolvePaystackVerifySecrets, verifyPaystackReference } from '../paystack-refund/paystack.ts';
import { readPaystackSubaccount } from '../_shared/paystack-subaccount.mjs';
import { paidStagingCheckout, stagingCheckoutContact } from '../native-event-checkout/staging-checkout.mjs';
import {
  confirmHostMoveBalance, findHostMoveBalance, hostMoveBalanceReturn, hostMoveBalanceSummary, hostMoveBalanceStagingWebOrigin,
  isStagingHostMoveBalance,
  isEntryBalanceCheckoutUrl, isEntryBalanceReference, readHostMoveBalanceQuote, reviewHostMoveBalance, startHostMoveBalance,
} from '../_shared/host-move-balance.mjs';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const checked = async (q: any) => { const { data, error } = await q; if (error) throw error; return data; };
const fail = (s: string): never => { throw new Error(s); };
const norm = (s: unknown) => String(s || '').trim().toLowerCase();
const pendingMessage = 'Payment is not confirmed yet. Your saved payment can be resumed.';
const organiserCheckoutError = 'This balance needs the organiser’s secure checkout. Contact the organiser before making a payment.';
type OwnedRegistration = { id: string; event_id: number; is_test?: boolean };

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  let staging;
  try {
    staging = paidStagingCheckout((name: string) => Deno.env.get(name));
  } catch {
    return json({ error: 'The test balance checkout is unavailable.' }, 503);
  }
  const webOrigin = staging ? hostMoveBalanceStagingWebOrigin(Deno.env.get('FOURM_PAID_STAGING_WEB_ORIGIN')) : 'https://4mpadel.co.za';
  const url = Deno.env.get('SUPABASE_URL')!;
  const adminClient = () => createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const requestUrl = new URL(req.url);
  if (req.method === 'GET' && requestUrl.pathname.endsWith('/native-entry-balance/return')) {
    try {
      const location = await hostMoveBalanceReturn(requestUrl.searchParams,
        (name: string, args: Record<string, unknown>) => checked(adminClient().rpc(name, args)), { staging, webOrigin });
      if (!location) return json({ error: 'Invalid return.' }, 400);
      return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
    } catch {
      return json({ error: 'Could not open your payment status. Return to the event and check again.' }, 503);
    }
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const client = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user?.email) return json({ error: 'Sign in to view your entry balance.' }, 401);
    const input = await req.json(), email = norm(user.email);
    if (!['summary', 'quote', 'checkout', 'confirm'].includes(input.action)) fail('Invalid balance action.');
    const platform = input.platform === undefined ? 'native' : input.platform;
    if (platform !== 'native' && platform !== 'web') fail('Invalid payment platform.');
    const admin = adminClient();
    const rpc = (name: string, args: Record<string, unknown>) => checked(admin.rpc(name, args));
    const actor = { id: user.id, email };
    if (staging && (actor.id !== staging.payerId || (input.eventId != null && String(input.eventId) !== String(staging.eventId)))) {
      return json({ error: 'This balance is outside the enrolled rehearsal.' }, 403);
    }
    const balanceSecrets = staging ? () => ({ secrets: [staging.secret] }) : resolvePaystackVerifySecrets;
    const assertBalanceScope = (row: NonNullable<Awaited<ReturnType<typeof reviewHostMoveBalance>>>) => {
      if (staging && (!isStagingHostMoveBalance(row, staging) || row.payerEmail !== email)) {
        fail('This balance is outside the enrolled rehearsal.');
      }
    };
    const settlementMode = Deno.env.get('PAYSTACK_ORGANISATION_SETTLEMENT_MODE') || 'live';
    const refundFundingConfirmed = Deno.env.get('PAYSTACK_ORGANISATION_REFUND_FUNDING') === 'confirmed';
    const paymentAvailability = (row: NonNullable<Awaited<ReturnType<typeof reviewHostMoveBalance>>>) => {
      assertBalanceScope(row);
      const domain = row.isTest ? 'test' : 'live';
      const { secrets } = balanceSecrets({ is_test: row.isTest });
      const available = (platform !== 'web' || Boolean(webOrigin)) && (!row.requiresSplit || (settlementMode === domain && (row.isTest || refundFundingConfirmed)))
        && secrets.length === 1 && secrets[0].startsWith(`sk_${domain}_`);
      return available ? row : { ...row, canPayBalance: false, authorizationUrl: null, initialize: false };
    };

    let saved: any = null;
    if (input.action !== 'summary' && input.reference) {
      if (!isEntryBalanceReference(input.reference)) fail('Invalid payment reference.');
      const claim = await findHostMoveBalance(rpc, input.reference, actor);
      if (claim) {
        assertBalanceScope(claim);
        if (input.registrationId && claim.registrationId !== input.registrationId) fail('This payment does not match the entry.');
        if (input.eventId !== undefined && String(input.eventId) !== String(claim.eventId)) fail('This payment does not match the event.');
        if (input.action === 'confirm') {
          const settled = await confirmHostMoveBalance(claim, {
            rpc, getSecrets: balanceSecrets, verifyGateway: verifyPaystackReference,
            assertBinding: assertPaystackPayment, parseMetadata,
          });
          if (!settled) return json({ pending: true, message: pendingMessage });
          const balance = hostMoveBalanceSummary(settled);
          if (settled.state === 'review') {
            return json({ paid: false, needsReview: true, verified: settled.verified, eventId: settled.eventId, balance,
              message: 'This payment needs review. Contact the organiser with your payment reference before paying again.' });
          }
          return json({ paid: true, eventId: settled.eventId, balance });
        }
        if (input.action === 'quote') return json(await readHostMoveBalanceQuote(paymentAvailability(claim), platform, rpc));
        // Reload the reviewed registration before resuming checkout. The saved
        // gateway reference alone does not authorize releasing its URL.
        if (input.action === 'checkout') input.registrationId = claim.registrationId;
      } else {
        if (platform === 'web' || staging) fail('This payment does not belong to your account.');
        saved = await checked(admin.from('payments').select('*').eq('reference', input.reference).maybeSingle());
        if (!saved || saved.metadata?.source !== 'native_entry_balance' || saved.metadata?.host_move_balance === true
            || saved.metadata?.user_id !== user.id) fail('This payment does not belong to your account.');
      }
    }

    const reg = input.action === 'summary' ? null : await checked(admin.from('event_registrations').select('*').eq('id', saved?.metadata.registration_id || input.registrationId).maybeSingle());
    if (input.action !== 'summary' && (!reg || norm(reg.email) !== email)) fail('Entry not found for your account.');
    if (reg && input.eventId !== undefined && String(input.eventId) !== String(reg.event_id)) fail('This entry does not match the event.');
    const eventId = reg?.event_id || Number(input.eventId);
    const event = await checked(admin.from('calendar').select('*').eq('id', eventId).maybeSingle());
    if (!event) fail('Event not found.');
    if (staging && (String(event.id) !== String(staging.eventId) || !stagingCheckoutContact(event)?.(email)
        || (reg && reg.is_test !== true))) fail('This balance is outside the enrolled rehearsal.');

    if (reg && input.action !== 'confirm') {
      const review = await reviewHostMoveBalance(rpc, reg, actor);
      if (review) {
        const available = paymentAvailability(review);
        if (input.action === 'quote') return json(await readHostMoveBalanceQuote(available, platform, rpc));
        const receipt = await startHostMoveBalance(available, actor, platform, input.acceptedTotal, {
          rpc, functionOrigin: url, settlementMode, refundFundingConfirmed,
          getSecrets: balanceSecrets, readSubaccount: readPaystackSubaccount,
        });
        return json(receipt);
      }
    }
    if ((platform === 'web' || staging) && input.action !== 'summary') fail('A reviewed balance is unavailable for this entry.');

    let summaries = null;
    if (input.action === 'summary') {
      const registrations: OwnedRegistration[] = await checked(admin.from('event_registrations').select('*')
        .eq('event_id', eventId).ilike('email', email.replace(/[\\%_]/g, '\\$&')).neq('status', 'withdrawn'));
      summaries = await Promise.all(registrations.map(async registration => {
        const review = await reviewHostMoveBalance(rpc, registration, actor);
        return { registration, reviewedBalance: review ? hostMoveBalanceSummary(paymentAvailability(review)) : null };
      }));
      if (summaries.every(summary => summary.reviewedBalance)) {
        return json({ balances: summaries.map(summary => summary.reviewedBalance) });
      }
    }
    const [divisions, payments] = await Promise.all([
      checked(admin.from('tournament_divisions').select('*').eq('event_id', eventId)),
      checked(admin.from('payments').select('*').eq('event_id', eventId)),
    ]);
    const divisionFor = (r: any) => divisions.find((d: any) => r.division_id ? d.id === r.division_id : d.name === r.division);
    const balanceFor = (r: any) => entryBalance(event, divisionFor(r), r, payments);
    if (summaries) return json({ balances: summaries.map(({ registration, reviewedBalance }) => reviewedBalance ?? balanceFor(registration)) });
    const secret = Deno.env.get('PAYSTACK_SECRET_KEY');
    const gateway = async (path: string, body?: any) => {
      if (!secret?.startsWith('sk_live_')) fail('Payments are unavailable.');
      const response = await fetch(`https://api.paystack.co/transaction/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
      const data = await response.json(); if (!response.ok || !data.status) fail('Could not reach the payment provider. Check payment status before trying again.'); return data.data;
    };
    if (input.action === 'confirm') {
      if (!saved) fail('Saved payment not found.');
      const verified = await gateway(`verify/${encodeURIComponent(saved.reference)}`);
      if (verified.status !== 'success') return json({ pending: true, message: pendingMessage });
      const meta = typeof verified.metadata === 'string' ? JSON.parse(verified.metadata) : verified.metadata;
      if (verified.reference !== saved.reference || verified.currency !== 'ZAR' || verified.domain !== 'live' || verified.amount !== Math.round(Number(saved.amount) * 100) || norm(verified.customer?.email) !== email || meta?.user_id !== user.id || meta?.registration_id !== reg.id) fail('Payment verification did not match this entry.');
      await checked(admin.from('payments').update({ status: 'success', metadata: { ...saved.metadata, verified_balance: true } }).eq('id', saved.id));
      const freshPayments = payments.filter((p: any) => p.id !== saved.id).concat({ ...saved, status: 'success', metadata: { ...saved.metadata, verified_balance: true } });
      const balance = entryBalance(event, divisionFor(reg), reg, freshPayments);
      return json({ paid: true, eventId, balance });
    }
    if (!event.is_manual || event.event_status === 'cancelled' || reg.status === 'withdrawn') fail('This entry is not available for payment.');
    await checked(admin.rpc('assert_event_registration_payments_open', { p_rows: [{ event_id: eventId, division_id: reg.division_id, division: reg.division }] }));
    const balance = balanceFor(reg);
    if (balance.reviewedDivisionMove) fail('The reviewed balance needs to be checked before you pay.');
    const due = balance.due ?? fail('The original entry payment needs reconciliation. Contact the organiser; do not pay the full entry fee again.');
    const quote = { ...balance, eventId, eventName: event.event_name, total: due };
    const pending = payments.find((p: any) => p.metadata?.source === 'native_entry_balance' && p.metadata?.host_move_balance !== true && p.metadata?.registration_id === reg.id && p.metadata?.user_id === user.id && p.status === 'processing');
    const routed = event.paystack_subaccount_checkout === true || payments.some((payment: { metadata: unknown }) => requiresOrganisationPaystack(payment.metadata));
    if (input.action === 'checkout' && (routed || reg.is_test === true)) fail(organiserCheckoutError);
    if (pending && !routed && (input.action === 'quote' || pending.metadata.authorization_url)) return json({ quote: pending.metadata.quote, reference: pending.reference, authorizationUrl: pending.metadata.authorization_url || null });
    if (input.action === 'quote') return json({ quote });
    if (!['platform', undefined, null].includes(event.payment_method) || event.allow_payments === false) fail('This event accepts payment through the organiser.');
    if (reg.payment_status !== 'paid') fail('Complete your original entry checkout before paying an adjustment.');
    if (!Number.isFinite(due) || due <= 0) fail('Your entry has no outstanding balance.');
    if (due < 1) fail('Your outstanding balance is below Paystack’s R1.00 minimum payment. It remains outstanding; you have not been charged. Contact the organiser to settle this small balance.');
    if (Number(input.acceptedTotal) !== due || (pending && Number(pending.amount) !== due)) fail('The entry balance changed. Refresh the payment review.');
    // Keep an in-progress checkout resumable, but never recycle the reference of
    // an abandoned or failed attempt. Paystack and payments.reference both treat
    // that reference as already used.
    const reference = pending?.reference || 'MBAL-' + Array.from(crypto.getRandomValues(new Uint8Array(24))).map(v => v.toString(16).padStart(2, '0')).join('');
    const profile = await checked(admin.from('players').select('id').ilike('email', email.replace(/[\\%_]/g, '\\$&')).maybeSingle());
    const metadata = { source: 'native_entry_balance', user_id: user.id, registrant_email: email, registration_id: reg.id, event_id: eventId, event_name: event.event_name, division: reg.division, quote,
      covers: [{ type: 'entry', email, division: reg.division }], division_entry_fees: { [reg.division]: due } };
    if (!pending) {
      const created = await checked(admin.from('payments').insert({ reference, player_id: profile?.id || null, event_id: eventId, amount: due, currency: 'ZAR', status: 'processing', payment_type: 'event_entry_fee', payment_method: 'paystack', is_test: false, metadata }).select('metadata').maybeSingle());
      if (!created || requiresOrganisationPaystack(created.metadata)) fail(organiserCheckoutError);
    }
    const result = await gateway('initialize', { reference, email, amount: Math.round(due * 100), currency: 'ZAR', metadata, callback_url: `${url}/functions/v1/native-entry-balance/return` });
    if (!isEntryBalanceCheckoutUrl(result.authorization_url)) fail('Invalid checkout address.');
    await checked(admin.from('payments').update({ metadata: { ...metadata, authorization_url: result.authorization_url } }).eq('reference', reference));
    return json({ quote, reference, authorizationUrl: result.authorization_url });
  } catch (error) { return json({ error: error instanceof Error ? error.message : 'Please retry this payment or contact the organiser if it keeps failing.' }, 400); }
});
