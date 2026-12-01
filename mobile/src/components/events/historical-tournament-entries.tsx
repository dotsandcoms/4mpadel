import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Accordion, EventText as Text } from './website-ui';
import { loadingBlue } from '@/theme/tokens';
import { readArchivedEventRoster, type ArchivedRosterDivision } from '@/lib/event-draws';
import type { EventDetail } from '@/lib/events';
import type { RankedPlayer } from '@/lib/event-teams';
import { supabase } from '@/lib/supabase';

export default function HistoricalTournamentEntries({ event, profiles, refreshKey, fallback }: {
  event: EventDetail; profiles: RankedPlayer[]; refreshKey: number; fallback: ReactNode;
}) {
  const router = useRouter();
  const [divisions, setDivisions] = useState<ArchivedRosterDivision[] | null | undefined>();
  useEffect(() => {
    let active = true;
    void readArchivedEventRoster(supabase, event).then(result => { if (active) setDivisions(result); });
    return () => { active = false; };
  }, [event, refreshKey]);
  const profilesByProvider = useMemo(() => {
    const mapped = new Map<string, string | null>();
    for (const profile of profiles) {
      const provider = profile.rankedin_id?.trim().toUpperCase();
      if (provider && profile.id != null) mapped.set(provider, mapped.has(provider) ? null : String(profile.id));
    }
    return mapped;
  }, [profiles]);

  if (divisions === undefined) return <ActivityIndicator accessibilityLabel="Loading published entry list" color={loadingBlue} />;
  if (!divisions) return <>{fallback}</>;
  return <>{divisions.map(division => <Accordion key={division.classId} title={division.name} icon="person.2"
    accessory={<Text style={{ color: '#475569', fontSize: 12 }}>{division.teams.length} {division.teams.length === 1 ? 'entry' : 'entries'}</Text>}>
    {division.teams.length ? division.teams.map(team => <View key={team.entryId} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 36 }}>
      <Text style={{ color: '#475569', fontSize: 14, fontVariant: ['tabular-nums'], minWidth: 28 }}>{team.position}</Text>
      <View style={{ flex: 1, gap: 4 }}>{team.players.map((player, slot) => {
        const profile = player.rankedinId && profilesByProvider.get(player.rankedinId);
        return profile ? <Pressable key={slot} accessibilityRole="link" accessibilityLabel={`Open ${player.name}'s 4M profile`}
          onPress={() => router.push({ pathname: '/players/[id]', params: { id: profile } })} style={{ minHeight: 30, justifyContent: 'center' }}>
          <Text style={{ color: '#0f172a', fontSize: 14, textDecorationLine: 'underline' }}>{player.name}</Text>
        </Pressable> : <Text key={slot} style={{ color: '#0f172a', fontSize: 14 }}>{player.name}</Text>;
      })}</View>
    </View>) : <Text style={{ color: '#475569', fontSize: 14 }}>No active entries in this division.</Text>}
  </Accordion>)}</>;
}
