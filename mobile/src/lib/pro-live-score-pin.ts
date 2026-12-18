import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { requireOptionalNativeModule } from 'expo';
import { AppState, Platform } from 'react-native';
import { useSyncExternalStore } from 'react';

import { easProjectId } from '@/lib/notifications';
import { loadProPortraits } from '@/lib/pro-player-portraits';
import { playerCountryFlag } from '@/lib/player-hub';
import { setCourtCall } from '@/lib/companion';
import { supabase } from '@/lib/supabase';

type Pin = { pin: string; match: number; owner: string; installation: string; stopKey: string; token?: string; remote?: boolean };
type Installation = { owner: string; id: string; autoRegistrationRequested?: boolean };
type AutoPreferences = { opened: boolean; followed: boolean; court: boolean };
type Registration = 'waiting' | 'ready' | 'permission' | 'error';
type AutoSettings = AutoPreferences & { registration: Registration };

type LiveScorePlayer = { id: number; name: string; label: string; flag: string; photoUrl?: string | null };
export type LiveScorePresentation = {
  players: LiveScorePlayer[][];
  matchInfo: { eventName: string; title: string; seeds: [string | null, string | null] };
};
type PinEvent = { refresh: true } | { startTokenChanged: true };
type NativeActivity = { pin: string; match: number; token?: string; remote?: { installation: string; stopKey: string } };
type NativePin = {
  availability(): Promise<'ready' | 'permission' | 'disabled'>;
  activePins(): Promise<NativeActivity[]>;
  setWidgetPins?(pins: Record<string, string>): Promise<void>;
  configureAutoStart?(installation: string, endpoint: string): Promise<void>;
  autoStartToken?(): Promise<{ token: string; inputPushToken: boolean } | null>;
  start(pin: string, match: number, score: string, stopKey: string, endpoint: string): Promise<void>;
  stop(pin: string): Promise<void>;
  addListener(name: 'onPinChange', callback: (event: PinEvent) => void): { remove(): void };
};

const native = Platform.OS === 'ios' || Platform.OS === 'android'
  ? requireOptionalNativeModule<NativePin>('FourMLiveScores') : null;
export const supportsScorePinning = native !== null;
const iosVersion = String(Platform.Version).split('.').map(Number);
export const supportsFollowedScorePinning = Platform.OS === 'ios' && !!native?.configureAutoStart && !!native.autoStartToken
  && (iosVersion[0] > 17 || (iosVersion[0] === 17 && (iosVersion[1] ?? 0) >= 2));
const name = 'pro-live-score-pin';
const endpoint = `${process.env.EXPO_PUBLIC_SUPABASE_URL ?? ''}/functions/v1/${name}`;
const pinKey = '4m.pro-live-score.pin.v1';
const pendingKey = '4m.pro-live-score.pending.v1';
const installationKey = '4m.pro-live-score.installation.v1';
const autoKey = (owner: string) => `4m.pro-live-score.auto.${owner}`;
const defaultAutoPreferences: AutoPreferences = { opened: true, followed: true, court: false };

type Revocation = Pick<Pin, 'pin' | 'stopKey'>;
let localPins: Pin[] = [];
let settings: AutoSettings | null = null;
let settingsOwner: string | null = null;
let tail: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const pending = tail.then(fn, fn);
  tail = pending;
  return pending;
}

