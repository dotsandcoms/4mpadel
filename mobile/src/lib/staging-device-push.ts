import * as Application from 'expo-application';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import { supabase } from './supabase';
import {
  exactStagingPushClaims, exactStagingPushUser, installedStagingDevicePushScope, type StagingDevicePushScope,
} from './staging-device-push-scope';

export type StagingPushEvidence = { receivedAt?: number; openedAt?: number };
const evidenceListeners = new Set<() => void>();
let evidenceWrite: Promise<void> = Promise.resolve();

function storageKey(scope: StagingDevicePushScope) {
  return `staging-push-evidence:${scope.expoProjectId}:${scope.eventId}:${scope.authId}`;
}

export async function readStagingPushEvidence(scope: StagingDevicePushScope): Promise<StagingPushEvidence> {
  try {
    const data = JSON.parse(await AsyncStorage.getItem(storageKey(scope)) ?? '{}');
    return {
      ...(Number.isFinite(data?.receivedAt) ? { receivedAt: data.receivedAt } : {}),
      ...(Number.isFinite(data?.openedAt) ? { openedAt: data.openedAt } : {}),
    };
  } catch { return {}; }
}

export function watchStagingPushEvidence(onChange: () => void) {
  evidenceListeners.add(onChange);
  return () => { evidenceListeners.delete(onChange); };
}

export function recordStagingPushEvidence(scope: StagingDevicePushScope, opened: boolean) {
  evidenceWrite = evidenceWrite.then(async () => {
    const evidence = await readStagingPushEvidence(scope);
    const at = Date.now();
    await AsyncStorage.setItem(storageKey(scope), JSON.stringify({
      receivedAt: evidence.receivedAt ?? at,
      openedAt: evidence.openedAt ?? (opened ? at : undefined),
    }));
    for (const onChange of evidenceListeners) onChange();
  }).catch(() => {});
}

async function authorizedSession(scope: StagingDevicePushScope) {
  try {
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error || !session || !exactStagingPushUser(scope, session.user)) throw new Error();
    const { data, error: claimsError } = await supabase.auth.getClaims(session.access_token);
    if (claimsError || !exactStagingPushClaims(scope, data?.claims)) throw new Error();
    return session;
  } catch {
    throw new Error('Sign in as the designated fictional Staging player.');
  }
}

export type PreparedStagingPushDevice = { fingerprint: string; register: () => Promise<void> };

export async function prepareStagingPushDevice(): Promise<PreparedStagingPushDevice> {
  const scope = installedStagingDevicePushScope();
  if (!scope) throw new Error('This installed build does not match the Staging rehearsal.');
  await authorizedSession(scope);
  let token: string;
  let fingerprint: string;
  try {
    if (await Application.getIosPushNotificationServiceEnvironmentAsync() !== 'production') throw new Error();
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) {
      permission = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: false, allowSound: true } });
    }
    if (!permission.granted) throw new Error();
    token = (await Notifications.getExpoPushTokenAsync({ projectId: scope.expoProjectId, development: false })).data;
    if (!/^(?:Exponent|Expo)PushToken\[[A-Za-z0-9_-]{12,128}\]$/.test(token)) throw new Error();
    fingerprint = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, token);
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error();
  } catch {
    throw new Error('Could not get a device fingerprint. Check notification permissions and the Staging build credentials.');
  }
  return {
    fingerprint,
    async register() {
      const session = await authorizedSession(scope);
      try {
        type Registration = { eventId: number; recipientAuthId: string; expoProjectId: string; state: string };
        const { data, error } = await supabase.functions.invoke<Registration>('staging-device-push', {
          body: { action: 'register', token, expoProjectId: scope.expoProjectId },
          headers: { Authorization: 'Bearer ' + session.access_token },
          timeout: 12_000,
        });
        if (error || data?.state !== 'registered' || data.eventId !== scope.eventId
          || data.recipientAuthId !== scope.authId || data.expoProjectId !== scope.expoProjectId) throw new Error();
      } catch {
        throw new Error('Could not register this device. Ask the rehearsal operator to check the pinned fingerprint and try again.');
      }
    },
  };
}
