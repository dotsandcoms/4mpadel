import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { HomeAction } from '@/components/home-action';
import { FeedPortrait } from '@/components/home-feed';
import { ErrorBanner } from '@/components/error-banner';
import { useScreenActive } from '@/hooks/use-screen-active';
import { isEventFinished } from '@/lib/home';
import { drawMatchWhen, type DrawTeam } from '@/lib/tournament-draw';
import { fetchMatchUpdateBatch, fetchMatchUpdateCatalog, filterEventMatches, matchDivisionKey, matchesDrawTarget, sortMatchUpdates, type EventMatchFilter, type EventMatchTarget, type EventMatchUpdate, type MatchUpdateCatalog } from '@/lib/event-match-updates';
import type { EventDetail } from '@/lib/events';
import type { RankedPlayer } from '@/lib/event-teams';
import { lightBrand as b } from '@/theme/tokens';

type State = { eventId: number; catalog: MatchUpdateCatalog; items: EventMatchUpdate[]; next: number; stale: boolean; warning: string | null };
const statusFilters = [
  { value: 'results', label: 'Results' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'all', label: 'All' },
] as const;

function Team({ team, winner, scores, summary }: { team: DrawTeam; winner: boolean; scores?: number[]; summary?: boolean }) {
  const scorecard = scores !== undefined;
  const highlighted = scorecard && winner;
  return <View style={[s.team, scorecard && s.scoreTeam, highlighted && s.winnerTeam]}>
    <View style={{ flexDirection: 'row', width: team.players.length > 1 ? 44 : 26 }}>
      {team.players.slice(0, 2).map((player, index) => <View key={`${player.name}:${index}`} style={{ marginLeft: index ? -8 : 0, borderRadius: 14, borderWidth: 1, borderColor: '#FFFFFF' }}><FeedPortrait name={player.name} uri={player.photo} size={26} /></View>)}
    </View>
    <View style={s.teamIdentity}>
      {highlighted && <Text style={s.winnerLabel}>Winner</Text>}
      <Text style={[s.teamName, winner && s.winnerName, highlighted && s.highlightedName]}>{team.players.map(player => player.name).join(' / ') || team.placeholder || 'Opponent to be confirmed'}</Text>
    </View>
    {!scorecard && winner && <Ionicons name="checkmark-circle" size={16} color={b.accent} accessibilityLabel="Winning team" />}
    {!!scores?.length && <View style={s.setScores}>
      {scores.map((score, index) => <Text key={index} accessibilityLabel={`${summary ? 'Match total' : `Set ${index + 1}`}, ${score}`}
        style={[s.setScore, winner && s.winnerScore]}>{score}</Text>)}
    </View>}
  </View>;
}

function MatchScoreCard({ item }: { item: EventMatchUpdate }) {
  const { match, choice, round } = item;
  const winner = match.completed ? match.winner : null;
  const live = match.status === 'Live';
  const status = match.status === 'Upcoming match' ? 'Upcoming' : match.status;
  const when = drawMatchWhen(match.start) || (!match.completed && !live ? 'Time to be confirmed' : null);
  return <View style={[s.card, s.matchCard]}>
    <View style={s.matchHeader}>
      <View style={s.matchHeading}>
        <Text style={s.division}>{choice.name}</Text>
        <Text style={s.caption}>{round}</Text>
      </View>
      <Text style={[s.status, match.completed && s.finalStatus, live && s.liveStatus]}>{status}</Text>
    </View>
    <View style={s.teams}>
      <Team team={match.one} winner={winner === 1} scores={match.scores.map(set => set[0])} summary={match.summary} />
      <Team team={match.two} winner={winner === 2} scores={match.scores.map(set => set[1])} summary={match.summary} />
    </View>
    {(when || match.court || match.summary) && <View style={s.matchFooter}>
      {when && <View style={s.detail}><Ionicons name="time-outline" size={14} color={b.muted} /><Text style={s.detailText}>{when}</Text></View>}
      {match.court && <View style={s.detail}><Ionicons name="location-outline" size={14} color={b.muted} /><Text style={s.detailText}>{match.court}</Text></View>}
      {match.summary && <Text style={s.caption}>Match total</Text>}
    </View>}
  </View>;
}

