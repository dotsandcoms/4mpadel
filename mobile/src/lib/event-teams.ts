import type { Division, PublicEntry } from './events';
import { resolveSapaMainRanking } from './sapa-main-ranking';
import { nativeSapaSeedCategory } from './sapa-main-ranking-edition';
import { matchingPublishedSeed, type PublishedEventSeeds, type PublishedSeedEdition, type PublishedSeedTeam } from './sapa-main-draw-seeds';
import { resolvePlayerRanking } from './website/player-ranking-selection';
export type RankedPlayer = { id?: string | number; name: string; image_url?: string | null; rankedin_id?: string | null; points?: number | null; rankings?: unknown; gender?: string | null; category?: string | null; [key: string]: unknown };
export type TeamPlayer = { id: string | null; name: string; image: string | null; points: number | null; rankingLabel?: string | null; paymentStatus?: string | null };
export type EventTeam = { id: string; players: TeamPlayer[]; total: number | null; seed: number | null };
export type TeamDivision = {
  division: Division;
  teams: EventTeam[];
  usesPublishedSeeding: boolean;
  awaitingPublication: boolean;
  seedEdition?: PublishedSeedEdition | null;
  publishedTeams?: PublishedSeedTeam[];
};
/** EventDetails.jsx's manual participants: combine mirrored partner entries only within a division. */
export function buildEventTeams(divisions: Division[], entries: PublicEntry[], profiles: RankedPlayer[], publishedSeeds?: PublishedEventSeeds): TeamDivision[] {
  const profileMap = new Map<string, RankedPlayer>();
  const ambiguousNames = new Set<string>();
  for (const profile of profiles) {
    const key = profile.name.toLowerCase().trim();
    if (profileMap.has(key)) ambiguousNames.add(key);
    else profileMap.set(key, profile);
  }
  return divisions.map(division => {
    const rows = entries.filter(e => e.status !== 'withdrawn' && (e.division_id === division.id || e.division?.toLowerCase() === division.name.toLowerCase()));
    const hashes = new Set(rows.map(e => e.email_hash?.toLowerCase()).filter(Boolean));
    const seen = new Set<string>();
    const teams: EventTeam[] = [];
    const seedingTotals = new Map<string, number | null>();
    const configuredSource = division.seeding_ranking_source;
    const customSeeding = !!configuredSource && configuredSource !== 'active';
    const published = publishedSeeds?.get(String(division.id));
    const usesPublishedSeeding = Boolean(published?.edition || nativeSapaSeedCategory(configuredSource));
    for (const row of rows) {
      if (seen.has(row.full_name.toLowerCase())) continue;
      const names = [row.full_name];
      if (row.partner_name && (!row.partner_email_hash || hashes.has(row.partner_email_hash.toLowerCase()))) names.push(row.partner_name);
      const players = names.map(name => {
        seen.add(name.toLowerCase());
        const profile = ambiguousNames.has(name.toLowerCase().trim()) ? undefined : profileMap.get(name.toLowerCase().trim());
        const main = usesPublishedSeeding ? null : resolveSapaMainRanking(profile);
        const counterparts = rows.filter(e => row.partner_email_hash ? e.email_hash?.toLowerCase() === row.partner_email_hash.toLowerCase() : e.full_name.toLowerCase().trim() === name.toLowerCase().trim());
        const registration = name === row.full_name ? row : counterparts.length === 1 ? counterparts[0] : null;
        return { id: profile?.id && !ambiguousNames.has(name.toLowerCase().trim()) ? String(profile.id) : null, name, image: profile?.image_url || null, points: main?.points ?? null, rankingLabel: main?.label ?? null, paymentStatus: registration?.payment_status ?? null };
      });
      if (usesPublishedSeeding) {
        const reciprocal = row.email_hash && row.partner_email_hash ? rows.filter(partner =>
          partner.email_hash?.toLowerCase() === row.partner_email_hash?.toLowerCase()
          && partner.partner_email_hash?.toLowerCase() === row.email_hash?.toLowerCase()) : [];
        const registrationIds = reciprocal.length === 1 ? [row.id, reciprocal[0].id] : [row.id];
        const receipt = published && matchingPublishedSeed(published.teams, registrationIds, names);
        teams.push({ id: row.id, players, total: receipt?.totalPoints ?? null, seed: receipt?.seed ?? null });
        continue;
      }
      const total = players.every(player => player.points != null) ? players.reduce((sum, player) => sum + player.points!, 0) : null;
      // A deliberately configured draw source still controls its seed order.
      // The visible individual/team figures always describe SAPA Main points.
      const seeding = customSeeding ? names.map(name => {
        const profile = ambiguousNames.has(name.toLowerCase().trim()) ? undefined : profileMap.get(name.toLowerCase().trim());
        if (!profile) return null;
        const ranking = resolvePlayerRanking(profile, configuredSource);
        return ranking.missing ? null : ranking.points;
      }) : players.map(player => player.points);
      seedingTotals.set(row.id, seeding.every(value => value != null) ? seeding.reduce<number>((sum, value) => sum + value!, 0) : null);
      teams.push({ id: row.id, players, total, seed: null });
    }
    if (usesPublishedSeeding) {
      teams.sort((a, b) => (a.seed ?? Infinity) - (b.seed ?? Infinity) || (b.total ?? -1) - (a.total ?? -1));
    } else {
      teams.sort((a, b) => (seedingTotals.get(b.id) ?? -1) - (seedingTotals.get(a.id) ?? -1));
      teams.forEach((team, index) => { if ((seedingTotals.get(team.id) ?? 0) > 0) team.seed = index + 1; });
    }
    return { division, teams, usesPublishedSeeding, awaitingPublication: usesPublishedSeeding && !published,
      seedEdition: published?.edition, publishedTeams: usesPublishedSeeding ? published?.teams : undefined };
  });
}

type EventTopSeed = {
  id: string;
  name: string;
  seed: number | null;
  points: number | null;
  edition?: PublishedSeedEdition | null;
};

export function publicEventTopSeeds(groups: TeamDivision[], gender: string) {
  const matching = groups.filter(({ division }) => {
    const label = `${division.gender || ''} ${division.name}`.toLowerCase();
    return gender === 'Women' ? /women|ladies|female/.test(label) : !/women|ladies|female|mixed/.test(label);
  });
  const seeds = matching.flatMap((group): EventTopSeed[] => group.usesPublishedSeeding
    ? (group.publishedTeams || []).filter(team => team.seed != null).map(team => ({
        id: team.id, name: team.name, seed: team.seed, points: team.totalPoints, edition: group.seedEdition,
      }))
    : group.teams.filter(team => team.total != null && team.total > 0).map(team => ({
        id: team.id, name: team.players.map(player => player.name).join(' / '), seed: null, points: team.total,
      })));
  seeds.sort((a, b) => (a.seed ?? Infinity) - (b.seed ?? Infinity) || (b.points ?? -1) - (a.points ?? -1));
  return { teams: seeds.slice(0, 4), awaitingPublication: matching.some(group => group.awaitingPublication) };
}
