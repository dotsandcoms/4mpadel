import type { Division, PublicEntry } from './events';
import { rankingRows, readSapaMainStandings, resolveDoublesPosition, resolveSapaMainRanking, sapaMainCategory, type SapaMainPosition } from './sapa-main-ranking';
import { resolvePlayerRanking } from './website/player-ranking-selection';
import { isSapaMens40RankingRow, MENS_40_CATEGORY, readMens40Rankings } from './website/mens-40-rankings';

export type RankedPlayer = { id?: string | number; name: string; image_url?: string | null; rankedin_id?: string | null; points?: number | null; rankings?: unknown; gender?: string | null; category?: string | null; [key: string]: unknown };
export type TeamPlayer = { id: string | null; name: string; image: string | null; points: number | null; rank?: number | null; rankingLabel?: string | null; paymentStatus?: string | null };
export type EventTeam = { id: string; players: TeamPlayer[]; total: number | null; seed: number | null };
export type TeamDivision = { division: Division; teams: EventTeam[]; rankingLabel: string };
export type EventStandings = {
  main: Map<string, SapaMainPosition | null>;
  mens40: Map<string, { rank: number; points: number }> | null;
};
const nameKey = (name: string) => name.trim().toLowerCase();

function isMens40Division(division: Division) {
  // Match the award rules. Older divisions may have only a category name.
  const gender = division.gender?.trim().toLowerCase();
  const age = division.age_category?.trim();
  if ((gender && gender !== 'men') || (age && age !== '40+')) return false;
  if (gender && age) return true;
  return /^men(?:['’]?s)?\s+(?:40\s*\+|over\s+40)$/i.test(division.name.trim());
}

function divisionEntries(division: Division, entries: PublicEntry[]) {
  return entries.filter(entry => entry.status !== 'withdrawn' && (entry.division_id
    ? entry.division_id === division.id
    : entry.division?.toLowerCase() === division.name.toLowerCase()));
}

type StandingsClient = Parameters<typeof readSapaMainStandings>[0] & Parameters<typeof readMens40Rankings>[0];

/** A player can enter both Open and 40+ at the same event. Keep the two positions separate. */
export async function fetchEventStandings(
  client: StandingsClient, divisions: Division[], entries: PublicEntry[], profiles: RankedPlayer[],
): Promise<EventStandings> {
  const mainNames = new Set<string>();
  let needsMens40 = false;
  for (const division of divisions) {
    const rows = divisionEntries(division, entries);
    if (!rows.length) continue;
    if (isMens40Division(division)) {
      needsMens40 = true;
      continue;
    }
    for (const row of rows) {
      mainNames.add(nameKey(row.full_name));
      if (row.partner_name) mainNames.add(nameKey(row.partner_name));
    }
  }

  const [main, board] = await Promise.all([
    fetchMainStandings(client, mainNames, profiles),
    needsMens40 ? readMens40Rankings(client) : null,
  ]);
  if (!board) return { main, mens40: null };
  const mens40 = new Map<string, { rank: number; points: number }>();
  for (const { playerId, rank, points } of board) {
    // The server only assigns playerId to verified links. A provider name alone is insufficient.
    if (!playerId) continue;
    if (mens40.has(playerId)) throw new Error('Invalid Men’s 40+ rankings.');
    mens40.set(playerId, { rank, points });
  }
  return { main, mens40 };
}

async function fetchMainStandings(client: StandingsClient, names: Set<string>, profiles: RankedPlayer[]) {
  const positions: EventStandings['main'] = new Map();
  if (!names.size) return positions;
  const ids = { men: new Set<string>(), women: new Set<string>() };
  for (const player of profiles) {
    if (!player.id || !names.has(nameKey(player.name))) continue;
    const category = sapaMainCategory(player);
    if (category) ids[category].add(String(player.id));
  }

  await Promise.all((['men', 'women'] as const).map(async category => {
    if (!ids[category].size) return;
    const board = await readSapaMainStandings(client, category, Array.from(ids[category]));
    if (!board) return;
    // A published absence must clear earlier points, including a reversed award.
    for (const id of ids[category]) positions.set(id, null);
    for (const { playerId, rank, points } of board.rows) {
      if (playerId) positions.set(playerId, { category, rank, points });
    }
  }));
  return positions;
}

function eventPosition(mens40: boolean, profile?: RankedPlayer, standings?: EventStandings | null) {
  if (!profile || standings === null) return null;
  if (mens40) {
    // A published board is authoritative even for an unranked player.
    const position = standings?.mens40
      ? standings.mens40.get(String(profile.id))
      : resolveDoublesPosition(rankingRows(profile.rankings).filter(isSapaMens40RankingRow), 'men');
    return position ? { ...position, label: `SAPA ${MENS_40_CATEGORY.label}` } : null;
  }
  const current = standings?.main.get(String(profile.id));
  if (current === undefined) return resolveSapaMainRanking(profile);
  if (!current || sapaMainCategory(profile) !== current.category) return null;
  return { ...current, label: current.category === 'men' ? 'SAPA Men-Main' : 'SAPA Women-Main' };
}

function sumAvailablePoints(points: (number | null)[]): number | null {
  return points.reduce<number | null>((total, value) => value === null ? total : (total ?? 0) + value, null);
}

/** EventDetails.jsx's manual participants: combine mirrored partner entries only within a division. */
export function buildEventTeams(divisions: Division[], entries: PublicEntry[], profiles: RankedPlayer[], standings?: EventStandings | null): TeamDivision[] {
  const profileMap = new Map<string, RankedPlayer>();
  const ambiguousNames = new Set<string>();
  for (const profile of profiles) {
    const key = nameKey(profile.name);
    if (profileMap.has(key)) ambiguousNames.add(key);
    else profileMap.set(key, profile);
  }
  return divisions.map(division => {
    const rows = divisionEntries(division, entries);
    const mens40 = isMens40Division(division);
    const hashes = new Set(rows.map(e => e.email_hash?.toLowerCase()).filter(Boolean));
    const seen = new Set<string>();
    const teams: EventTeam[] = [];
    const seedingTotals = new Map<string, number | null>();
    const configuredSource = division.seeding_ranking_source;
    const customSeeding = !!configuredSource && configuredSource !== 'active';
    for (const row of rows) {
      if (seen.has(row.full_name.toLowerCase())) continue;
      const names = [row.full_name];
      if (row.partner_name && (!row.partner_email_hash || hashes.has(row.partner_email_hash.toLowerCase()))) names.push(row.partner_name);
      const players = names.map(name => {
        seen.add(name.toLowerCase());
        const profile = ambiguousNames.has(name.toLowerCase().trim()) ? undefined : profileMap.get(name.toLowerCase().trim());
        const position = eventPosition(mens40, profile, standings);
        const counterparts = rows.filter(e => row.partner_email_hash ? e.email_hash?.toLowerCase() === row.partner_email_hash.toLowerCase() : e.full_name.toLowerCase().trim() === name.toLowerCase().trim());
        const registration = name === row.full_name ? row : counterparts.length === 1 ? counterparts[0] : null;
        return { id: profile?.id && !ambiguousNames.has(name.toLowerCase().trim()) ? String(profile.id) : null, name, image: profile?.image_url || null, points: position?.points ?? null, rank: position?.rank ?? null, rankingLabel: position?.label ?? null, paymentStatus: registration?.payment_status ?? null };
      });
      const total = sumAvailablePoints(players.map(player => player.points));
      // A deliberately configured draw source still controls its seed order.
      const seedingTotal = customSeeding ? sumAvailablePoints(names.map(name => {
        const profile = ambiguousNames.has(name.toLowerCase().trim()) ? undefined : profileMap.get(name.toLowerCase().trim());
        if (!profile) return null;
        const ranking = resolvePlayerRanking(profile, configuredSource);
        return ranking.missing ? null : ranking.points;
      })) : total;
      seedingTotals.set(row.id, seedingTotal);
      teams.push({ id: row.id, players, total, seed: null });
    }
    teams.sort((a, b) => (seedingTotals.get(b.id) ?? -1) - (seedingTotals.get(a.id) ?? -1));
    teams.forEach((team, index) => { if ((seedingTotals.get(team.id) ?? 0) > 0) team.seed = index + 1; });
    return { division, teams, rankingLabel: mens40 ? 'SAPA Men’s 40+' : 'SAPA Main' };
  });
}
