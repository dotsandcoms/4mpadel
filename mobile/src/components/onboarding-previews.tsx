import { Ionicons } from '@expo/vector-icons';
import { Text, View } from 'react-native';

import { useOnboardingEvents } from '@/lib/onboarding-events';
import { lightBrand as brand } from '@/theme/tokens';

/** A sample follow notification. The slide itself describes the feature to screen readers. */
export function TournamentFollowPreview() {
  const { events } = useOnboardingEvents();
  const event = events[0];
  if (!event) return null;

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        alignSelf: 'center', maxWidth: '94%', flexDirection: 'row', alignItems: 'center', gap: 9,
        paddingVertical: 10, paddingHorizontal: 14, borderRadius: 16, backgroundColor: brand.elevated,
        boxShadow: '0px 5px 14px rgba(13,32,70,0.09)',
      }}>
      <Ionicons name="notifications" color={brand.messagingAction} size={18} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: brand.premium, fontWeight: '700', fontSize: 14 }}>{event.place}</Text>
      <Text numberOfLines={1} style={{ color: brand.muted, fontWeight: '600', fontSize: 12 }}>{event.date}</Text>
    </View>
  );
}
