import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HomeAction } from '@/components/home-action';
import { PlayerTeamLogo } from '@/components/players/player-team-logo';
import { fetchDirectory, isPlayerTeam, playerTeamNames, type DirectoryPlayer } from '@/lib/players';
import { lightBrand as b, loadingBlue } from '@/theme/tokens';

export default function PlayerTeamScreen() {
  const { team: slug } = useLocalSearchParams<{ team: string }>();
  const team = isPlayerTeam(slug) ? slug : null;
  const router = useRouter();
  const safe = useSafeAreaInsets();
  const [players, setPlayers] = useState<DirectoryPlayer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useFocusEffect(useCallback(() => {
    if (!team) return;
    const controller = new AbortController();
    setError(false);
    setLoading(true);
    setPlayers([]);
    void fetchDirectory(team, controller.signal).then(data => {
      if (!controller.signal.aborted) setPlayers(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [team, retry]));

  const title = team ? `Team ${playerTeamNames[team]}` : 'Player team';
  return <View style={s.page}>
    <Stack.Screen options={{ headerShown: true, title, headerTintColor: b.premium, headerBackButtonDisplayMode: 'minimal',
      headerStyle: { backgroundColor: b.page }, headerShadowVisible: false }} />
    <FlatList data={team ? players : []} keyExtractor={player => player.id}
      contentContainerStyle={[s.content, { paddingBottom: safe.bottom + 24 }]}
      ListHeaderComponent={team ? <View style={s.header}><PlayerTeamLogo team={team} size={76} /><Text accessibilityRole="header" style={s.title}>{title}</Text></View> : null}
      ListEmptyComponent={!team ? <Text style={s.meta}>This team is unavailable.</Text>
        : loading ? <ActivityIndicator color={loadingBlue} accessibilityLabel="Loading team players" />
        : error ? <View style={s.message}><Text accessibilityRole="alert" style={s.meta}>Team players couldn’t load.</Text>
          <HomeAction label="Try again" onPress={() => setRetry(value => value + 1)} /></View>
        : <Text style={s.meta}>No public players are assigned to this team yet.</Text>}
      renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityLabel={`View ${item.name}’s profile`}
        onPress={() => router.push({ pathname: '/players/[id]', params: { id: item.id } })} style={s.player}>
        {item.image_url ? <Image source={{ uri: item.image_url }} style={s.portrait} contentFit="cover" accessible={false} />
          : <View style={s.portrait}><Text style={s.initials}>{item.name.split(/\s+/).slice(0, 2).map(part => part[0]).join('')}</Text></View>}
        <View style={s.identity}>
          <Text style={s.name}>{item.name}</Text>
          {!!item.home_club && <Text style={s.meta}>{item.home_club}</Text>}
        </View>
        <Ionicons name="chevron-forward" size={16} color={b.muted} accessible={false} />
      </Pressable>} />
  </View>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  content: { padding: 16, gap: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 12 },
  title: { flex: 1, color: b.premium, fontSize: 24, fontWeight: '700' },
  player: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, padding: 12,
    borderWidth: 1, borderColor: b.edge, borderRadius: 12, backgroundColor: b.elevated },
  identity: { flex: 1, minWidth: 0, gap: 3 },
  portrait: { width: 40, height: 40, borderRadius: 20, backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center' },
  initials: { color: b.accent, fontSize: 13, fontWeight: '600' },
  name: { color: b.premium, fontSize: 15, fontWeight: '600' },
  meta: { color: b.muted, fontSize: 14 },
  message: { gap: 8, alignItems: 'flex-start' },
});
