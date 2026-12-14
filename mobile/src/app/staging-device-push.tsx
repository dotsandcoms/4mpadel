import * as Clipboard from 'expo-clipboard';
import { Redirect } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { SettingsGroup, SettingsPage, SettingsRow } from '@/components/settings-ui';
import { supabase } from '@/lib/supabase';
import { exactStagingPushUser, installedStagingDevicePushScope } from '@/lib/staging-device-push-scope';
import {
  prepareStagingPushDevice, readStagingPushEvidence, watchStagingPushEvidence,
  type PreparedStagingPushDevice, type StagingPushEvidence,
} from '@/lib/staging-device-push';
import { lightBrand as brand } from '@/theme/tokens';

function evidenceLabel(value: number | undefined) {
  return value ? new Date(value).toLocaleString() : 'Waiting';
}

export default function StagingDevicePushScreen() {
  const [scope] = useState(installedStagingDevicePushScope);
  const [allowed, setAllowed] = useState<boolean>();
  const [device, setDevice] = useState<PreparedStagingPushDevice>();
  const [evidence, setEvidence] = useState<StagingPushEvidence>({});
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!scope) return;
    let mounted = true;
    const apply = (user: { id: string; email?: string } | undefined) => {
      if (!mounted) return;
      const exact = exactStagingPushUser(scope, user);
      active.current = exact;
      setAllowed(exact);
      if (!exact) {
        setDevice(undefined);
        setRegistered(false);
        setEvidence({});
      }
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => apply(session?.user));
    return () => {
      mounted = false;
      active.current = false;
      subscription.unsubscribe();
    };
  }, [scope]);

  useEffect(() => {
    if (!scope || !allowed) return;
    let mounted = true;
    const refresh = () => {
      void readStagingPushEvidence(scope).then(next => { if (mounted && active.current) setEvidence(next); });
    };
    refresh();
    const unsubscribe = watchStagingPushEvidence(refresh);
    return () => { mounted = false; unsubscribe(); };
  }, [scope, allowed]);

  async function perform(action: () => Promise<void>, failure: string) {
    if (!active.current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch { if (active.current) setError(failure); }
    finally {
      busyRef.current = false;
      if (active.current) setBusy(false);
    }
  }

  if (!scope || allowed === false) return <Redirect href="/settings" />;
  if (!allowed) return <SettingsPage title="Staging push"><Text style={{ color: brand.muted }}>Checking your rehearsal account…</Text></SettingsPage>;

  return <SettingsPage title="Staging push">
    <Text style={{ color: brand.muted, fontSize: 15, lineHeight: 22 }}>Fictional event {scope.eventId}. Generate a fingerprint, then ask the rehearsal operator to pin it before registering this phone.</Text>
    <SettingsGroup title="This device">
      <SettingsRow title="Get device fingerprint" icon="phone-portrait-outline" disabled={busy || !!device}
        onPress={() => { void perform(async () => {
          const next = await prepareStagingPushDevice();
          if (active.current) setDevice(next);
        }, 'Could not get the fingerprint. Check notification permissions and try again.'); }} />
      {device && <>
        <View style={{ padding: 14 }}>
          <Text selectable accessibilityLabel="Device SHA-256 fingerprint" style={{ color: brand.premium, fontSize: 14, lineHeight: 22 }}>{device.fingerprint}</Text>
        </View>
        <SettingsRow title={copied ? 'Fingerprint copied' : 'Copy SHA-256 fingerprint'} icon="copy-outline" disabled={busy}
          onPress={() => { void perform(async () => {
            await Clipboard.setStringAsync(device.fingerprint);
            if (active.current) setCopied(true);
          }, 'Could not copy the fingerprint. You can select the fingerprint above.'); }} />
        <SettingsRow title={registered ? 'Device registered' : 'Register pinned device'} icon="shield-checkmark-outline" disabled={busy || registered}
          detail="Register after the rehearsal operator confirms they pinned the fingerprint."
          onPress={() => { void perform(async () => {
            await device.register();
            if (active.current) setRegistered(true);
          }, 'Could not register. Check the pinned fingerprint with the rehearsal operator, then try again.'); }} />
      </>}
    </SettingsGroup>
    {!!error && <Text accessibilityRole="alert" style={{ color: brand.danger, marginTop: 12 }}>{error}</Text>}
    <SettingsGroup title="Observed on this phone">
      <View accessibilityLiveRegion="polite" style={{ padding: 14, gap: 8 }}>
        <Text style={{ color: brand.premium }}>Received · {evidenceLabel(evidence.receivedAt)}</Text>
        <Text style={{ color: brand.premium }}>Opened · {evidenceLabel(evidence.openedAt)}</Text>
      </View>
    </SettingsGroup>
  </SettingsPage>;
}
