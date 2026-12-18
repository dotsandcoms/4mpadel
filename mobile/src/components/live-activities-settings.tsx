import { useRef, useState, type ComponentProps } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { Linking, Platform, Switch, Text, View } from 'react-native';

import { SETTINGS_BLUE, SettingsGroup, SettingsRow } from '@/components/settings-ui';
import {
  setAutoScorePreference, supportsFollowedScorePinning, supportsScorePinning, useAutoScoreSettings,
} from '@/lib/pro-live-score-pin';
import { lightBrand as brand } from '@/theme/tokens';
import { supportsCourtCall } from '@/lib/companion';

type Preference = 'followed' | 'opened' | 'court';

export function LiveActivitiesSettings() {
  const settings = useAutoScoreSettings();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  if (!supportsScorePinning) return null;

  const change = async (key: Preference, enabled: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await setAutoScorePreference(key, enabled);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Could not save this setting. Try again.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const toggle = (key: Preference, title: string, detail: string, icon: ComponentProps<typeof Ionicons>['name']) =>
    <View style={{ paddingHorizontal: 14, paddingVertical: 12, minHeight: 66, gap: 12, flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderColor: brand.edge }}>
      <View style={{ width: 36, height: 36, borderRadius: 11, backgroundColor: '#EEF2FF', alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={19} color={SETTINGS_BLUE} accessible={false} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text accessible={false} style={{ color: brand.premium, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{title}</Text>
        <Text accessible={false} style={{ color: brand.muted, fontSize: 12, lineHeight: 17, marginTop: 3 }}>{detail}</Text>
      </View>
      <Switch accessibilityLabel={title} accessibilityHint={detail} disabled={!settings || saving}
        trackColor={{ true: SETTINGS_BLUE }} value={settings?.[key] ?? false}
        onValueChange={value => void change(key, value)} />
    </View>;

  let status = '';
  if (supportsFollowedScorePinning && settings) {
    if (settings.registration === 'permission') {
      status = 'Allow Live Activities in iOS Settings to receive followed scores.';
    } else if (settings.registration === 'error') {
      status = settings.followed ? 'Followed scores will reconnect when you return to the app.'
        : 'Followed scores are off on this device. The app will sync this change when you return.';
    } else if (settings.followed && settings.registration === 'waiting') {
      status = 'Waiting for iOS to register this device.';
    }
  }

  return <SettingsGroup title={Platform.OS === 'ios' ? 'Live Activities' : 'Live Scores'}>
    <Text style={{ color: brand.muted, fontSize: 13, lineHeight: 18, padding: 14 }}>
      {Platform.OS === 'ios' ? 'Show match updates on your Lock Screen and Dynamic Island.' : 'Show live Pro Padel scores in your notifications.'}
    </Text>
    {supportsCourtCall && toggle('court', 'My court countdown', 'Open 4M in the hour before your match to pin your court and start time.', 'timer-outline')}
    {supportsFollowedScorePinning && toggle('followed', 'Followed players', 'Pin a match when a pro you follow starts playing.', 'people-outline')}
    {toggle('opened', 'Matches I open', 'Pin a live score when you open Match Centre.', 'pin-outline')}
    {(!!error || !!status) && <Text accessibilityLiveRegion="polite" style={{ color: error ? brand.danger : brand.muted, fontSize: 12, lineHeight: 17, padding: 14 }}>{error || status}</Text>}
    {settings?.registration === 'permission' && <SettingsRow title="Open iOS Settings" icon="settings-outline" onPress={() => void Linking.openSettings()} />}
  </SettingsGroup>;
}
