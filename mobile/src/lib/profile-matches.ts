import { readPlayerCompletedMatches, playerCompletedMatchRow } from './player-completed-matches';
import { fetchPlayerMatches, parseMatchDate, type MatchLists, type PlayerMatch } from './matches';
import { supabase } from './supabase';

// A 4M result belongs to a player ID, even for a player with no provider account.
async function completed(id: string | number) {
  const receipt = await readPlayerCompletedMatches(supabase, id);
  return receipt?.matches.map(playerCompletedMatchRow) ?? [];
}

export function combineHistory(current: PlayerMatch[], older: PlayerMatch[]) {
  const ids = new Set(current.map(row => row.Info?.NativeResultId));
  const saved = older.filter(row => !row.Info?.NativeResultId || !ids.has(row.Info.NativeResultId));
  const time = (row: PlayerMatch) => parseMatchDate(row.Info?.Date || row.Info?.EventStartDate).getTime();
  return [...current, ...saved].sort((a, b) => time(b) - time(a));
}

export async function ownHistory(id: string | number, saved: Promise<PlayerMatch[]>) {
  const [native, archive] = await Promise.allSettled([completed(id), saved]);
  if (native.status === 'rejected' && (archive.status === 'rejected' || !archive.value.length)) throw native.reason;
  if (archive.status === 'rejected' && (native.status === 'rejected' || !native.value.length)) throw archive.reason;
  return combineHistory(native.status === 'fulfilled' ? native.value : [], archive.status === 'fulfilled' ? archive.value : []);
}

export async function publicHistory(player: { id: string; rankedin_id?: string | null }, show: (rows: MatchLists) => void) {
  // Publish each available source immediately. A slow or offline legacy feed
  // must never hold up completed 4M matches or replace them when it resolves.
  let native: PlayerMatch[] = [];
  let legacy: MatchLists = { upcoming: [], past: [] };
  const emit = () => show({ ...legacy, past: combineHistory(native, legacy.past) });
  const current = completed(player.id).then(rows => { native = rows; emit(); });
  const older = player.rankedin_id && fetchPlayerMatches(player.rankedin_id).then(rows => { legacy = rows; emit(); });
  const [first, second] = await Promise.allSettled([current, older]);
  if (first.status === 'rejected' && !legacy.past.length && !legacy.upcoming.length) throw first.reason;
  if (second.status === 'rejected' && !native.length) throw second.reason;
}
