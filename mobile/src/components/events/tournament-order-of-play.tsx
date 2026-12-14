import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useScreenActive } from '@/hooks/use-screen-active';
import { fetchNativeOrderOfPlay } from '@/lib/tournament-draw-data';
import { orderOfPlayBookings, orderOfPlayCourts, orderOfPlayDay, orderOfPlayDayLabel, type OrderOfPlayMatch } from '@/lib/tournament-order-of-play';
import type { RankedPlayer } from '@/lib/event-teams';
import type { EventDetail } from '@/lib/events';
import { lightBrand as b, loadingBlue } from '@/theme/tokens';
import { HomeAction } from '@/components/home-action';
import { Chip, Notice } from './event-ui';
import { TournamentDrawMatch } from './tournament-draw';

const pageSize = 24;

export function TournamentOrderOfPlay({ event, directory, refreshKey, divisionId, matchId }: {
  event: EventDetail; directory: RankedPlayer[]; refreshKey: number; divisionId?: string; matchId?: string;
}) {
  const active = useScreenActive();
  const [items, setItems] = useState<OrderOfPlayMatch[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [selectedDivision, setSelectedDivision] = useState(divisionId ?? '');
  const [search, setSearch] = useState('');
  const [visible, setVisible] = useState(pageSize);

  useEffect(() => {
    if (!active) return;
    let current = true;
    let refreshing = false;
    async function load() {
      if (refreshing) return;
      refreshing = true;
      setLoading(true);
      try {
        const published = await fetchNativeOrderOfPlay(event, directory);
        if (current) { setItems(published); setError(false); }
      } catch {
        if (current) setError(true);
      } finally {
        refreshing = false;
        if (current) setLoading(false);
      }
    }
    void load();
    const timer = setInterval(() => void load(), 30000);
    return () => { current = false; clearInterval(timer); };
  }, [active, event, directory, refreshKey, retry]);

  useEffect(() => { setSelectedDay(null); setSelectedDivision(divisionId ?? ''); }, [divisionId, matchId]);
  const bookings = useMemo(() => orderOfPlayBookings(items ?? []), [items]);
  const days = [...new Set(bookings.map(item => item.day))];
  const divisions = [...new Map(bookings.map(item => [item.divisionId, item.division])).entries()]
    .sort(([, a], [, b]) => a.localeCompare(b, 'en-ZA', { numeric: true }));
  const focusedBooking = bookings.find(item => item.match.id === matchId);
  const today = orderOfPlayDay(new Date());
  const defaultDay = focusedBooking?.day || days.find(value => value >= today) || days[0] || '';
  const day = selectedDay === '' || selectedDay && days.includes(selectedDay) ? selectedDay : defaultDay;
  const division = divisions.some(([id]) => id === selectedDivision) ? selectedDivision : '';
  const courts = orderOfPlayCourts(bookings, day, division, search);
  const count = courts.reduce((sum, [, matches]) => sum + matches.length, 0);
  const focusedIndex = courts.flatMap(([, matches]) => matches).findIndex(item => item.match.id === matchId);
  const visibleLimit = Math.max(visible, focusedIndex + 1);
  let remaining = visibleLimit;
  const displayed = courts.flatMap(([court, matches]) => {
    const shown = matches.slice(0, remaining);
    remaining -= shown.length;
    return shown.length ? [{ court, total: matches.length, matches: shown }] : [];
  });
  const retryRead = () => setRetry(value => value + 1);

  return <View style={s.container}>
    <View style={s.header}>
      <Text accessibilityRole="header" style={s.title}>Order of Play</Text>
      <HomeAction label="Refresh order of play" icon="refresh" kind="icon" disabled={loading} onPress={retryRead} />
    </View>
    {!!error && <Notice title={items ? 'Could not refresh the timetable' : 'The timetable could not load'} onRetry={retryRead}>
      {items ? 'Showing the last available timetable.' : 'Check your connection and try again.'}
    </Notice>}
    {!items && loading && <ActivityIndicator accessibilityLabel="Loading the order of play" color={loadingBlue} style={s.loading} />}
    {!!items && !bookings.length && <Notice title="No timetable published yet">Court times will appear here when the organiser publishes them.</Notice>}
    {!!bookings.length && <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filters} accessibilityLabel="Playing days">
        <Chip label="All days" selected={!day} onPress={() => { setSelectedDay(''); setVisible(pageSize); }} />
        {days.map(value => <Chip key={value} label={orderOfPlayDayLabel(value)} selected={day === value} onPress={() => { setSelectedDay(value); setVisible(pageSize); }} />)}
      </ScrollView>
      <View style={s.search}>
        <Ionicons name="search-outline" size={18} color={b.faint} />
        <TextInput accessibilityLabel="Find a player in the timetable" placeholder="Search player name" placeholderTextColor={b.placeholder}
          value={search} onChangeText={value => { setSearch(value); setVisible(pageSize); }} autoCapitalize="none" autoCorrect={false}
          returnKeyType="search" style={s.searchInput} />
        {!!search && <Pressable accessibilityRole="button" accessibilityLabel="Clear player search" onPress={() => { setSearch(''); setVisible(pageSize); }} style={s.clear}>
          <Ionicons name="close-circle" size={20} color={b.muted} />
        </Pressable>}
      </View>
      {divisions.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filters} accessibilityLabel="Divisions">
        <Chip label="All divisions" selected={!division} onPress={() => { setSelectedDivision(''); setVisible(pageSize); }} />
        {divisions.map(([id, label]) => <Chip key={id} label={label} selected={division === id} onPress={() => { setSelectedDivision(id); setVisible(pageSize); }} />)}
      </ScrollView>}
      <Text style={s.meta} accessibilityLiveRegion="polite">{count} {count === 1 ? 'match' : 'matches'} · South African Standard Time</Text>
      {!count && <Notice title="No matches found">Try another player, day or division.</Notice>}
      {displayed.map(({ court, total, matches }) => <View key={court} style={s.court}>
        <View style={s.courtHeader}>
          <Text accessibilityRole="header" style={s.courtTitle}>{court}</Text>
          <Text style={s.meta}>{total} {total === 1 ? 'match' : 'matches'}</Text>
        </View>
        {matches.map(item => <TournamentDrawMatch key={item.match.id} match={item.match} roundLabel={`${item.division} · ${item.round}`} highlighted={item.match.id === matchId} />)}
      </View>)}
      {count > visibleLimit && <HomeAction label="Show more matches" fullWidth onPress={() => setVisible(visibleLimit + pageSize)} />}
    </>}
  </View>;
}

const s = StyleSheet.create({
  container: { gap: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flex: 1, color: b.premium, fontSize: 20, fontWeight: '800', letterSpacing: -.4 },
  loading: { paddingVertical: 36 },
  filters: { gap: 8, paddingVertical: 2 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, minHeight: 46, backgroundColor: b.elevated,
    borderWidth: 1, borderColor: b.edge, borderRadius: 12 },
  searchInput: { flex: 1, minHeight: 46, paddingVertical: 8, paddingRight: 10, color: b.premium, fontSize: 15 },
  clear: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  meta: { color: b.muted, fontSize: 12, lineHeight: 17 },
  court: { gap: 10 },
  courtHeader: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 6 },
  courtTitle: { flex: 1, color: b.premium, fontSize: 17, fontWeight: '700' },
});
