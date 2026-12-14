const sapaRankingTiers = new Set(['bronze', 'silver', 'gold', 's gold', 'super gold', 'major']);

export function quickEventSapaPoints(event: {
  is_quick_event?: boolean | null;
  sapa_status?: string | null;
  points?: number | string | null;
}): number | null {
  // Unranked quick events can still have a legacy default in the points column.
  if (!event.is_quick_event || !sapaRankingTiers.has(event.sapa_status?.trim().toLowerCase() ?? '')) return null;
  const points = Number(event.points);
  return Number.isFinite(points) && points > 0 ? points : null;
}
