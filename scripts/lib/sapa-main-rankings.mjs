const ORGANISATION = 15809;
const PAGE_SIZE = 1_000;
const MAX_ROWS = 10_000;
const CATEGORIES = {
    men: { rankingType: 3, ageGroup: 82 },
    women: { rankingType: 4, ageGroup: 83 },
};

function sourceDate(value) {
    if (typeof value !== 'string') return null;
    const date = value.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.0+)?Z?)?$/)?.[1];
    if (!date || date.startsWith('0000')) return null;
    const timestamp = Date.parse(date + 'T00:00:00Z');
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date ? date : null;
}

function normalizeSourceRow(value, scope) {
    const participant = value?.Participant;
    const totals = value?.ParticipantPoints;
    const edition = sourceDate(totals?.RankingDate);
    const providerId = typeof value?.RankedinId === 'string' ? value.RankedinId.trim().toUpperCase() : null;
    const participantId = participant?.Id;
    const name = typeof value?.Name === 'string' ? value.Name.trim() : null;
    const rank = value?.Standing;
    const points = totals?.Points;
    const change = value?.HasPreviousWeekEntries === false ? null : value?.StandingDiff ?? null;
    if (!edition || !providerId || !/^R\d+$/.test(providerId)
        || !Number.isSafeInteger(participantId) || participantId < 1
        || participant?.OrganisationRankingId !== ORGANISATION
        || participant?.MatchTypeId !== scope.rankingType || totals?.AgeGroup !== scope.ageGroup
        || totals.RankingParticipantId !== participantId || !name || [...name].length > 300
        || !Number.isInteger(rank) || rank < 1 || rank > 2147483647
        || !Number.isFinite(points) || points < 0
        || (change !== null && (!Number.isInteger(change) || change < -2147483648 || change > 2147483647))) {
        throw new Error('RankedIn returned an invalid or incorrectly scoped SAPA Main ranking row.');
    }
    return { edition, row: { providerId, participantId: String(participantId), name, rank, points, change } };
}

export async function collectSapaMainRankingEdition(category, fetchPage) {
    const scope = Object.hasOwn(CATEGORIES, category) ? CATEGORIES[category] : null;
    if (!scope) throw new Error('Invalid SAPA Main ranking category.');
    const firstPage = await fetchPage(0, PAGE_SIZE);
    const sourceCount = firstPage?.TotalCount;
    if (!Number.isSafeInteger(sourceCount) || sourceCount < 1 || sourceCount > MAX_ROWS) {
        throw new Error('RankedIn returned an invalid SAPA Main ranking total.');
    }

    const rows = [];
    const providerIds = new Set();
    const participantIds = new Set();
    let edition;
    let previousRank = 1;
    for (let offset = 0; offset < sourceCount; offset += PAGE_SIZE) {
        const page = offset === 0 ? firstPage : await fetchPage(offset, PAGE_SIZE);
        if (page?.TotalCount !== sourceCount || !Array.isArray(page.Payload)
            || page.Payload.length !== Math.min(PAGE_SIZE, sourceCount - offset)) {
            throw new Error('RankedIn returned an incomplete or changing SAPA Main ranking edition.');
        }
        for (const value of page.Payload) {
            const next = normalizeSourceRow(value, scope);
            const { row } = next;
            edition ??= next.edition;
            if (next.edition !== edition || row.rank < previousRank || (!rows.length && row.rank !== 1)
                || providerIds.has(row.providerId) || participantIds.has(row.participantId)) {
                throw new Error('RankedIn returned an inconsistent SAPA Main ranking edition.');
            }
            rows.push(row);
            providerIds.add(row.providerId);
            participantIds.add(row.participantId);
            previousRank = row.rank;
        }
    }
    return { category, edition, sourceCount, rows, firstPage };
}

export async function publishSapaMainRankingEdition(supabase, snapshot) {
    const { category, edition, sourceCount, rows } = snapshot;
    const { data, error } = await supabase.rpc('publish_sapa_main_ranking_edition', {
        p_category: category,
        p_edition: edition,
        p_source_count: sourceCount,
        p_rows: rows,
    });
    if (error?.code === 'PGRST202' || error?.code === '42883') return false;
    if (error || data?.category !== category || data?.edition !== edition || data?.sourceCount !== sourceCount) {
        throw new Error('Could not publish the verified SAPA Main rankings' + (error?.code ? ' (' + error.code + ').' : '.'));
    }
    return true;
}

export function sapaMainSourceCategory(rankingId, rankingType, ageGroup) {
    if (rankingId !== ORGANISATION) return null;
    return Object.keys(CATEGORIES).find(category =>
        CATEGORIES[category].rankingType === rankingType && CATEGORIES[category].ageGroup === ageGroup
    ) ?? null;
}
