import { useState } from 'react';
import { AccessibilityInfo, Alert, Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Link } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { HomeAction } from '@/components/home-action';
import type { LicenseBundle } from '@/lib/licenses';
import { lightBrand as brand } from '@/theme/tokens';

const COURT_SPORT_URL = 'https://www.courtsport.co.za/';
const SAMIR_INSTAGRAM_URL = 'https://www.instagram.com/samirsaliesportsperformance/';

function SponsorContact({ label, url }: { label: string; url: `tel:${string}` | `mailto:${string}` | typeof SAMIR_INSTAGRAM_URL }) {
  const appName = url.startsWith('tel:') ? 'Phone' : url.startsWith('mailto:') ? 'Mail' : 'Instagram';
  const icon = appName === 'Mail' ? 'mail-outline' : appName === 'Instagram' ? 'logo-instagram' : null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      onPress={() => void Linking.openURL(url).catch(() => Alert.alert(
        `Couldn’t open ${appName}`,
        'Use the contact details shown to get in touch.',
      ))}
      style={styles.link}
    >
      {icon && <Ionicons name={icon} size={18} color={brand.accent} accessible={false} />}
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

export function LicenseBenefits({ bundle, title = 'Benefits' }: {
  bundle: Pick<LicenseBundle, 'license_number' | 'licenses'>;
  title?: string;
}) {
  const hasActiveFullLicence = bundle.licenses.some(licence => licence.license_type === 'full' && licence.status === 'active');
  const number = hasActiveFullLicence ? bundle.license_number?.trim() : undefined;
  const [expanded, setExpanded] = useState(true);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copyNumber() {
    if (!number) return;
    try {
      if (!(await Clipboard.setStringAsync(number))) {
        setCopyStatus('failed');
        return;
      }
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
      return;
    }
    AccessibilityInfo.announceForAccessibility('SAPA licence number copied.');
  }

  return (
    <View style={styles.section}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(value => !value)}
        style={styles.sectionHeader}
      >
        <Text style={styles.heading}>{title}</Text>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={brand.muted} accessible={false} />
      </Pressable>
      {expanded && <View style={styles.cards}>
        <View style={styles.card}>
          <View style={styles.logoFrame}>
            <Image
              source={require('@/assets/images/court-sport.png')}
              accessible
              accessibilityLabel="Court Sport logo"
              resizeMode="cover"
              style={styles.logo}
            />
          </View>
          <Text style={styles.body}>
            {hasActiveFullLicence ? 'Your active full SAPA licence gets you ' : 'An active full SAPA licence unlocks '}
            <Text style={styles.discount}>25% off</Text> at Court Sport.
            {number ? ' Enter your licence number at checkout.' : ''}
          </Text>
          {number ? (
            <View style={styles.numberRow}>
              <View style={styles.numberDetails}>
                <Text style={styles.caption}>Your SAPA licence number</Text>
                <Text selectable style={styles.number}>{number}</Text>
              </View>
              <HomeAction
                label={copyStatus === 'copied' ? 'Copied' : 'Copy number'}
                accessibilityLabel="Copy SAPA licence number"
                onPress={() => void copyNumber()}
              />
            </View>
          ) : hasActiveFullLicence ? (
            <Text style={styles.caption}>Your licence number is currently unavailable.</Text>
          ) : null}
          {number && copyStatus === 'failed' && (
            <Text accessibilityRole="alert" style={styles.error}>
              Couldn’t copy the licence number. Select the number to copy it manually.
            </Text>
          )}
          {number && (
            <Link href={COURT_SPORT_URL} asChild>
              <Pressable accessibilityRole="link" style={styles.link}>
                <Text style={styles.linkText}>Visit courtsport.co.za</Text>
              </Pressable>
            </Link>
          )}
        </View>
        <View style={styles.card}>
          <View style={styles.sponsorHeading}>
            <Image source={require('@/assets/images/samir-salie-sports-performance.jpeg')} resizeMode="contain" accessible={false} style={[styles.sponsorLogo, styles.samirLogo]} />
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.sponsorDivider} />
            <Text accessibilityRole="header" style={styles.sponsorName}>Samir Salie Sports Performance</Text>
          </View>
          <Text style={styles.body}><Text style={styles.discount}>Special discounted pricing</Text> for SAPA licence holders. Contact Samir Salie.</Text>
          <View>
            <SponsorContact label="Call Samir · 067 994 3823" url="tel:+27679943823" />
            <SponsorContact label="Samir on Instagram" url={SAMIR_INSTAGRAM_URL} />
          </View>
        </View>
        <View style={styles.card}>
          <View style={styles.sponsorHeading}>
            <Image source={require('@/assets/images/little-tuscany-boutique-hotel.jpeg')} resizeMode="contain" accessible={false} style={[styles.sponsorLogo, styles.littleTuscanyLogo]} />
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.sponsorDivider} />
            <Text accessibilityRole="header" style={styles.sponsorName}>Little Tuscany Boutique Hotel</Text>
          </View>
          <Text style={styles.body}><Text style={styles.discount}>30% off</Text> for all SAPA licence holders. Contact Brandon Weir-Smith.</Text>
          <View>
            <SponsorContact label="Call Brandon · 084 444 9111" url="tel:+27844449111" />
            <SponsorContact label="marketing@littletuscany.co.za" url="mailto:marketing@littletuscany.co.za" />
          </View>
        </View>
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  sectionHeader: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  cards: { gap: 12 },
  heading: { color: brand.premium, fontSize: 20, fontWeight: '600' },
  card: { backgroundColor: brand.elevated, borderRadius: 16, padding: 16, gap: 12 },
  sponsorHeading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  sponsorDivider: { width: 1, height: 48, backgroundColor: brand.edge },
  sponsorName: { flex: 1, color: brand.premium, fontSize: 16, lineHeight: 22, fontWeight: '700' },
  logoFrame: { width: 216, maxWidth: '100%', aspectRatio: 3.25, overflow: 'hidden' },
  logo: { width: '100%', height: '100%' },
  sponsorLogo: { maxWidth: '45%', height: 88, borderRadius: 8 },
  samirLogo: { width: 88 },
  littleTuscanyLogo: { width: 158 },
  body: { color: brand.muted, fontSize: 14, lineHeight: 21 },
  discount: { color: brand.premium, fontWeight: '700' },
  numberRow: { borderTopWidth: 1, borderColor: brand.edge, paddingTop: 12, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  numberDetails: { flexGrow: 1, flexShrink: 1, gap: 3 },
  caption: { color: brand.muted, fontSize: 12, lineHeight: 18 },
  number: { color: brand.premium, fontSize: 16, lineHeight: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
  error: { color: brand.danger, fontSize: 13, lineHeight: 19 },
  link: { minHeight: 44, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8 },
  linkText: { flexShrink: 1, color: brand.accent, fontSize: 14, fontWeight: '600' },
});
