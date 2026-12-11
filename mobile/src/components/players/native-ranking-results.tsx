import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { isNativeRankingCategory, nativeRankingCountedLabel, nativeRankingTrophies, readNativePlayerRankingResults, type NativePlayerRankingResults,
  type NativeRankingResult, type NativeRankingResultsScope } from '@/lib/native-player-ranking-results';
import { NATIVE_CIRCUIT_RANKINGS } from '@/lib/sapa-main-ranking-edition';
import { supabase } from '@/lib/supabase';
import { lightSapaTone } from '@/theme/sapa';
import { loadingBlue, lightBrand as b } from '@/theme/tokens';
import { profileCard } from './profile-sections';

type ViewMode = 'counted' | 'all' | 'trophies';
type ResultsState = { key: string; data: NativePlayerRankingResults | null; failed: boolean };
const body = { color: b.muted, fontSize: 13, lineHeight: 19 } as const;
const resultDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'UTC' });
const points = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 3 });
const pageSize = 12;

type PublishedStanding = { rank: number; points: number };
export type NativeRankingResultSelection = { key: string; category: NativeRankingResultsScope['category']; revision?: number; label: string; edition?: string; standing?: PublishedStanding };

export function nativeRankingResultSelection(category: unknown, revision: unknown, edition?: string, standing?: PublishedStanding): NativeRankingResultSelection | null {
  if (!isNativeRankingCategory(category)) return null;
  const circuit = category === 'men' || category === 'women' ? null : NATIVE_CIRCUIT_RANKINGS[category];
  const label = circuit ? `${circuit.organisation} · ${circuit.label}` : `SAPA Main · ${category === 'men' ? 'Men' : 'Women'}`;
  const value = typeof revision === 'string' && /^[1-9]\d*$/.test(revision) ? Number(revision) : revision;
  const exact = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
  return { key: `${category}:${exact ?? ''}`, category, revision: exact, label, edition, standing };
}

function displayDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) ? resultDate.format(date) : value;
}

