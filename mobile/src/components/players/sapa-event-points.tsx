import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { supabase } from '@/lib/supabase';
import { awardDetails, loadProfilePoints, type EventAward } from '@/lib/website/sapa-event-points';
import { lightBrand } from '@/theme/tokens';

export function useSapaAwards(playerId: string | undefined, refreshing: boolean, refreshKey?: number) {
  const [result, setResult] = useState<{ playerId: string; rows?: EventAward[] }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!playerId || refreshing) return;
    let active = true;
    loadProfilePoints(supabase, playerId, true).then(
      rows => { if (active) setResult({ playerId, rows }); },
      () => { if (active) setResult({ playerId }); },
    );
    return () => { active = false; };
  }, [playerId, refreshing, refreshKey, retry]);
  return {
    loading: !result || result.playerId !== playerId,
    rows: result?.playerId === playerId ? result?.rows : undefined,
    retry: () => { setResult(undefined); setRetry(value => value + 1); },
  };
}

export function SapaEventPoints({ playerId, refreshing }: { playerId: string; refreshing: boolean }) {
  const result = useSapaAwards(playerId, refreshing);
  return <SapaAwardList result={result} />;
}

export function SapaAwardList({ result, onViewAll }: {
  result: ReturnType<typeof useSapaAwards>;
  onViewAll?: () => void;
}) {
  if (result.loading) return <ActivityIndicator accessibilityLabel="Loading SAPA event points" />;
  if (!result.rows) return (
    <Pressable accessibilityRole="button" className="py-4" onPress={result.retry}>
      <Text className="text-court-ink">Could not load SAPA event points. Tap to retry.</Text>
    </Pressable>
  );
  if (!result.rows.length) return null;
  const compact = Boolean(onViewAll);
  const rows = compact ? result.rows.slice(0, 1) : result.rows;
  return (
    <View className={compact ? 'gap-2 rounded-2xl border px-4 py-3' : 'mb-4 gap-2'}
      style={compact ? { backgroundColor: lightBrand.elevated, borderColor: lightBrand.edge } : undefined}>
      <Text accessibilityRole="header" className="text-[12px] font-bold text-court-ink">
        {compact ? 'LATEST SAPA AWARD' : 'SAPA EVENT POINTS'}
      </Text>
      {!compact && <Text className="text-[12px] text-court-muted">Finalised awards. Leaderboard totals are published separately.</Text>}
      {rows.map(row => (
        <View key={row.eventId + '/' + row.divisionId} className="flex-row items-center gap-3 py-2">
          <View className="flex-1 gap-1">
            <Text className="font-bold text-court-ink">{row.eventName}</Text>
            <Text className="text-[12px] text-court-muted">{awardDetails(row)}</Text>
          </View>
          <Text className="font-bold text-court-ink">{!compact && row.points > 0 ? '+' : ''}{row.points} pts</Text>
        </View>
      ))}
      {onViewAll && result.rows.length > 1 && (
        <Pressable accessibilityRole="button" className="min-h-11 justify-center self-start" onPress={onViewAll}>
          <Text className="font-semibold text-court-ink">View all SAPA awards</Text>
        </Pressable>
      )}
    </View>
  );
}
