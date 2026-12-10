import { Ionicons } from '@expo/vector-icons';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AmericanoPlayerIdentity } from '@/components/americano-player-identity';
import { HomeAction } from '@/components/home-action';
import { SelectField } from '@/components/select-field';
import { americanoSitOuts, americanoStandings } from '@/lib/americano-core';
import { readQuickAmericano, saveAmericanoScore, type GameFixture, type QuickAmericano } from '@/lib/quick-americano';
import { siteUrl } from '@/lib/site';
import { lightBrand as b } from '@/theme/tokens';

export default function QuickAmericanoGame() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { bottom } = useSafeAreaInsets();
  const [game, setGame] = useState<QuickAmericano | null>(null);
  const [tab, setTab] = useState<'rounds' | 'standings' | null>(null);
  const [round, setRound] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<GameFixture | null>(null);
  const [entered, setEntered] = useState('');
  const [scoreFocused, setScoreFocused] = useState(false);
  const scoreInput = useRef<TextInput>(null);
  const [scoreError, setScoreError] = useState('');
  const [saving, setSaving] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const result = useRef<{ id: string; closed: boolean } | null>(null);
  const request = useRef(0);
  const saveBusy = useRef(false);
  const firstScore = Number(entered);
  const validScore = game != null && entered !== '' && Number.isInteger(firstScore) && firstScore >= 0 && firstScore <= game.points;
  const remainingScore = validScore ? game.points - firstScore : null;

  const reload = useCallback(async ({ signal, silent = false }: { signal?: AbortSignal; silent?: boolean } = {}) => {
    if (saveBusy.current) return;
    const token = ++request.current;
    if (!silent) setError('');
    try {
      const data = await readQuickAmericano(id, signal);
      if (!signal?.aborted && token === request.current) setGame(data);
    } catch (issue) {
      if (!silent && !signal?.aborted && token === request.current) setError(issue instanceof Error ? issue.message : 'This game couldn’t load.');
    } finally {
      if (!signal?.aborted && token === request.current) setLoading(false);
    }
  }, [id]);

  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    void reload({ signal: controller.signal });
    const timer = setInterval(() => void reload({ signal: controller.signal, silent: true }), 15000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [reload]));

  async function refresh() {
    setRefreshing(true);
    try { await reload(); } finally { setRefreshing(false); }
  }

  function enterScore(fixture: GameFixture) {
    setEditing(fixture);
    setEntered(fixture.score ? String(fixture.score[0]) : '');
    setScoreFocused(false);
    setScoreError('');
  }

  async function save() {
    if (!game || !editing || saveBusy.current) return;
    if (!validScore) {
      setScoreError('Enter a score from 0 to ' + game.points + '.');
      scoreInput.current?.focus();
      return;
    }
    saveBusy.current = true;
    request.current++;
    setSaving(true);
    setScoreError('');
    try {
      const updated = await saveAmericanoScore(game.id, editing, firstScore);
      setGame(updated);
      setEditing(null);
    } catch (issue) {
      setScoreError(issue instanceof Error ? issue.message : 'The score couldn’t save.');
    } finally {
      saveBusy.current = false;
      setSaving(false);
      void reload({ silent: true });
    }
  }

  async function share() {
    if (!game) return;
    const url = siteUrl('/americano/' + game.id);
    try { await Share.share({ message: game.name + '\n' + url }); }
    catch { setError('Sharing couldn’t open. Try again.'); }
  }

  const roster = new Map(game?.players.map(player => [player.id, player]));
  const scored = game?.fixtures.filter(match => match.score).length ?? 0;
  const currentRound = round ?? game?.fixtures.find(match => !match.score)?.round ?? game?.rounds ?? 1;
  const visible = game?.fixtures.filter(match => match.round === currentRound) ?? [];
  const multiwave = visible.some(match => match.wave > 1);
  const rankByAverage = !!game && game.players.length % 4 !== 0;
  const sittingOut = rankByAverage ? americanoSitOuts(game.players, visible) : [];
  const closed = !!game && scored > 0 && scored === game.fixtures.length;
  const activeTab = tab ?? (closed ? 'standings' : 'rounds');
  const standings = useMemo(() => game ? americanoStandings(game, { rankByAverage }) : [], [game, rankByAverage]);
  const leaders = closed ? standings.filter(player => player.position === 1 && player.played > 0) : [];
  const showWave = editing && game?.fixtures.some(match => match.round === editing.round && match.wave > 1);

  useEffect(() => {
    if (!game || editing) return;
    const previous = result.current;
    result.current = { id: game.id, closed };
    if (closed && previous?.id === game.id && !previous.closed) {
      setTab(null);
      scroll.current?.scrollTo({ y: 0, animated: false });
      AccessibilityInfo.announceForAccessibility('Game complete. Final standings are ready.');
    }
  }, [closed, editing, game]);

  return <View style={s.page}>
    <Stack.Screen options={{ headerShown: true, headerBackButtonDisplayMode: 'minimal', title: 'Quick Americano', headerTintColor: b.premium, headerShadowVisible: false, headerStyle: { backgroundColor: b.page } }} />
    <ScrollView ref={scroll} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
      {loading && <ActivityIndicator color={b.accent} accessibilityLabel="Loading game" />}
      {!!error && <View style={s.card}><Text accessibilityRole="alert" style={s.subtle}>{error}</Text><HomeAction label="Try again" onPress={() => void refresh()} /></View>}
      {!game && !loading && !error && <Text style={s.subtle}>This game is unavailable.</Text>}
      {game && <>
        <View style={s.header}>
          <View style={s.grow}>
            <Text accessibilityRole="header" style={s.title}>{game.name}</Text>
            {!!game.club && <Text style={s.subtle}>{game.club}</Text>}
            <Text style={s.subtle}>{game.players.length} players · {game.points} {game.points === 1 ? 'point' : 'points'} per match</Text>
          </View>
          <HomeAction label="Share" kind="outline" compact onPress={() => void share()} />
        </View>
        {closed ? <FinalResult leaders={leaders} roster={roster} scored={scored} rankByAverage={rankByAverage} /> : <View style={s.progress}>
          <Text style={s.label}>Game in progress</Text>
          <Text style={s.subtle}>{scored} of {game.fixtures.length} scored</Text>
        </View>}
        <View style={s.tabs}>
          {(['rounds', 'standings'] as const).map(value => <View key={value} style={{ flex: 1 }}>
            <HomeAction label={value === 'rounds' ? 'Rounds' : closed ? 'Final standings' : 'Standings'} kind={value === activeTab ? 'primary' : 'outline'} fullWidth onPress={() => setTab(value)} />
          </View>)}
        </View>
        {activeTab === 'rounds' ? <>
          <SelectField label="Round" value={String(currentRound)} presentation="dialog" onChange={value => setRound(Number(value))}
            options={Array.from({ length: game.rounds }, (_, i) => ({ label: 'Round ' + (i + 1), value: String(i + 1) }))} />
          {sittingOut.length > 0 && <View style={s.card}>
            <Text accessibilityRole="header" style={s.label}>Sitting out this round</Text>
            {sittingOut.map(player => <View key={player.id} style={s.team}>
              <AmericanoPlayerIdentity name={player.name} image={player.image_url} size={26} />
            </View>)}
          </View>}
          {visible.map(match => {
            const canScore = game.host || (!match.score && game.my_slot != null && [...match.one, ...match.two].includes(game.my_slot));
            return <View key={match.id} style={s.card}>
              <Text style={s.subtle}>Court {match.court}{multiwave ? ' · Wave ' + match.wave : ''}</Text>
              {[match.one, match.two].map((slots, index) => {
                const value = match.score?.[index];
                const pair = index === 0 ? 'first pair' : 'second pair';
                const court = multiwave ? `court ${match.court}, wave ${match.wave}` : `court ${match.court}`;
                const action = value == null ? `Enter score, ${pair}` : `Edit score, ${pair} has ${value} points`;
                return <View key={pair} style={s.team}>
                  <PairIdentities slots={slots} roster={roster} />
                  {canScore ? <Pressable accessibilityRole="button" accessibilityLabel={`${action}, ${court}`}
                    onPress={() => enterScore(match)}
                    className="active:opacity-70" style={s.scoreBox}>
                    <Text style={s.score}>{value ?? '+'}</Text>
                  </Pressable> : <View style={[s.scoreBox, s.scoreReadOnly]}><Text style={s.score}>{value ?? '—'}</Text></View>}
                </View>;
              })}
            </View>;
          })}
        </> : <View style={s.card}>
          {!scored && <Text style={s.subtle}>Standings update after the first score.</Text>}
          {rankByAverage && <Text style={s.subtle}>Ranked by average points per match.</Text>}
          <View style={s.rankRow}><Text style={s.rank}>#</Text><Text style={[s.label, s.grow]}>Player</Text><Text style={s.number}>Played</Text><Text style={[s.number, rankByAverage && s.average]}>{rankByAverage ? 'Avg. points' : 'Points'}</Text></View>
          {standings.map(player => <View key={player.id} style={s.rankRow}>
            <Text style={s.rank}>{scored && (!rankByAverage || player.played > 0) ? player.position : '—'}</Text>
            <AmericanoPlayerIdentity name={player.name} image={roster.get(player.id)?.image_url} size={30} />
            <Text style={s.number}>{player.played}</Text><Text style={[s.number, rankByAverage && s.average]}>{rankByAverage ? (player.averagePoints?.toFixed(2) ?? '—') : player.points}</Text>
          </View>)}
        </View>}
      </>}
    </ScrollView>
    <Modal visible={!!editing} transparent animationType="fade" onShow={() => scoreInput.current?.focus()}
      onRequestClose={() => { if (!saving) setEditing(null); }}>
      <KeyboardAvoidingView style={s.modal} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {game && editing && <ScrollView accessibilityViewIsModal style={s.sheetScroll} contentContainerStyle={s.sheet}
          keyboardShouldPersistTaps="handled" bounces={false}>
          <View style={s.sheetHeading}>
            <Text accessibilityRole="header" style={s.title}>{editing.score ? 'Edit score' : 'Enter score'}</Text>
            <Text style={s.subtle}>
              Round {editing.round} · Court {editing.court}{showWave ? ' · Wave ' + editing.wave : ''} · {game.points} {game.points === 1 ? 'point' : 'points'} total
            </Text>
          </View>
          <View style={s.scoreboard}>
            <View style={s.scoreboardRow}>
              <PairIdentities slots={editing.one} roster={roster} onDark />
              <View style={s.scoreColumn}>
                <Text style={s.scoreCaption} accessible={false} onPress={() => scoreInput.current?.focus()}>Score</Text>
                <TextInput ref={scoreInput} value={entered} keyboardType="number-pad" maxLength={2}
                  editable={!saving} selectTextOnFocus autoCorrect={false} placeholder="—" placeholderTextColor={b.faint}
                  accessibilityLabel="First pair’s score" accessibilityHint={'Enter 0 to ' + game.points + '. The other score is calculated automatically.'}
                  onFocus={() => setScoreFocused(true)} onBlur={() => setScoreFocused(false)}
                  onChangeText={value => { setEntered(value.replace(/\D/g, '')); setScoreError(''); }}
                  onSubmitEditing={() => void save()} maxFontSizeMultiplier={1.8}
                  style={[s.scoreNumber, s.scoreEntry, scoreFocused && s.scoreEntryFocused, !!scoreError && !validScore && s.scoreEntryInvalid]} />
              </View>
            </View>
            <View style={[s.scoreboardRow, s.scoreboardSecond]}>
              <PairIdentities slots={editing.two} roster={roster} onDark />
              <View style={s.scoreColumn}>
                <Text style={s.scoreCaption} accessible={false}>Auto</Text>
                <Text accessibilityLiveRegion="polite" accessibilityLabel={remainingScore == null
                  ? 'Second pair’s score will be calculated automatically'
                  : 'Second pair’s score, ' + remainingScore + ', calculated automatically'}
                  maxFontSizeMultiplier={1.8} style={[s.scoreNumber, s.scoreCalculated]}>{remainingScore ?? '—'}</Text>
              </View>
            </View>
          </View>
          {!!scoreError && <Text accessibilityRole="alert" style={s.error}>{scoreError}</Text>}
          <View style={s.scoreActions}>
            <HomeAction label="Cancel" kind="outline" disabled={saving} onPress={() => setEditing(null)} />
            <View style={s.grow}><HomeAction label={saving ? 'Saving…' : 'Save score'} kind="primary" disabled={saving} fullWidth onPress={() => void save()} /></View>
          </View>
        </ScrollView>}
      </KeyboardAvoidingView>
    </Modal>
  </View>;
}