export function EventMatchUpdates({ event, directory, preview = false, mode = 'activity', initialFilter = 'results', refreshKey = 0, target, resultsHeader, onShowAll, onOpen, onView }: {
  event: EventDetail; directory: RankedPlayer[]; preview?: boolean; mode?: 'activity' | 'matches'; refreshKey?: number;
  initialFilter?: EventMatchFilter; target?: EventMatchTarget; resultsHeader?: ReactNode;
  onShowAll?: () => void; onOpen?: (item: EventMatchUpdate) => void; onView: (tab: 'Draws' | 'Results') => void;
}) {
  const tournamentWide = mode === 'matches';
  const active = useScreenActive();
  const [state, setState] = useState<State | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [visible, setVisible] = useState(20);
  const [division, setDivision] = useState<string | null>(null);
  const [status, setStatus] = useState<EventMatchFilter>(initialFilter);
  const [query, setQuery] = useState('');
  const version = useRef(0), locked = useRef(false);
  const inputs = useRef({ event, directory }); inputs.current = { event, directory };
  const load = useCallback(async () => {
    if (locked.current) return;
    const request = ++version.current;
    locked.current = true; setLoading(true); setError('');
    try {
      const { event: current, directory: people } = inputs.current;
      const catalog = await fetchMatchUpdateCatalog(current);
      if (request !== version.current) return;
      let accumulated: State = { eventId: current.id, catalog, items: [], next: 0, warning: catalog.warning, stale: false };
      do {
        const batch = await fetchMatchUpdateBatch(current, people, catalog, accumulated.next, tournamentWide);
        if (request !== version.current) return;
        accumulated = {
          ...accumulated, next: batch.next, items: sortMatchUpdates([...accumulated.items, ...batch.items]),
          stale: accumulated.stale || batch.stale, warning: accumulated.warning || batch.warning,
        };
        setState(accumulated);
      } while (tournamentWide && accumulated.next < catalog.choices.length);
    } catch (e) { if (request === version.current) setError(e instanceof Error ? e.message : 'Match updates could not load. Please retry.'); }
    finally { if (request === version.current) { locked.current = false; setLoading(false); } }
  }, [tournamentWide]);
  useEffect(() => {
    setState(null); setVisible(20);
    if (!active) return;
    void load();
    const listener = AppState.addEventListener('change', value => { if (value === 'active') void load(); });
    // Archived results do not need polling. Active events share the draw reader's two-minute cache.
    const timer = !isEventFinished(event) ? setInterval(() => { if (AppState.currentState === 'active') void load(); }, 120000) : null;
    return () => { version.current++; locked.current = false; listener.remove(); if (timer) clearInterval(timer); };
  }, [event.id, event.rankedin_id, refreshKey, active, load]);
  const current = state?.eventId === event.id ? state : null;
  const divisionOptions = [...new Map(current?.catalog.choices.map(choice => [matchDivisionKey(choice), choice.divisionName || choice.name])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));
  const linkedChoice = target && (target.divisionId || target.choiceId)
    ? current?.catalog.choices.find(choice => matchesDrawTarget(choice, target)) : undefined;
  const divisionKey = division ?? (linkedChoice ? matchDivisionKey(linkedChoice) : '');
  const selectedDivision = divisionOptions.some(([id]) => id === divisionKey) ? divisionKey : '';
  const allItems = current?.items;
  const matching = useMemo(() => {
    if (!allItems) return [];
    if (!tournamentWide) return allItems;
    const filtered = filterEventMatches(allItems, selectedDivision, status, query);
    const linkedMatch = target?.matchId && filtered.find(item => item.match.id === target.matchId && matchesDrawTarget(item.choice, target));
    return linkedMatch ? [linkedMatch, ...filtered.filter(item => item.key !== linkedMatch.key)] : filtered;
  }, [allItems, tournamentWide, selectedDivision, status, query, target]);
  const changeQuery = (value: string) => { setQuery(value); setVisible(20); };
  const more = async () => {
    if (!current || locked.current) return;
    if (visible < matching.length) { setVisible(value => value + 20); return; }
    const request = version.current;
    locked.current = true; setLoading(true); setError('');
    try {
      const batch = await fetchMatchUpdateBatch(inputs.current.event, inputs.current.directory, current.catalog, current.next);
      if (request === version.current) { setState({ ...current, ...batch, items: sortMatchUpdates([...current.items, ...batch.items]), stale: current.stale || batch.stale }); setVisible(value => value + 20); }
    } catch (e) { if (request === version.current) setError(e instanceof Error ? e.message : 'More match updates could not load. Please retry.'); }
    finally { if (request === version.current) { locked.current = false; setLoading(false); } }
  };
  const items = matching.slice(0, preview ? 3 : visible);
  const hasMore = !!current && (visible < matching.length || !tournamentWide && current.next < current.catalog.choices.length);
  const finished = isEventFinished(event);
  return <View style={{ gap: 12 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: b.premium, fontSize: 15, fontWeight: '600' }}>{tournamentWide ? 'Matches' : 'Match updates'}</Text>
      <HomeAction label="Refresh matches" icon="refresh" kind="icon" disabled={loading} onPress={() => void load()} />
    </View>
    {loading && !current && <ActivityIndicator accessibilityLabel="Loading published match updates" color={b.messagingAction} style={{ padding: 20 }} />}
    {!!error && <View style={s.notice}><Text style={s.copy}>{error}</Text><HomeAction label="Retry matches" onPress={() => void load()} />{tournamentWide && <HomeAction label="View draws" onPress={() => onView('Draws')} />}</View>}
    {!!current?.warning && <View style={s.notice}><Text style={s.copy}>{current.warning}</Text><HomeAction label="Retry refresh" onPress={() => void load()} /></View>}
    {current?.stale && <Text style={s.caption}>Showing a saved published draw snapshot</Text>}
    {tournamentWide && <>
      <View style={s.search}>
        <Ionicons name="search" size={18} color={b.muted} />
        <TextInput accessibilityLabel="Search matches or players" placeholder="Search matches or players" placeholderTextColor={b.placeholder}
          value={query} onChangeText={changeQuery} autoCorrect={false} autoCapitalize="none" returnKeyType="search" style={s.searchInput} />
        {!!query && <Pressable accessibilityRole="button" accessibilityLabel="Clear match search" onPress={() => changeQuery('')} style={s.clearSearch}>
          <Ionicons name="close-circle" size={18} color={b.muted} />
        </Pressable>}
      </View>
      <View style={[s.filters, s.statusFilters]}>{statusFilters.map(({ value, label }) => <MatchFilter key={value} label={label} selected={status === value} onPress={() => { setStatus(value); setVisible(20); }} />)}</View>
      {divisionOptions.length > 1 && <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={s.filters}>
        {[['', 'All divisions'], ...divisionOptions].map(([id, name]) => <MatchFilter key={id} label={name} selected={selectedDivision === id} onPress={() => { setDivision(id); setVisible(20); }} />)}
      </ScrollView>}
      {status === 'results' && resultsHeader}
    </>}
    {items.map(item => {
      if (tournamentWide) return <MatchScoreCard key={item.key} item={item} />;
      const match = item.match;
      const live = match.status === 'Live';
      const winner = match.completed ? match.winner : null;
      return <View key={item.key} style={s.card}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}>
          <Text style={{ color: live ? b.danger : '#8A570C', fontSize: 12, fontWeight: '600' }}>{live ? 'Live match' : match.completed ? match.status : 'Published fixture'}</Text>
          <Text style={s.caption}>{item.choice.source === 'native' ? '4M draw' : 'RankedIn'}</Text>
        </View>
        <Text style={s.caption}>{item.choice.name} · {item.round}</Text>
        <Team team={match.one} winner={winner === 1} /><Team team={match.two} winner={winner === 2} />
        {!!match.scores.length && <Text accessibilityLabel={`Score ${match.scores.map(set => set.join(' to ')).join(', ')}`} style={s.score}>{match.scores.map(set => set.join('–')).join('   ')}{match.summary ? ' · Match total' : ''}</Text>}
        {!!match.start && <Text style={s.caption}>{drawMatchWhen(match.start)}{match.court ? ` · ${match.court}` : ''}</Text>}
        {!match.start && !!match.court && <Text style={s.caption}>{match.court}</Text>}
        {onOpen && <HomeAction label={match.completed ? 'View result' : 'View match'} icon="next" onPress={() => onOpen(item)} />}
      </View>;
    })}
    {!loading && !error && current && !items.length && (tournamentWide ? !current.warning && <View style={s.notice}>
      <Text accessibilityRole="header" style={s.emptyTitle}>{query.trim() ? 'No matches found' : status === 'results' ? 'No published results yet' : status === 'upcoming' ? 'No upcoming matches' : 'No published matches yet'}</Text>
      <Text style={s.copy}>{query.trim() ? 'Try another player name, division or court, or change the filters.' : status === 'results' ? 'Completed matches will appear here as scores are published.' : 'Fixtures will appear here after the organiser publishes them.'}</Text>
    </View> : <View style={s.notice}>
      <Text style={{ color: b.premium, fontSize: 15, fontWeight: '600' }}>{current.next < current.catalog.choices.length ? 'No match updates in these draws' : 'No published match updates yet'}</Text>
      <Text style={s.copy}>{current.catalog.choices.length ? 'Published fixtures and results from 4M and RankedIn appear here. You can also open the full event draws and matches.' : finished ? 'No published match updates are available for this event. Check Draws or Matches for the event’s published records.' : 'Match updates will appear when the organiser publishes the draw or schedules matches. You can check Draws for the latest details.'}</Text>
      <HomeAction label={finished ? 'View results' : 'View draws'} onPress={() => onView(finished ? 'Results' : 'Draws')} />
      {finished && <HomeAction label="View draws" onPress={() => onView('Draws')} />}
    </View>)}
    {!!current && !tournamentWide && <Text style={s.caption}>{current.next} of {current.catalog.choices.length} published draws checked</Text>}
    {tournamentWide && !!current && loading && <ActivityIndicator accessibilityLabel="Loading more divisions" color={b.messagingAction} />}
    {preview && onShowAll && (!!items.length || hasMore) ? <HomeAction label="All match updates" onPress={onShowAll} /> : hasMore && <HomeAction label={loading ? 'Loading matches…' : tournamentWide ? 'Show more matches' : visible < matching.length ? 'More match updates' : 'Load more draws'} fullWidth disabled={loading} onPress={() => void more()} />}
    <ErrorBanner message={error || current?.warning || null} top={8} />
  </View>;
}

