import { supabase } from './supabase';
import { readRankedinEventArchive } from './rankedin-event-archive';
import { isPublicDrawEvent, rankedinEventId, type EventDrawStatus } from './event-draws';
import { rankedInPublicEventsEnabled } from './public-event-source';
import { nativeDrawMatchReader, nativeDrawSections, publishedDrawChoices, rankedinDrawSections, type DrawChoice } from './tournament-draw';
import type { OrderOfPlayMatch } from './tournament-order-of-play';
import type { EventDetail } from './events';
import type { RankedPlayer } from './event-teams';

type Snapshot = { payload: unknown; updatedAt: string | null; stale: boolean };
const API = 'https://api.rankedin.com/v1/tournament';
const entryFields = 'id,player_one_id,player_two_id,player_one_name,player_two_name,team_name,seed_number';
const matchFields = 'id,group_id,stage,round_number,round_label,bracket_position,entry_one_id,entry_two_id,winner_entry_id,status,scheduled_start,court_name,result_summary';
const setFields = 'match_id,set_number,entry_one_games,entry_two_games';
const publishedStatuses = ['published', 'in_progress', 'completed'];
async function sharedRankedin(eventId: number, url: string, choice?: DrawChoice): Promise<Snapshot> {
  const cached = await supabase.from('rankedin_cache').select('payload,updated_at').eq('url', url).maybeSingle();
  const row = cached.error ? null : cached.data;
  if (Array.isArray(row?.payload) && Date.now() - Date.parse(row.updated_at) < 120000) return { payload: row.payload, updatedAt: row.updated_at, stale: false };
  // The server validates the event/class and serializes refreshes across phones.
  const { data, error } = await supabase.functions.invoke('tournament-draws', { body: { eventId,
    ...(choice ? { classId: choice.classId, stage: choice.stage, strength: choice.strength } : {}),
  } });
  if (!error && data && Array.isArray(data.payload)) return data;
  if (Array.isArray(row?.payload)) return { payload: row.payload, updatedAt: row.updated_at, stale: true };
  throw new Error('Published draws could not load. Please try again.');
}
export async function fetchArchivedDrawChoices(event: EventDetail): Promise<DrawChoice[] | null> {
  const id = rankedinEventId(event);
  if (!id) return null;
  const archive = await readRankedinEventArchive(supabase, event, id, 'classes');
  return archive ? publishedDrawChoices(archive.payload).map(choice => ({ ...choice, archived: true })) : null;
}