function FinalResult({ leaders, roster, scored, rankByAverage }: {
  leaders: ReturnType<typeof americanoStandings>;
  roster: ReadonlyMap<string, QuickAmericano['players'][number]>;
  scored: number;
  rankByAverage: boolean;
}) {
  const first = leaders[0];
  const value = rankByAverage ? first?.averagePoints : first?.points;
  return <View style={s.finalCard}>
    <View style={s.finalHeading}>
      <View style={s.grow}>
        <Text accessibilityRole="header" style={s.finalTitle}>Game complete</Text>
        <Text style={s.finalMeta}>{scored} {scored === 1 ? 'match' : 'matches'} scored</Text>
      </View>
      <View style={s.finalTrophy} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Ionicons name="trophy" size={24} color={b.warningSurface} />
      </View>
    </View>
    {first && <View style={s.finalSummary}>
      <View style={s.grow}>
        <Text style={s.finalPlace}>{leaders.length === 1 ? 'Winner' : 'Tied for first'}</Text>
        {leaders.length <= 3 ? <View style={s.finalNames}>
          {leaders.map(player => <AmericanoPlayerIdentity key={player.id} name={player.name} image={roster.get(player.id)?.image_url}
            nameStyle={s.finalName} size={38} onDark />)}
        </View> : <Text style={s.finalGroup}>{leaders.length} joint winners</Text>}
      </View>
      {value != null && <View style={s.finalMetric}>
        <Text style={s.finalPoints} maxFontSizeMultiplier={1.8}>{rankByAverage ? value.toFixed(2) : value}</Text>
        <Text style={s.finalMeta}>{rankByAverage ? 'avg. points' : value === 1 ? 'point' : 'points'}</Text>
      </View>}
    </View>}
  </View>;
}

