import { SymbolView } from 'expo-symbols';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SapaEmblem } from './sapa/emblem';
import { lightBrand as b } from '@/theme/tokens';
import { homeIcons } from './home-action.types';
import type { HomeSource } from '@/hooks/use-home-feed';

type Shortcut = { key: string; icon: keyof typeof homeIcons; label: string; path: string };
const local: Shortcut[] = [
  { key: 'events', icon: 'calendar', label: 'Find\ntournaments', path: '/search?category=events' },
  { key: 'coaches', icon: 'coaches', label: 'Coaches', path: '/coaches' },
  { key: 'rankings', icon: 'rankings', label: 'Rankings', path: '/rankings?view=Rankings&source=4m' },
  { key: 'sapa', icon: 'license', label: 'SAPA', path: '/federations/sapa' },
  { key: 'clubs', icon: 'clubs', label: 'Find\nclubs', path: '/clubs' },
];
const international: Shortcut[] = [
  { key: 'events', icon: 'calendar', label: 'Tour\nevents', path: '/calendar?circuit=pro' },
  { key: 'live', icon: 'live', label: 'Live\nscores', path: '/pro/live' },
  { key: 'rankings', icon: 'rankings', label: 'Rankings', path: '/rankings?view=Rankings&source=pro' },
  { key: 'players', icon: 'people', label: 'Players', path: '/rankings?view=Discover&source=pro' },
  { key: 'following', icon: 'following', label: 'My\nfollowing', path: '/rankings?view=Following&source=pro' },
];

const shortLabels: Record<string, string> = { events: 'Events', coaches: 'Coaches', rankings: 'Rankings', clubs: 'Clubs', live: 'Live', players: 'Players', following: 'Following' };

export function HomeShortcuts({ source, onOpen }: { source: HomeSource; onOpen: (path: string) => void }) {
  return <>{(source === '4m' ? local : international).map(action => {
    const label = Platform.OS === 'android' ? shortLabels[action.key] ?? action.label : action.label;
    return <Pressable key={action.key} accessibilityRole="button" accessibilityLabel={action.label.replace(/\n/g, ' ')}
      onPress={() => onOpen(action.path)} style={styles.shortcut} android_ripple={{ color: '#38601818' }}>
      <View style={styles.iconBackground} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {action.key === 'sapa' ? <View style={styles.cardIcon}>
          <SapaEmblem size={14} />
          <View style={styles.cardLines}><View style={styles.cardLine} /><View style={styles.cardLine} /></View>
        </View> : <SymbolView name={homeIcons[action.icon]} size={24} tintColor={b.premium} style={styles.symbol} />}
      </View>
      <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.85} style={styles.label}>{label}</Text>
    </Pressable>;
  })}</>;
}

const styles = StyleSheet.create({
  shortcut: { flexGrow: 1, flexBasis: 0, minWidth: 0, alignSelf: 'stretch', alignItems: 'center', gap: 8, paddingHorizontal: 2, paddingVertical: 14 },
  iconBackground: { width: 44, height: 44, borderRadius: 22, backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center' },
  cardIcon: { width: 32, height: 22, borderRadius: 4, borderWidth: 1.6, borderColor: b.premium, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  cardLines: { gap: 2 },
  cardLine: { height: 1.5, width: 7, borderRadius: 1, backgroundColor: b.premium },
  symbol: { width: 24, height: 24 },
  label: { alignSelf: 'stretch', textAlign: 'center', minHeight: 28, fontSize: 11, lineHeight: 14, fontWeight: '500', color: b.premium },
});