export async function fetchTournamentDrawChoices(
  event: EventDetail, source: EventDrawStatus['source'], matchId?: string, options?: { archiveOnly?: boolean },
): Promise<DrawChoice[]> {
  if (source === 'rankedin') {
    const id = rankedinEventId(event);
    if (!id) return [];
    const saved = await fetchArchivedDrawChoices(event);
    if (saved) return saved;
    if (options?.archiveOnly) throw new Error('The archived draw list is unavailable.');
    if (rankedInPublicEventsEnabled === false) return [];
    return publishedDrawChoices((await sharedRankedin(event.id, `${API}/GetClassesAndDrawNamesAsync/?tournamentId=${id}`)).payload);
  }
  if (source !== 'native') return [];
  const { data, error } = await supabase.from('draws').select('id,division_id,draw_kind,tournament_divisions(name)')
    .eq('event_id', event.id).in('status', publishedStatuses).order('created_at');
  if (error) throw error;
  const choices = (data || []).map(d => {
    const division = Array.isArray(d.tournament_divisions) ? d.tournament_divisions[0] : d.tournament_divisions;
    return { id: d.id, classId: d.division_id, name: `${division?.name || 'Tournament draw'}${d.draw_kind === 'consolation' ? ' · Consolation' : ''}`, stage: 0, strength: 0, drawKind: d.draw_kind };
  });
  if (matchId) {
    const { data: match } = await supabase.from('draw_matches').select('draw_id').eq('id', matchId).maybeSingle();
    choices.sort((a, b) => Number(b.id === match?.draw_id) - Number(a.id === match?.draw_id));
  }
  return choices;
}
async function allRows(query: (start: number, end: number) => PromiseLike<{ data: any[] | null; error: unknown }>) {
  const result: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await query(offset, offset + 999);
    if (error) throw error;
    result.push(...(data || []));
    if (!data || data.length < 1000) return result;
  }
}
export async function fetchTournamentDraw(event: EventDetail, source: EventDrawStatus['source'], choice: DrawChoice, directory: RankedPlayer[]) {
  if (source === 'rankedin') {
    const id = rankedinEventId(event);
    if (id) {
      const archive = await readRankedinEventArchive(supabase, event, id, 'draw', choice);
      if (archive?.payload) return { sections: rankedinDrawSections(archive.payload, directory), updatedAt: archive.updatedAt, stale: false };
      if (archive || choice.archived) throw new Error('This archived division draw is unavailable.');
    }
    if (rankedInPublicEventsEnabled === false) return { sections: [], updatedAt: null, stale: false };
    const snapshot = await sharedRankedin(event.id, `${API}/GetDrawsForStageAndStrengthAsync?tournamentClassId=${choice.classId}&drawStrength=${choice.strength}&drawStage=${choice.stage}&isReadonly=true&language=en`, choice);
    return { sections: rankedinDrawSections(snapshot.payload, directory), updatedAt: snapshot.updatedAt, stale: snapshot.stale };
  }
  // Published-only table policies are the same ones used by the website's native draw.
  const [entries, matches, groups, standings] = await Promise.all([
    allRows((from, to) => supabase.from('draw_entries').select(entryFields).eq('draw_id', choice.id).order('id').range(from, to)),
    allRows((from, to) => supabase.from('draw_matches')
      .select(`${matchFields},draw_id,americano_fixture_key,draws!inner(event_id,status)`)
      .eq('draw_id', choice.id).eq('draws.event_id', event.id).in('draws.status', publishedStatuses)
      .order('round_number').order('bracket_position').order('id').range(from, to)),
    allRows((from, to) => supabase.from('draw_groups').select('id,name,display_order').eq('draw_id', choice.id).order('display_order').order('id').range(from, to)),
    allRows((from, to) => supabase.from('draw_standings').select('entry_id,group_id,position,played,won,lost,standings_points').eq('draw_id', choice.id).order('id').range(from, to)),
  ]);
  const [sets, rotations] = await Promise.all([
    relatedRows(matches.map(match => match.id), (ids, from, to) => supabase.from('draw_match_sets').select(setFields).in('match_id', ids).order('id').range(from, to)),
    readPublishedRotations(event.id, matches),
  ]);
  const display = applyPublishedRotations(matches, entries, rotations);
  return { sections: nativeDrawSections(display.matches, display.entries, sets, groups, standings, directory), updatedAt: new Date().toISOString(), stale: false };
}

async function relatedRows(ids: string[], read: (keys: string[], from: number, to: number) => PromiseLike<{ data: any[] | null; error: unknown }>) {
  const rows: any[] = [];
  // Bound each IN filter so large events fit within a request URL.
  for (let offset = 0; offset < ids.length; offset += 100) {
    const keys = ids.slice(offset, offset + 100);
    rows.push(...await allRows((from, to) => read(keys, from, to)));
  }
  return rows;
}

type Rotation = {
  players: { id: string; name: string }[];
  fixtures: { id: string; one: string[]; two: string[]; score?: [number, number] | null }[];
};

async function readPublishedRotations(eventId: number, matches: { draw_id: string; americano_fixture_key?: string | null }[]) {
  const ids = [...new Set(matches.filter(row => row.americano_fixture_key).map(row => row.draw_id))];
  return relatedRows(ids, (drawIds, from, to) => supabase.from('draws').select('id,scoring_rules').eq('event_id', eventId)
    .in('status', publishedStatuses).in('id', drawIds).order('id').range(from, to));
}

