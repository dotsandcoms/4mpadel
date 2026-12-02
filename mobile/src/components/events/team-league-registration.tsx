import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { supabase } from '@/lib/supabase';
import { canRequestLeagueTeam, fetchMyLeagueRequest, saveMyLeagueRequest, type LeagueRegistration, type LeagueRequest, type LeagueRequestAction } from '@/lib/team-league-registration';
import { lightBrand as brand, loadingBlue } from '@/theme/tokens';
import { ActionButton } from './event-ui';
import { EventText as Text } from './website-ui';

type Lookup = { state: 'loading' | 'failed' } | { state: 'ready'; request: LeagueRequest | null };
const statusLabels: Record<LeagueRequest['status'], string> = {
  none: '', pending: 'Pending approval', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn', rostered: 'On the team roster',
};

export function TeamLeagueRegistration({ registration, published }: {
  registration: LeagueRegistration; published: boolean;
}) {
  const router = useRouter();
  const [actor, setActor] = useState<string | null>();
  const owner = useRef<string | null | undefined>(undefined);
  const read = useRef<AbortController | null>(null), write = useRef<AbortController | null>(null);
  const [authError, setAuthError] = useState(false);
  const [lookup, setLookup] = useState<Lookup>({ state: 'loading' });
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true, received = false;
    const update = (id: string | null) => {
      if (!active) return;
      received = true;
      setAuthError(false);
      if (owner.current === id) return;
      owner.current = id;
      read.current?.abort();
      write.current?.abort();
      write.current = null;
      setActor(id);
      setLookup({ state: 'loading' });
      setBusy(false);
      setSelected(null);
      setActionError('');
    };
    const { data } = supabase.auth.onAuthStateChange((_event, session) => update(session?.user.id ?? null));
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active || received) return;
      if (error) setAuthError(true);
      else update(data.session?.user.id ?? null);
    }).catch(() => { if (active && !received) setAuthError(true); });
    return () => {
      active = false;
      read.current?.abort();
      write.current?.abort();
      data.subscription.unsubscribe();
    };
  }, []);

  useFocusEffect(useCallback(() => {
    if (!actor || write.current) return;
    const controller = new AbortController();
    read.current = controller;
    const active = () => !controller.signal.aborted && owner.current === actor;
    setLookup({ state: 'loading' });
    void fetchMyLeagueRequest(registration, actor, controller.signal)
      .then(request => { if (active()) setLookup({ state: 'ready', request }); })
      .catch(() => { if (active()) setLookup({ state: 'failed' }); });
    return () => controller.abort();
  }, [actor, registration, retry]));

  const request = lookup.state === 'ready' ? lookup.request : null;
  const selectedTeam = registration.teams.find(team => team.id === selected);
  const requestTeam = registration.teams.find(team => team.id === request?.teamId);
  const requestable = !!request && canRequestLeagueTeam(registration, request);
  const withdrawable = !published && request?.status === 'pending';
  const submit = async (action: LeagueRequestAction) => {
    if (!actor || owner.current !== actor || !request || write.current || (action === 'withdraw' && !withdrawable)) return;
    const controller = new AbortController();
    read.current?.abort();
    write.current = controller;
    const active = () => !controller.signal.aborted && owner.current === actor && write.current === controller;
    setBusy(true);
    setActionError('');
    try {
      const saved = await saveMyLeagueRequest(registration, request, actor, action, action === 'request' ? selectedTeam?.id ?? null : null, controller.signal);
      if (active()) {
        setLookup({ state: 'ready', request: saved });
        setSelected(null);
      }
    } catch (error) {
      if (active()) {
        setActionError(error instanceof Error ? error.message : 'Your team request could not be saved.');
        setRetry(value => value + 1);
      }
    } finally {
      if (active()) {
        write.current = null;
        setBusy(false);
      }
    }
  };

  const confirmWithdrawal = () => Alert.alert('Withdraw team request?', registration.open
    ? 'You can send another request while registration is open.' : 'Registration is closed. You cannot send another request now.', [
    { text: 'Keep request', style: 'cancel' },
    { text: 'Withdraw request', style: 'destructive', onPress: () => void submit('withdraw') },
  ]);

  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.heading}>Team league registration</Text>
    {authError ? <ActionButton label="Sign in to check your request" onPress={() => router.push('/(auth)/sign-in')} />
      : actor === undefined ? <ActivityIndicator accessibilityLabel="Checking sign-in" color={loadingBlue} />
      : actor === null ? <>
        {!registration.open && <Text style={styles.detail}>Team registration is closed.</Text>}
        <ActionButton label={registration.open ? 'Sign in to request a team' : 'Sign in to view your request'} onPress={() => router.push('/(auth)/sign-in')} />
      </> : lookup.state === 'loading' ? <ActivityIndicator accessibilityLabel="Loading your team request" color={loadingBlue} />
        : lookup.state === 'failed' ? <>
          <Text accessibilityRole="alert" style={styles.error}>Could not load your team request.</Text>
          <ActionButton label="Retry" secondary onPress={() => { setActionError(''); setRetry(value => value + 1); }} />
        </> : !request ? <Text style={styles.detail}>An eligible 4M player profile is required to request a team.</Text>
          : <>
            {request.status !== 'none' && <View accessibilityLiveRegion="polite">
              <Text style={styles.status}>{statusLabels[request.status]}</Text>
              {!!requestTeam && <Text style={styles.detail}>{requestTeam.name}</Text>}
            </View>}
            {requestable && <>
              <Text style={styles.detail}>Choose a team to request</Text>
              {registration.teams.map(team => <Pressable key={team.id} accessibilityRole="radio" accessibilityState={{ checked: selected === team.id, disabled: busy }}
                disabled={busy} onPress={() => setSelected(team.id)} style={[styles.option, selected === team.id && styles.selected]}>
                <Text style={styles.status}>{team.name}</Text>
                {selected === team.id && <Text style={styles.detail}>Selected</Text>}
              </Pressable>)}
              <ActionButton label="Request to join" disabled={!selectedTeam || busy} busy={busy} onPress={() => void submit('request')} />
            </>}
            {withdrawable && <ActionButton label="Withdraw request" secondary busy={busy} onPress={confirmWithdrawal} />}
            {request.status === 'none' && !registration.open && <Text style={styles.detail}>Team registration is closed.</Text>}
          </>}
    {!!actionError && <Text accessibilityRole="alert" style={styles.error}>{actionError}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 12, borderRadius: 16, backgroundColor: brand.elevated, borderColor: brand.edge, borderWidth: 1 },
  heading: { fontSize: 16, fontWeight: '700', color: brand.premium },
  status: { fontSize: 14, fontWeight: '600', color: brand.premium },
  detail: { fontSize: 13, lineHeight: 19, color: brand.muted },
  error: { fontSize: 13, lineHeight: 19, color: brand.danger },
  option: { minHeight: 44, borderWidth: 1, borderColor: brand.edge, borderRadius: 12, padding: 10, alignItems: 'center', justifyContent: 'space-between', flexDirection: 'row', gap: 8 },
  selected: { borderColor: brand.accent, backgroundColor: brand.glass },
});
