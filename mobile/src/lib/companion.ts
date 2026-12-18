import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import type { CompanionSchedule } from './companion-schedule';
import type { HomeFixture } from './home-fixtures';
import type { HomePlayer } from './home';
import type { ProTour } from './pro-padel';

// Android remains native and does not load any Apple-only dependency.
const native = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  setAccount(id: string | null): Promise<void>;
  publish(id: string, json: string): Promise<void>;
  readWidget?(id: string): Promise<string | null>;
  setCourtCall?(id: string, enabled: boolean): Promise<void>;
  replyGame?(key: string, response: string): Promise<void>;
  addListener(event: 'onWatchRefresh', handler: () => void): { remove(): void };
  addListener(event: 'onWatchGame', handler: (value: { account: string; key: string; json: string }) => void): { remove(): void };
  publishSmart?(id: string, watch: string, phone: string): Promise<void>;
}>('FourMCompanion') : null;
let queue: Promise<void> = Promise.resolve();
function enqueue(action: () => Promise<void> | undefined) {
  queue = queue.then(action).catch(error => { console.warn('[companion]', error instanceof Error ? error.message : 'Could not sync schedule'); });
  return queue;
}
export const setCompanionAccount = (id: string | null) => enqueue(() => native?.setAccount(id));
export const supportsCourtCall = !!native?.setCourtCall && Number.parseInt(String(Platform.Version), 10) >= 17;
export const setCourtCall = (id: string, enabled: boolean) => enqueue(() => native?.setCourtCall?.(id, enabled));
export function listenForWatchRefresh(refresh: () => void) {
  if (native?.publishSmart) native.addListener('onWatchRefresh', refresh);
}

// The paired Watch can request only the Quick Americano operations below.
// The account is supplied by the native phone session, never by the Watch.
if (native?.replyGame) {
  native.addListener('onWatchGame', async ({ account, key, json }) => {
    let reply: unknown;
    try {
      const { watchGameRequest } = await import('./watch-americano');
      reply = await watchGameRequest(account, JSON.parse(json));
    } catch {
      reply = { error: 'Check your connection and try again.' };
    }
    await native.replyGame!(key, JSON.stringify(reply)).catch(() => {});
  });
}
export async function publishCompanionSchedule(id: string, snapshot: CompanionSchedule, fixtures: HomeFixture[], player: HomePlayer | null, tour?: ProTour | null) {
  if (!native) return;
  if (!native.publishSmart || !native.readWidget) return enqueue(() => native.publish(id, JSON.stringify(snapshot)));
  await queue;
  const previous = await native.readWidget(id);
  if (previous == null) return; // Different account or signed out.
  const { smartSchedule, watchScheduleJSON } = await import('./smart-schedule');
  const { loadWatchProfile, watchProfile } = await import('./watch-profile');
  let ready: ReturnType<typeof watchProfile> | undefined;
  const pending = player ? loadWatchProfile(player).then(value => { ready = value; }).catch(() => {}) : null;
  const phone = await smartSchedule(snapshot, fixtures, player, previous ? JSON.parse(previous) : null, id, tour);
  const json = JSON.stringify(phone);
  const publish = (stats?: ReturnType<typeof watchProfile>) =>
    enqueue(() => native.publishSmart!(id, watchScheduleJSON(snapshot, phone, stats, player), json));
  // Deliver court changes without waiting for career history. The native bridge
  // rejects a late enrichment if a newer schedule or account has taken over.
  if (!player || ready) return publish(ready);
  await publish(watchProfile(player, null, []));
  await pending;
  if (ready) await publish(ready);
}
