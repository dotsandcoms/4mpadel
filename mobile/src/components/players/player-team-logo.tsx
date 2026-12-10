import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';
import type { PlayerTeam } from '@/lib/players';
import { lightBrand as b } from '@/theme/tokens';

const logos = {
  nox: require('@/assets/images/player-teams/nox.png'),
  varlion: require('@/assets/images/player-teams/varlion.jpg'),
  babolat: require('@/assets/images/player-teams/babolat.png'),
} as const;

export function PlayerTeamLogo({ team, size = 56 }: { team: PlayerTeam; size?: number }) {
  return <View style={[s.stamp, { width: size, height: size }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Image source={logos[team]} style={s.logo} contentFit="contain" accessible={false} />
  </View>;
}

const s = StyleSheet.create({
  stamp: { padding: 6, backgroundColor: b.elevated, borderColor: b.edge, borderWidth: 1, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center' },
  logo: { width: '100%', height: '100%', borderRadius: 4 },
});