function publish(pins: Pin[]) {
  localPins = pins;
  listeners.forEach(listener => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
export const usePinnedScore = (match: number) =>
  useSyncExternalStore(subscribe, () => localPins.some(pin => pin.match === match), () => false);
export const useAutoScoreSettings = () => useSyncExternalStore(subscribe, () => settings, () => null);

function publishSettings(prefs: AutoPreferences | null, registration: Registration = 'waiting') {
  if (prefs && settings?.opened === prefs.opened && settings.followed === prefs.followed && settings.registration === registration) return;
  settings = prefs ? { ...prefs, registration } : null;
  listeners.forEach(listener => listener());
}

async function read<T>(key: string): Promise<T | null> {
  const value = await SecureStore.getItemAsync(key);
  if (!value) return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}

async function readPins(): Promise<Pin[]> {
  const saved = await read<Pin | Pin[]>(pinKey);
  return Array.isArray(saved) ? saved : saved ? [saved] : [];
}

async function savePins(pins: Pin[]) {
  if (pins.length) await SecureStore.setItemAsync(pinKey, JSON.stringify(pins));
  else await SecureStore.deleteItemAsync(pinKey);
  publish(pins);
  await native?.setWidgetPins?.(Object.fromEntries(pins.map(pin => [pin.pin, pin.owner]))).catch(() => {});
}

async function ensureInstallation(owner: string): Promise<Installation> {
  const saved = await read<Installation>(installationKey);
  if (saved?.owner === owner) return saved;
  const installation = { owner, id: Crypto.randomUUID() };
  await SecureStore.setItemAsync(installationKey, JSON.stringify(installation));
  return installation;
}

async function readAutoPreferences(owner: string): Promise<AutoPreferences> {
  return { ...defaultAutoPreferences, ...await read<Partial<AutoPreferences>>(autoKey(owner)) };
}

export function setAutoScorePreference(key: keyof AutoPreferences, enabled: boolean) {
  return serialize(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    const owner = session?.user.id;
    if (!owner || session.user.is_anonymous) throw new Error('Sign in to change Live Activities.');
    const next = { ...await readAutoPreferences(owner), [key]: enabled };
    if (key === 'court' && enabled && await native?.availability() !== 'ready') {
      throw new Error('Allow Live Activities for 4M Padel in iOS Settings.');
    }
    await SecureStore.setItemAsync(autoKey(owner), JSON.stringify(next));
    if (key === 'court') await setCourtCall(owner, enabled);
    if (key !== 'followed') {
      publishSettings(next, settingsOwner === owner ? settings?.registration : 'waiting');
      return;
    }
    await refreshAutoSettings(owner);
    await reconcile(owner).catch(() => {});
  });
}

async function syncFollowed(owner: string | null, prefs: AutoPreferences | null): Promise<Registration> {
  if (!supportsFollowedScorePinning || !native) return 'waiting';
  const wantsFollowedScores = !!prefs?.followed;
  if (!owner || !wantsFollowedScores || await native.availability() !== 'ready') {
    await native.configureAutoStart?.('', '');
    if (owner) {
      const installation = await read<Installation>(installationKey);
      if (installation?.owner === owner && installation.autoRegistrationRequested) {
        await invoke({ action: 'disable_auto', installation: installation.id });
        await SecureStore.setItemAsync(installationKey, JSON.stringify({ owner, id: installation.id }));
      }
    }
    return wantsFollowedScores ? 'permission' : 'waiting';
  }

  const installation = await ensureInstallation(owner);
  await native.configureAutoStart?.(installation.id, endpoint);
  const token = await native.autoStartToken?.();
  if (!token) return 'waiting';
  if (!installation.autoRegistrationRequested) {
    // Record the request before sending it so an offline opt-out can retry after a restart.
    await SecureStore.setItemAsync(installationKey, JSON.stringify({ ...installation, autoRegistrationRequested: true }));
  }
  await invoke({ action: 'enable_auto_multi', installation: installation.id, ...token });
  return 'ready';
}

async function refreshAutoSettings(owner: string | null) {
  const prefs = owner ? await readAutoPreferences(owner) : null;
  if (owner && prefs) await setCourtCall(owner, prefs.court);
  const registration = settingsOwner === owner && prefs?.followed === settings?.followed
    ? settings?.registration
    : 'waiting';
  settingsOwner = owner;
  publishSettings(prefs, registration);
  try {
    publishSettings(prefs, await syncFollowed(owner, prefs));
  } catch {
    publishSettings(prefs, 'error');
  }
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const reply = await supabase.functions.invoke<T>(name, { body, timeout: 12_000 });
  if (reply.error) {
    const response = (reply.error as { context?: Response }).context;
    const data = await response?.json?.().catch(() => null);
    throw new Error(typeof data?.error === 'string' ? data.error : 'Pinned scores are temporarily unavailable.');
  }
  if (!reply.data) throw new Error('Pinned scores are temporarily unavailable.');
  return reply.data;
}

async function flushRevocations() {
  const pending = await read<Revocation[]>(pendingKey) ?? [];
  if (!pending.length) return;
  const responses = await Promise.allSettled(pending.map(async pin => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ action: 'revoke', pin: pin.pin, stopKey: pin.stopKey }),
      });
      if (!response.ok) throw new Error('Unpin will retry');
    } finally {
      clearTimeout(timer);
    }
  }));
  const failed = pending.filter((_, index) => responses[index].status === 'rejected');
  if (failed.length) await SecureStore.setItemAsync(pendingKey, JSON.stringify(failed));
  else await SecureStore.deleteItemAsync(pendingKey);
}

