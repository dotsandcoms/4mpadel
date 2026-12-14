const editionDate = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const formatSapaRankingEditionDate = edition => editionDate.format(new Date(`${edition}T00:00:00Z`));

export const formatSapaRankingEdition = ({ edition, source }) =>
    `${source === 'native' ? 'Published by 4M ·' : 'Verified edition'} ${formatSapaRankingEditionDate(edition)}`;

export const rankingProviderId = value => typeof value === 'string' && /^r\d+$/i.test(value.trim()) ? value.trim().toUpperCase() : null;

export const createRankingProfileIndex = () => ({ byName: new Map(), byProviderId: new Map(), byPlayerId: new Map() });

export function indexRankingProfile(index, profile) {
    const id = profile.player_id_text ?? profile.id;
    if (typeof id === 'string' || Number.isSafeInteger(id)) index.byPlayerId.set(String(id), profile);
    const name = profile.name?.trim().toLowerCase();
    if (name) index.byName.set(name, profile);
    const providerId = rankingProviderId(profile.rankedin_id);
    if (!providerId) return;
    const prior = index.byProviderId.get(providerId);
    const priorId = prior?.player_id_text ?? prior?.id;
    index.byProviderId.set(providerId, prior === undefined || (prior && String(priorId) === String(id)) ? profile : null);
}

export function rankingEditionProfile(index, row, source) {
    if (source === 'native') return index.byPlayerId.get(row.FourMPlayerId) || null;
    return (source === 'saved' ? index.byProviderId.get(rankingProviderId(row.RankedinId))
        : index.byName.get((row.Name || row.PlayerName)?.trim().toLowerCase())) || null;
}

export function rankingEditionProfilePath(row, source) {
    return source === 'native' ? `/players?id=${encodeURIComponent(row.FourMPlayerId)}` : null;
}
