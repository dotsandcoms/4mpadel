import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { clubRegistrationActions, clubRegistrationStatus, findClubRegistrationPartners, readMyClubRegistration,
  readPublicClubRegistration, saveClubRegistration, type ClubRegistration, type ClubRegistrationAction,
  type ClubRegistrationPlayer, type ClubRegistrationReceipt } from '@/lib/club-league-registration';
import { supabase } from '@/lib/supabase';
import { lightBrand as brand, loadingBlue } from '@/theme/tokens';
import { ActionButton } from './event-ui';
import { ClubLeagueFeeCard } from './club-league-fee-card';
import { EventText as Text } from './website-ui';

type SignupScope = { eventId: string; actor: string | null; controller: AbortController };
type Lookup = { scope: SignupScope; state: 'failed' }
  | { scope: SignupScope; state: 'ready'; registration: ClubRegistration | null; receipt: ClubRegistrationReceipt | null };

export function ClubLeagueRegistration({ eventId, refreshKey }: { eventId: string; refreshKey?: number }) {
  const router = useRouter();
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [attempt, setAttempt] = useState(0);
  const active = useRef<SignupScope | null>(null);
  const isCurrent = useCallback((scope: SignupScope) => active.current === scope && !scope.controller.signal.aborted, []);

  useFocusEffect(useCallback(() => {
    let focused = true, observed = false;
    const update = (actor: string | null) => {
      if (!focused) return;
      if (observed && active.current?.actor === actor) return;
      observed = true;
      active.current?.controller.abort();
      const scope = { eventId, actor, controller: new AbortController() };
      active.current = scope;
      setLookup(null);
      // Start API work outside the Supabase auth callback.
      void Promise.resolve().then(async () => {
        const { signal } = scope.controller;
        const registration = await readPublicClubRegistration(supabase, eventId, signal);
        if (!isCurrent(scope)) return;
        const receipt = actor && registration ? await readMyClubRegistration(supabase, eventId, actor, signal) : null;
        if (receipt && (receipt.eventId !== eventId || receipt.round !== registration?.round)) {
          throw new Error('Your Club League round changed.');
        }
        if (isCurrent(scope)) setLookup({ scope, state: 'ready', registration, receipt });
      }).catch(() => {
        if (isCurrent(scope)) setLookup({ scope, state: 'failed' });
      });
    };
    const failAuth = () => {
      if (!focused || observed) return;
      const scope = { eventId, actor: null, controller: new AbortController() };
      active.current = scope;
      setLookup({ scope, state: 'failed' });
    };
    const { data } = supabase.auth.onAuthStateChange((_event, session) => update(session?.user.id ?? null));
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!focused || observed) return;
      if (error) failAuth();
      else update(data.session?.user.id ?? null);
    }).catch(failAuth);
    return () => {
      focused = false;
      active.current?.controller.abort();
      active.current = null;
      setLookup(null);
      data.subscription.unsubscribe();
    };
  }, [eventId, attempt, refreshKey, isCurrent]));

  const reload = () => {
    active.current?.controller.abort();
    setLookup(null);
    setAttempt(value => value + 1);
  };
  const current = lookup?.scope.eventId === eventId && isCurrent(lookup.scope) ? lookup : null;
  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.heading}>Club League registration</Text>
    {!current ? <ActivityIndicator accessibilityLabel="Checking Club League registration" color={loadingBlue} />
      : current.state === 'failed' ? <>
        <Text accessibilityRole="alert" style={styles.error}>Could not check Club League registration.</Text>
        <ActionButton label="Try again" secondary onPress={reload} />
      </> : !current.registration ? <Text style={styles.detail}>Contact the organiser about entries.</Text>
      : <>
        <Text style={styles.detail}>{current.registration.entrySize === 2 ? 'Doubles' : 'Singles'} · Round {current.registration.round}</Text>
        {!current.scope.actor ? <>
          {!current.registration.open && <Text style={styles.detail}>Registration is closed.</Text>}
          <ActionButton label={current.registration.open ? 'Sign in to enter' : 'Sign in to view your entry'}
            onPress={() => router.push('/(auth)/sign-in')} />
        </> : !current.receipt ? <Text style={styles.detail}>An eligible 4M player profile is required to enter.</Text>
          : <ClubSignupRequest registration={current.registration} receipt={current.receipt} actor={current.scope.actor}
            scopeSignal={current.scope.controller.signal} onReload={reload} onSaved={receipt => {
              if (isCurrent(current.scope)) setLookup({ ...current, receipt });
            }} />}
      </>}
    {current?.state === 'ready' && current.scope.actor && <ClubLeagueFeeCard key={`${eventId}:${current.scope.actor}`}
      eventId={eventId} actorId={current.scope.actor} refreshKey={refreshKey} />}
  </View>;
}

