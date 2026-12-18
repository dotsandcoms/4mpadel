import { StyleSheet, Text, View } from 'react-native';

// Draw the four segments and lettering together, including on offline OTA launches.
export function SapaProTourBadge() {
  return <View accessible accessibilityLabel="SAPA Pro Tour" accessibilityRole="image" style={s.badge}>
    <View style={s.band}>
      <View style={s.yellow} /><View style={s.red} />
    </View>
    <View style={s.band}>
      <View style={s.green} /><View style={s.blue} />
    </View>
    <View style={s.center}>
      <Text allowFontScaling={false} style={s.label}>SPT</Text>
    </View>
  </View>;
}

const s = StyleSheet.create({
  badge: { width: 38, height: 16, flexShrink: 0, borderRadius: 8, overflow: 'hidden', backgroundColor: '#fff' },
  band: { flex: 1, flexDirection: 'row', gap: 1.5 },
  yellow: { flex: 1, backgroundColor: '#FFB81C' },
  red: { flex: 1, backgroundColor: '#DE3831' },
  green: { flex: 1, backgroundColor: '#007749' },
  blue: { flex: 1, backgroundColor: '#002395' },
  center: {
    position: 'absolute', top: 2, left: 2, width: 34, height: 12, borderRadius: 6, overflow: 'hidden',
    backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center',
  },
  label: {
    color: '#111', textAlign: 'center', fontSize: 10, lineHeight: 12,
    fontWeight: '800', includeFontPadding: false,
  },
});
