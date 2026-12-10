import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useState, type ComponentProps } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import type { organisationProfileDetails } from '@/lib/organisation-profile-details';
import { lightBrand as b } from '@/theme/tokens';

type Icon = ComponentProps<typeof Ionicons>['name'];
type Link = { label: string; detail?: string | null; url: string; icon: Icon };

export function OrganisationProfileDetails({ contact, socialLinks, sponsors }: ReturnType<typeof organisationProfileDetails>) {
  const [linkError, setLinkError] = useState('');
  function linkRow({ label, detail, url, icon }: Link) {
    return <Pressable key={label} accessibilityRole="link" accessibilityLabel={[label, detail].filter(Boolean).join(', ')}
      style={styles.link} onPress={() => {
      setLinkError('');
      void Linking.openURL(url).catch(() => setLinkError(label + ' couldn’t open.'));
    }}>
      <Ionicons name={icon} size={19} color={b.accent} accessible={false} />
      <View style={styles.linkText}>
        <Text style={styles.label}>{label}</Text>
        {!!detail && <Text style={styles.detail}>{detail}</Text>}
      </View>
      <Ionicons name="chevron-forward" size={16} color={b.muted} accessible={false} />
    </Pressable>;
  }

  return <>
    {contact.length > 0 && <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.heading}>Contact</Text>
      {contact.map(linkRow)}
    </View>}
    {socialLinks.length > 0 && <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.heading}>Social links</Text>
      {socialLinks.map(linkRow)}
    </View>}
    {!!linkError && <Text accessibilityRole="alert" style={styles.detail}>{linkError}</Text>}
    {sponsors.length > 0 && <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.heading}>Sponsors</Text>
      <View style={styles.sponsors}>
        {sponsors.map(({ logo, name }, index) => <View key={logo + index} style={styles.sponsor}>
          <Image source={{ uri: logo }} style={styles.logo} contentFit="contain"
            accessibilityLabel={name ? name + ' logo' : 'Sponsor logo'} />
          {!!name && <Text style={styles.sponsorName}>{name}</Text>}
        </View>)}
      </View>
    </View>}
  </>;
}

const styles = StyleSheet.create({
  group: { gap: 8 },
  heading: { color: b.premium, fontSize: 17, fontWeight: '800' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: 12, backgroundColor: b.elevated, borderWidth: StyleSheet.hairlineWidth, borderColor: b.edge },
  linkText: { flex: 1, minWidth: 0 },
  label: { color: b.premium, fontSize: 15, fontWeight: '600' },
  detail: { color: b.muted, fontSize: 14 },
  sponsors: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sponsor: { flexGrow: 1, flexBasis: '30%', maxWidth: '48%', alignItems: 'center', gap: 5, padding: 10, borderRadius: 12,
    backgroundColor: b.elevated, borderWidth: StyleSheet.hairlineWidth, borderColor: b.edge },
  logo: { width: '100%', height: 52 },
  sponsorName: { color: b.muted, fontSize: 13, textAlign: 'center' },
});
