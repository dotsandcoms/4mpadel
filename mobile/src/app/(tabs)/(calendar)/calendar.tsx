import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ErrorBanner } from '@/components/error-banner';
import { FieldColors } from '@/components/field-colors';
import { HomeAction } from '@/components/home-action';
import { TourTarget, ContextualTip } from '@/components/guided-tour';
import { HomeSourcePicker } from '@/components/home-source-picker';
import { NativeSegmentedControl } from '@/components/native-segmented-control';
import { SelectField } from '@/components/select-field';
import { CalendarEventCard } from '@/components/events/calendar-event-card';
import { DiscoveryChoices, DiscoveryFilterGroup, DiscoveryFilterSheet, DiscoverySearch, discoveryStyles as s } from '@/components/events/discovery-controls';
import { ProTourCalendar } from '@/components/events/pro-tour-calendar';
import { WebsiteHeader } from '@/components/events/website-ui';
import { useAnalyticsSearch } from '@/hooks/use-analytics-search';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import { trackEvent } from '@/lib/analytics';
import { currentEmail, fetchCalendarEvents, fetchScheduledIds, setEventScheduled, type EventDetail } from '@/lib/events';
import { calendarParticipationParams, fetchSchedule, isMyCalendarEntry, type CalendarEvent } from '@/lib/home';
import { supabase } from '@/lib/supabase';
import { filterEvents, type EventFilters } from '@/lib/event-rules';
import { loadingBlue, lightBrand as b } from '@/theme/tokens';

const tierOptions = [
  { value: 'sapa-pro-tour', label: 'SAPA Pro Tour' },
  { value: 'silver-bronze', label: 'Silver/Bronze' },
  { value: '', label: 'All' },
];
const defaultFilters: EventFilters = { search: '', timing: 'upcoming', city: '', tier: 'sapa-pro-tour', status: 'active' };
const timings = [{ value: 'upcoming', label: 'Upcoming' }, { value: 'past', label: 'Past' }, { value: 'saved', label: 'My schedule' }];
const fieldColors = { ...b, soft: b.glass, selection: '#38601833' };

