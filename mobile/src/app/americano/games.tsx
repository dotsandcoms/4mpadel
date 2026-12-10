import { Ionicons } from '@expo/vector-icons';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { HomeAction } from '@/components/home-action';
import { LiquidField } from '@/components/liquid-field';
import { deleteQuickAmericano, listQuickAmericanos, quickAmericanoId, type QuickAmericanoSummary } from '@/lib/quick-americano';
import { lightBrand as b } from '@/theme/tokens';

export default function MyAmericanos() {
  const router = useRouter();
  const [games, setGames] = useState<QuickAmericanoSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState('');
  const [retry, setRetry] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const open = (id: string) => router.push({ pathname: '/americano/[id]', params: { id } });

  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void listQuickAmericanos(controller.signal).then(rows => {
      if (!controller.signal.aborted) setGames(rows);
    }, issue => {
      if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : 'Your games couldn’t load.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [retry]));

  function confirmDelete(game: QuickAmericanoSummary) {
    Alert.alert(
      'Delete game?',
      `“${game.name}” and its scores will be permanently removed for everyone. Its share link will stop working.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete game', style: 'destructive', onPress: () => void removeGame(game.id) },
      ],
    );
  }

  async function removeGame(id: string) {
    setDeletingId(id);
    try {
      const deleted = await deleteQuickAmericano(id);
      setGames(current => current.filter(game => game.id !== id));
      setRetry(value => value + 1);
      if (!deleted) Alert.alert('Game unavailable', 'This game has already been removed or your host access has changed.');
    } catch (issue) {
      Alert.alert('Could not delete game', issue instanceof Error ? issue.message : 'Try again.');
    } finally {
      setDeletingId(null);
    }
  }

  function openLink() {
    const value = link.trim();
    const id = value.match(/^https:\/\/4mpadel\.co\.za\/americano\/([^/?#]+)\/?$/i)?.[1] ?? value;
    if (!quickAmericanoId.test(id)) { setLinkError('Paste a 4M Padel Americano link or game ID.'); return; }
    setLinkError('');
    open(id);
  }

  return <View style={s.page}>
    <Stack.Screen options={{ headerShown: true, headerBackButtonDisplayMode: 'minimal', title: 'My Americano games', headerTintColor: b.premium, headerShadowVisible: false, headerStyle: { backgroundColor: b.page } }} />
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      <View style={s.card}>
        <LiquidField label="Open a shared game" value={link} onChangeText={setLink} placeholder="Paste an Americano link" autoCapitalize="none" autoCorrect={false} />
        {!!linkError && <Text accessibilityRole="alert" style={{ color: b.danger }}>{linkError}</Text>}
        <HomeAction label="Open game" kind="outline" disabled={!link.trim()} onPress={openLink} />
      </View>
      <Text accessibilityRole="header" style={s.title}>My games</Text>
      {loading ? <ActivityIndicator color={b.accent} accessibilityLabel="Loading your games" /> : error ? <View style={s.card}>
        <Text accessibilityRole="alert" style={s.subtle}>{error}</Text><HomeAction label="Try again" onPress={() => setRetry(value => value + 1)} />
      </View> : games.length === 0 ? <Text style={s.subtle}>Games you host or play in will appear here.</Text> : games.map(game =>
        <View key={game.id} style={s.row}>
          <Pressable accessibilityRole="button" disabled={game.id === deletingId} onPress={() => open(game.id)} style={s.rowLink}>
            <View style={{ flex: 1, gap: 3 }}><Text style={s.label}>{game.name}</Text>
              <Text style={s.subtle}>{[game.club, game.players + ' players', game.host ? 'Host' : 'Player'].filter(Boolean).join(' · ')}</Text></View>
            <Ionicons name="chevron-forward" size={19} color={b.muted} />
          </Pressable>
          {game.host && <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${game.name}`}
            accessibilityState={{ disabled: deletingId !== null, busy: game.id === deletingId }}
            disabled={deletingId !== null} onPress={() => confirmDelete(game)}
            className="active:opacity-70" style={s.deleteAction}>
            {game.id === deletingId ? <ActivityIndicator color={b.danger} /> : <Ionicons name="trash-outline" size={19} color={b.danger} />}
          </Pressable>}
        </View>
      )}
    </ScrollView>
  </View>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  content: { padding: 20, paddingBottom: 40, gap: 12 },
  card: { padding: 14, gap: 9, borderRadius: 13, borderWidth: 1, borderColor: b.edge, backgroundColor: b.elevated },
  title: { color: b.premium, fontSize: 21, fontWeight: '800', marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', borderRadius: 11, backgroundColor: b.elevated, borderWidth: 1, borderColor: b.edge },
  rowLink: { flex: 1, minHeight: 64, padding: 13, flexDirection: 'row', alignItems: 'center', gap: 12 },
  deleteAction: { minWidth: 48, minHeight: 48, marginRight: 5, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  label: { color: b.premium, fontWeight: '700', fontSize: 15 },
  subtle: { color: b.muted, lineHeight: 19, fontSize: 14 },
});
