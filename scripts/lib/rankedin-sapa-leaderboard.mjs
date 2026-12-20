import { normalizeRankedinPlayerId, rankedinLeaderboardPlayerId } from './rankedin-player-links.mjs';

const pageSize = 1000;
const maximumBoardSize = 10000;

function participantId(value) {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return undefined;
    const id = String(value ?? '');
    return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : undefined;
}

function rankingDate(value) {
    if (value == null) return null;
    const day = typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/)?.[1];
    const date = day && new Date(`${day}T00:00:00Z`);
    if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day || day.startsWith('0000')) {
        throw new Error('Invalid SAPA Main ranking date');
    }
    return day;
}

export async function cacheCompleteSapaMainLeaderboard(client, firstPageUrl, firstPage, fetchImpl = fetch) {
    const total = firstPage?.TotalCount;
    if (!Number.isSafeInteger(total) || total < 1 || total > maximumBoardSize) {
        throw new Error('Invalid SAPA Main leaderboard size');
    }
    const url = new URL(firstPageUrl);
    const ageGroup = Number(url.searchParams.get('ageGroup'));
    const rows = [];
    const rawRows = [];
    const providerIds = new Set();
    const participantIds = new Set();
    let edition = null;
    let page = firstPage;
    for (;;) {
        const pageRows = page?.Payload;
        if (page?.TotalCount !== total || !Array.isArray(pageRows) || pageRows.length === 0
            || pageRows.length > Math.min(pageSize, total - rows.length)) {
            throw new Error('Incomplete or inconsistent SAPA Main leaderboard page');
        }
        for (const row of pageRows) {
            const ranking = row?.ParticipantPoints;
            const id = participantId(row?.Participant?.Id);
            const providerId = row && rankedinLeaderboardPlayerId(row);
            const previous = rows.at(-1);
            const points = ranking?.Points;
            const rank = row?.Standing;
            const requiredRank = previous && previous.ParticipantPoints.Points === points ? previous.Standing : rows.length + 1;
            if (!id || participantIds.has(id)
                || (ranking?.RankingParticipantId != null && participantId(ranking.RankingParticipantId) !== id)
                || (row.RankedinId != null && (!providerId || normalizeRankedinPlayerId(row.RankedinId) !== providerId))
                || (providerId && providerIds.has(providerId))
                || (ranking?.AgeGroup != null && Number(ranking.AgeGroup) !== ageGroup)
                || typeof points !== 'number' || !Number.isFinite(points) || points < 0
                || (previous && points > previous.ParticipantPoints.Points) || rank !== requiredRank) {
                throw new Error('Invalid SAPA Main leaderboard identity or standings');
            }
            const rowEdition = rankingDate(ranking.RankingDate);
            if (edition && rowEdition && edition !== rowEdition) {
                throw new Error('SAPA Main ranking edition changed between pages');
            }
            edition ??= rowEdition;
            participantIds.add(id);
            if (providerId) providerIds.add(providerId);
            rows.push({ ...row, RankedinId: providerId ?? null, Participant: { ...row.Participant, Id: id } });
            rawRows.push(row);
        }
        if (rows.length === total) break;
        url.searchParams.set('skip', String(rows.length));
        const response = await fetchImpl(url.href, { signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw new Error(`SAPA Main leaderboard returned ${response.status}`);
        page = await response.json();
    }

    url.searchParams.set('skip', '0');
    url.searchParams.set('take', String(maximumBoardSize));
    const payload = { Complete: true, TotalCount: total, Edition: edition, Payload: rows };
    const { error } = await client.from('rankedin_cache')
        .upsert({ url: url.href, payload, updated_at: new Date().toISOString() }, { onConflict: 'url' });
    if (error) throw error;
    return rawRows;
}
