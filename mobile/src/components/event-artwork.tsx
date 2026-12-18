import { Image, type ImageProps } from 'expo-image';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { featuredBackgroundSource, type CalendarEvent } from '@/lib/home';
import { lightBrand as b } from '@/theme/tokens';

/** Show the full poster when supplied, then fall back to the cover and bundled tier artwork. */
export function EventArtwork({ posterUri, uri, event, style }: {
  posterUri?: string | null;
  uri?: string | null;
  event?: Pick<CalendarEvent, 'sapa_status' | 'event_name'>;
  style: StyleProp<ViewStyle>;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const poster = posterUri?.trim();
  const activeUri = [poster, uri].find(url => url && !failed.includes(url));
  const source: ImageProps['source'] = activeUri ? { uri: activeUri } : event ? featuredBackgroundSource(event) : null;
  return <View style={[s.artwork, style]}>
    {source ? <Image source={source} style={StyleSheet.absoluteFill} contentFit={activeUri && activeUri === poster ? 'contain' : 'cover'}
      cachePolicy="memory-disk" transition={120}
      onError={activeUri ? () => setFailed(previous => [...previous, activeUri]) : undefined} />
      : <SymbolView name={{ ios: 'tennisball', android: 'sports_tennis', web: 'sports_tennis' }} size={28} tintColor={b.muted} />}
  </View>;
}

const s = StyleSheet.create({
  artwork: { backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: '#0000001A' },
});
