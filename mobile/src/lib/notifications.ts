import { trackEvent } from './analytics';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';

import { NOTIFICATION_PATHS, type NotificationType } from './notification-events';
import { supabase } from './supabase';
import { markNotificationFromPush } from './notification-read-state';
import { isCompiledPaidStagingCheckout } from './paid-staging-checkout-config';
import {
  exactStagingPushUser, installedStagingDevicePushScope, stagingDevicePushBuild, stagingDevicePushPath,
} from './staging-device-push-scope';
import { recordStagingPushEvidence } from './staging-device-push';

export type { NotificationType } from './notification-events';
export { NOTIFICATION_PATHS, NOTIFICATION_TYPES, pushCopy } from './notification-events';

/**
 * Native push helper.
 *
 * Onboarding and sign-in stay quiet. Home asks once via the OS dialog
 * (iOS notification alert / Android POST_NOTIFICATIONS). No custom sheet.
 * `syncPushTokenIfGranted` only refreshes a token when the OS has already
 * said yes.
 */

const PROMPT_KEY = 'push_prompt_native_v1';
const paidStagingCheckout = isCompiledPaidStagingCheckout();
const stagingPush = stagingDevicePushBuild ? installedStagingDevicePushScope() : null;
let openedStagingPush = false;

function recordStagingDelivery(data: unknown, user: { id: string; email?: string } | null | undefined, opened: boolean) {
  if (!stagingPush || !exactStagingPushUser(stagingPush, user) || (opened && openedStagingPush)) return null;
  const path = stagingDevicePushPath(stagingPush, data);
  if (!path) return null;
  if (opened) openedStagingPush = true;
  recordStagingPushEvidence(stagingPush, opened);
  return path;
}

async function receiveStagingPush(data: unknown, opened: boolean) {
  if (!stagingPush) return null;
  const path = stagingDevicePushPath(stagingPush, data);
  if (!path) return null;
  const { data: { session }, error } = await supabase.auth.getSession();
  return error ? null : recordStagingDelivery(data, session?.user, opened);
}

let lastToken: string | null = null;
let registrationInFlight: Promise<boolean> | null = null;

if (stagingPush) {
  Notifications.setNotificationHandler({
    handleNotification: async notification => {
      const show = Boolean(await receiveStagingPush(notification.request.content.data, false).catch(() => null));
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
} else if (canRegisterPush()) {
  Notifications.setNotificationHandler({
    handleNotification: async notification => ({
      // Realtime + the receive listener render the immediate in-app chat banner.
      // Avoid a second, delayed OS banner while the app is already foregrounded.
      shouldShowBanner: !(notification.request.content.data?.type === 'chat_message' && AppState.currentState === 'active'),
      shouldShowList: !(notification.request.content.data?.type === 'chat_message' && AppState.currentState === 'active'),
      shouldPlaySound: !(notification.request.content.data?.type === 'chat_message' && AppState.currentState === 'active'),
      // The foreground badge writer reconciles reads against the server. A late
      // push payload must not restore a count from before the notification was read.
      shouldSetBadge: AppState.currentState !== 'active',
    }),
  });
}

export function easProjectId(): string | undefined {
  if (paidStagingCheckout || stagingDevicePushBuild) return undefined;
  return (
    process.env.EXPO_PUBLIC_EAS_PROJECT_ID ??
    Constants.easConfig?.projectId ??
    (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId
  );
}

function appVersion(): string | null {
  return Constants.nativeAppVersion ?? Constants.expoConfig?.version ?? null;
}

/** Safe in-app route from a notification payload. Rejects anything that is not a path. */
export { pathFromNotificationData } from './notification-routing';
import { pathFromNotificationData } from './notification-routing';

// SDK 57 supports iOS simulators and Android emulators with Google Play services.
// Unsupported simulator configurations still fail safely while acquiring a token.
function canRegisterPush(): boolean {
  return Platform.OS !== 'web' && !paidStagingCheckout && !stagingDevicePushBuild;
}

export async function getPushPermissionStatus(): Promise<Notifications.PermissionStatus | 'unavailable'> {
  if (!canRegisterPush()) return 'unavailable';
  const current = await Notifications.getPermissionsAsync();
  return current.granted || current.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ? Notifications.PermissionStatus.GRANTED : current.status;
}

export async function markPushPromptSeen(): Promise<void> {
  if (!canRegisterPush()) return;
  try {
    await AsyncStorage.setItem(PROMPT_KEY, 'true');
  } catch {
    /* non-fatal */
  }
}

/**
 * True when Home should fire the native OS permission dialog.
 * Skips if we already asked, if the OS already decided, or on web.
 */
export async function shouldPromptForPush(): Promise<boolean> {
  if (!canRegisterPush()) return false;
  try {
    if ((await AsyncStorage.getItem(PROMPT_KEY)) === 'true') return false;
  } catch {
    /* still decide from OS status */
  }

  const { status } = await Notifications.getPermissionsAsync();
  if (status === 'granted' || status === 'denied') {
    await markPushPromptSeen();
    return false;
  }
  return true;
}

/** System permission dialog. Returns whether a token was saved. */
export async function requestPushPermission(): Promise<boolean> {
  if (!canRegisterPush()) return false;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: '4M Padel',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }

  const current = await Notifications.getPermissionsAsync();
  let status = current.status;
  if (status !== 'granted') {
    const next = await Notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: true,
        allowSound: true,
      },
    });
    status = next.status;
    void trackEvent('notification_permission', { permission: status });
  }
  if (status !== 'granted') return false;
  return registerCurrentToken();
}