function PairIdentities({ slots, roster, onDark = false }: {
  slots: readonly string[];
  roster: ReadonlyMap<string, QuickAmericano['players'][number]>;
  onDark?: boolean;
}) {
  const label = onDark ? slots.map(id => roster.get(id)?.name ?? 'Player').join(' and ') : undefined;
  return <View style={s.pair} accessible={onDark} accessibilityRole={onDark ? 'text' : undefined} accessibilityLabel={label}>
    {slots.map(id => {
      const player = roster.get(id);
      return <AmericanoPlayerIdentity key={id} name={player?.name ?? 'Player'} image={player?.image_url} size={26} onDark={onDark} />;
    })}
  </View>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  content: { padding: 20, gap: 14 },
  header: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  grow: { flex: 1, minWidth: 0 },
  title: { color: b.premium, fontSize: 24, lineHeight: 30, fontWeight: '800' },
  label: { color: b.premium, fontSize: 15, lineHeight: 20, fontWeight: '600' },
  subtle: { color: b.muted, fontSize: 14, lineHeight: 20 },
  error: { color: b.danger, fontSize: 14 },
  progress: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, backgroundColor: b.surface, padding: 12, borderRadius: 10 },
  finalCard: { backgroundColor: b.premium, borderRadius: 18, padding: 18, gap: 16 },
  finalHeading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  finalTitle: { color: b.elevated, fontSize: 28, lineHeight: 34, fontWeight: '800', marginBottom: 3 },
  finalMeta: { color: b.panel, fontSize: 13, lineHeight: 18 },
  finalTrophy: { width: 46, height: 46, borderRadius: 12, backgroundColor: '#FFFFFF14', alignItems: 'center', justifyContent: 'center' },
  finalSummary: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#FFFFFF36', paddingTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  finalPlace: { color: b.warningSurface, fontSize: 13, fontWeight: '700', marginBottom: 7 },
  finalNames: { gap: 7 },
  finalName: { fontSize: 18, lineHeight: 23, fontWeight: '700' },
  finalGroup: { color: b.elevated, fontSize: 18, lineHeight: 22, fontWeight: '700' },
  finalMetric: { alignItems: 'flex-end' },
  finalPoints: { color: b.elevated, fontSize: 30, lineHeight: 34, fontWeight: '800', fontVariant: ['tabular-nums'] },
  tabs: { flexDirection: 'row', gap: 8 },
  card: { backgroundColor: b.elevated, borderColor: b.edge, borderWidth: 1, borderRadius: 13, padding: 14, gap: 8 },
  team: { flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 38 },
  pair: { flex: 1, minWidth: 0, gap: 4, paddingVertical: 3 },
  scoreBox: { minWidth: 48, minHeight: 44, paddingHorizontal: 8, borderRadius: 8, borderWidth: 1, borderColor: b.accent, backgroundColor: b.glass, alignItems: 'center', justifyContent: 'center' },
  scoreReadOnly: { borderColor: 'transparent', backgroundColor: b.surface },
  score: { color: b.accent, textAlign: 'center', fontVariant: ['tabular-nums'], fontSize: 18, fontWeight: '700' },
  rankRow: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: b.edge },
  rank: { minWidth: 24, color: b.muted, fontVariant: ['tabular-nums'] },
  number: { minWidth: 47, textAlign: 'right', color: b.premium, fontVariant: ['tabular-nums'] },
  average: { minWidth: 76 },
  modal: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: '#12261E80' },
  sheetScroll: { flexGrow: 0, width: '100%', maxWidth: 420, alignSelf: 'center', backgroundColor: b.elevated, borderRadius: 20 },
  sheet: { padding: 18, gap: 16 },
  sheetHeading: { gap: 4 },
  scoreboard: { backgroundColor: b.premium, borderRadius: 13, paddingHorizontal: 14 },
  scoreboardRow: { minHeight: 94, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  scoreboardSecond: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#FFFFFF36' },
  scoreColumn: { width: 68, flexShrink: 0, gap: 4 },
  scoreCaption: { color: b.panel, textAlign: 'center', fontSize: 12, lineHeight: 16, fontWeight: '600' },
  scoreNumber: { borderRadius: 9, textAlign: 'center', fontSize: 28, lineHeight: 32, fontWeight: '800', fontVariant: ['tabular-nums'] },
  scoreEntry: { minHeight: 48, paddingHorizontal: 4, paddingVertical: 4, borderWidth: 2, borderColor: b.edge, backgroundColor: b.elevated, color: b.premium },
  scoreEntryFocused: { borderColor: b.accent, boxShadow: '0px 0px 0px 2px #FFFFFF' },
  scoreEntryInvalid: { borderColor: b.danger },
  scoreCalculated: { minHeight: 48, paddingHorizontal: 4, paddingVertical: 8, overflow: 'hidden', backgroundColor: '#FFFFFF18', color: b.elevated },
  scoreActions: { flexDirection: 'row', gap: 10, alignItems: 'stretch' },
});
