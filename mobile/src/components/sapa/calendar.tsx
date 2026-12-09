import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, SectionList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import { fetchSapaCalendar, sapaCalendarSeasons, sapaEventRegion, sapaEventSeason, sapaEventTier, sapaSeasonDay, type SapaCalendarEvent } from '@/lib/sapa-federation';
import { lightSapaTone } from '@/theme/sapa';
import { lightBrand as b, loadingBlue } from '@/theme/tokens';

const monthName = new Intl.DateTimeFormat('en-ZA', { month: 'long', timeZone: 'UTC' });
type Filter = 'Season' | 'Tier' | 'Region';

function CalendarRow({ event, onPress }: { event: SapaCalendarEvent; onPress: () => void }) {
  const start = event.start_date;
  const end = event.end_date;
  const sameMonth = !!start && !!end && start.slice(0, 7) === end.slice(0, 7);
  const day = start ? Number(start.slice(8)) : null;
  const dayRange = day && end && end !== start && sameMonth ? `${day}–${Number(end.slice(8))}` : day;
  const month = start ? monthName.format(new Date(start + 'T12:00:00Z')) : null;
  const tier = sapaEventTier(event);
  const tone = lightSapaTone(tier);
  const venue = [...new Set([event.venue, event.city].filter(Boolean))].join(', ');

  const title = event.event_name || 'SAPA event';
  const spokenDate = event.event_dates?.trim() || (start ? `${dayRange} ${month}` : 'Dates to be confirmed');
  return <Pressable accessibilityRole="button" accessibilityLabel={[title, spokenDate, venue, tier].filter(Boolean).join(', ')}
    onPress={onPress} style={s.event}>
    <View style={s.date} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {month && <Text style={s.month}>{month.slice(0, 3).toUpperCase()}</Text>}
      <Text style={s.day}>{dayRange || '—'}</Text>
    </View>
    <View style={s.eventDetails}>
      <Text style={s.eventTitle}>{title}</Text>
      {!!venue && <View style={s.venue}><Ionicons name="location-outline" size={14} color={b.muted} /><Text style={s.venueText}>{venue}</Text></View>}
      {!start && <Text style={s.muted}>Dates to be confirmed</Text>}
      {start && end && start !== end && !sameMonth && <Text style={s.muted}>{event.event_dates || `${day} ${month} – ${Number(end.slice(8))} ${monthName.format(new Date(end + 'T12:00:00Z'))}`}</Text>}
      {!!tier && <Text style={[s.tier, { color: tone.text, backgroundColor: tone.bg }]}>{tier}</Text>}
    </View>
    <Ionicons name="chevron-forward" size={17} color={b.premium} />
  </Pressable>;
}

function FilterButton({ filter, label, open, onPress }: { filter: Filter; label: string; open: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`${filter}, ${label}`} accessibilityState={{ expanded: open }}
    onPress={onPress} style={[s.filter, filter === 'Season' ? s.year : s.flex]}>
    <Text numberOfLines={1} style={[s.filterLabel, filter === 'Season' && s.yearLabel]}>{label}</Text>
    <Ionicons name="chevron-down" size={17} color={b.premium} />
  </Pressable>;
}

