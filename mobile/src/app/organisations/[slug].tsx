import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ClubIdentity } from '@/components/club-identity';
import { WebsiteHeader } from '@/components/events/website-ui';
import { OrganisationProfileDetails } from '@/components/organisation-workspace/profile-details';
import { HomeAction } from '@/components/home-action';
import { clubLocation } from '@/lib/clubs';
import { eventDayParts, formatEventRange } from '@/lib/home';
import { fetchOrganisationProfile, type OrganisationProfile } from '@/lib/organisations';
import { SapaProTourBadge } from '@/components/events/sapa-pro-tour-badge';
import { lightSapaTone, sapaLabel } from '@/theme/sapa';
import { lightBrand as b, loadingBlue } from '@/theme/tokens';

const tabs = ['Calendar', 'Clubs', 'Media', 'About'] as const;
type Tab = (typeof tabs)[number];
type OrganisationEvent = OrganisationProfile['upcoming'][number];

function ProfileRow({ title, detail, leading, onPress }: {
  title: string; detail?: string; leading?: ReactNode; onPress: () => void;
}) {
  return <TouchableOpacity activeOpacity={0.65} accessibilityRole="button" accessibilityLabel={[title, detail].filter(Boolean).join('. ')}
    onPress={onPress} style={styles.row}>
    {leading}
    <View style={styles.flex}>
      <Text style={styles.rowTitle}>{title}</Text>
      {!!detail && <Text style={styles.detail}>{detail}</Text>}
    </View>
    <Ionicons name="chevron-forward" size={16} color={b.muted} accessible={false} />
  </TouchableOpacity>;
}

function EventRow({ event, onPress, onClubPress }: {
  event: OrganisationEvent; onPress: () => void; onClubPress?: () => void;
}) {
  const start = event.start || event.end;
  const { day, month } = eventDayParts(start);
  const sameMonth = !!start && start.slice(0, 7) === event.end?.slice(0, 7);
  const spansMonths = !!start && !!event.end && !sameMonth;
  const endDay = sameMonth && event.end !== start ? eventDayParts(event.end).day : null;
  const date = formatEventRange(start, event.end) || 'Dates to be confirmed';
  const tier = sapaLabel(event.tier);
  const tone = lightSapaTone(tier);
  const venue = event.location ? <View style={styles.venue}>
    {event.clubLogo ? <Image source={{ uri: event.clubLogo }} style={styles.venueLogo} contentFit="contain" accessible={false} /> :
      <Ionicons name="location-outline" size={14} color={b.muted} accessible={false} />}
    <Text style={[styles.detail, styles.flex, onClubPress && styles.clubLabel]}>{event.location}</Text>
  </View> : null;
  const eventLink = <TouchableOpacity activeOpacity={0.65} accessibilityRole="button"
    accessibilityLabel={[event.name, date, event.location, event.isSapaProTour && 'SAPA Pro Tour', tier].filter(Boolean).join('. ')}
    onPress={onPress} style={onClubPress ? styles.eventLink : styles.row}>
    <View style={styles.dateTile} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {!!month && <Text style={styles.month}>{month}</Text>}
      <Text style={styles.day}>{endDay ? `${day}–${endDay}` : day}</Text>
    </View>
    <View style={styles.flex}>
      <Text style={styles.rowTitle}>{event.name}</Text>
      {!onClubPress && venue}
      {(!start || spansMonths) && <Text style={styles.detail}>{date}</Text>}
      {(event.isSapaProTour || !!tier) && <View style={styles.tags}>
        {event.isSapaProTour && <SapaProTourBadge />}
        {!!tier && <Text style={[styles.tier, { color: tone.text, backgroundColor: tone.bg }]}>{tier}</Text>}
      </View>}
    </View>
    <Ionicons name="chevron-forward" size={16} color={b.muted} accessible={false} />
  </TouchableOpacity>;
  if (!onClubPress) return eventLink;
  return <View style={styles.eventCard}>
    {eventLink}
    <TouchableOpacity activeOpacity={0.65} accessibilityRole="link" accessibilityLabel={`Club details for ${event.location}`}
      onPress={onClubPress} style={styles.clubLink}>
      <View style={styles.flex}>{venue}</View>
      <Ionicons name="chevron-forward" size={16} color={b.accent} accessible={false} />
    </TouchableOpacity>
  </View>;
}

