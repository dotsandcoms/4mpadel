import { Ionicons } from '@expo/vector-icons';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DiscoverySearch } from '@/components/events/discovery-controls';
import { WebsiteHeader } from '@/components/events/website-ui';
import { HomeAction } from '@/components/home-action';
import { NativeSegmentedControl } from '@/components/native-segmented-control';
import { LocalRankings } from '@/components/rankings/local-rankings';
import { CurrentSapaLicence } from '@/components/sapa/current-licence';
import { SapaCalendar } from '@/components/sapa/calendar';
import { SapaEmblem } from '@/components/sapa/emblem';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import { fetchSapaFederation, SAPA_NAME, SAPA_PUBLIC_EMAIL, type SapaFederation } from '@/lib/sapa-federation';
import { lightBrand as b, loadingBlue } from '@/theme/tokens';

const tabs = ['Calendar', 'Rankings', 'Licenses', 'Contact'] as const;
const rankingGenders = [{ value: 'men', label: 'Men' }, { value: 'women', label: 'Women' }];

function ContactLink({ label, value, href, icon }: { label: string; value: string; href: string; icon: 'mail-outline' | 'call-outline' }) {
  return <Pressable accessibilityRole="link" accessibilityLabel={`${label}, ${value}`}
    onPress={() => { void Linking.openURL(href).catch(() => Alert.alert(`Could not open ${label.toLowerCase()}`, value)); }}
    style={s.contactLink}>
    <Ionicons name={icon} size={21} color={b.accent} />
    <View style={s.flex}><Text style={s.contactLabel}>{label}</Text><Text style={s.contactValue}>{value}</Text></View>
    <Ionicons name="chevron-forward" size={17} color={b.muted} />
  </Pressable>;
}

export default function SapaFederationScreen() {
  const router = useRouter();
  const bottom = useTabScenePadding();
  const [tab, setTab] = useState<typeof tabs[number]>('Calendar');
  const [fed, setFed] = useState<SapaFederation | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const [gender, setGender] = useState('men');
  const [query, setQuery] = useState('');

  useFocusEffect(useCallback(() => {
    let active = true;
    void fetchSapaFederation().then(data => {
      if (!active) return;
      setFed(data);
      setState('ready');
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [retry]));

  const email = fed?.contact_email?.trim() || SAPA_PUBLIC_EMAIL;
  const phone = fed?.contact_phone?.trim() || '';
  const phoneLink = phone.replace(/[^0-9+]/g, '');

  return <SafeAreaView edges={['top', 'left', 'right']} style={s.screen}>
    <Stack.Screen options={{ headerShown: false }} />
    <WebsiteHeader />
    <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.canGoBack() ? router.back() : router.replace('/')} style={s.back}>
      <Ionicons name="chevron-back" size={24} color={b.premium} />
    </Pressable>
    <View style={s.hero}>
      <SapaEmblem size={78} />
      <View style={s.flex}>
        <Text accessibilityRole="header" style={s.title}>SAPA</Text>
        <Text style={s.name}>{fed?.name || SAPA_NAME}</Text>
      </View>
    </View>
    <View accessibilityRole="tablist" accessibilityLabel="SAPA federation" style={s.tabs}>
      {tabs.map(item => <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: item === tab }} onPress={() => setTab(item)} style={[s.tab, item === tab && s.activeTab]}>
        <Text style={[s.tabLabel, item === tab && s.activeLabel]}>{item}</Text>
      </Pressable>)}
    </View>
    <View style={[s.flex, tab !== 'Calendar' && s.hidden]}>
      {fed ? <SapaCalendar federationId={fed.id} /> : state === 'loading' ? <ActivityIndicator accessibilityLabel="Loading SAPA federation" color={loadingBlue} style={s.status} /> :
        <View style={s.content}>
          <Text style={s.body}>{state === 'error' ? 'The SAPA calendar could not load.' : 'The SAPA calendar is unavailable.'}</Text>
          {state === 'error' && <HomeAction label="Try again" onPress={() => { setState('loading'); setRetry(value => value + 1); }} />}
        </View>}
    </View>
    {tab === 'Rankings' && <View style={s.flex}>
      <View style={s.rankingFilters}>
        <Text accessibilityRole="header" style={s.heading}>Official SAPA Rankings</Text>
        <NativeSegmentedControl label="SAPA ranking category" value={gender} options={rankingGenders} onChange={setGender} />
        <DiscoverySearch value={query} onChange={setQuery} placeholder="Search players" />
      </View>
      <LocalRankings embedded query={query} gender={gender} />
    </View>}
    {tab === 'Licenses' && <ScrollView contentContainerStyle={[s.content, { paddingBottom: bottom }]}>
      <Text accessibilityRole="header" style={s.heading}>SAPA licence</Text>
      <CurrentSapaLicence logoUrl={fed?.logo_url?.trim() || null} />
      <HomeAction label="Buy or renew a licence" kind="primary" fullWidth onPress={() => router.push('/license')} />
    </ScrollView>}
    {tab === 'Contact' && <ScrollView contentContainerStyle={[s.content, { paddingBottom: bottom }]}>
      <Text accessibilityRole="header" style={s.heading}>Contact SAPA</Text>
      <View style={s.contactCard}>
        <ContactLink label="Email" value={email} href={`mailto:${encodeURIComponent(email).replace('%40', '@')}`} icon="mail-outline" />
        {/^\+?\d{6,15}$/.test(phoneLink) && <ContactLink label="Phone" value={phone} href={`tel:${phoneLink}`} icon="call-outline" />}
      </View>
    </ScrollView>}
  </SafeAreaView>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: b.page },
  flex: { flex: 1, minWidth: 0 },
  hidden: { display: 'none' },
  back: { marginLeft: 6, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingTop: 2, paddingBottom: 19 },
  title: { color: b.premium, fontSize: 38, lineHeight: 43, fontWeight: '800', letterSpacing: -1.2 },
  name: { color: b.muted, fontSize: 14, lineHeight: 19 },
  tabs: { flexDirection: 'row', marginHorizontal: 16, backgroundColor: b.elevated, borderRadius: 12, overflow: 'hidden' },
  tab: { flex: 1, justifyContent: 'center', alignItems: 'center', minHeight: 44, paddingHorizontal: 4, borderBottomColor: 'transparent', borderBottomWidth: 2 },
  activeTab: { borderBottomColor: b.accent },
  tabLabel: { textAlign: 'center', color: b.premium, fontSize: 13, fontWeight: '500' },
  activeLabel: { color: b.accent, fontWeight: '700' },
  content: { padding: 16, gap: 14 },
  heading: { color: b.premium, fontSize: 23, fontWeight: '700' },
  body: { color: b.muted, fontSize: 15, lineHeight: 21 },
  status: { paddingTop: 22 },
  rankingFilters: { paddingHorizontal: 16, paddingVertical: 14, gap: 10 },
  contactCard: { borderRadius: 14, overflow: 'hidden', backgroundColor: b.elevated },
  contactLink: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, padding: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: b.edge },
  contactLabel: { color: b.muted, fontSize: 12, paddingBottom: 3 },
  contactValue: { color: b.premium, fontSize: 15, fontWeight: '600' },
});
