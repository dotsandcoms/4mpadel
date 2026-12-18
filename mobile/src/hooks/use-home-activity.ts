import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { matchesHomeFilter, type HomeFilter, type HomeUpdate } from '@/lib/home-activity';

const WEEK = 7 * 86400000;
const empty: HomeUpdate[] = [];
type Visit = { key: string; cutoff: number; returning: boolean; read: string[]; visibleRead: string[] };
type FeedSnapshot = { key: string; updates: HomeUpdate[]; at: number };

export function useHomeActivity(ownerKey: string | undefined, active: boolean, ready: boolean, updates: HomeUpdate[], filter: HomeFilter) {
  const key = ownerKey === undefined ? undefined : `home-activity:v1:${ownerKey}`;
  const [visit, setVisit] = useState<Visit>();
  const [snapshot, setSnapshot] = useState<FeedSnapshot>();
  const current = key && visit?.key === key ? visit : undefined;
  const displayed = current && snapshot?.key === current.key ? snapshot.updates : undefined;

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    async function load() {
      const now = Date.now();
      let cutoff = now - WEEK, returning = false, read: string[] = [];
      try {
        const stored = JSON.parse(await AsyncStorage.getItem(key!) || 'null');
        if (Number.isFinite(stored?.lastVisit) && stored.lastVisit <= now) {
          cutoff = Math.max(cutoff, stored.lastVisit);
          returning = true;
        }
        if (Array.isArray(stored?.read)) read = stored.read.filter((value: unknown) => typeof value === 'string').slice(-512);
      } catch { /* Home activity is still usable without local storage. */ }
      if (!cancelled) setVisit({ key: key!, cutoff, returning, read, visibleRead: read });
    }
    void load();
    return () => { cancelled = true; };
  }, [key]);

  useEffect(() => {
    if (!current || !active || !ready) return;
    setSnapshot(previous => previous?.key === current.key ? previous : { key: current.key, updates, at: Date.now() });
  }, [current?.key, active, ready, updates]);

  useEffect(() => {
    if (!current || !active || !displayed) return;
    void AsyncStorage.setItem(current.key, JSON.stringify({ lastVisit: Date.now(), read: current.read })).catch(() => {});
  }, [current?.key, current?.read, active, !!displayed]);

  // Freeze update order until the player accepts changes. Items previously visible
  // stay reachable if their group moves out of the source's latest page.
  const displayedVersions = new Set(displayed?.map(update => update.version));
  const pending = current && displayed ? updates.filter(update => !displayedVersions.has(update.version)
    && update.at > current.cutoff && !current.read.includes(update.version)
    && (update.kind === 'match-change' || matchesHomeFilter(update, filter))) : [];
  const markRead = (version: string) => {
    setVisit(previous => previous && previous.key === key && !previous.read.includes(version)
      ? { ...previous, read: [...previous.read, version].slice(-512) } : previous);
  };
  const applyRead = () => {
    setVisit(previous => previous && previous.key === key && previous.visibleRead !== previous.read
      ? { ...previous, visibleRead: previous.read } : previous);
  };
  useEffect(() => {
    if (active) applyRead();
  }, [active, key]);
  return {
    updates: displayed ?? empty,
    ready: !!displayed,
    returning: current?.returning ?? false,
    asOf: displayed ? snapshot?.at ?? Date.now() : Date.now(),
    seen: new Set(current?.visibleRead),
    read: new Set(current?.read),
    cutoff: current?.cutoff ?? Date.now(),
    pendingCount: new Set(pending.map(update => update.kind === 'result' ? update.group || update.id : update.id)).size,
    markRead,
    applyRead,
    applyUpdates: () => {
      if (!key) return;
      setSnapshot({ key, at: Date.now(), updates: [...new Map([...(displayed || []), ...updates].map(update => [update.id, update])).values()]
        .sort((a, b) => b.at - a.at).slice(0, 150) });
      applyRead();
    },
  };
}
