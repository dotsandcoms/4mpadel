import { Image } from 'expo-image';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { licenseDate, type License, type LicenseBundle } from '@/lib/licenses';
import { licenseStartDate } from '@/lib/license-dates';
import { lightBrand as brand } from '@/theme/tokens';

const summaryTone = {
  background: '#16251F',
  text: '#F5F6F3',
  muted: '#D0D9D2',
  divider: '#3C4F45',
};
const sapaStripe = ['#FFB81C', '#E03C31', '#007749', '#001489'] as const;
const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  identity: { flex: 1, gap: 3 },
  name: { color: summaryTone.text, fontSize: 17, lineHeight: 23, fontWeight: '700' },
  number: { color: summaryTone.muted, fontSize: 13, lineHeight: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  logo: { width: 54, height: 54, flexShrink: 0, borderRadius: 10, backgroundColor: '#FFFFFF' },
  loadingLogo: { position: 'absolute', end: 0, top: 0, opacity: 0 },
});

const title = (licence: License) => licence.license_type === 'full'
  ? `${licence.season_year} Full licence`
  : `Temporary · ${licence.event_name || 'Event licence'}`;

function shortDate(value: string) {
  return value ? new Date(`${value.slice(0, 10)}T12:00:00+02:00`).toLocaleDateString('en-ZA', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg',
  }) : '—';
}

function Status({ licence }: { licence: License }) {
  const color = licence.status === 'active' ? brand.accent
    : licence.status === 'revoked' ? brand.danger : brand.muted;
  return <View style={{ backgroundColor: brand.surface, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 }}>
    <Text style={{ color, fontSize: 11, fontWeight: '600' }}>
      {licence.status[0].toUpperCase() + licence.status.slice(1)}
    </Text>
  </View>;
}

/** Current coverage stays visible; purchase dates and past licences are on demand. */
export function LicenseSummary({ bundle, logoUrl }: { bundle: LicenseBundle; logoUrl: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const [loadedLogo, setLoadedLogo] = useState<string | null>(null);
  const membershipNumber = bundle.license_number?.trim();
  const current = bundle.licenses.filter(licence => licence.status === 'active' || licence.status === 'upcoming');

  return <View style={{ borderRadius: 16, overflow: 'hidden', backgroundColor: summaryTone.background }}>
    <View style={{ paddingHorizontal: 16, paddingTop: 14 }}>
      <View style={styles.heading}>
        <View style={styles.identity}>
          <Text accessibilityRole="header" style={styles.name}>{bundle.name}</Text>
          {!!membershipNumber && <Text accessibilityLabel={`SAPA licence number ${membershipNumber}`} style={styles.number}>{membershipNumber}</Text>}
        </View>
        {logoUrl && <Image
          key={logoUrl}
          source={{ uri: logoUrl }}
          contentFit="contain"
          cachePolicy="memory-disk"
          accessible={false}
          style={[styles.logo, loadedLogo !== logoUrl && styles.loadingLogo]}
          onLoad={() => setLoadedLogo(logoUrl)}
        />}
      </View>

      <View style={{ gap: 10, marginTop: 12, marginBottom: 8 }}>
        {current.length ? current.map(licence => <View key={licence.id} style={{ gap: 3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
            <Text style={{ flex: 1, color: summaryTone.text, fontSize: 14, lineHeight: 20, fontWeight: '600' }}>{title(licence)}</Text>
            <Status licence={licence} />
          </View>
          <Text style={{ color: summaryTone.muted, fontSize: 12, lineHeight: 18 }}>
            {licence.status === 'upcoming'
              ? `${shortDate(licenseStartDate(licence))} – ${shortDate(licence.ends_on)}`
              : `Valid until ${shortDate(licence.ends_on)}`}
          </Text>
        </View>) : <Text style={{ color: summaryTone.muted, fontSize: 14, lineHeight: 20 }}>No active licence</Text>}
      </View>

      {bundle.licenses.length > 0 && <>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Licence details (${bundle.licenses.length})`}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(value => !value)}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, borderTopWidth: 1, borderColor: summaryTone.divider }}>
          <Text style={{ color: summaryTone.muted, fontSize: 12, fontWeight: '600' }}>
            {expanded ? 'Hide licence details' : `Licence details (${bundle.licenses.length})`}
          </Text>
          <SymbolView name={expanded ? 'chevron.up' : 'chevron.down'} size={12} tintColor={summaryTone.muted} accessibilityElementsHidden />
        </Pressable>
        {expanded && <View style={{ gap: 12, paddingBottom: 16 }}>
          {bundle.licenses.map(licence => <View key={licence.id} style={{ gap: 4, paddingTop: 10, borderTopWidth: 1, borderColor: summaryTone.divider }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
              <Text style={{ flex: 1, color: summaryTone.text, fontSize: 14, lineHeight: 20, fontWeight: '600' }}>{title(licence)}</Text>
              <Status licence={licence} />
            </View>
            <Text style={{ color: summaryTone.muted, fontSize: 12, lineHeight: 18 }}>
              {licenseDate(licenseStartDate(licence))} – {licenseDate(licence.ends_on)}
            </Text>
            {licence.license_type === 'full' && <Text style={{ color: summaryTone.muted, fontSize: 12, lineHeight: 18 }}>
              {licence.source === 'complimentary' ? `Granted ${licenseDate(licence.granted_on || '')}`
                : licence.purchased_on || licence.season_year === 2026
                  ? `Purchased ${licenseDate(licence.purchased_on || '2026-01-01')}` : 'Purchase date unavailable'}
            </Text>}
          </View>)}
        </View>}
      </>}
      {!bundle.licenses.length && <View style={{ height: 8 }} />}
    </View>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', height: 4 }}>
      {sapaStripe.map(color => <View key={color} style={{ flex: 1, backgroundColor: color }} />)}
    </View>
  </View>;
}
