import { supabase } from './supabase';
import { parseFeedPage, type FeedCursor, type FeedItem, type FeedPage } from './following-feed';

export const EVENT_ACTIVITY_FILTERS = ['all', 'entries', 'matches', 'updates'] as const;
export type EventActivityFilter = typeof EVENT_ACTIVITY_FILTERS[number];
export async function fetchEventActivity(eventId: number, filter: EventActivityFilter = 'all', cursor: FeedCursor | null = null): Promise<FeedPage> {
  if (!Number.isSafeInteger(eventId) || eventId <= 0) throw new Error('This event is unavailable.');
  const { data, error } = await supabase.rpc('get_event_activity', {
    p_event_id: eventId, p_filter: filter, p_limit: 20,
    p_before: cursor?.at ?? null, p_before_id: cursor?.id ?? null,
  });
  if (error) throw new Error('Tournament activity could not load. Please retry.');
  return parseFeedPage(data);
}

/** A tournament announcement in Following is proof the player follows that event. */
export function recentFollowedTournamentIds(items: FeedItem[], now = Date.now()) {
  const ids = new Set<number>();
  for (const item of items) {
    if (item.kind !== 'tournament' || Date.parse(item.occurredAt) < now - 14 * 86400000) continue;
    const path = /^\/events\/([1-9]\d*)(?:\?|$)/.exec(item.path);
    if (path && Number.isSafeInteger(Number(path[1]))) ids.add(Number(path[1]));
    if (ids.size === 6) break;
  }
  return [...ids].sort((a, b) => a - b);
}

export async function fetchFollowedTournamentMatches(eventIds: number[]): Promise<FeedItem[]> {
  const results = await Promise.allSettled(eventIds.map(id => fetchEventActivity(id, 'matches')));
  if (results.length && results.every(result => result.status === 'rejected')) {
    throw new Error('Followed tournament matches could not load.');
  }
  return results.flatMap(result => result.status === 'fulfilled' ? result.value.items : []);
}