async function clearPin(pin: Pin, dismiss = true) {
  if (dismiss) await native?.stop(pin.pin);
  const pending = await read<Revocation[]>(pendingKey) ?? [];
  if (!pending.some(previous => previous.pin === pin.pin)) {
    await SecureStore.setItemAsync(pendingKey, JSON.stringify([...pending, { pin: pin.pin, stopKey: pin.stopKey }].slice(-20)));
  }
  await savePins((await readPins()).filter(previous => previous.pin !== pin.pin));
}

async function registerToken(pin: Pin, token: string) {
  if (pin.token === token) return;
  const answer = await invoke<{ active: boolean }>({ action: 'token', pin: pin.pin, installation: pin.installation, token });
  if (!answer.active) { await clearPin(pin); return; }
  await savePins((await readPins()).map(previous => previous.pin === pin.pin ? { ...pin, token } : previous));
}

async function androidPushToken(devicePushToken?: Notifications.DevicePushToken) {
  const projectId = easProjectId();
  if (!projectId) throw new Error('This device could not register for live scores.');
  return (await Notifications.getExpoPushTokenAsync({ projectId, devicePushToken })).data;
}

async function reconcile(owner: string | null) {
  const active = await native?.activePins() ?? [];
  const byPin = new Map(active.map(pin => [pin.pin, pin]));
  const saved = await readPins();
  for (const pin of saved) {
    if (pin.owner !== owner || !byPin.has(pin.pin)) await clearPin(pin, pin.owner !== owner);
  }

  const pins = saved.filter(pin => pin.owner === owner && byPin.has(pin.pin));
  const installation = owner ? await read<Installation>(installationKey) : null;
  const prefs = owner ? await readAutoPreferences(owner) : null;
  for (const activity of active) {
    if (pins.some(pin => pin.pin === activity.pin)) continue;
    const remote = activity.remote;
    if (owner && prefs?.followed && installation?.owner === owner && remote
      && installation.id.toLowerCase() === remote.installation.toLowerCase()) {
      pins.push({ owner, pin: activity.pin, match: activity.match, installation: installation.id, stopKey: remote.stopKey, remote: true });
    } else {
      await native?.stop(activity.pin);
    }
  }
  await savePins(pins);

  const manual = pins.filter(pin => !pin.remote);
  const androidToken = Platform.OS === 'android' && manual.length ? await androidPushToken() : undefined;
  for (const pin of manual) {
    const token = androidToken ?? byPin.get(pin.pin)?.token;
    if (token) await registerToken(pin, token).catch(() => {});
  }
  await flushRevocations();
}

export function watchLiveScorePins() {
  if (!native) return;
  let open = true;
  const refresh = () => void serialize(async () => {
    if (!open) return;
    const { data: { session } } = await supabase.auth.getSession();
    const owner = session?.user.is_anonymous ? null : session?.user.id ?? null;
    await reconcile(owner).catch(() => {});
    await refreshAutoSettings(owner);
  }).catch(() => {});
  const wake = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
  const auth = supabase.auth.onAuthStateChange(event => {
    if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') return;
    // Supabase invokes this callback before releasing its auth lock.
    setTimeout(() => { if (open) refresh(); }, 0);
  });
  const activity = native.addListener('onPinChange', event => {
    if ('startTokenChanged' in event) { refresh(); return; }
    void serialize(async () => {
      const { data: { session } } = await supabase.auth.getSession();
      await reconcile(session?.user.is_anonymous ? null : session?.user.id ?? null);
    }).catch(() => {});
  });
  const token = Platform.OS === 'android' ? Notifications.addPushTokenListener(value => {
    void serialize(async () => {
      const pins = (await readPins()).filter(pin => !pin.remote);
      if (!pins.length || typeof value.data !== 'string') return;
      const next = await androidPushToken(value);
      for (const pin of pins) await registerToken(pin, next).catch(() => {});
    }).catch(() => {});
  }) : null;
  refresh();
  return () => {
    open = false;
    wake.remove();
    activity.remove();
    token?.remove();
    auth.data.subscription.unsubscribe();
  };
}

