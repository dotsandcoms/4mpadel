import { lightBrand as b } from '@/theme/tokens';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { Linking, Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import type { EventDetail } from '@/lib/events';
import type { EventAlbum } from '@/lib/media';
import { EventIcon } from './website-ui';
import { HomeAction } from '@/components/home-action';

export function EventMedia({ event, album, onAction }: { event: EventDetail; album: EventAlbum | null; onAction: (action: () => Promise<unknown>) => Promise<void> }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  useEffect(() => setCoverFailed(false), [event.id, album?.cover_image_url]);
  const images = useMemo(() => Array.isArray(event.media_gallery_urls)
    ? [...new Set(event.media_gallery_urls.filter(url => typeof url === 'string' && url.trim()).map(url => url.trim()))]
    : [], [event.media_gallery_urls]);
  const selectedImage = selectedIndex === null ? null : images[selectedIndex];

  if (!album && !images.length && !event.youtube_playlist_url) return null;

  const movePhoto = (direction: number) => setSelectedIndex(index =>
    index === null ? null : (index + direction + images.length) % images.length);

  return <>
    {album ? <View style={{ backgroundColor: b.elevated, borderRadius: 16, borderWidth: 1, borderColor: b.edge, overflow: 'hidden' }}>
        {album.cover_image_url && !coverFailed ? <Image source={album.cover_image_url} accessibilityLabel={`${album.title} album cover`} contentFit="cover" contentPosition="top" onError={() => setCoverFailed(true)} style={{ width: '100%', aspectRatio: 1.8, backgroundColor: b.surface }} />
          : <View style={{ height: 88, backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="images-outline" size={28} color={b.muted} accessible={false} /></View>}
        <View style={{ padding: 16, gap: 12 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: b.muted, fontSize: 12 }}>Event photography</Text>
            <Text accessibilityRole="header" style={{ color: b.premium, fontSize: 20, lineHeight: 25, fontWeight: '600' }}>{album.title}</Text>
          </View>
          <HomeAction label="Open gallery" icon="media" kind="primary" compact fullWidth accentColor={b.messagingAction}
            accessibilityLabel={`Open ${album.title} photo gallery in the app`} onPress={() => router.push({ pathname: '/media/[id]', params: { id: album.id } })} />
        </View>
      </View> : images.length > 0 ? <View style={{ backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: '#f3f4f6', overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#f3f4f6' }}>
          <EventIcon name="photo" color="#0a0a0a" size={18} />
          <Text accessibilityRole="header" style={{ color: '#0f172a', fontSize: 14, fontWeight: '500', flex: 1 }}>Event Photos</Text>
          <Text style={{ color: '#65726B', fontSize: 12 }}>{images.length} {images.length === 1 ? 'photo' : 'photos'}</Text>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 12 }}>
          {images.map((url, index) => <Pressable key={url} accessibilityRole="button" accessibilityLabel={`View photo ${index + 1} of ${images.length} from ${event.event_name}`} onPress={() => setSelectedIndex(index)} style={{ width: '48%', flexGrow: 1, maxWidth: '50%', aspectRatio: 3 / 4, borderRadius: 8, backgroundColor: '#f3f4f6', overflow: 'hidden' }}>
            <Image source={{ uri: url }} style={{ width: '100%', height: '100%' }} contentFit="contain" />
          </Pressable>)}
        </View>
      </View> : null}
    {!!event.youtube_playlist_url && <View style={{ backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: '#f3f4f6', padding: 20, gap: 12 }}>
      <Text accessibilityRole="header" style={{ color: '#0f172a', fontSize: 14, fontWeight: '500' }}>Event Highlights</Text>
      <HomeAction label="Watch highlights" icon="live" kind="outline" fullWidth accentColor={b.messagingAction} onPress={() => void onAction(() => Linking.openURL(event.youtube_playlist_url!))} />
    </View>}
    <Modal visible={!!selectedImage} transparent animationType="fade" onRequestClose={() => setSelectedIndex(null)}>
      <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0a0a0a', paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 12 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: '#fff', fontSize: 14 }}>{event.event_name}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close photo viewer" onPress={() => setSelectedIndex(null)} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="close" size={24} color="#fff" /></Pressable>
        </View>
        {!!selectedImage && <Image source={{ uri: selectedImage }} accessibilityLabel={`${event.event_name} — photo ${selectedIndex! + 1}`} style={{ flex: 1, width: '100%' }} contentFit="contain" />}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 20, padding: 8 }}>
          {images.length > 1 && <Pressable accessibilityRole="button" accessibilityLabel="Previous photo" onPress={() => movePhoto(-1)} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-back" size={24} color="#fff" /></Pressable>}
          <Text accessibilityLiveRegion="polite" style={{ color: '#fff', fontSize: 14 }}>{selectedIndex === null ? 0 : selectedIndex + 1} / {images.length}</Text>
          {images.length > 1 && <Pressable accessibilityRole="button" accessibilityLabel="Next photo" onPress={() => movePhoto(1)} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-forward" size={24} color="#fff" /></Pressable>}
        </View>
      </View>
    </Modal>
  </>;
}