type Review = { action: 'request'; partner: ClubRegistrationPlayer | null } | { action: 'withdraw' } | { action: 'decline' };

function ClubSignupRequest({ registration, receipt, actor, scopeSignal, onReload, onSaved }: {
  registration: ClubRegistration; receipt: ClubRegistrationReceipt; actor: string; scopeSignal: AbortSignal;
  onReload: () => void; onSaved: (receipt: ClubRegistrationReceipt) => void;
}) {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<ClubRegistrationPlayer[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState('');
  const searchRequest = useRef<AbortController | null>(null);
  const write = useRef(false);
  useEffect(() => () => searchRequest.current?.abort(), []);

  const actions = clubRegistrationActions(receipt, registration);
  const status = clubRegistrationStatus(receipt, registration);
  const canRequest = actions.includes('request');
  const doubles = registration.entrySize === 2;
  const partner = receipt.request?.players.find(player => player.id !== receipt.playerId);
  const sharesName = (player: ClubRegistrationPlayer) => results?.some(other => other.id !== player.id
    && other.name.toLowerCase() === player.name.toLowerCase());

  const editSearch = (value: string) => {
    searchRequest.current?.abort();
    searchRequest.current = null;
    setSearch(value);
    setResults(null);
    setSearching(false);
    setSearchError('');
  };
  const findPartner = async () => {
    const query = search.trim();
    if (scopeSignal.aborted || !canRequest || !doubles || query.length < 2 || searching || write.current) return;
    const controller = new AbortController();
    searchRequest.current?.abort();
    searchRequest.current = controller;
    const abort = () => controller.abort();
    scopeSignal.addEventListener('abort', abort, { once: true });
    setSearching(true);
    setResults(null);
    setSearchError('');
    try {
      const players = await findClubRegistrationPartners(supabase, registration, actor, query, controller.signal);
      if (!controller.signal.aborted) setResults(players.filter(player => player.id !== receipt.playerId));
    } catch {
      if (!controller.signal.aborted) setSearchError('Could not find partners. Try again.');
    } finally {
      scopeSignal.removeEventListener('abort', abort);
      if (!controller.signal.aborted) setSearching(false);
    }
  };
  const submit = async (action: ClubRegistrationAction, selected?: ClubRegistrationPlayer | null) => {
    if (scopeSignal.aborted || write.current || writeError || !actions.includes(action)) return;
    if (selected && (action !== 'request' || !doubles || !results?.some(person => person.id === selected.id))) return;
    searchRequest.current?.abort();
    write.current = true;
    setBusy(true);
    try {
      const saved = await saveClubRegistration(supabase, registration, receipt, actor, action, selected?.id ?? null, scopeSignal);
      if (scopeSignal.aborted) return;
      editSearch('');
      setReview(null);
      onSaved(saved);
    } catch (failure) {
      if (!scopeSignal.aborted) setWriteError(failure instanceof Error ? failure.message : 'Could not save your Club League request.');
    } finally {
      write.current = false;
      if (!scopeSignal.aborted) setBusy(false);
    }
  };

  return <>
    {!!status && <View accessibilityLiveRegion="polite" style={styles.status}>
      <Text style={styles.name}>{status}</Text>
      {partner && <Text style={styles.detail}>{partner.name}</Text>}
    </View>}
    {writeError ? <>
      <Text accessibilityRole="alert" style={styles.error}>{writeError}</Text>
      <ActionButton label="Reload your request" secondary onPress={onReload} />
    </> : review ? <>
      <Text accessibilityRole="header" style={styles.name}>{review.action === 'withdraw' ? 'Withdraw this request?'
        : review.action === 'decline' ? 'Decline this invitation?'
          : review.partner ? 'Review doubles invitation' : 'Enter without a partner?'}</Text>
      {review.action === 'request' && (review.partner ? <>
        <Text style={styles.name}>{review.partner.name}</Text>
        {sharesName(review.partner) && <Text style={styles.detail}>{`4M player ${review.partner.id}`}</Text>}
        <Text style={styles.detail}>Your partner must accept before the organiser can review the entry.</Text>
      </> : <Text style={styles.detail}>The organiser can help find a doubles partner.</Text>)}
      <ActionButton busy={busy} label={review.action === 'withdraw' ? 'Confirm withdrawal'
        : review.action === 'decline' ? 'Confirm decline' : review.partner ? 'Send doubles invitation' : 'Send entry request'}
        onPress={() => void submit(review.action, review.action === 'request' ? review.partner : null)} />
      <ActionButton label="Cancel review" secondary disabled={busy} onPress={() => setReview(null)} />
    </> : <>
      {canRequest && (doubles ? <>
        <TextInput accessibilityLabel="Search doubles partners by name" value={search} maxLength={80}
          placeholder="Search by player name" placeholderTextColor={brand.muted} autoCorrect={false} editable={!busy}
          returnKeyType="search" onChangeText={editSearch} onSubmitEditing={() => void findPartner()} style={styles.input} />
        <ActionButton label="Find a partner" disabled={search.trim().length < 2 || busy} busy={searching}
          secondary onPress={() => void findPartner()} />
        {!!searchError && <Text accessibilityRole="alert" style={styles.error}>{searchError}</Text>}
        {results?.length === 0 && <Text style={styles.detail}>No eligible players found.</Text>}
        {results?.map(player => {
          const duplicate = sharesName(player);
          return <Pressable key={player.id} accessibilityRole="button" disabled={busy}
            accessibilityLabel={duplicate ? `Select ${player.name}, 4M player ${player.id}` : `Select ${player.name}`}
            onPress={() => setReview({ action: 'request', partner: player })} style={styles.option}>
            <Text style={styles.name}>{player.name}</Text>
            {duplicate && <Text style={styles.detail}>4M player {player.id}</Text>}
          </Pressable>;
        })}
        <ActionButton label="Request without a partner" secondary disabled={busy}
          onPress={() => setReview({ action: 'request', partner: null })} />
      </> : <ActionButton label="Request to enter singles" busy={busy} onPress={() => void submit('request')} />)}
      {actions.includes('accept') && <ActionButton label="Accept invitation" busy={busy} onPress={() => void submit('accept')} />}
      {actions.includes('decline') && <ActionButton label="Decline invitation" secondary disabled={busy}
        onPress={() => setReview({ action: 'decline' })} />}
      {actions.includes('withdraw') && <ActionButton label="Withdraw request" secondary disabled={busy}
        onPress={() => setReview({ action: 'withdraw' })} />}
      {!registration.open && !actions.length && !status && <Text style={styles.detail}>Registration is closed.</Text>}
    </>}
  </>;
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 12, borderRadius: 16, backgroundColor: brand.elevated, borderColor: brand.edge, borderWidth: 1 },
  heading: { fontSize: 16, fontWeight: '700', color: brand.premium },
  status: { gap: 4 },
  name: { fontSize: 14, fontWeight: '600', color: brand.premium },
  detail: { fontSize: 13, lineHeight: 19, color: brand.muted },
  error: { fontSize: 13, lineHeight: 19, color: brand.danger },
  input: { minHeight: 48, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: brand.edge, color: brand.premium, fontSize: 16 },
  option: { minHeight: 48, justifyContent: 'center', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: brand.edge },
});
