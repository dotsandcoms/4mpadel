import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { supabase } from '@/lib/supabase';
import { awardDetails, loadProfilePoints, type EventAward } from '@/lib/website/sapa-event-points';

export function SapaEventPoints({ playerId, refreshing }: { playerId: string; refreshing: boolean }) {
  const [result, setResult] = useState<{ playerId: string; rows?: EventAward[] }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (refreshing) return;
    let active = true;
    loadProfilePoints(supabase, playerId).then(
      rows => { if (active) setResult({ playerId, rows }); },
      () => { if (active) setResult({ playerId }); },
    );
    return () => { active = false; };
  }, [playerId, refreshing, retry]);
  if (result?.playerId !== playerId) return <ActivityIndicator accessibilityLabel="Loading SAPA event points" />;
  if (!result.rows) return (
    <Pressable accessibilityRole="button" className="py-4" onPress={() => { setResult(undefined); setRetry(value => value + 1); }}>
      <Text className="text-court-ink">Could not load SAPA event points. Tap to retry.</Text>
    </Pressable>
  );
  if (!result.rows.length) return null;
  return (
    <View className="mb-4 gap-2">
      <Text accessibilityRole="header" className="text-[12px] font-bold text-court-ink">SAPA EVENT POINTS</Text>
      <Text className="text-[12px] text-court-muted">Finalised awards. Leaderboard totals are published separately.</Text>
      {result.rows.map(row => (
        <View key={row.eventId + '/' + row.divisionId} className="flex-row items-center gap-3 py-2">
          <View className="flex-1 gap-1">
            <Text className="font-bold text-court-ink">{row.eventName}</Text>
            <Text className="text-[12px] text-court-muted">{awardDetails(row)}</Text>
          </View>
          <Text className="font-bold text-court-ink">{row.points} pts</Text>
        </View>
      ))}
    </View>
  );
}
