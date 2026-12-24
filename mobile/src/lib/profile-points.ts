import type { PublicRanking } from './players';
import type { PointResult } from './rankings';
import type { SapaMainPosition } from './sapa-main-ranking';
import type { EventAward } from './website/sapa-event-points';

const label = (s?: string) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

function day(value?: string) {
  const date = String(value ?? '').trim();
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
  return parts ? [parts[3], parts[2].padStart(2, '0'), parts[1].padStart(2, '0')].join('-') : date.slice(0, 10);
}

export function profileRanking(
  ranking: PublicRanking | null, awards: EventAward[] | undefined, now: number, position?: SapaMainPosition | null,
): PublicRanking | null {
  // Build the breakdown from the original provider results. The standings total already includes awards.
  const combined = withAwards(ranking, awards, now);
  if (position === undefined) return combined;
  if (position === null) return combined && { ...combined, rank: undefined };
  const division = position.category === 'men' ? 'Men-Main' : 'Women-Main';
  return { age_group: division, ...combined, rank: position.rank, points: position.points };
}

type Result = NonNullable<PublicRanking['details']>[number];

function includesAward(results: Result[], award: EventAward, distinctEvents: boolean) {
  // RankedIn and 4M use unrelated event IDs. Match the public result instead.
  return results.some(result => day(result.date) === award.date
    && label(result.name) === label(award.eventName)
    && (distinctEvents || !result.class || label(result.class).endsWith(label(award.division))));
}

function awardResult(award: EventAward): PointResult {
  return {
    name: award.eventName, date: award.date.split('-').reverse().join('/'), class: award.division,
    place: award.position.replace(/^(\d+)(st|nd|rd|th)$/i, '$1'), points: award.points, event_type: 'Tournament',
  };
}

/** The full history includes older and displaced results. Only the counted list is capped. */
export function sapaRankingResults(provider: { counted: PointResult[]; all: PointResult[] } | null, awards: EventAward[], now: number) {
  const history = provider?.all ?? [];
  const additions = awards.filter(award => award.rankingScope !== 'mens-40-plus' && !includesAward(history, award, false));
  const counted = withAwards({ details: provider?.counted ?? [] }, awards, now)?.details ?? [];
  return {
    counted: counted.map(row => ({
      name: row.name ?? '', date: row.date ?? '', class: row.class ?? '', place: String(row.place ?? ''),
      points: Number(row.points), event_type: row.event_type || 'Tournament',
    })),
    all: [...history, ...additions.map(awardResult)].sort((a,b) => day(b.date).localeCompare(day(a.date))),
  };
}

function withAwards(ranking: PublicRanking | null, awards: EventAward[] | undefined, now: number): PublicRanking | null {
  const base = ranking?.points;
  if (!awards?.length) return ranking;
  // South Africa is UTC+2 year-round. Keep the ISO day independent of device locale.
  const today = new Date(now + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cutoff = String(Number(today.slice(0, 4)) - 1) + today.slice(4);
  const distinctEvents = today >= '2027-01-01';
  const limit = distinctEvents ? 10 : 8;
  const counted = Array.isArray(ranking?.details) ? ranking.details.filter(Boolean) : [];
  const additions = new Map<string, EventAward>();
  for (const award of awards) {
    if (award.rankingScope === 'mens-40-plus') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(award.date) || award.date <= cutoff || award.date > today) continue;
    if (includesAward(counted, award, distinctEvents)) continue;
    const key = distinctEvents ? award.eventId : award.eventId + '/' + award.divisionId;
    if (award.points > (additions.get(key)?.points ?? -1)) additions.set(key, award);
  }
  if (!additions.size) return ranking;
  const confirmed = Array.from(additions.values(), awardResult);
  const score = (row: Result) => Number(row.points) || 0;
  const best = (rows: Result[]) => rows.sort((a, b) => score(b) - score(a)).slice(0, limit);
  const total = (rows: Result[]) => rows.reduce((sum, row) => sum + score(row), 0);
  const details = best([...counted, ...confirmed]);
  const increase = total(details) - total(best([...counted]));
  details.sort((a, b) => day(b.date).localeCompare(day(a.date)));
  return { ...ranking, points: (Number(base) || 0) + increase, details };
}