function MatchFilter({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={[s.filter, selected && s.selectedFilter]}>
    <Text style={[s.filterLabel, selected && s.selectedFilterLabel]}>{label}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  card: { backgroundColor: b.elevated, padding: 16, gap: 10, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: b.edge },
  matchCard: { padding: 14, gap: 12 },
  matchHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  matchHeading: { flex: 1, gap: 2 },
  division: { color: b.premium, fontSize: 14, lineHeight: 19, fontWeight: '700' },
  status: { backgroundColor: b.surface, color: b.label, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 8, fontSize: 11, fontWeight: '700', flexShrink: 1 },
  finalStatus: { backgroundColor: b.glass, color: b.accent },
  liveStatus: { backgroundColor: b.warningSurface, color: b.danger },
  teams: { gap: 4 },
  team: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  scoreTeam: { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10 },
  winnerTeam: { backgroundColor: b.premium },
  teamIdentity: { flex: 1 },
  teamName: { color: b.premium, fontSize: 13, lineHeight: 18 },
  winnerName: { fontWeight: '600' },
  highlightedName: { color: b.elevated, fontWeight: '700' },
  winnerLabel: { color: b.padel, fontSize: 11, lineHeight: 15, fontWeight: '700' },
  setScores: { flexDirection: 'row', gap: 4 },
  setScore: { minWidth: 24, paddingHorizontal: 4, paddingVertical: 4, textAlign: 'center', borderRadius: 6, color: b.premium, backgroundColor: b.surface, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  winnerScore: { backgroundColor: 'rgba(255,255,255,0.10)', color: b.padel },
  matchFooter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4, paddingTop: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge },
  detail: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  detailText: { color: b.muted, fontSize: 12, lineHeight: 18, flexShrink: 1 },
  notice: { backgroundColor: b.elevated, padding: 20, gap: 8, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: b.edge },
  copy: { color: b.muted, fontSize: 13, lineHeight: 19 }, caption: { color: b.muted, fontSize: 12, lineHeight: 18 },
  score: { color: b.premium, fontSize: 16, lineHeight: 22, fontWeight: '600', fontVariant: ['tabular-nums'] },
  emptyTitle: { color: b.premium, fontSize: 15, fontWeight: '600' },
  search: { flexDirection: 'row', alignItems: 'center', paddingLeft: 12, gap: 8, backgroundColor: b.elevated, borderWidth: 1, borderColor: b.edge, borderRadius: 12 },
  searchInput: { minHeight: 44, flex: 1, paddingRight: 12, paddingVertical: 10, color: b.premium, fontSize: 15 },
  clearSearch: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  filters: { flexDirection: 'row', gap: 8 },
  statusFilters: { flexWrap: 'wrap' },
  filter: { minHeight: 44, paddingHorizontal: 12, borderRadius: 22, justifyContent: 'center', backgroundColor: b.surface },
  selectedFilter: { backgroundColor: b.accent }, filterLabel: { color: b.premium, fontSize: 13, fontWeight: '600' },
  selectedFilterLabel: { color: b.elevated },
});