/** Refresh the stored token when permission is already granted. Never prompts. */
export async function syncPushTokenIfGranted(): Promise<void> {
  if (!canRegisterPush()) return;
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  const status = await getPushPermissionStatus();
  if (status !== 'granted') { await unregisterPushToken(); return; }
  await registerCurrentToken();
}

function registerCurrentToken(): Promise<boolean> {
  if (!registrationInFlight) {
    registrationInFlight = registerCurrentTokenImpl().finally(() => { registrationInFlight = null; });
  }
  return registrationInFlight;
}

async function registerCurrentTokenImpl(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: '4M Padel',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }

  const projectId = easProjectId();
  let token: string;
  if (!projectId) {
    console.warn('[push] Configure EXPO_PUBLIC_EAS_PROJECT_ID or EAS projectId to enable delivery.');
    return false;
  }
  try {
    token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  } catch (error) {
    console.warn('[push] token not available:', error);
    return false;
  }

  const { error } = await supabase.rpc('register_push_token', {
    p_token: token,
    p_platform: Platform.OS === 'ios' ? 'ios' : 'android',
    p_token_kind: 'expo',
    p_app_version: appVersion(),
  });
  if (error) {
    console.warn('[push] token not saved:', error.message);
    return false;
  }
  lastToken = token;
  await AsyncStorage.setItem('push_registered_token', token);
  return true;
}

/** Drop this device’s token before sign-out so the next account is not mixed in. */
export async function unregisterPushToken(): Promise<void> {
  if (registrationInFlight) await registrationInFlight;
  if (!canRegisterPush()) return;
  let token = lastToken ?? await AsyncStorage.getItem('push_registered_token');
  if (!token) {
    try {
      const { status } = await Notifications.getPermissionsAsync();
      if (status !== 'granted') return;
      const projectId = easProjectId();
      if (!projectId) return;
      token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    } catch {
      return;
    }
  }
  if (!token) return;
  const { error } = await supabase.rpc('unregister_push_token', { p_token: token });
  if (error) throw new Error('Could not disconnect notifications. Please try signing out again.');
  lastToken = null;
  await AsyncStorage.removeItem('push_registered_token');
}

export function addNotificationResponseListener(
  onPath: (path: string) => void
): { remove: () => void } {
  if (Platform.OS === 'web') return { remove() {} };
  const sub = Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response.notification.request.content.data as Record<string, unknown> | undefined;
    if (stagingDevicePushBuild) {
      void receiveStagingPush(data, true).then(path => { if (path) onPath(path); }).catch(() => {});
      return;
    }
    const path = pathFromNotificationData(data);
    if (path) { void markNotificationFromPush(data).catch(() => {}); void trackEvent('notification_open'); onPath(path); }
  });
  return sub;
}

/** Consume the launch response only after authentication and navigation are ready. */
export function consumeInitialNotificationPath(user?: { id: string; email?: string } | null): string | null {
  const response = Notifications.getLastNotificationResponse();
  if (!response) return null;
  const data = response.notification.request.content.data;
  if (stagingDevicePushBuild) {
    Notifications.clearLastNotificationResponse();
    return recordStagingDelivery(data, user, true);
  }
  const path = pathFromNotificationData(data);
  if (path) void markNotificationFromPush(data).catch(() => {});
  if (path) void trackEvent('notification_open');
  Notifications.clearLastNotificationResponse();
  return path;
}

/** Refresh after OS permission changes and native token rotation. Never prompts. */
export function watchPushRegistration(): { remove(): void } {
  if (!canRegisterPush()) return { remove() {} };
  const sync = () => { void syncPushTokenIfGranted().catch(error => console.warn('[push] sync failed', error)); };
  const state = AppState.addEventListener('change', value => { if (value === 'active') sync(); });
  const token = Notifications.addPushTokenListener(sync);
  return { remove() { state.remove(); token.remove(); } };
}
