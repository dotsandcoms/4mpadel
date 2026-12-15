import { useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';

const empty = { items: [], counts: {}, loading: true, error: false, ring: 0 };
export const inboxInterval = 10000;

// The underlying finance and membership tables aren't published to Realtime.
// Refresh one small, account-checked projection while the admin is active.
export function useAdminFeedNotifications(account, revision) {
  const [feed, setFeed] = useState(empty);
  const refresh = useRef(null);
  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    let previous = null;
    let pending = false;
    let again = false;
    const reads = new Set();
    const load = async (ids = []) => {
      ids.forEach(id => reads.add(id));
      if (pending) { again = true; return; }
      if (document.hidden && !reads.size) return;
      pending = true;
      const batch = [...reads];
      try {
        const { data, error } = await supabase.rpc('admin_live_inbox', { p_read: batch }).abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (error || !Array.isArray(data?.items) || !data?.counts) throw new Error('Inbox unavailable');
        batch.forEach(id => reads.delete(id));
        const incoming = previous && data.items.some(item => !item.read && !previous.has(item.id));
        previous = new Set(data.items.map(item => item.id));
        setFeed(old => ({ account, ...data, error: false, loading: false,
          ring: (old.account === account ? old.ring : 0) + (incoming ? 1 : 0) }));
      } catch {
        if (!controller.signal.aborted) setFeed(old => ({
          ...(old.account === account ? old : empty), account, loading: false, error: true,
        }));
      } finally {
        pending = false;
        if (again && !controller.signal.aborted) { again = false; void load(); }
      }
    };
    const sync = () => void load();
    refresh.current = load;
    const timer = setInterval(sync, inboxInterval);
    const events = ['online', 'focus', 'organisation-event-reviewed'];
    events.forEach(event => window.addEventListener(event, sync));
    document.addEventListener('visibilitychange', sync);
    return () => {
      refresh.current = null;
      controller.abort();
      clearInterval(timer);
      events.forEach(event => window.removeEventListener(event, sync));
      document.removeEventListener('visibilitychange', sync);
    };
  }, [account]);
  useEffect(() => { refresh.current?.(); }, [account, revision]);
  const active = account && feed.account === account ? feed : empty;
  return {
    ...active,
    unread: active.items.filter(item => !item.read).length,
    markRead: ids => refresh.current?.(ids),
    retry: () => refresh.current?.(),
  };
}
