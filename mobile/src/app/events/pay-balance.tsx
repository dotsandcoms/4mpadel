import { recordAnalyticsCheckout, trackConfirmedPurchase, trackEvent } from '@/lib/analytics';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { supabase } from '@/lib/supabase';
import { homeFeedCache } from '@/lib/home-feed-cache';
import { formatMoney } from '@/lib/event-rules';
import { isPaidStagingCheckoutEvent } from '@/lib/paid-staging-checkout-config';
import { loadingBlue, lightBrand as brand } from '@/theme/tokens';
import { canPayReviewedDivisionBalance, checkedEntryBalanceQuote, checkedEntryBalanceSummary, entryBalanceCheckoutUrl, entryBalanceReference,
  verifiedEntryBalanceUrl, type EntryBalanceQuote } from '@/lib/entry-balance-contract';

const statusOnlyMessage = 'Your payment attempt was saved. Check its status before paying again.';

export default function EntryBalanceScreen() {
  const params = useLocalSearchParams<{ registrationId?: string; reference?: string }>();
  return <EntryBalanceContent key={`${params.registrationId ?? ''}:${params.reference ?? ''}`} params={params} />;
}

function EntryBalanceContent({ params }: { params: { registrationId?: string; reference?: string } }) {
  const router = useRouter();
  const [quote, setQuote] = useState<EntryBalanceQuote | null>(null);
  const [reference, setReference] = useState(params.reference || '');
  const [checkoutUrl, setCheckoutUrl] = useState('');
  const [statusOnly, setStatusOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [complete, setComplete] = useState<{ eventId: number; balance: { due: number; division: string } } | null>(null);
  const lock = useRef(false);
  const actorId = useRef<string | null>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const checkActor = async () => {
    const { data, error } = await supabase.auth.getSession();
    const current = data.session?.user?.id;
    if (!active.current || error || !current || (actorId.current && actorId.current !== current)) throw new Error('The signed-in account changed. Reopen your entry.');
    actorId.current = current;
  };
  const call = async (action: string, extra: Record<string, unknown> = {}) => {
    await checkActor();
    const { data, error } = await supabase.functions.invoke('native-entry-balance', { body: { action, registrationId: params.registrationId, reference: reference || params.reference || undefined, ...extra } });
    await checkActor();
    if (error) { let detail; try { detail = await error.context?.json(); } catch {} throw new Error(detail?.error || 'Could not reach the payment service. Please retry.'); }
    if (!data || data.error) throw new Error(data?.error || 'Could not verify the entry balance. Please retry.');
    return data;
  };
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage('');
    try { await fn(); } catch (e) { if (active.current) { void trackEvent('action_error', { feature: 'entry_balance' }); setMessage(e instanceof Error ? e.message : 'Please try again.'); } }
    finally { lock.current = false; if (active.current) setBusy(false); }
  };
  const verify = async (ref = reference || params.reference, reviewed = quote) => {
    if (!ref) return;
    if (!entryBalanceReference(ref)) throw new Error('Invalid entry balance payment reference.');
    const result = await call('confirm', { reference: ref, ...(reviewed && { eventId: reviewed.eventId }) });
    if (result.paid === true) {
      const [balance] = checkedEntryBalanceSummary({ balances: [result.balance] });
      if (!Number.isSafeInteger(result.eventId) || result.eventId <= 0 || (reviewed && result.eventId !== reviewed.eventId)
          || ((params.registrationId || reviewed?.registrationId) && balance.registrationId !== (params.registrationId || reviewed?.registrationId))
          || typeof balance.division !== 'string' || typeof balance.due !== 'number' || !Number.isFinite(balance.due)) {
        throw new Error('The verified payment did not match this entry. Reopen the event to check its status.');
      }
      if (!isPaidStagingCheckoutEvent(result.eventId)) void trackConfirmedPurchase(ref, 'entry_balance');
      homeFeedCache.invalidate(['payments', 'schedule']);
      setComplete({ eventId: result.eventId, balance: { due: balance.due, division: balance.division } });
    }
    else {
      if (result.needsReview === true) {
        setStatusOnly(true); setCheckoutUrl('');
        homeFeedCache.invalidate(['payments', 'schedule']);
      }
      const eventId = reviewed?.eventId ?? result.eventId;
      if (Number.isSafeInteger(eventId) && !isPaidStagingCheckoutEvent(eventId)) {
        void trackEvent('checkout_outcome', { item_category: 'entry_balance', status: 'unconfirmed' });
      }
      setMessage(result.message || 'Payment is still processing. Check again shortly.');
    }
  };
  const load = () => run(async () => {
    if (params.reference) { setReference(params.reference); await verify(params.reference); return; }
    const result = await call('quote');
    if (result.reference && !entryBalanceReference(result.reference)) throw new Error('The saved payment reference could not be verified.');
    const reviewed = checkedEntryBalanceQuote(result.quote, params.registrationId);
    if (reviewed.paymentReference && result.reference !== reviewed.paymentReference) throw new Error('The saved payment did not match this entry. Reopen the review.');
    setQuote(reviewed);
    setReference(result.reference || '');
    if (reviewed.reviewedDivisionMove) {
      const target = entryBalanceCheckoutUrl(result.authorizationUrl);
      const held = !!result.reference && (!canPayReviewedDivisionBalance(reviewed) || (!!result.authorizationUrl && !target));
      setStatusOnly(held);
      if (held) { setMessage(result.message || statusOnlyMessage); return; }
      setCheckoutUrl(target || '');
    } else setCheckoutUrl(result.authorizationUrl ? verifiedEntryBalanceUrl(result.authorizationUrl) : '');
    if (result.reference) await verify(result.reference, reviewed);
  });
  useEffect(() => { void load(); }, [params.registrationId, params.reference]);
  useEffect(() => {
    const listener = Linking.addEventListener('url', ({ url }) => {
      if (/^fourmpadel:\/\/events\/pay-balance\?reference=MBAL-[a-f0-9]{48}$/.test(url) && Platform.OS === 'ios') void WebBrowser.dismissBrowser().catch(() => {});
    });
    return () => listener.remove();
  }, []);
  const pay = () => run(async () => {
    if (statusOnly || !quote || !quote.known || quote.total == null || quote.total <= 0 || (params.registrationId && quote.registrationId !== params.registrationId)
        || (quote.reviewedDivisionMove && !canPayReviewedDivisionBalance(quote))) throw new Error('Review the current entry balance before paying.');
    await checkActor();
    let ref = reference, url = checkoutUrl;
    if (!url || quote.reviewedDivisionMove) {
      const result = await call('checkout', { acceptedTotal: quote.total, eventId: quote.eventId });
      const accepted = checkedEntryBalanceQuote(result.quote, quote.registrationId, quote.eventId);
      if (!entryBalanceReference(result.reference) || accepted.total !== quote.total
          || (ref && result.reference !== ref) || (accepted.paymentReference && result.reference !== accepted.paymentReference)
          || (quote.reviewedDivisionMove && (!accepted.reviewedDivisionMove || accepted.paid !== quote.paid
            || accepted.price !== quote.price || accepted.division !== quote.division))) {
        throw new Error('Checkout does not match the reviewed balance. Check payment status before trying again.');
      }
      ref = result.reference;
      const target = entryBalanceCheckoutUrl(result.authorizationUrl);
      if (accepted.reviewedDivisionMove && (!target || !canPayReviewedDivisionBalance(accepted))) {
        setQuote(accepted); setReference(ref); setCheckoutUrl(''); setStatusOnly(true);
        setMessage(result.authorizationUrl && !target ? `Invalid payment destination. ${statusOnlyMessage}` : result.message || statusOnlyMessage);
        return;
      }
      url = target || verifiedEntryBalanceUrl(result.authorizationUrl);
      if (!isPaidStagingCheckoutEvent(quote.eventId)) void recordAnalyticsCheckout(ref, 'entry_balance', quote.total);
      setQuote(accepted); setReference(ref); setCheckoutUrl(url);
    }
    if (!entryBalanceReference(ref)) throw new Error('The saved payment reference could not be verified.');
    if (!active.current) return;
    await WebBrowser.openBrowserAsync(verifiedEntryBalanceUrl(url));
    await verify(ref);
  });
  const button = (label: string, onPress: () => void, secondary = false) => <Pressable accessibilityRole="button" disabled={busy} onPress={onPress} style={{ minHeight: 52, borderRadius: 14, padding: 16, backgroundColor: secondary ? brand.elevated : brand.accent, borderWidth: secondary ? 1 : 0, borderColor: brand.edge, opacity: busy ? 0.5 : 1, alignItems: 'center' }}><Text style={{ color: secondary ? brand.premium : '#FFFFFF', fontWeight: '600' }}>{label}</Text></Pressable>;
  return <View style={{ flex: 1, backgroundColor: brand.page }}>
    <Stack.Screen options={{ title: 'Entry balance', headerShown: true }} />
    <ScrollView contentContainerStyle={{ padding: 24, gap: 20, paddingBottom: 48 }}>
      {complete ? <>
        <Text accessibilityRole="header" style={{ color: brand.premium, fontSize: 25, fontWeight: '700' }}>Payment received</Text>
        <Text style={{ color: brand.muted }}>{complete.balance.due > 0 ? `The price changed again. Your remaining balance is ${formatMoney(complete.balance.due)}.` : `Your entry in ${complete.balance.division} is paid in full.`}</Text>
        {button('View my entry', () => router.replace({ pathname: '/events/[id]', params: { id: String(complete.eventId) } }))}
      </> : <>
        <Text accessibilityRole="header" style={{ color: brand.premium, fontSize: 25, fontWeight: '700' }}>Your entry balance</Text>
        {quote && <View style={{ backgroundColor: brand.elevated, borderRadius: 18, padding: 20, gap: 16 }}>
          <Text style={{ color: brand.premium, fontWeight: '600', fontSize: 18 }}>{quote.eventName}</Text>
          {quote.paid != null && <Text style={{ color: brand.muted }}>Already paid · {formatMoney(quote.paid)}</Text>}
          {quote.price != null && <Text style={{ color: brand.premium }}>Current entry price · {formatMoney(quote.price)}</Text>}
          {quote.total != null && <Text style={{ color: brand.premium, fontWeight: '700', fontSize: 24 }}>Amount due: {formatMoney(quote.total)}</Text>}

        </View>}
        {!!message && <Text accessibilityRole="alert" style={{ color: brand.muted, lineHeight: 22 }}>{message}</Text>}
        {busy && <ActivityIndicator color={loadingBlue} />}
        {quote?.reviewedDivisionMove && !reference && !canPayReviewedDivisionBalance(quote) && <Text style={{ color: brand.muted }}>Contact the organiser to review the balance for this division move.</Text>}
        {!statusOnly && quote?.known && quote.total != null && quote.total > 0 && (!quote.reviewedDivisionMove || canPayReviewedDivisionBalance(quote)) && button(reference ? 'Resume payment' : `Pay balance · ${formatMoney(quote.total)}`, () => void pay())}
        {!!reference && button('Check payment status', () => void run(() => verify()), true)}
        {!quote && !reference && !busy && button('Retry', () => void load(), true)}
        {button('Back to event', () => quote?.eventId
          ? router.replace({ pathname: '/events/[id]', params: { id: String(quote.eventId) } })
          : router.canGoBack() ? router.back() : router.replace('/calendar'), true)}
      </>}
    </ScrollView>
  </View>;
}
