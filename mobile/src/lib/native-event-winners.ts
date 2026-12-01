import type { SupabaseClient } from '@supabase/supabase-js';
import { PUBLIC_NATIVE_DRAW_STATUSES } from './event-draws';
import { joinedOne } from './query-result';

type WinnerRow = { className: string; winners: string; runnerUp: string | null };

/** A present event owns its public results even before an official final is complete. */
export async function loadNativeWinnerRows(client: Pick<SupabaseClient, 'from'>, eventIds: number[]) {
  const winners = new Map<number, WinnerRow[]>();
  if (!eventIds.length) return winners;
  const { data: draws, error: drawError } = await client.from('draws')
    .select('id,event_id,draw_kind,status,tournament_divisions(name)').in('event_id', eventIds)
    .in('status', PUBLIC_NATIVE_DRAW_STATUSES).order('created_at');
  if (drawError) throw drawError;
  for (const draw of draws ?? []) winners.set(draw.event_id, []);
  const completed = (draws ?? []).filter(draw => draw.draw_kind === 'main' && draw.status === 'completed');
  if (!completed.length) return winners;

  const { data: finals, error: finalError } = await client.from('draw_matches')
    .select('draw_id,entry_one_id,entry_two_id,winner_entry_id').in('draw_id', completed.map(draw => draw.id))
    .eq('stage', 'knockout').eq('round_label', 'Final').in('status', ['completed', 'walkover', 'retired']);
  if (finalError) throw finalError;
  const played = (finals ?? []).filter(match => match.entry_one_id && match.entry_two_id
    && [match.entry_one_id, match.entry_two_id].includes(match.winner_entry_id));
  if (!played.length) return winners;

  const entryIds = [...new Set(played.flatMap(match => [match.entry_one_id, match.entry_two_id]))];
  const { data: entries, error: entryError } = await client.from('draw_entries')
    .select('id,draw_id,player_one_name,player_two_name').in('id', entryIds);
  if (entryError) throw entryError;
  const byEntry = new Map((entries ?? []).map(entry => [entry.id, entry]));
  for (const draw of completed) {
    const matches = played.filter(match => match.draw_id === draw.id);
    if (matches.length !== 1) continue;
    const match = matches[0];
    const division = joinedOne<{ name: string }>(draw.tournament_divisions)?.name;
    const names = (entryId: string) => {
      const entry = byEntry.get(entryId);
      return entry && entry.draw_id === draw.id ? [entry.player_one_name, entry.player_two_name].filter(Boolean).join(' & ') : '';
    };
    const won = names(match.winner_entry_id);
    const lost = names(match.winner_entry_id === match.entry_one_id ? match.entry_two_id : match.entry_one_id);
    if (division && won && lost) winners.get(draw.event_id)?.push({ className: division, winners: won, runnerUp: lost });
  }
  return winners;
}
