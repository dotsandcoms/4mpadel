import type { SupabaseClient } from '@supabase/supabase-js';
import { isPublicDrawEvent } from './event-draws';
import type { CalendarEvent } from './home';
import { resultHighlights, type ResultHighlight } from './home-results';
import { readRankedinEventArchive } from './rankedin-event-archive';
import { rankedInPublicEventsEnabled } from './public-event-source';
import { excludeProviderTournaments, rankedinTournamentReference, readTournamentHandovers } from './tournament-handovers';

export type HomeResultSource = 'native' | 'archive' | 'legacy';
type CompetitionResult = { source: HomeResultSource; divisions: ResultHighlight[] };
type Draw = {
  id: string; division_id: string; event_id: number; draw_kind: string; format: string; status: string;
  tournament_divisions: { name: string; sort_order: number | null } | { name: string; sort_order: number | null }[] | null;
};
type Final = {
  draw_id: string; round_number: number; bracket_position: number; status: string;
  entry_one_id: string | null; entry_two_id: string | null; winner_entry_id: string | null;
};
type Group = { id: string; draw_id: string };
type Standing = { draw_id: string; group_id: string; entry_id: string; position: number; played: number; requires_manual_resolution: boolean };
type Entry = { id: string; draw_id: string; player_one_name: string | null; player_two_name: string | null };
type Placement = { winner: string; runnerUp: string | null };
const published = ['published', 'in_progress', 'completed'];
const finished = ['completed', 'walkover', 'retired'];
const placeholder = /^(pending|tbd|bye|to be confirmed|unknown)$/i;

export function eligibleHomeResult(event: CalendarEvent) {
  return isPublicDrawEvent(event) && String(event.event_status ?? '').trim().toLowerCase() !== 'unlisted';
}

export function homeResultProviderId(event: CalendarEvent) {
  return event.is_league ? null : rankedinTournamentReference(event.rankedin_id, event.rankedin_url, true);
}

async function rows<T>(query: PromiseLike<{ data: unknown; error: unknown }>) {
  const { data, error } = await query;
  if (error) throw error;
  if (!Array.isArray(data) || data.length >= 1000) throw new Error('The results could not be verified.');
  return data as T[];
}

function knockoutPlacement(finals: Final[]): Placement | null {
  if (finals.length !== 1) return null;
  const { round_number: round, bracket_position: position, status, entry_one_id: one, entry_two_id: two, winner_entry_id: winner } = finals[0];
  if (round < 1 || position !== 1 || !finished.includes(status) || !one || !two || one === two) return null;
  return winner === one || winner === two ? { winner, runnerUp: winner === one ? two : one } : null;
}

function groupPlacement(groups: Group[], standings: Standing[]): Placement | null {
  if (groups.length !== 1 || standings.some(row => row.group_id !== groups[0].id || row.requires_manual_resolution)) return null;
  const first = standings.filter(row => row.position === 1);
  if (first.length !== 1 || first[0].played <= 0) return null;
  const second = standings.filter(row => row.position === 2 && row.played > 0 && row.entry_id !== first[0].entry_id);
  return { winner: first[0].entry_id, runnerUp: second.length === 1 ? second[0].entry_id : null };
}

function teamNames(entry: Entry | undefined, drawId: string) {
  if (entry?.draw_id !== drawId) return [];
  const names = [entry.player_one_name, entry.player_two_name].map(name => name?.trim() ?? '');
  return names[0] && !names.some(name => placeholder.test(name)) ? names.filter(Boolean) : [];
}

