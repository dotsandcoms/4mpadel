import type { PublicRanking } from './players';
import type { EventAward } from './website/sapa-event-points';

const label = (s?: string) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

function day(value?: string) {
  const date = String(value ?? '').trim();
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
  return parts ? [parts[3], parts[2].padStart(2, '0'), parts[1].padStart(2, '0')].join('-') : date.slice(0, 10);
}

// Keep the official total intact. Only add the improvement from confirmed
// 4M results missing from the provider's counted tournament breakdown.
export function profilePoints(ranking: PublicRanking | null, awards: EventAward[] | undefined, now: number) {
  const base = ranking?.points;
  if (!awards?.length) return base;
  // South Africa is UTC+2 year-round. Keep the ISO day independent of device locale.
  const today = new Date(now + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cutoff = String(Number(today.slice(0, 4)) - 1) + today.slice(4);
  const distinctEvents = today >= '2027-01-01';
  const limit = distinctEvents ? 10 : 8;
  const counted = Array.isArray(ranking?.details) ? ranking.details.filter(Boolean) : [];
  const additions = new Map<string, number>();
  for (const award of awards) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(award.date) || award.date <= cutoff || award.date > today) continue;
    // RankedIn and 4M use unrelated event IDs. Match the public result instead.
    const included = counted.some(result => day(result.date) === award.date
      && label(result.name) === label(award.eventName)
      && (distinctEvents || !result.class || label(result.class).endsWith(label(award.division))));
    if (included) continue;
    const key = distinctEvents ? award.eventId : award.eventId + '/' + award.divisionId;
    additions.set(key, Math.max(award.points, additions.get(key) ?? 0));
  }
  if (!additions.size) return base;
  const published = counted.map(result => Number(result.points)).filter(n => Number.isFinite(n) && n >= 0);
  const best = (scores: number[]) => scores.sort((a, b) => b - a).slice(0, limit).reduce((sum, n) => sum + n, 0);
  const increase = best([...published, ...additions.values()]) - best(published);
  return (Number(base) || 0) + increase;
}
