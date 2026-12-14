import { Ionicons } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AmericanoPlayerIdentity } from '@/components/americano-player-identity';
import { ClubIdentity } from '@/components/club-identity';
import { HomeAction } from '@/components/home-action';
import { LiquidField } from '@/components/liquid-field';
import { SelectField } from '@/components/select-field';
import { quickAmericanoRoundLimit } from '@/lib/americano-core';
import { locateNearbyClubs } from '@/lib/club-location';
import { fetchClubs as fetchClubDirectory, filterClubs } from '@/lib/clubs';
import { fetchClubs, type ClubRow } from '@/lib/profile';
import { fetchAmericanoHost, maxAmericanoPlayers, resolveAmericanoHomeClub, searchAmericanoPlayers, startQuickAmericano, type AmericanoHost, type GamePlayer } from '@/lib/quick-americano';
import { lightBrand as b } from '@/theme/tokens';

const pointChoices = [16, 21, 24, 32];
const nearbyRadius = 25;
const homeClubOption = { label: 'No home club', value: '' };
const numberOptions = (count: number) => Array.from({ length: count }, (_, i) => ({ label: String(i + 1), value: String(i + 1) }));

export default function QuickAmericanoSetup() {
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState('');
  const [points, setPoints] = useState(24);
  const [custom, setCustom] = useState(false);
  const [customPoints, setCustomPoints] = useState('');
  const [query, setQuery] = useState('');
  const [players, setPlayers] = useState<GamePlayer[]>([]);
  const [matches, setMatches] = useState<GamePlayer[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [clubs, setClubs] = useState<ClubRow[]>([]);
  const [clubChoice, setClubChoice] = useState<string | null>(null);
  const [host, setHost] = useState<AmericanoHost | null>();
  const [clubListLoading, setClubListLoading] = useState(true);
  const [clubError, setClubError] = useState(false);
  const [clubAttempt, setClubAttempt] = useState(0);
  const [nearby, setNearby] = useState<ReturnType<typeof filterClubs> | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationNotice, setLocationNotice] = useState('');
  const locationRequest = useRef<AbortController | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [courtChoice, setCourtChoice] = useState(0);
  const [roundChoice, setRoundChoice] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const startId = useRef<string | null>(null);
  const starting = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const hostLoading = host === undefined;
  const clubLoading = clubListLoading || (hostLoading && clubChoice === null);
  const clubId = clubChoice ?? resolveAmericanoHomeClub(host?.homeClub ?? null, clubs)?.id ?? '';
  const selectedClub = clubs.find(club => club.id === clubId);
  const gamePoints = custom ? Number(customPoints) : points;
  const ready = players.length >= 4;
  const sitOuts = players.length % 4;
  const maxCourts = Math.max(1, Math.floor(players.length / 4));
  const maxRounds = Math.max(1, quickAmericanoRoundLimit(players.length));
  const courts = Math.min(courtChoice || maxCourts, maxCourts);
  const rounds = Math.min(roundChoice || maxRounds, maxRounds);
  const trimmedQuery = query.trim();
  const hostKey = host?.player?.key;

  useEffect(() => {
    setMatches([]);
    setSearchFailed(false);
    setSearching(trimmedQuery.length >= 2);
    if (trimmedQuery.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchAmericanoPlayers(trimmedQuery, controller.signal).then(rows => {
        if (!controller.signal.aborted) setMatches(rows);
      }, () => {
        if (!controller.signal.aborted) setSearchFailed(true);
      }).finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [trimmedQuery]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchAmericanoHost(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result?.player) setPlayers([result.player]);
      setHost(result);
    }, () => {
      if (!controller.signal.aborted) setHost(null);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setClubListLoading(true);
    setClubError(false);
    void fetchClubs().then(rows => {
      if (!controller.signal.aborted) setClubs(rows);
    }, () => {
      if (!controller.signal.aborted) setClubError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setClubListLoading(false);
    });
    return () => controller.abort();
  }, [clubAttempt]);

  useEffect(() => () => locationRequest.current?.abort(), []);

  function chooseClub(value: string) {
    setClubChoice(value);
    setNearby(null);
    setLocationNotice('');
  }

  async function findNearbyClubs() {
    if (locationRequest.current) return;
    const controller = new AbortController();
    locationRequest.current = controller;
    setLocating(true);
    setLocationNotice('');
    setNearby(null);
    try {
      const result = await locateNearbyClubs();
      if (controller.signal.aborted) return;
      if (result.kind !== 'located') {
        setLocationNotice(result.kind === 'denied'
          ? 'Location access is off. You can still choose a club by name.'
          : 'Your location is unavailable. Try again or choose a club by name.');
        return;
      }
      const directory = await fetchClubDirectory(controller.signal);
      if (controller.signal.aborted) return;
      const allowedClubs = new Set(clubs.map(club => club.id));
      const matches = filterClubs(directory.filter(club => allowedClubs.has(club.id)), '', result.coordinate, nearbyRadius);
      setNearby(matches.slice(0, 3));
    } catch {
      if (!controller.signal.aborted) setLocationNotice('Nearby clubs couldn’t load. You can still choose a club by name.');
    } finally {
      if (locationRequest.current === controller) locationRequest.current = null;
      if (!controller.signal.aborted) setLocating(false);
    }
  }

  function next() {
    if (!name.trim()) { setError('Enter a name for your game.'); return; }
    if (!Number.isInteger(gamePoints) || gamePoints < 1 || gamePoints > 99) {
      setError('Enter a whole number from 1 to 99 points.'); return;
    }
    setError('');
    setStep(2);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  function add(player: GamePlayer) {
    setPlayers(current => current.length < maxAmericanoPlayers && !current.some(row => row.key === player.key ||
      (!row.profileId && !player.profileId && row.name.toLowerCase() === player.name.toLowerCase())) ? [...current, player] : current);
    setQuery('');
    setError('');
  }

  function addGuest() {
    if (trimmedQuery && players.length < maxAmericanoPlayers) {
      add({ key: randomUUID(), name: trimmedQuery });
    }
  }

  async function start() {
    if (starting.current || !ready || clubLoading) return;
    starting.current = true;
    setBusy(true);
    setError('');
    startId.current ??= randomUUID();
    try {
      const id = await startQuickAmericano({ id: startId.current, name, points: gamePoints, courts, rounds, clubId, players });
      router.replace({ pathname: '/americano/[id]', params: { id } });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'The game couldn’t start. Try again.');
    } finally {
      starting.current = false;
      setBusy(false);
    }
  }

  const results = matches.filter(match => !players.some(player => player.key === match.key));
  const guestExists = players.some(player =>
    (!player.profileId || player.key === hostKey) && player.name.toLowerCase() === trimmedQuery.toLowerCase());
  const pointsSummary = gamePoints === 1 ? '1 point per match' : gamePoints + ' points per match';

  const openMyGames = () => router.navigate('/americano/games');

  return <KeyboardAvoidingView style={s.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <Stack.Screen options={{ headerShown: true, headerBackButtonDisplayMode: 'minimal', title: 'Quick Americano', headerTintColor: b.premium, headerShadowVisible: false, headerStyle: { backgroundColor: b.page },
      headerRight: Platform.OS === 'web' ? () => <HomeAction label="My games" kind="outline" compact onPress={openMyGames} /> : undefined }} />
    {Platform.OS !== 'web' && <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button tintColor={b.accent} onPress={openMyGames}>My games</Stack.Toolbar.Button>
    </Stack.Toolbar>}
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      <Text accessibilityRole="header" style={s.title}>{step === 1 ? 'Set up your game' : 'Add players'}</Text>
      {step === 1 ? <>
        <Text style={s.subtle}>Play doubles with a different partner each round. Every point counts toward your own total.</Text>
        <View style={s.card}>
          <LiquidField label="Game name" value={name} onChangeText={setName} maxLength={80} placeholder="e.g. Friday Americano" returnKeyType="next" onSubmitEditing={next} />
          <Text style={s.label}>Points per match</Text>
          <View style={s.choices}>
            {[...pointChoices, 'Custom' as const].map(choice => {
              const selected = choice === 'Custom' ? custom : !custom && points === choice;
              return <Pressable key={choice} accessibilityRole="radio" accessibilityState={{ checked: selected }}
                accessibilityLabel={choice === 'Custom' ? 'Custom points' : choice + ' points'}
                onPress={() => { setCustom(choice === 'Custom'); if (typeof choice === 'number') setPoints(choice); setError(''); }}
                style={[s.choice, selected && s.selected]}>
                <Text style={[s.choiceText, selected && s.selectedText]}>{choice}</Text>
              </Pressable>;
            })}
          </View>
          {custom ? <LiquidField label="Custom points" value={customPoints} onChangeText={value => setCustomPoints(value.replace(/\D/g, ''))} keyboardType="number-pad" maxLength={2} /> : null}
          <Text style={s.subtle}>Stop when both teams’ scores add up to the match total.</Text>
        </View>
      </> : <>
        <Pressable accessibilityRole="button" accessibilityLabel="Edit game settings" style={s.summary} disabled={busy}
          onPress={() => { setStep(1); setError(''); }}>
          <View style={s.grow}><Text style={s.label}>{name.trim()}</Text><Text style={s.subtle}>{pointsSummary}</Text></View>
          <Text style={s.link}>Edit</Text>
        </Pressable>
        <View style={s.card}>
          <LiquidField label="Find a 4M player or type a guest name" value={query} onChangeText={setQuery} maxLength={80}
            placeholder="Enter a name" editable={!busy && !hostLoading && players.length < maxAmericanoPlayers} />
          {searching && <ActivityIndicator accessibilityLabel="Finding players" color={b.accent} />}
          {searchFailed && <Text style={s.subtle}>Player search is unavailable. You can still add a guest.</Text>}
          {results.map(player => <Pressable key={player.key} accessibilityRole="button" accessibilityLabel={'Add ' + player.name}
            disabled={busy} onPress={() => add(player)} style={s.row}>
            <AmericanoPlayerIdentity name={player.name} image={player.image} detail={player.club} />
            <Ionicons name="add-circle-outline" size={23} color={b.accent} />
          </Pressable>)}
          {!!trimmedQuery && !guestExists && players.length < maxAmericanoPlayers &&
            <HomeAction label={'Add guest: ' + trimmedQuery} kind="outline" disabled={busy} onPress={addGuest} />}
        </View>
        <View style={s.card}>
          {hostLoading ? <Text accessibilityLiveRegion="polite" style={s.subtle}>Loading your player profile…</Text> : <>
            <Text accessibilityRole="header" style={s.label}>{players.length} {players.length === 1 ? 'player' : 'players'}</Text>
            {!ready && <Text style={s.subtle}>Add at least four players.</Text>}
            {ready && sitOuts > 0 && <Text style={s.subtle}>
              {sitOuts === 1 ? 'One player sits' : sitOuts + ' players sit'} out each round. The schedule rotates who rests.
            </Text>}
          </>}
          {players.map(player => {
            const isHost = player.key === hostKey;
            const detail = isHost ? 'You' : player.club || (player.profileId != null ? '4M player' : 'Guest');
            const identity = <AmericanoPlayerIdentity name={player.name} image={player.image} detail={detail} />;
            return <View key={player.key} style={s.row}>
              {player.profileId != null ? <Pressable accessibilityRole="link"
                accessibilityLabel={isHost ? 'View your player profile, ' + player.name : 'View ' + player.name + '’s profile'}
                style={s.profileLink} disabled={busy}
                onPress={() => router.push({ pathname: '/players/[id]', params: { id: String(player.profileId) } })}>
                {identity}
                <Ionicons name="chevron-forward" size={16} color={b.muted} accessible={false} />
              </Pressable> : identity}
              <Pressable accessibilityRole="button" accessibilityLabel={'Remove ' + player.name} hitSlop={6} style={s.remove}
                disabled={busy} onPress={() => setPlayers(current => current.filter(row => row.key !== player.key))}>
                <Ionicons name="close" size={21} color={b.muted} />
              </Pressable>
            </View>;
          })}
        </View>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showOptions }} style={s.summary} onPress={() => setShowOptions(open => !open)}>
          <View style={s.grow}><Text style={s.label}>Club, courts and rounds</Text>
            {selectedClub && <Text style={s.subtle}>{selectedClub.name}</Text>}
            {ready && <Text style={s.subtle}>{courts} {courts === 1 ? 'court' : 'courts'} · {rounds} {rounds === 1 ? 'round' : 'rounds'}</Text>}
          </View>
          <Ionicons name={showOptions ? 'chevron-up' : 'chevron-down'} size={18} color={b.accent} />
        </Pressable>
        {showOptions && <View style={s.card}>
          <SelectField presentation="dialog" searchable label="Home club (optional)" value={clubId} disabled={busy || clubLoading}
            placeholder={clubLoading ? 'Checking your home club…' : 'No home club'}
            options={[{ ...homeClubOption, label: clubLoading ? 'Checking your home club…' : homeClubOption.label }, ...clubs.map(club => ({ label: club.name, value: club.id }))]} onChange={chooseClub} />
          {clubError && <>
            <Text style={s.subtle}>Clubs couldn’t load. You can start without a club.</Text>
            <HomeAction label="Retry club list" compact kind="outline" disabled={busy} onPress={() => setClubAttempt(attempt => attempt + 1)} />
          </>}
          {!clubId && !clubLoading && !clubError && <>
            <HomeAction label={locating ? 'Finding nearby clubs…' : 'Find nearby clubs'} compact kind="outline" icon="clubs"
              disabled={busy || locating} onPress={() => void findNearbyClubs()} />
            {!!locationNotice && <Text accessibilityRole="alert" style={s.subtle}>{locationNotice}</Text>}
            {nearby?.length === 0 && <Text style={s.subtle}>No clubs found within {nearbyRadius} km. You can still choose a club by name.</Text>}
            {nearby?.map(({ club, distance }) => <Pressable key={club.id} accessibilityRole="button" accessibilityLabel={'Choose ' + club.name}
              style={s.row} disabled={busy} onPress={() => chooseClub(club.id)}>
              <ClubIdentity club={club} size={34} />
              <View style={s.grow}><Text style={s.label}>{club.name}</Text><Text style={s.subtle}>{distance?.toFixed(1)} km away</Text></View>
              <Ionicons name="chevron-forward" size={16} color={b.muted} accessible={false} />
            </Pressable>)}
          </>}
          {ready && <>
            <SelectField presentation="dialog" label="Courts" value={String(courts)} disabled={busy} options={numberOptions(maxCourts)} onChange={value => setCourtChoice(Number(value))} />
            <SelectField presentation="dialog" label="Rounds" value={String(rounds)} disabled={busy} options={numberOptions(maxRounds)} onChange={value => setRoundChoice(Number(value))} />
          </>}
        </View>}
      </>}
    </ScrollView>
    <View style={[s.footer, { paddingBottom: Math.max(bottom, 12) }]}>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      <HomeAction label={step === 1 ? 'Continue to players' : busy ? 'Starting game…' : clubLoading && ready ? 'Checking home club…' : 'Start game'} kind="primary" fullWidth
        disabled={step === 2 && (!ready || busy || clubLoading)} onPress={step === 1 ? next : () => void start()} />
    </View>
  </KeyboardAvoidingView>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  content: { padding: 20, gap: 16 },
  footer: { paddingHorizontal: 20, paddingTop: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge, backgroundColor: b.page },
  title: { color: b.premium, fontSize: 26, lineHeight: 32, fontWeight: '800' },
  label: { color: b.premium, fontSize: 15, lineHeight: 20, fontWeight: '600' },
  subtle: { color: b.muted, fontSize: 14, lineHeight: 20 },
  link: { color: b.accent, fontSize: 14, fontWeight: '700' },
  error: { color: b.danger, fontSize: 14, lineHeight: 20 },
  card: { padding: 14, gap: 10, backgroundColor: b.elevated, borderWidth: 1, borderColor: b.edge, borderRadius: 14 },
  summary: { padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 14, backgroundColor: b.surface },
  grow: { flex: 1, minWidth: 0 },
  row: { minHeight: 44, flexDirection: 'row', gap: 10, alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: b.edge },
  profileLink: { flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  remove: { width: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 9, borderWidth: 1, borderColor: b.edge },
  selected: { backgroundColor: b.accent, borderColor: b.accent },
  choiceText: { color: b.premium, fontSize: 14, fontWeight: '600' },
  selectedText: { color: '#fff' },
});