async function scorePinPlayers(players: LiveScorePlayer[][] | undefined) {
  if (!players?.length) return players;
  const missing = players.flat().filter(player => !player.photoUrl || !player.flag).map(player => player.id);
  if (!missing.length) return players;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const portraits = await Promise.race([
      loadProPortraits(missing).catch(() => []),
      new Promise<[]>(resolve => { timer = setTimeout(() => resolve([]), 2500); }),
    ]);
    const profiles = new Map(portraits.map(player => [player.id, player]));
    return players.map(team => team.map(player => ({
      ...player, photoUrl: player.photoUrl || profiles.get(player.id)?.photoUrl,
      flag: player.flag || playerCountryFlag(profiles.get(player.id)?.nationality),
    })));
  } finally {
    clearTimeout(timer);
  }
}

export function pinLiveScore(match: number, presentation?: LiveScorePresentation, canAutoStart?: () => boolean) {
  return serialize(async () => {
    if (!native) throw new Error('Pinned scores are unavailable on this device.');
    const { data } = await supabase.auth.getSession();
    const owner = data.session?.user.id;
    if (!owner || data.session?.user.is_anonymous) throw new Error('Sign in to pin a live score.');
    if (canAutoStart) {
      if (!canAutoStart() || AppState.currentState !== 'active') return;
      const prefs = await readAutoPreferences(owner);
      if (!prefs.opened) return;
    }
    const saved = await readPins();
    const active = await native.activePins();
    if (saved.some(pin => pin.owner === owner && pin.match === match && active.some(activity => activity.pin === pin.pin))) return true;
    if (active.some(pin => pin.match === match && pin.remote)) {
      await reconcile(owner);
      if (localPins.some(pin => pin.match === match)) return true;
    }
    for (const pin of saved) {
      if (pin.owner !== owner || !active.some(activity => activity.pin === pin.pin)) {
        await clearPin(pin, pin.owner !== owner);
      }
    }
    let availability = await native.availability();
    if (canAutoStart && availability !== 'ready') return;
    if (availability === 'permission') {
      await Notifications.requestPermissionsAsync();
      availability = await native.availability();
    }
    if (availability !== 'ready') {
      throw new Error(Platform.OS === 'ios' ? 'Allow Live Activities for 4M Padel in Settings.' : 'Allow 4M Padel notifications in Settings.');
    }
    const androidToken = Platform.OS === 'android' ? await androidPushToken() : undefined;
    const installation = await ensureInstallation(owner);
    if (canAutoStart && (!canAutoStart() || AppState.currentState !== 'active')) return;
    const stopKey = Array.from(await Crypto.getRandomBytesAsync(32), value => value.toString(16).padStart(2, '0')).join('');
    const next = { owner, match, installation: installation.id, pin: Crypto.randomUUID(), stopKey };
    const { score, skipped } = await invoke<{ score?: Record<string, unknown>; skipped?: string }>({
      action: canAutoStart ? 'start_opened_multi' : 'start_multi', pin: next.pin, installation: next.installation, match, platform: Platform.OS, stopKey,
    });
    if (!score) return skipped === 'unavailable';
    try {
      await savePins([...(await readPins()), next]);
      const payload = Platform.OS === 'ios' && presentation
        ? { ...score, ...presentation, players: await scorePinPlayers(presentation.players) }
        : score;
      if (canAutoStart && (!canAutoStart() || AppState.currentState !== 'active')) {
        await clearPin(next, false);
        await flushRevocations();
        return;
      }
      await native.start(next.pin, match, JSON.stringify(payload), stopKey, endpoint);
      const token = androidToken ?? (await native.activePins()).find(activity => activity.pin === next.pin)?.token;
      if (token) await registerToken(next, token);
      return true;
    } catch (error) {
      await clearPin(next);
      try { await flushRevocations(); } catch { /* Retry on the next foreground. */ }
      throw error;
    }
  });
}

export function unpinLiveScore(match: number) {
  return serialize(async () => {
    const pin = (await readPins()).find(pin => pin.match === match);
    if (!pin) return;
    await clearPin(pin);
    try { await flushRevocations(); } catch { /* Retry on the next foreground. */ }
  });
}
