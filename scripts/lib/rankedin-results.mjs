import { sapaCountedLimit, sapaRankingPolicy } from '../../src/utils/sapaRankingPolicy.js';
import { eventReference } from './rankedin-history-source.mjs';

const isSapaMain = ({ orgId, age, type }) =>
    orgId === 15809 && ((type === 3 && age === 82) || (type === 4 && age === 83));

// Never trim an official breakdown while retaining a rank based on a different
// points total. Leave the last good snapshot in place if the feed disagrees.
export function verifySapaCountedResults(ranking, edition, details, points) {
    if (!isSapaMain(ranking)) return;
    const limit = sapaCountedLimit(edition);
    if (details.length > limit) throw new Error(`SAPA Main exceeds the best ${limit} result limit`);
    if (points != null && Math.round(details.reduce((sum, row) => sum + Number(row.points), 0)) !== Number(points)) {
        throw new Error('SAPA Main counted results do not match the published points total');
    }
}

export function pointsDetailsUrl(participant, age, all = false, skip = 0) {
    if (!/^[1-9]\d*$/.test(String(participant)) || !Number.isInteger(Number(age)) || Number(age) <= 0) throw new Error('Missing ranking participant identity');
    return `https://api.rankedin.com/v1/ranking/getparticipantpointsdetailsasync?id=${participant}&agegroup=${age}&weekfromnow=0&showAll=${all}&language=en&skip=${skip}&take=100`;
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function fetchPointsPage(url, fetchImpl, wait) {
    for (let attempt = 1; ; attempt++) {
        try {
            // Each attempt needs its own timeout, including reading the body.
            const response = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });
            if (!response.ok) {
                const error = new Error(`Points service returned ${response.status}`);
                error.status = response.status;
                throw error;
            }
            return await response.json();
        } catch (error) {
            const retryable = error.name === 'TimeoutError' || error.name === 'AbortError'
                || error instanceof TypeError || error.status === 408 || error.status === 429
                || (error.status >= 500 && error.status < 600);
            if (!retryable || attempt >= 3) throw error;
            await wait(1000 * 2 ** (attempt - 1));
        }
    }
}

// Check the full ranking window, keeping the provider's order
// and choice of equal scores. From 2027 each event can occupy only one slot.
function checkedSelection(events, edition) {
    const { limit, distinctEvents } = sapaRankingPolicy(edition);
    const best = new Map();
    const included = new Set();
    const selected = events.filter(({ EventPoint: point, EventUrl }, index) => {
        const score = Number(point?.Points);
        if (!Number.isFinite(score) || typeof point?.IsInCalculation !== 'boolean') {
            throw new Error('Malformed SAPA Main result');
        }
        const key = distinctEvents ? eventReference(EventUrl)?.key : index;
        if (key == null && (score > 0 || point.IsInCalculation)) throw new Error('Missing SAPA Main event ID');
        best.set(key, Math.max(best.get(key) ?? 0, score));
        if (!point.IsInCalculation) return false;
        if (included.has(key)) throw new Error('SAPA Main counts the same event twice');
        included.add(key);
        return true;
    });
    const expected = [...best.values()].sort((a, b) => b - a).slice(0, limit);
    const actual = selected.map(row => Number(row.EventPoint.Points)).sort((a, b) => b - a);
    if (actual.length > limit || expected.some((score, i) => score !== (actual[i] ?? 0))) {
        throw new Error(`SAPA Main did not count the best ${limit} scores`);
    }
    return selected;
}

export async function fetchCountedResults(participant, ranking, fetchImpl = fetch, wait = sleep) {
    const all = isSapaMain(ranking);
    const events = [];
    for (let skip = 0; ; skip += 100) {
        const json = await fetchPointsPage(pointsDetailsUrl(participant, ranking.age, all, skip), fetchImpl, wait);
        const page = json?.ParticipantWithPoints?.EventPoints?.Payload;
        if (!Array.isArray(page)) throw new Error('Malformed points breakdown');
        events.push(...page);
        if (page.length < 100) break;
    }
    const counted = all ? checkedSelection(events, ranking.edition) : events;
    return counted.map(ep => ({
        date: ep.EventPoint?.Date || '',
        name: ep.EventName || ep.EventPoint?.EventName?.split('|')[0]?.trim() || '',
        class: ep.EventPoint?.EventName?.split('| Class:')[1]?.trim() || '',
        place: ep.EventPoint?.Standing || '',
        event_type: ep.EventPoint?.EventType === 4 ? 'tournament' : ep.EventPoint?.EventType === 3 ? 'Team league' : 'friendly',
        points: Number(ep.EventPoint?.Points || 0),
    }));
}

export function findResultRanking(rankings, { orgId, orgName, age, type, ageLabel }) {
    return (Array.isArray(rankings) ? rankings : []).find(row =>
        (Number(row.ranking_id) === orgId || row.org === orgName) &&
        (Number(row.age_group_id) === age || row.age_group === ageLabel) &&
        (row.ranking_type == null || Number(row.ranking_type) === type));
}

export function needsResultsRefresh(previous, hit, now = Date.now()) {
    const participant = hit.Participant?.Id || hit.ParticipantPoints?.RankingParticipantId;
    return !previous || String(previous.ranking_participant_id) !== String(participant) ||
        Number(previous.points) !== Math.round(Number(hit.ParticipantPoints?.Points || 0)) ||
        previous.ranking_date !== (hit.ParticipantPoints?.RankingDate || null) ||
        !Array.isArray(previous.details) ||
        !Number.isFinite(Date.parse(previous.results_synced_at || previous.synced_at)) ||
        now - Date.parse(previous.results_synced_at || previous.synced_at) >= 6 * 3600000;
}

export function mergeResultRanking(rankings, previous, snapshot) {
    const rows = Array.isArray(rankings) ? [...rankings] : [];
    const index = rows.indexOf(previous);
    if (index >= 0) rows[index] = snapshot;
    else rows.push(snapshot);
    return rows;
}
