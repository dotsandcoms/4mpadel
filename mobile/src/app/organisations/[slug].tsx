import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { type ReactNode, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ClubIdentity } from '@/components/club-identity';
import { EventArtwork } from '@/components/event-artwork';
import { HomeAction } from '@/components/home-action';
import { clubLocation } from '@/lib/clubs';
import { formatEventRange } from '@/lib/home';
import { fetchOrganisationProfile, type OrganisationProfile } from '@/lib/organisations';
import { lightBrand as b, loadingBlue } from '@/theme/tokens';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
    {children}
  </View>;
}

function ProfileRow({ title, detail, leading, onPress }: { title: string; detail?: string; leading?: ReactNode; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={detail ? `${title}. ${detail}` : title} onPress={onPress} style={styles.row}>
    {leading}
    <View style={styles.rowContent}>
      <Text style={styles.rowTitle}>{title}</Text>
      {!!detail && <Text style={styles.detail}>{detail}</Text>}
    </View>
    <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={14} tintColor={b.muted} />
  </Pressable>;
}

export default function OrganisationScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const router = useRouter();
  const [profile, setProfile] = useState<OrganisationProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [linkError, setLinkError] = useState(false);
  const [revision, setRevision] = useState(0);
  const website = profile?.website;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setLinkError(false);
    setProfile(null);
    void fetchOrganisationProfile(slug, controller.signal).then(value => {
      if (!controller.signal.aborted) setProfile(value);
    }).catch(() => {
      if (!controller.signal.aborted) setError('The organisation couldn’t load.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [slug, revision]);

  function openWebsite(url: string) {
    setLinkError(false);
    void Linking.openURL(url).catch(() => setLinkError(true));
  }

  return <>
    <Stack.Screen options={{ headerShown: true, title: 'Organisation', headerTintColor: b.premium, headerStyle: { backgroundColor: b.page }, headerShadowVisible: false }} />
    <ScrollView style={styles.page} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      {loading && <ActivityIndicator color={loadingBlue} accessibilityLabel="Loading organisation" />}
      {!!error && <Text accessibilityRole="alert" style={styles.body}>{error}</Text>}
      {!loading && !profile && !error && <Text style={styles.body}>This organisation is unavailable.</Text>}
      {profile && <>
        {profile.cover && <Image source={{ uri: profile.cover }} style={styles.cover} contentFit="cover" accessible={false} />}
        <View style={styles.identity}>
          <ClubIdentity club={profile} size={64} />
          <View style={styles.rowContent}>
            <Text accessibilityRole="header" style={styles.title}>{profile.name}</Text>
            {!!profile.subtitle && <Text style={styles.body}>{profile.subtitle}</Text>}
          </View>
        </View>
        {(profile.sapaSanctioned || profile.verified) && <View style={styles.badges}>
          {profile.sapaSanctioned && <Text style={styles.badge}>SAPA approved organiser</Text>}
          {profile.verified && <Text style={styles.badge}>4M verified</Text>}
        </View>}
        {!!profile.about && <Section title="About"><Text style={styles.body}>{profile.about}</Text></Section>}
        {website && <View style={styles.website}>
          <HomeAction kind="outline" label="Organisation website" onPress={() => openWebsite(website)} />
          {linkError && <Text accessibilityRole="alert" style={styles.body}>The website couldn’t open.</Text>}
        </View>}
        {[{ title: 'Upcoming events', events: profile.upcoming }, { title: 'Recent events', events: profile.recent }].map(({ title, events }) => events.length > 0 && (
          <Section key={title} title={title}>
            {events.map(event => <ProfileRow key={event.id} title={event.name} detail={[formatEventRange(event.start, event.end), event.location].filter(Boolean).join(' · ')}
              leading={<EventArtwork uri={event.image} event={{ event_name: event.name, sapa_status: event.tier }} style={styles.poster} />}
              onPress={() => router.push({ pathname: '/events/[id]', params: { id: String(event.id) } })} />)}
          </Section>
        ))}
        {profile.clubs.length > 0 && <Section title="Host clubs">
          {profile.clubs.map(club => <ProfileRow key={club.id} title={club.name} detail={clubLocation(club)} leading={<ClubIdentity club={club} size={44} />}
            onPress={() => router.push({ pathname: '/clubs/[slug]', params: { slug: club.slug } })} />)}
        </Section>}
        {profile.albums.length > 0 && <Section title="Media">
          {profile.albums.map(album => <ProfileRow key={album.id} title={album.title} detail={album.date ? formatEventRange(album.date, null) : undefined}
            leading={album.cover ? <Image source={{ uri: album.cover }} contentFit="cover" style={styles.albumCover} accessible={false} /> : undefined}
            onPress={() => router.push({ pathname: '/media/[id]', params: { id: album.id } })} />)}
        </Section>}
        {profile.incomplete && <Text accessibilityRole="alert" style={styles.body}>Some organisation information couldn’t load.</Text>}
      </>}
      {(error || profile?.incomplete) && <HomeAction label="Retry" onPress={() => setRevision(value => value + 1)} />}
    </ScrollView>
  </>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  content: { padding: 20, paddingBottom: 32, gap: 18 },
  cover: { width: '100%', aspectRatio: 2.4, borderRadius: 16, backgroundColor: b.surface },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  title: { color: b.premium, fontSize: 24, lineHeight: 30, fontWeight: '600' },
  heading: { color: b.premium, fontSize: 18, lineHeight: 24, fontWeight: '600' },
  body: { color: b.muted, fontSize: 14, lineHeight: 21 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  badge: { color: b.accent, backgroundColor: b.surface, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, fontSize: 12 },
  section: { gap: 8, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge },
  row: { minHeight: 56, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowContent: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { color: b.premium, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  detail: { color: b.muted, fontSize: 12, lineHeight: 17 },
  poster: { width: 44, height: 60, borderRadius: 8 },
  albumCover: { width: 54, height: 44, borderRadius: 8 },
  website: { alignItems: 'flex-start', gap: 6 },
});