function applyPublishedRotations(rows: any[], entries: any[], rotations: { id: string; scoring_rules?: { americano?: Rotation } }[]) {
  const displayEntries = [...entries];
  const rotationsByDraw = new Map(rotations.flatMap(draw => {
    const rotation = draw.scoring_rules?.americano;
    if (!Array.isArray(rotation?.players) || !Array.isArray(rotation.fixtures)) return [];
    return [[draw.id, {
      players: new Map(rotation.players.map(player => [player.id, player.name])),
      fixtures: new Map(rotation.fixtures.map(fixture => [fixture.id, fixture])),
    }] as const];
  }));
  const matches = rows.map(row => {
    const rotation = rotationsByDraw.get(row.draw_id);
    const fixture = rotation?.fixtures.get(row.americano_fixture_key);
    if (!rotation || !fixture || fixture.one?.length !== 2 || fixture.two?.length !== 2
      || !Array.isArray(fixture.one) || !Array.isArray(fixture.two)) return row;
    const roster = [...fixture.one, ...fixture.two];
    const names = roster.map(id => rotation.players.get(id));
    if (new Set(roster).size !== 4 || names.some(name => typeof name !== 'string' || !name.trim())) return row;
    // Saved roster keys identify registrations. They are not public player profile IDs.
    const one = `${row.id}:0`;
    const two = `${row.id}:1`;
    displayEntries.push({ id: one, player_one_name: names[0], player_two_name: names[1] },
      { id: two, player_one_name: names[2], player_two_name: names[3] });
    const score = fixture.score;
    const hasScore = row.status !== 'cancelled' && Array.isArray(score) && score.length === 2
      && score.every(value => Number.isInteger(value) && value >= 0);
    const winner = !hasScore || score[0] === score[1] ? null : score[0] > score[1] ? one : two;
    return { ...row, entry_one_id: one, entry_two_id: two, winner_entry_id: winner,
      status: hasScore ? 'completed' : row.status, result_summary: hasScore ? score : null };
  });
  return { matches, entries: displayEntries };
}

export async function fetchNativeOrderOfPlay(event: EventDetail, directory: RankedPlayer[]): Promise<OrderOfPlayMatch[]> {
  if (!event.is_manual || !isPublicDrawEvent(event)) return [];
  const rows = await allRows((from, to) => supabase.from('draw_matches')
    .select(`${matchFields},draw_id,americano_fixture_key,draws!inner(division_id,tournament_divisions(name))`)
    .eq('draws.event_id', event.id).in('draws.status', publishedStatuses).neq('status', 'cancelled')
    .not('scheduled_start', 'is', null).order('id').range(from, to));
  const entryIds = [...new Set<string>(rows.flatMap(row => [row.entry_one_id, row.entry_two_id]).filter(Boolean))];
  const [entries, sets, rotations] = await Promise.all([
    relatedRows(entryIds, (ids, from, to) => supabase.from('draw_entries').select(entryFields).in('id', ids).order('id').range(from, to)),
    relatedRows(rows.map(row => row.id), (ids, from, to) => supabase.from('draw_match_sets').select(setFields).in('match_id', ids).order('id').range(from, to)),
    readPublishedRotations(event.id, rows),
  ]);
  const display = applyPublishedRotations(rows, entries, rotations);
  const reader = nativeDrawMatchReader(display.entries, sets, directory);
  return display.matches.flatMap(row => {
    const draw = Array.isArray(row.draws) ? row.draws[0] : row.draws;
    const division = Array.isArray(draw?.tournament_divisions) ? draw.tournament_divisions[0] : draw?.tournament_divisions;
    return draw?.division_id ? [{ divisionId: draw.division_id, division: division?.name || 'Tournament draw', round: row.round_label, match: reader.match(row) }] : [];
  });
}