export function SapaCalendar({ federationId }: { federationId: string }) {
  const router = useRouter();
  const bottom = useTabScenePadding();
  const today = sapaSeasonDay(new Date());
  const [events, setEvents] = useState<SapaCalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [season, setSeason] = useState('');
  const [tier, setTier] = useState('');
  const [region, setRegion] = useState('');
  const [openFilter, setOpenFilter] = useState<Filter | null>(null);

  useFocusEffect(useCallback(() => {
    let active = true;
    setLoading(true);
    setError(false);
    void fetchSapaCalendar(federationId, today).then(items => {
      if (active) setEvents(items);
    }).catch(() => {
      if (active) setError(true);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [federationId, today, retry]));

  const seasons = sapaCalendarSeasons(events, today);
  const activeSeason = seasons.includes(season) ? season : seasons[0];
  const seasonEvents = events.filter(event => sapaEventSeason(event, seasons[0]) === activeSeason);
  const optionsFor = (getter: (event: SapaCalendarEvent) => string) =>
    [...new Set(seasonEvents.map(getter).filter(Boolean))].sort((left, right) => left.localeCompare(right));
  const tiers = optionsFor(sapaEventTier);
  const regions = optionsFor(sapaEventRegion);
  const activeTier = tiers.includes(tier) ? tier : '';
  const activeRegion = regions.includes(region) ? region : '';
  const sections = useMemo(() => {
    const groups = new Map<string, { title: string; data: SapaCalendarEvent[] }>();
    for (const event of events) {
      if (sapaEventSeason(event, seasons[0]) !== activeSeason) continue;
      if (activeTier && sapaEventTier(event) !== activeTier) continue;
      if (activeRegion && sapaEventRegion(event) !== activeRegion) continue;
      const key = event.start_date?.slice(0, 7) || 'tbc';
      if (!groups.has(key)) groups.set(key, {
        title: key === 'tbc' ? 'Dates to be confirmed' : monthName.format(new Date(key + '-01T12:00:00Z')),
        data: [],
      });
      groups.get(key)!.data.push(event);
    }
    return [...groups.values()];
  }, [events, seasons[0], activeSeason, activeTier, activeRegion]);

  const choices = {
    Season: { options: seasons, value: activeSeason, change: (value: string) => { setSeason(value); setTier(''); setRegion(''); }, all: '' },
    Tier: { options: ['', ...tiers], value: activeTier, change: setTier, all: 'All tiers' },
    Region: { options: ['', ...regions], value: activeRegion, change: setRegion, all: 'All regions' },
  };
  const close = () => setOpenFilter(null);
  const refresh = () => setRetry(value => value + 1);

  return <>
    <SectionList sections={sections} keyExtractor={event => String(event.id)} stickySectionHeadersEnabled={false}
      contentContainerStyle={[s.content, { paddingBottom: bottom }]} refreshing={loading && events.length > 0} onRefresh={refresh}
      ListHeaderComponent={<>
        <View style={s.heading}><Text accessibilityRole="header" style={[s.title, s.flex]}>SAPA Calendar</Text>
          <FilterButton filter="Season" label={activeSeason} open={openFilter === 'Season'} onPress={() => setOpenFilter('Season')} />
        </View>
        <View style={s.filters}>
          <FilterButton filter="Tier" label={activeTier || 'All tiers'} open={openFilter === 'Tier'} onPress={() => setOpenFilter('Tier')} />
          <FilterButton filter="Region" label={activeRegion || 'All regions'} open={openFilter === 'Region'} onPress={() => setOpenFilter('Region')} />
        </View>
        {loading && !events.length && <ActivityIndicator accessibilityLabel="Loading SAPA events" color={loadingBlue} style={s.status} />}
        {error && <Pressable accessibilityRole="button" onPress={refresh} style={s.status}>
          <Text style={s.muted}>The SAPA calendar could not load.</Text><Text style={s.retry}>Try again</Text>
        </Pressable>}
      </>}
      ListEmptyComponent={!loading && !error ? <Text style={[s.muted, s.status]}>No upcoming events match these filters.</Text> : null}
      renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={s.sectionTitle}>{section.title}</Text>}
      renderItem={({ item }) => <CalendarRow event={item} onPress={() => router.push({ pathname: '/events/[id]', params: { id: item.slug || String(item.id) } })} />} />
    {openFilter && <Modal transparent animationType="fade" visible onRequestClose={close}>
      <View accessibilityViewIsModal style={s.backdrop}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close filter" style={StyleSheet.absoluteFill} onPress={close} />
        <SafeAreaView edges={['bottom', 'left', 'right']} style={s.filterSheet}>
          <View style={s.sheetHeader}>
            <Text accessibilityRole="header" style={[s.title, s.flex]}>{openFilter}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close filter options" onPress={close} style={s.close}>
              <Ionicons name="close" size={24} color={b.premium} />
            </Pressable>
          </View>
          <ScrollView bounces={false}>
            {choices[openFilter].options.map(option => {
              const choice = choices[openFilter];
              return <Pressable key={option} accessibilityRole="radio" accessibilityState={{ checked: choice.value === option }}
                onPress={() => { choice.change(option); close(); }} style={s.option}>
                <Text style={[s.optionLabel, s.flex]}>{option || choice.all}</Text>
                {choice.value === option && <Ionicons name="checkmark" size={20} color={b.accent} />}
              </Pressable>;
            })}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>}
  </>;
}

const s = StyleSheet.create({
  content: { padding: 16, gap: 8 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontSize: 23, fontWeight: '700', color: b.premium },
  flex: { flex: 1, minWidth: 0 },
  filters: { flexDirection: 'row', gap: 8, marginTop: 10, marginBottom: 2 },
  filter: { minHeight: 44, paddingHorizontal: 13, gap: 8, flexDirection: 'row', alignItems: 'center', backgroundColor: b.elevated, borderColor: b.edge, borderWidth: 1, borderRadius: 22 },
  year: { minWidth: 82, flexShrink: 0, justifyContent: 'space-between' },
  yearLabel: { flex: 0 },
  filterLabel: { flex: 1, color: b.premium, fontSize: 13, fontWeight: '500' },
  sectionTitle: { marginTop: 10, marginBottom: 3, color: b.premium, fontSize: 20, fontWeight: '700' },
  event: { minHeight: 86, gap: 12, padding: 12, backgroundColor: b.elevated, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth, borderColor: b.edge, flexDirection: 'row', alignItems: 'center' },
  date: { width: 62, minHeight: 58, justifyContent: 'center', alignItems: 'center', borderRadius: 9, backgroundColor: b.surface, gap: 3 },
  month: { color: b.accent, fontSize: 11, fontWeight: '700' },
  day: { color: b.premium, fontSize: 17, fontVariant: ['tabular-nums'], fontWeight: '700' },
  eventDetails: { flex: 1, minWidth: 0, gap: 4 },
  eventTitle: { color: b.premium, fontSize: 15, fontWeight: '700' },
  venue: { flexDirection: 'row', alignItems: 'flex-start', gap: 3 },
  venueText: { flex: 1, color: b.muted, fontSize: 12, lineHeight: 16 },
  tier: { alignSelf: 'flex-start', paddingVertical: 3, paddingHorizontal: 8, borderRadius: 10, fontSize: 11, fontWeight: '700' },
  muted: { color: b.muted, fontSize: 13, lineHeight: 19 },
  status: { paddingVertical: 20, alignItems: 'center', textAlign: 'center' },
  retry: { color: b.accent, fontWeight: '700', paddingTop: 8 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#16251F66' },
  filterSheet: { maxHeight: '70%', backgroundColor: b.elevated, paddingHorizontal: 20, borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  sheetHeader: { minHeight: 58, flexDirection: 'row', gap: 8, alignItems: 'center' },
  close: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge },
  optionLabel: { color: b.premium, fontSize: 15 },
});