export default function OrganisationScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const [profile, setProfile] = useState<OrganisationProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<Tab>('Calendar');

  useEffect(() => {
    setTab('Calendar');
  }, [slug]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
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

  const wrapTabs = fontScale > 1.5;
  const credentials = [profile?.sapaSanctioned && 'SAPA approved organiser', profile?.verified && '4M verified']
    .filter(Boolean).join(' · ');

  return <SafeAreaView style={styles.page}>
    <Stack.Screen options={{ headerShown: false }} />
    <WebsiteHeader />
    <ScrollView key={fontScale} contentContainerStyle={styles.content}>
      <TouchableOpacity activeOpacity={0.65} accessibilityRole="button" accessibilityLabel="Back" style={styles.back}
        onPress={() => router.canGoBack() ? router.back() : router.replace('/')}>
        <Ionicons name="chevron-back" size={24} color={b.premium} accessible={false} />
      </TouchableOpacity>
      {loading && <ActivityIndicator color={loadingBlue} accessibilityLabel="Loading organisation" />}
      {!!error && <Text accessibilityRole="alert" style={styles.body}>{error}</Text>}
      {!loading && !profile && !error && <Text style={styles.body}>This organisation is unavailable.</Text>}
      {profile && <>
        <View style={styles.identity}>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <ClubIdentity club={profile} size={76} />
          </View>
          <View style={styles.flex}>
            <Text accessibilityRole="header" style={styles.title}>{profile.name}</Text>
            {!!profile.subtitle && <Text style={styles.body}>{profile.subtitle}</Text>}
          </View>
        </View>
        <View accessibilityRole="tablist" accessibilityLabel="Organisation profile" style={[styles.tabs, wrapTabs && styles.wrappedTabs]}>
          {tabs.map(item => <TouchableOpacity key={item} activeOpacity={0.65} accessibilityRole="tab" accessibilityLabel={item}
            accessibilityState={{ selected: tab === item }} onPress={() => setTab(item)}
            style={[styles.tab, wrapTabs && styles.wideTab, tab === item && styles.activeTab]}>
            <Text style={[styles.tabLabel, tab === item && styles.activeLabel]}>{item}</Text>
          </TouchableOpacity>)}
        </View>
        <View style={styles.panel}>
          {tab === 'Calendar' && <>
            {!profile.upcoming.length && !profile.recent.length && !profile.incomplete &&
              <Text style={styles.body}>No events listed.</Text>}
            {[
              { title: 'Upcoming events', events: profile.upcoming },
              { title: 'Recent events', events: profile.recent },
            ].map(({ title, events }) => events.length > 0 && <View key={title} style={styles.group}>
              <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
              {events.map(event => {
                const { clubSlug } = event;
                return <EventRow key={event.id} event={event}
                  onPress={() => router.push({ pathname: '/events/[id]', params: { id: String(event.id) } })}
                  onClubPress={clubSlug ? () => router.push({ pathname: '/clubs/[slug]', params: { slug: clubSlug } }) : undefined} />;
              })}
            </View>)}
          </>}
          {tab === 'Clubs' && <View style={styles.group}>
            <Text accessibilityRole="header" style={styles.heading}>Host clubs</Text>
            {!profile.clubs.length && !profile.incomplete && <Text style={styles.body}>No host clubs listed.</Text>}
            {profile.clubs.map(club => <ProfileRow key={club.id} title={club.name} detail={clubLocation(club)}
              leading={<ClubIdentity club={club} size={48} />}
              onPress={() => router.push({ pathname: '/clubs/[slug]', params: { slug: club.slug } })} />)}
          </View>}
          {tab === 'Media' && <View style={styles.group}>
            <Text accessibilityRole="header" style={styles.heading}>Albums</Text>
            {!profile.albums.length && !profile.incomplete && <Text style={styles.body}>No published albums.</Text>}
            {profile.albums.map(album => <ProfileRow key={album.id} title={album.title}
              detail={album.date ? formatEventRange(album.date, null) : undefined}
              leading={album.cover ? <Image source={{ uri: album.cover }} contentFit="cover" style={styles.albumCover} accessible={false} /> : undefined}
              onPress={() => router.push({ pathname: '/media/[id]', params: { id: album.id } })} />)}
          </View>}
          {tab === 'About' && <View style={styles.group}>
            <Text accessibilityRole="header" style={styles.heading}>About {profile.name}</Text>
            {!!profile.about && <Text style={styles.body}>{profile.about}</Text>}
            {!!credentials && <Text style={styles.body}>{credentials}</Text>}
            {!!profile.cover && <Image source={{ uri: profile.cover }} style={styles.cover} contentFit="cover" accessible={false} />}
            {profile.details && <OrganisationProfileDetails {...profile.details} />}
            {!profile.about && !credentials && !profile.cover &&
              !profile.details?.contact.length && !profile.details?.socialLinks.length && !profile.details?.sponsors.length &&
              <Text style={styles.body}>No organisation details listed.</Text>}
          </View>}
        </View>
        {profile.incomplete && <Text accessibilityRole="alert" style={styles.body}>Some organisation information couldn’t load.</Text>}
      </>}
      {(error || profile?.incomplete) && <HomeAction label="Try again" onPress={() => setRevision(value => value + 1)} />}
    </ScrollView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  content: { width: '100%', maxWidth: 600, alignSelf: 'center', paddingHorizontal: 16, paddingBottom: 24 },
  back: { marginLeft: -8, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 8, paddingBottom: 20 },
  flex: { flex: 1, minWidth: 0, gap: 4 },
  title: { color: b.premium, fontSize: 32, fontWeight: '800', letterSpacing: -0.8 },
  body: { color: b.muted, fontSize: 15 },
  tabs: { flexDirection: 'row', backgroundColor: b.elevated, borderRadius: 12, overflow: 'hidden' },
  wrappedTabs: { flexWrap: 'wrap' },
  wideTab: { flexBasis: '50%', flexGrow: 0 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, padding: 4, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  activeTab: { borderBottomColor: b.accent },
  tabLabel: { textAlign: 'center', color: b.premium, fontSize: 13, fontWeight: '500' },
  activeLabel: { color: b.accent, fontWeight: '700' },
  panel: { paddingTop: 16, gap: 16 },
  group: { gap: 8 },
  heading: { color: b.premium, fontSize: 23, fontWeight: '700' },
  row: {
    flexDirection: 'row', alignItems: 'center', minHeight: 64, padding: 12, gap: 12,
    backgroundColor: b.elevated, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: b.edge,
  },
  eventCard: { backgroundColor: b.elevated, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: b.edge },
  eventLink: { flexDirection: 'row', alignItems: 'center', minHeight: 64, padding: 12, gap: 12 },
  clubLink: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 12, paddingVertical: 6, gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge },
  clubLabel: { color: b.accent, fontWeight: '600' },
  rowTitle: { color: b.premium, fontSize: 15, fontWeight: '700' },
  detail: { color: b.muted, fontSize: 13 },
  dateTile: { minHeight: 56, minWidth: 56, maxWidth: '33%', padding: 8, alignItems: 'center', justifyContent: 'center', gap: 2, backgroundColor: b.surface, borderRadius: 8 },
  month: { color: b.accent, fontSize: 11, fontWeight: '700' },
  day: { color: b.premium, fontSize: 17, fontWeight: '700', fontVariant: ['tabular-nums'], textAlign: 'center' },
  venue: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  venueLogo: { width: 28, height: 24 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  tier: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2, fontSize: 11, fontWeight: '700' },
  cover: { width: '100%', aspectRatio: 2.4, borderRadius: 12, backgroundColor: b.surface },
  albumCover: { width: 56, height: 48, borderRadius: 8 },
});
