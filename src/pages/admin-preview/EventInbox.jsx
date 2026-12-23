import { useEffect, useMemo, useReducer, useState } from 'react';
import { supabase } from '../../supabaseClient.js';
import { EventInboxContext, useEventInbox } from './eventInbox.js';

const valid = value => Number.isSafeInteger(value) && value >= 0;

export function EventInbox({ eventId, actor, children }) {
  const [data, setData] = useState(null);
  const [revision, refresh] = useReducer(value => value + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    async function load() {
      if (document.hidden || pending || signal.aborted) return;
      pending = true;
      try {
        const { data: auth } = await supabase.auth.getSession();
        if (signal.aborted) return;
        if (auth?.session?.user.id !== actor) return setData(null);
        const result = await supabase.rpc('event_communication_counts', { p_event: Number(eventId) }).abortSignal(signal);
        if (!signal.aborted) setData(!result.error && String(result.data?.eventId) === eventId ? result.data : null);
      } catch {
        // An unavailable count must never look like an empty inbox.
        if (!signal.aborted) setData(null);
      } finally {
        pending = false;
      }
    }
    const visibility = () => {
      if (document.hidden) setData(null);
      else void load();
    };
    void load();
    const timer = setInterval(load, 30000);
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [actor, eventId, revision]);
  const value = useMemo(() => {
    const unread = data?.unread;
    const parts = [unread?.announcements, unread?.discussions, unread?.players];
    return { refresh, unread, messaging: parts.every(valid) ? parts.reduce((a, b) => a + b) : null, help: data?.openRequests };
  }, [data]);
  return <EventInboxContext.Provider value={value}>{children}</EventInboxContext.Provider>;
}

function describeCount(kind, count) {
  const label = kind === 'help' ? 'open help request' : 'unread message';
  return count + ' ' + label + (count === 1 ? '' : 's');
}

function EventCountBadge({ count, description }) {
  return <span className="ap-tab-count" data-tone={count ? 'entries' : 'neutral'} title={description}>
    <span aria-hidden="true">{count.toLocaleString('en-ZA')}</span>
    <span className="ap-visually-hidden">{description}</span>
  </span>;
}

export function EventTabCount({ kind }) {
  const count = useEventInbox()[kind];
  if (!valid(count)) return null;
  return <EventCountBadge count={count} description={describeCount(kind, count)} />;
}

export function EventMessagingTabCount({ showEventMessages, showHelpRequests }) {
  const { messaging, help } = useEventInbox();
  const unreadMessages = showEventMessages && valid(messaging) ? messaging : 0;
  const openRequests = showHelpRequests && valid(help) ? help : 0;
  const total = unreadMessages + openRequests;
  if (!valid(total) || total === 0) return null;

  const description = [
    unreadMessages > 0 && describeCount('messaging', unreadMessages),
    openRequests > 0 && describeCount('help', openRequests),
  ].filter(Boolean).join(' and ');
  return <EventCountBadge count={total} description={description} />;
}
