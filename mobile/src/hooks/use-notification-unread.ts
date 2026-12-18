import { useCallback, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { fetchNotificationSnapshot, subscribeDrawerNotificationReads } from '@/lib/notification-read-state';

// Native tabs remain mounted. Keep one account-scoped count across focus changes.
let current: { owner: string | null; unread: number } = { owner: null, unread: 0 };
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(owner: string | null, unread: number) {
  if (current.owner === owner && current.unread === unread) return;
  current = { owner, unread };
  for (const listener of listeners) listener();
}

/** Bell counts represent unread updates, independent of outstanding account actions. */
export function useNotificationUnread(owner: string | null) {
  const unread = useSyncExternalStore(subscribe, () => current.owner === owner ? current.unread : 0, () => 0);
  const version = useRef(0);
  useFocusEffect(useCallback(() => {
    if (current.owner !== owner) publish(owner, 0);
    let alive = true;
    const refresh = async () => {
      const request = ++version.current;
      if (!owner || AppState.currentState !== 'active') return;
      try {
        const snapshot = await fetchNotificationSnapshot();
        if (alive && request === version.current && current.owner === owner) publish(owner, snapshot.unread);
      } catch { /* Keep this account's last known unread count until the next refresh. */ }
    };
    void refresh();
    const stopReads = subscribeDrawerNotificationReads(() => { void refresh(); });
    const received = Notifications.addNotificationReceivedListener(() => { void refresh(); });
    const app = AppState.addEventListener('change', value => { if (value === 'active') void refresh(); else version.current++; });
    return () => { alive = false; version.current++; stopReads(); received.remove(); app.remove(); };
  }, [owner]));
  return unread;
}