async function nativeChampions(client: SupabaseClient, draws: Draw[]) {
  const completed = draws.filter(draw => draw.draw_kind === 'main' && draw.status === 'completed');
  const uniqueMain = completed.filter(draw =>
    draws.filter(candidate => candidate.draw_kind === 'main' && candidate.event_id === draw.event_id
      && candidate.division_id === draw.division_id).length === 1
  );
  const knockoutIds = uniqueMain.filter(draw => ['knockout', 'group_knockout'].includes(draw.format)).map(draw => draw.id);
  const groupIds = uniqueMain.filter(draw => draw.format === 'group_only').map(draw => draw.id);
  const [finals, groups, standings] = await Promise.all([
    knockoutIds.length ? rows<Final>(client.from('draw_matches')
      .select('draw_id,round_number,bracket_position,status,entry_one_id,entry_two_id,winner_entry_id')
      .in('draw_id', knockoutIds).eq('stage', 'knockout').is('winner_to_match_id', null)) : [],
    groupIds.length ? rows<Group>(client.from('draw_groups').select('id,draw_id').in('draw_id', groupIds)) : [],
    groupIds.length ? rows<Standing>(client.from('draw_standings')
      .select('draw_id,group_id,entry_id,position,played,requires_manual_resolution')
      .in('draw_id', groupIds)) : [],
  ]);
  const placements = uniqueMain.flatMap(draw => {
    const placement = draw.format === 'group_only'
      ? groupPlacement(groups.filter(row => row.draw_id === draw.id), standings.filter(row => row.draw_id === draw.id))
      : knockoutPlacement(finals.filter(row => row.draw_id === draw.id));
    const division = Array.isArray(draw.tournament_divisions) ? draw.tournament_divisions[0] : draw.tournament_divisions;
    return placement && division?.name?.trim() ? [{ draw, division, ...placement }] : [];
  });
  const ids = [...new Set(placements.flatMap(placement => placement.runnerUp ? [placement.winner, placement.runnerUp] : [placement.winner]))];
  const entries = ids.length ? await rows<Entry>(client.from('draw_entries').select('id,draw_id,player_one_name,player_two_name').in('id', ids)) : [];
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const results = new Map<number, ResultHighlight[]>();
  placements.sort((a, b) => (a.division.sort_order ?? 0) - (b.division.sort_order ?? 0) || a.division.name.localeCompare(b.division.name));
  for (const { draw, division, winner, runnerUp } of placements) {
    const names = teamNames(byId.get(winner), draw.id);
    if (!names.length) continue;
    const runners = runnerUp ? teamNames(byId.get(runnerUp), draw.id) : [];
    const earlier = results.get(draw.event_id) ?? [];
    earlier.push({ division: division.name.trim(), winners: names.map(name => ({ name, photo: null })),
      runnerUp: runners.join(' & ') || null, divisionCount: 0 });
    results.set(draw.event_id, earlier);
  }
  return results;
}

/** Prefer 4M publications. The final fallback reads the saved 4M cache only. */
export async function readHomeCompetitionResults(client: SupabaseClient, events: CalendarEvent[], strict: boolean,
    { allowLegacyCache = rankedInPublicEventsEnabled } = {}) {
  const results = new Map<number, CompetitionResult>();
  const manualIds = events.filter(event => event.is_manual).map(event => event.id);
  const publicNative = new Set<number>();
  let readError: unknown;
  if (manualIds.length) {
    try {
      const draws = await rows<Draw>(client.from('draws')
        .select('id,event_id,division_id,draw_kind,format,status,tournament_divisions(name,sort_order)')
        .in('event_id', manualIds).in('status', published));
      const publicDraws = draws.filter(draw => manualIds.includes(draw.event_id) && published.includes(draw.status));
      publicDraws.forEach(draw => publicNative.add(draw.event_id));
      const winners = await nativeChampions(client, publicDraws);
      publicNative.forEach(id => {
        const divisions = winners.get(id) ?? [];
        results.set(id, { source: 'native', divisions: divisions.map(row => ({ ...row, divisionCount: divisions.length })) });
      });
    } catch (error) {
      readError = error;
      // If native ownership cannot be read, don't publish any cached winner for these events.
      manualIds.forEach(id => publicNative.add(id));
    }
  }
  const legacy = events.filter(event => !publicNative.has(event.id)
    && (!event.is_manual || homeResultProviderId(event) !== null));
  const handovers = await readTournamentHandovers(client, legacy.flatMap(event => homeResultProviderId(event) ?? []));
  const permitted = excludeProviderTournaments(legacy, handovers, homeResultProviderId);
  const remaining = (await Promise.all(permitted.map(async event => {
    const providerId = homeResultProviderId(event);
    if (!providerId) return event.id;
    const archive = await readRankedinEventArchive(client, event, providerId, 'summary');
    if (!archive) return event.id;
    results.set(event.id, { source: 'archive', divisions: archive.payload.hasResults ? resultHighlights(archive.payload.winners) : [] });
    return null;
  }))).filter((id): id is number => id !== null);
  if (remaining.length && allowLegacyCache !== false) {
    try {
      const cached = await rows<{ event_id: number; winners: unknown }>(client.from('rankedin_results_cache')
        .select('event_id,winners').eq('has_results', true).in('event_id', remaining));
      cached.forEach(row => {
        if (remaining.includes(row.event_id)) results.set(row.event_id, { source: 'legacy', divisions: resultHighlights(row.winners) });
      });
    } catch (error) {
      readError ??= error;
    }
  }
  if (strict && readError && ![...results.values()].some(result => result.divisions.length)) throw readError;
  return results;
}
