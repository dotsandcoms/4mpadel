import { Text, View, type StyleProp, type TextStyle } from 'react-native';
import { PlayerAvatar } from '@/components/events/event-teams';
import { publicPhoto } from '@/lib/clubs';
import { lightBrand as b } from '@/theme/tokens';

export function AmericanoPlayerIdentity({ name, image, detail, size = 36, onDark = false, nameStyle }: {
  name: string; image?: string | null; detail?: string; size?: number; onDark?: boolean; nameStyle?: StyleProp<TextStyle>;
}) {
  return <View style={{ flex: 1, minWidth: 0, minHeight: size, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <PlayerAvatar player={{ name, image: publicPhoto(image) }} size={size} />
    </View>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={[{ color: onDark ? b.elevated : b.premium, fontSize: 15, lineHeight: 20, fontWeight: '600' }, nameStyle]}>{name}</Text>
      {!!detail && <Text style={{ color: onDark ? b.panel : b.muted, fontSize: 14, lineHeight: 20 }}>{detail}</Text>}
    </View>
  </View>;
}
