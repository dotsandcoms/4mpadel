import { resolveSapaMainRanking } from '../../mobile/src/lib/sapa-main-ranking.ts';
import {
    isSapaRankingDate, readSapaMainRankingPlayer, SapaMainRankingRpcUnavailable,
} from '../../mobile/src/lib/sapa-main-ranking-edition.ts';
import { rankedinLeaderboardCacheKey } from './rankedinLeaderboardCache.js';
import { rankingRowKey, resolvePlayerRanking } from './playerRankingSelection.js';

const providerId = value => typeof value === 'string' && /^r\d+$/i.test(value.trim()) ? value.trim().toUpperCase() : '';
const participantId = value => /^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : '';
const finiteNumber = value => {
    if ((typeof value !== 'number' && typeof value !== 'string') || !String(value).trim()) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

export async function readSavedSapaMovement(client, player) {
    const main = resolveSapaMainRanking(player);
    const playerId = providerId(player?.rankedin_id);
    const participant = participantId(main?.row.ranking_participant_id);
    const edition = main?.row.ranking_date;
    if (!playerId || !participant || typeof edition !== 'string' || !isSapaRankingDate(edition.slice(0, 10))
        || !Number.isFinite(Date.parse(edition))
        || main.rank == null || main.points == null || finiteNumber(player.rank_label) !== main.rank
        || finiteNumber(player.points) !== main.points) return null;

    const [type, age] = main.gender === 'women' ? [4, 83] : [3, 82];
    if (Number(main.row.ranking_id) !== 15809 || Number(main.row.ranking_type) !== type || Number(main.row.age_group_id) !== age) return null;
    if (player.preferred_ranking || player.active_ranking_label) {
        const active = resolvePlayerRanking(player);
        if (active.fallback || active.key !== rankingRowKey(main.row)) return null;
    }

    try {
        const row = await readSapaMainRankingPlayer(client, main.gender, edition.slice(0, 10), playerId, participant);
        return row && row.rank === main.rank && Math.round(row.points) === Math.round(main.points) ? row.change : null;
    } catch (error) {
        if (!(error instanceof SapaMainRankingRpcUnavailable)) return null;
    }

    const url = `https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=${type}&ageGroup=${age}&weekFromNow=0&language=en&skip=0&take=1000`;
    try {
        const { data, error } = await client.from('rankedin_cache').select('payload')
            .eq('url', rankedinLeaderboardCacheKey(url)).maybeSingle();
        if (error || !Array.isArray(data?.payload?.Payload)) return null;
        const matches = data.payload.Payload.filter(row => providerId(row?.RankedinId) === playerId);
        if (matches.length !== 1) return null;
        const [row] = matches;
        const cached = row.ParticipantPoints;
        const reportedParticipants = [row.Participant?.Id, cached?.RankingParticipantId].filter(value => value != null);
        const points = finiteNumber(cached?.Points);
        if (!reportedParticipants.length || reportedParticipants.some(value => participantId(value) !== participant)
            || (cached?.RankingId != null && Number(cached.RankingId) !== 15809)
            || (cached?.AgeGroup != null && Number(cached.AgeGroup) !== age)
            || cached?.RankingDate !== edition || finiteNumber(row.Standing) !== main.rank
            || points == null || Math.round(points) !== Math.round(main.points)) return null;
        const movement = finiteNumber(row.StandingDiff);
        return Number.isSafeInteger(movement) ? movement : null;
    } catch {
        return null;
    }
}
