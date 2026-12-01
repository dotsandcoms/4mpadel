import { useState } from 'react';
import { AccessibilityInfo, Alert, Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Link } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { HomeAction } from '@/components/home-action';
import type { LicenseBundle } from '@/lib/licenses';
import { lightBrand as brand } from '@/theme/tokens';

const COURT_SPORT_URL = 'https://www.courtsport.co.za/';

function SponsorContact({ label, url }: { label: string; url: string }) {
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => void Linking.openURL(url).catch(() => Alert.alert('Couldn’t open this link', 'Use the contact details shown to get in touch.'))}
      style={styles.link}
    >
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

export function LicenseBenefits({ bundle }: { bundle: Pick<LicenseBundle, 'license_number' | 'licenses'> }) {
  const hasActiveFullLicence = bundle.licenses.some(licence => licence.license_type === 'full' && licence.status === 'active');
  const number = hasActiveFullLicence ? bundle.license_number?.trim() : undefined;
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
      <Text accessibilityRole="header" style={styles.heading}>Benefits</Text>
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
        <Text accessibilityRole="header" style={styles.sponsorName}>Samir Salie Sports Performance</Text>
        <Text style={styles.body}><Text style={styles.discount}>Special discounted pricing</Text> for SAPA licence holders. Contact Samir Salie directly.</Text>
        <SponsorContact label="Call Samir · 067 994 3823" url="tel:+27679943823" />
      </View>
      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.sponsorName}>Little Tuscany Boutique Hotel</Text>
        <Text style={styles.body}><Text style={styles.discount}>30% off</Text> for all SAPA licence holders. Contact Brandon Weir-Smith directly.</Text>
        <View>
          <SponsorContact label="Call Brandon · 084 444 9111" url="tel:+27844449111" />
          <SponsorContact label="marketing@littletuscany.co.za" url="mailto:marketing@littletuscany.co.za" />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  heading: { color: brand.premium, fontSize: 20, fontWeight: '600' },
  card: { backgroundColor: brand.elevated, borderRadius: 16, padding: 16, gap: 12 },
  sponsorName: { color: brand.premium, fontSize: 16, lineHeight: 22, fontWeight: '700' },
  logoFrame: { width: 216, maxWidth: '100%', aspectRatio: 3.25, overflow: 'hidden' },
  logo: { width: '100%', height: '100%' },
  body: { color: brand.muted, fontSize: 14, lineHeight: 21 },
  discount: { color: brand.premium, fontWeight: '700' },
  numberRow: { borderTopWidth: 1, borderColor: brand.edge, paddingTop: 12, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  numberDetails: { flexGrow: 1, flexShrink: 1, gap: 3 },
  caption: { color: brand.muted, fontSize: 12, lineHeight: 18 },
  number: { color: brand.premium, fontSize: 16, lineHeight: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
  error: { color: brand.danger, fontSize: 13, lineHeight: 19 },
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { color: brand.accent, fontSize: 14, fontWeight: '600', textDecorationLine: 'underline' },
});
