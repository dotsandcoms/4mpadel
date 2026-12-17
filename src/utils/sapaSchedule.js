import { rankingDivisions, sapaWinnerPoints } from '../../mobile/src/lib/website/ranking-tiers.ts';

// Tournament days are date-only values in South Africa. Never choose a
// schedule from the time an admin opens a draw or confirms an award.
export function sapaScheduleVersion(startDate, tier) {
    if (!tier?.revised_from || !startDate) return 1;
    return String(startDate).slice(0, 10) >= tier.revised_from ? 2 : 1;
}

export function sapaRuleApplies(rule, startDate) {
    return (rule.schedule_version ?? 1) === sapaScheduleVersion(startDate, rule.ranking_tiers);
}

export function sapaBuilderSchedule(tiers, startDate) {
    const legacy = startDate && tiers.some(tier => tier.revised_from && startDate < tier.revised_from);
    const rankingTiers = legacy
        ? tiers.map(tier => ({ ...tier, max_points: tier.previous_max_points ?? tier.max_points }))
        : tiers;
    const winnerPoints = { ...sapaWinnerPoints };
    for (const tier of rankingTiers) {
        if (tier.max_points != null) winnerPoints[tier.name] = String(tier.max_points);
    }
    return {
        rankingTiers,
        winnerPoints,
        categories: legacy ? ['Category 1', 'Category 2', 'Category 3', 'Category 4'] : rankingDivisions,
        badge: status => winnerPoints[status] ? `SAPA ${status.toUpperCase()} ${winnerPoints[status]}` : '',
    };
}
