import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { Redirect, Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { supabase } from '@/lib/supabase';
import { directMessageHref } from '@/lib/messaging';
import { useMessagingInbox } from '@/components/messaging/messaging-provider';
import { ChatAvatar, ChatButton, ChatNotice } from '@/components/messaging/ui';
import { ErrorBanner } from '@/components/error-banner';
import { usePrivateMessagingScreen } from '@/hooks/use-private-messaging-screen';
import { HomeAction } from '@/components/home-action';
import { loadingBlue, lightBrand as b } from '@/theme/tokens';

type Player = { id: string; name: string; image_url: string | null; home_club: string | null };

export default function NewMessage() {
  const { playerId } = useLocalSearchParams<{ playerId?: string }>();
  if (playerId && /^[1-9]\d*$/.test(playerId)) return <Redirect href={directMessageHref(playerId)} />;
  return <PlayerPicker />;
}

function PlayerPicker() {
  const router = useRouter(), inbox = useMessagingInbox(), active = usePrivateMessagingScreen();
  const [query, setQuery] = useState(''), [players, setPlayers] = useState<Player[]>([]);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const interactive = inbox.status?.interactive;
  useEffect(() => {
    setPlayers([]); setError(''); setLoading(false);
    const name = query.trim();
    if (!active || !interactive || name.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const { data, error: issue } = await supabase.from('players_public').select('id,name,image_url,home_club')
          .ilike('name', `%${name.replace(/[\\%_]/g, '\\$&')}%`).order('name').limit(30).abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (issue) throw issue;
        setPlayers((data || []).map(player => ({ ...player, id: String(player.id) })));
      } catch {
        if (!controller.signal.aborted) setError('Could not find players. Please try again.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [query, active, interactive, inbox.owner]);

  return <View style={{ flex: 1, backgroundColor: b.page, padding: 20 }}>
    <Stack.Screen options={{ headerShown: true, headerBackButtonDisplayMode: 'minimal', title: 'New message', headerTintColor: b.premium, headerStyle: { backgroundColor: b.page }, headerShadowVisible: false }} />
    {active && interactive && <>
      {inbox.status?.groupsEnabled && <View style={{ marginBottom: 16 }}><HomeAction label="New group chat" icon="people" kind="outline" fullWidth onPress={() => router.push('/messages/group')} /></View>}
      <TextInput accessibilityLabel="Find a player by name" placeholder="Search players by name" placeholderTextColor={b.placeholder} value={query} onChangeText={setQuery} style={{ minHeight: 50, backgroundColor: b.elevated, color: b.premium, borderRadius: 14, paddingHorizontal: 16, borderWidth: 1, borderColor: b.edge }} />
      {loading && <ActivityIndicator style={{ margin: 20 }} color={loadingBlue} />}
      <FlatList keyboardShouldPersistTaps="handled" data={players} keyExtractor={player => player.id} renderItem={({ item }) => (
        <Pressable accessibilityRole="button" onPress={() => router.replace(directMessageHref(item.id))} style={{ flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 16, borderBottomWidth: 1, borderColor: b.edge }}>
          <ChatAvatar name={item.name} image={item.image_url} />
          <View><Text style={{ color: b.premium, fontSize: 16, fontWeight: '600' }}>{item.name}</Text><Text style={{ color: b.muted, marginTop: 4 }}>{item.home_club || '4M Padel player'}</Text></View>
        </Pressable>
      )} />
    </>}
    {active && interactive === false && <>
      <ChatNotice title="A quick check before you chat">Complete messaging setup to start a chat.</ChatNotice>
      <ChatButton onPress={() => router.push('/settings/messaging')}>Messaging setup</ChatButton>
    </>}
    <ErrorBanner message={active ? error : null} />
  </View>;
}
