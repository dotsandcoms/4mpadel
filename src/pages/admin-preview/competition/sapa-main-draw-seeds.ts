import type { SupabaseClient } from '@supabase/supabase-js';
import type { SapaMainRankingCategory } from './sapa-main-ranking-edition';

export type PublishedSeedEdition = {
 category: SapaMainRankingCategory;
 edition: string;
 editionRevision: number;
};

export type PublishedSeedTeam = {
 id: string;
 registrationId: string | null;
 name: string;
 players: string[];
 seed: number | null;
 totalPoints: number | null;
};

type PublishedDivisionSeeds = { edition: PublishedSeedEdition | null; teams: PublishedSeedTeam[] };
export type PublishedEventSeeds = Map<string, PublishedDivisionSeeds>;

const statuses = ['published', 'in_progress', 'completed'];
const pageSize = 1000;

async function readRows<T>(query: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
 const rows: T[] = [];
 for (let offset = 0; ; offset += pageSize) {
  const { data, error } = await query(offset, offset + pageSize - 1);
  if (error) throw error;
  rows.push(...(data || []));
  if (!data || data.length < pageSize) return rows;
 }
}

export function parsePublishedSeedEdition(value: unknown): PublishedSeedEdition | null {
 if (!value || typeof value !== 'object') return null;
 const { category, edition, editionRevision } = value as Record<string, unknown>;
 if (typeof edition !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(edition) || edition.startsWith('0000')) return null;
 const timestamp = Date.parse(`${edition}T00:00:00Z`);
 return (category === 'men' || category === 'women') && Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === edition
  && typeof editionRevision === 'number' && Number.isSafeInteger(editionRevision) && editionRevision > 0
  ? { category, edition, editionRevision } : null;
}

export async function readPublishedEventSeeds(
 client: Pick<SupabaseClient, 'from'>, eventId: number | string, configuredNativeDivisions?: string[],
): Promise<PublishedEventSeeds> {
 const draws = await readRows((from, to) => client.from('draws').select('id,division_id,format,scoring_rules')
  .eq('event_id', eventId).eq('draw_kind', 'main').in('status', statuses).order('id').range(from, to));
 const divisions: PublishedEventSeeds = new Map();
 const byDraw = new Map<string, PublishedDivisionSeeds>();
 const configured = configuredNativeDivisions && new Set(configuredNativeDivisions);
 for (const draw of draws) {
  const divisionId = String(draw.division_id);
  const edition = parsePublishedSeedEdition(draw.scoring_rules?.native_seed_edition);
  if (configured && !edition && !configured.has(divisionId)) continue;
  const published = { edition, teams: [] } as PublishedDivisionSeeds;
  divisions.set(divisionId, published);
  if (draw.format !== 'americano') byDraw.set(draw.id, published);
 }
 if (!byDraw.size) return divisions;

 const entries = await readRows((from, to) => client.from('draw_entries')
  .select('id,draw_id,source_registration_id,team_name,player_one_name,player_two_name,seed_number,seeding_value')
  .in('draw_id', [...byDraw.keys()]).order('id').range(from, to));
 for (const entry of entries) {
  const position = Number(entry.seed_number);
  const points = entry.seeding_value == null ? null : Number(entry.seeding_value);
  byDraw.get(entry.draw_id)?.teams.push({
   id: entry.id, registrationId: entry.source_registration_id, name: entry.team_name,
   players: [entry.player_one_name, entry.player_two_name].filter(Boolean),
   seed: Number.isSafeInteger(position) && position > 0 ? position : null,
   totalPoints: points != null && Number.isFinite(points) && points >= 0 ? points : null,
  });
 }
 return divisions;
}

export function matchingPublishedSeed(teams: PublishedSeedTeam[], registrationIds: readonly string[], names: readonly string[]) {
 const matched = teams.filter(team => team.registrationId && registrationIds.includes(team.registrationId));
 if (matched.length !== 1 || matched[0].players.length !== names.length) return null;
 const normalized = (players: readonly string[]) => players.map(name => name.trim().toLowerCase()).sort();
 const registeredNames = normalized(names);
 return normalized(matched[0].players).every((name, index) => name === registeredNames[index]) ? matched[0] : null;
}
