const editionDate = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const formatSapaRankingEditionDate = edition => editionDate.format(new Date(`${edition}T00:00:00Z`));

export const rankingProviderId = value => typeof value === 'string' && /^r\d+$/i.test(value.trim()) ? value.trim().toUpperCase() : null;

export const createRankingProfileIndex = () => ({ byName: new Map(), byProviderId: new Map() });

export function indexRankingProfile(index, profile) {
    const name = profile.name?.trim().toLowerCase();
    if (name) index.byName.set(name, profile);
    const providerId = rankingProviderId(profile.rankedin_id);
    if (!providerId) return;
    const prior = index.byProviderId.get(providerId);
    index.byProviderId.set(providerId, prior === undefined || prior?.id === profile.id ? profile : null);
}

export function rankingEditionProfile(index, row, verified) {
    return (verified ? index.byProviderId.get(rankingProviderId(row.RankedinId))
        : index.byName.get((row.Name || row.PlayerName)?.trim().toLowerCase())) || null;
}