function ResultRow({ result, showCounted, onPress }: { result: NativeRankingResult; showCounted: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="link" accessibilityLabel={`${result.eventName}, ${result.division}, standing ${result.position}, ${points.format(result.points)} points`}
    accessibilityHint="Opens the event results" onPress={onPress} style={{ ...profileCard, minHeight: 44, gap: 6 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
      <Text style={{ color: b.premium, fontSize: 15, lineHeight: 21, fontWeight: '700', flexShrink: 1, textDecorationLine: 'underline' }}>{result.eventName}</Text>
      <Text style={{ color: b.accent, fontSize: 15, lineHeight: 21, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{points.format(result.points)} pts</Text>
    </View>
    <Text style={body}>{[displayDate(result.date), result.division].filter(Boolean).join(' · ')}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6 }}>
      <Text style={body}>Standing {result.position}</Text>
      {showCounted && result.counted && <Text style={{ ...body, color: b.accent }}>Counts toward ranking</Text>}
    </View>
  </Pressable>;
}

function PublishedTrophies({ results }: { results: NativeRankingResult[] }) {
  const groups = nativeRankingTrophies(results);
  return groups.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
    {groups.map(group => {
      const tone = lightSapaTone(group.tier);
      return <View key={group.tier} style={{ ...profileCard, flexBasis: 128, flexGrow: 1, flexDirection: 'row', gap: 9, alignItems: 'center' }}>
        <Ionicons name="trophy-outline" size={21} color={tone.text} accessible={false} />
        <Text style={{ color: b.premium, fontWeight: '700', flexShrink: 1 }}>{`${group.count} ${group.tier} ${group.count === 1 ? 'win' : 'wins'}`}</Text>
      </View>;
    })}
  </View> : <Text style={body}>No tournament wins in this edition.</Text>;
}

export function NativeRankingResults({ category, revision, playerId, label, edition, standing, refreshKey, onNavigate }: {
  category: NativeRankingResultsScope['category']; revision?: number; playerId: string; label: string;
  edition?: string; standing?: PublishedStanding; refreshKey: number; onNavigate?: () => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<ViewMode>('counted');
  const [limit, setLimit] = useState(pageSize);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<ResultsState>();
  const requestKey = `${playerId}:${category}:${revision}:${edition}:${refreshKey}:${retry}`;
  const snapshot = state?.key === requestKey ? state : undefined;

  useEffect(() => {
    if (revision === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readNativePlayerRankingResults(supabase, { category, revision, playerId }, signal).then(data => {
      if (data && edition && data.edition !== edition) throw new Error('The ranking results did not match this edition.');
      if (!signal.aborted) setState({ key: requestKey, data, failed: false });
    }).catch(() => {
      if (!signal.aborted) setState({ key: requestKey, data: null, failed: true });
    });
    return () => controller.abort();
  }, [category, edition, playerId, requestKey, revision]);

  const data = snapshot?.data;
  const publishedStanding = data ?? standing;
  const options: { mode: ViewMode; label: string }[] = [
    { mode: 'counted', label: nativeRankingCountedLabel(category) },
    { mode: 'all', label: 'All results' },
    { mode: 'trophies', label: 'Trophies' },
  ];
  const rows = data?.results.filter(result => mode !== 'counted' || result.counted) ?? [];
  return <View style={{ gap: 12 }}>
    <View style={{ ...profileCard, gap: 6 }}>
      <Text accessibilityRole="header" style={{ color: b.premium, fontSize: 18, lineHeight: 23, fontWeight: '700' }}>{label}</Text>
      <Text style={body}>{data?.edition || edition ? `Published by 4M · ${data?.edition || edition}` : 'Published by 4M'}</Text>
      {publishedStanding && <Text style={{ color: b.premium, fontWeight: '700' }}>Rank {publishedStanding.rank} · {points.format(publishedStanding.points)} pts</Text>}
    </View>
    {revision !== undefined && !snapshot && <ActivityIndicator accessibilityLabel="Loading 4M ranking results" color={loadingBlue} />}
    {snapshot?.failed && <View style={{ gap: 4 }}>
      <Text accessibilityRole="alert" style={body}>Could not load this ranking breakdown.</Text>
      <Pressable accessibilityRole="button" onPress={() => setRetry(value => value + 1)} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: b.accent, fontWeight: '700' }}>Retry ranking results</Text>
      </Pressable>
    </View>}
    {(revision === undefined || (snapshot && !snapshot.failed && !data)) && <Text style={body}>A results breakdown hasn’t been published for this edition.</Text>}
    {data && <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {options.map(option => <Pressable key={option.mode} accessibilityRole="tab" accessibilityState={{ selected: mode === option.mode }}
          onPress={() => { setMode(option.mode); setLimit(pageSize); }}
          style={{ minHeight: 44, paddingHorizontal: 11, justifyContent: 'center', borderRadius: 10, backgroundColor: mode === option.mode ? '#2449D8' : b.elevated, borderWidth: 1, borderColor: b.edge }}>
          <Text style={{ color: mode === option.mode ? '#FFFFFF' : b.muted, fontSize: 13, fontWeight: '600' }}>{option.label}</Text>
        </Pressable>)}
      </View>
      {mode === 'trophies' ? <PublishedTrophies results={data.results} /> : <>
        {!rows.length && <Text style={body}>{mode === 'counted' ? 'No results count toward this edition.' : 'No tournament results in this edition.'}</Text>}
        {rows.slice(0, limit).map(result => <ResultRow key={`${result.source}:${result.eventId}:${result.divisionId}`} result={result} showCounted={mode === 'all'}
          onPress={() => {
            onNavigate?.();
            router.push({ pathname: '/events/[id]', params: { id: result.eventId, tab: 'Results',
              ...(result.source === 'native' && result.eventType === 'tournament' && { division: result.divisionId }) } });
          }} />)}
        {rows.length > limit && <Pressable accessibilityRole="button" onPress={() => setLimit(value => value + pageSize)}
          style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: b.accent, fontWeight: '700' }}>Show more results ({limit} of {rows.length})</Text>
        </Pressable>}
      </>}
    </>}
  </View>;
}