export default function CalendarScreen() {
  const { circuit, timing } = useLocalSearchParams<{ circuit?: string; timing?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const pro = circuit === 'pro';
  return <View style={{ flex: 1, backgroundColor: b.page, paddingTop: insets.top }}>
    <WebsiteHeader />
    <TourTarget id="events.circuits" style={{ marginHorizontal: 16, marginTop: 8, marginBottom: 4 }}>
      <HomeSourcePicker value={pro ? 'international' : '4m'} onChange={next => {
        const value = next === 'international' ? 'pro' : 'sa';
        void trackEvent('feature_interaction', { feature: 'event_calendar', action: 'tab', selection: value });
        router.setParams({ circuit: value });
      }} />
    </TourTarget>
    {pro ? <ProTourCalendar initialTiming={timing === 'past' ? 'past' : 'upcoming'} /> : <SouthAfricaCalendar />}
  </View>;
}

function SouthAfricaCalendar() {
  const router = useRouter();
  const bottom = useTabScenePadding();
  const list = useRef<FlatList<EventDetail>>(null);
  const [events, setEvents] = useState<EventDetail[]>([]);
  const [saved, setSaved] = useState<number[]>([]);
  const [myEvents, setMyEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const saving = useRef(new Set<number>());
  const [savingIds, setSavingIds] = useState<number[]>([]);
  const [filters, setFilters] = useState<EventFilters>(defaultFilters);
  const [eventType, setEventType] = useState('All');
  const [showFilters, setShowFilters] = useState(false);
  const request = useRef(0);
  const actor = useRef<string | null | undefined>(undefined);
  const scheduleRead = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    const id = ++request.current;
    scheduleRead.current?.abort();
    const controller = new AbortController();
    scheduleRead.current = controller;
    setLoading(true); setError('');
    try {
      const [rows, email] = await Promise.all([fetchCalendarEvents(), currentEmail()]);
      if (id !== request.current) return;
      setEvents(rows);
      if (!email) { setSaved([]); setMyEvents([]); return; }
      const schedule = await fetchSchedule(email, true, controller.signal).catch(() => null);
      if (id !== request.current) return;
      if (schedule) {
        const own = [...schedule.upcoming, ...schedule.past];
        setSaved(own.filter(event => event.fromSchedule).map(event => event.id));
        setMyEvents(own.filter(isMyCalendarEntry));
      } else {
        const ids = await fetchScheduledIds(email);
        if (id !== request.current) return;
        setSaved(ids);
        setMyEvents([]);
      }
    } catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : 'Could not load events. Please try again.'); }
    finally { if (id === request.current) setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => {
    let active = true;
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const previous = actor.current;
      actor.current = session?.user.id ?? null;
      if (previous === undefined || previous === actor.current) return;
      request.current++;
      scheduleRead.current?.abort();
      saving.current.clear(); setSavingIds([]); setSaved([]); setMyEvents([]); setLoading(true);
      void Promise.resolve().then(() => { if (active) void load(); });
    });
    void load();
    return () => { active = false; request.current++; scheduleRead.current?.abort(); data.subscription.unsubscribe(); };
  }, [load]));
  const viewingSchedule = filters.timing === 'saved';
  const scheduleIds = useMemo(() => [...new Set([...saved, ...myEvents.map(event => event.id)])], [saved, myEvents]);
  const displayedEvents = useMemo(() => {
    if (!viewingSchedule) return events;
    const combined = new Map(events.map(event => [event.id, event]));
    for (const event of myEvents) combined.set(event.id, { ...event, ...combined.get(event.id) });
    return [...combined.values()];
  }, [events, myEvents, viewingSchedule]);
  const rows = useMemo(() => filterEvents(displayedEvents, { ...filters, tier: viewingSchedule ? '' : filters.tier }, scheduleIds)
    .filter(event => eventType === 'All' || (eventType === 'Leagues' ? event.is_league : !event.is_league)),
  [displayedEvents, filters, viewingSchedule, scheduleIds, eventType]);
  useAnalyticsSearch(filters.search, rows.length, 'events', !loading);
  const cities = useMemo(() => [...new Set(displayedEvents.map(e => e.city).filter((s): s is string => !!s))].sort(), [displayedEvents]);
  const toggleSaved = async (id: number) => {
    if (saving.current.has(id)) return;
    saving.current.add(id); setSavingIds([...saving.current]); setSaveError('');
    const next = !saved.includes(id), owner = actor.current;
    try { await setEventScheduled(id, next); if (owner === actor.current) setSaved(ids => next ? [...ids, id] : ids.filter(value => value !== id)); }
    catch (e) { if (owner === actor.current) setSaveError(e instanceof Error ? e.message : 'Could not update your schedule.'); }
    finally { if (owner === actor.current) { saving.current.delete(id); setSavingIds([...saving.current]); } }
  };
  const changeTiming = (value: string) => {
    if (value !== 'upcoming' && value !== 'past' && value !== 'saved') return;
    void trackEvent('feature_interaction', { feature: 'event_calendar', action: 'filter', selection: value });
    setFilters(f => ({ ...f, timing: value }));
  };
  const clear = () => {
    setFilters(f => ({ ...defaultFilters, timing: f.timing, tier: viewingSchedule ? f.tier : defaultFilters.tier }));
    setEventType('All');
  };
  const count = Number(!!filters.city) + Number(eventType !== 'All') + Number(filters.status !== 'active');
  return <View style={{ flex: 1 }}>
    <FlatList ref={list} style={{ flex: 1 }} data={rows} keyExtractor={item => String(item.id)} refreshing={loading && events.length > 0} onRefresh={load}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingBottom: bottom }}
      ListHeaderComponent={<>
        <View style={s.headingBlock}>
          <Text accessibilityRole="header" style={s.heading}>Tournaments</Text>
          <Text style={s.description}>Find tournaments, enter and earn ranking points</Text>
          <ContextualTip chapter="events" style={{ marginTop: 12 }} />
        </View>
        <TourTarget id="events.search" onReveal={() => list.current?.scrollToOffset({ offset: 0, animated: false })} style={s.searchBlock}><DiscoverySearch value={filters.search} onChange={search => setFilters(f => ({ ...f, search }))}
          placeholder="Event, city or venue" filterCount={count} onFilters={() => setShowFilters(true)} /></TourTarget>
        {!viewingSchedule && <DiscoveryChoices label="Tier" value={filters.tier} options={tierOptions}
          onChange={tier => {
            void trackEvent('feature_interaction', { feature: 'event_calendar', action: 'filter', selection: 'specific_tier' });
            setFilters(f => ({ ...f, tier }));
          }} />}
        <TourTarget id="events.dates" onReveal={() => list.current?.scrollToOffset({ offset: 0, animated: false })} style={s.timing}><NativeSegmentedControl label="Event dates" value={filters.timing} options={timings} onChange={changeTiming} /></TourTarget>
        <View style={s.results}>
          <Text accessibilityLiveRegion="polite" style={s.caption}>{loading && !events.length ? 'Loading events…' : `${rows.length} ${rows.length === 1 ? 'event' : 'events'}${filters.city ? ` · ${filters.city}` : ''}${eventType !== 'All' ? ` · ${eventType}` : ''}`}</Text>
        </View>
        {!!error && <View style={s.empty}><Text style={s.emptyTitle}>Calendar unavailable</Text><Text style={s.caption}>{error}</Text><HomeAction label="Retry" onPress={() => void load()} /></View>}
      </>}
      ListEmptyComponent={!error ? loading ? <ActivityIndicator color={loadingBlue} style={{ margin: 32 }} /> : <View style={s.empty}>
        <Text style={s.emptyTitle}>{viewingSchedule && !scheduleIds.length ? 'Your schedule starts here' : 'No matching events'}</Text>
        <Text style={s.caption}>{viewingSchedule && !scheduleIds.length ? 'Entries, team requests and saved events appear here' : 'Try another search, or clear your filters'}</Text>
        <HomeAction label="Clear filters" onPress={clear} />
      </View> : null}
      renderItem={({ item, index }) => <CalendarEventCard tour={index === 0} onTourReveal={() => list.current?.scrollToIndex({ index: 0, animated: false, viewOffset: 16 })} event={item} saved={saved.includes(item.id)} saving={savingIds.includes(item.id)}
        onSave={() => void toggleSaved(item.id)} onPress={() => router.push({ pathname: '/events/[id]',
          params: calendarParticipationParams(item) ?? { id: String(item.id) } })} />} />
    <DiscoveryFilterSheet visible={showFilters} onClose={() => setShowFilters(false)} onClear={() => { setFilters(f => ({ ...f, city: '', status: 'active' })); setEventType('All'); }} resultLabel={`Show ${rows.length} ${rows.length === 1 ? 'event' : 'events'}`}>
      <DiscoveryFilterGroup title="Event type"><NativeSegmentedControl label="Event type" value={eventType}
        options={['All', 'Leagues', 'Tournaments'].map(value => ({ value, label: value }))} onChange={value => {
          void trackEvent('feature_interaction', { feature: 'event_calendar', action: 'filter', selection: value.toLowerCase() }); setEventType(value);
        }} /></DiscoveryFilterGroup>
      <DiscoveryFilterGroup title="Event status"><FieldColors.Provider value={fieldColors}>
        <SelectField label="Event status" value={filters.status || 'active'} onChange={value => setFilters(f => ({ ...f, status: value as EventFilters['status'] }))} options={[{ value: 'active', label: 'Active events' }, { value: 'cancelled', label: 'Cancelled events' }, { value: 'all', label: 'All events' }]} />
      </FieldColors.Provider></DiscoveryFilterGroup>
      <FieldColors.Provider value={fieldColors}><SelectField label="City" value={filters.city} searchable options={[{ value: '', label: 'All cities' }, ...cities.map(city => ({ value: city, label: city }))]}
        onChange={city => { void trackEvent('feature_interaction', { feature: 'event_calendar', action: 'filter', selection: city ? 'specific_city' : 'all_cities' }); setFilters(f => ({ ...f, city })); }} /></FieldColors.Provider>
    </DiscoveryFilterSheet>
    <ErrorBanner message={saveError || error || null} top={8} />
  </View>;
}
