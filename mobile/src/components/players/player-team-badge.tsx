import { useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { PlayerTeamLogo } from '@/components/players/player-team-logo';
import { isPlayerTeam, playerTeamNames } from '@/lib/players';
import { lightBrand as b } from '@/theme/tokens';

export function PlayerTeamBadge({ team }: { team?: string | null }) {
  const router = useRouter();
  if (!isPlayerTeam(team)) return null;

  const name = playerTeamNames[team];
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`View Team ${name} players`}
      onPress={() => router.push({ pathname: '/player-teams/[team]', params: { team } })}
      style={{ alignSelf: 'flex-start', alignItems: 'center', gap: 4 }}>
      <PlayerTeamLogo team={team} />
      <View style={{ alignItems: 'center' }}>
        <Text style={{ color: b.muted, fontSize: 11, lineHeight: 15 }}>Team</Text>
        <Text style={{ color: b.premium, fontSize: 12, lineHeight: 16, fontWeight: '700' }}>{name}</Text>
      </View>
    </Pressable>
  );
}
