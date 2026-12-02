import { eventReference, label, numericId, pageParameters, playerId, record, SourceIssue } from './rankedin-history-source.mjs';

const LIMIT = 10_000;
const ROUTE = 'ranking/getparticipantpointsdetailsasync';

function calendarDay(value) {
    if (typeof value !== 'string') return null;
    const local = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const day = local ? `${local[3]}-${local[2]}-${local[1]}`
        : value.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.0+)?Z?)?$/)?.[1];
    if (!day || day.startsWith('0000')) return null;
    const timestamp = Date.parse(day + 'T00:00:00Z');
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day ? day : null;
}

function sourcePoints(value) {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))) return null;
    const points = Number(value);
    return Number.isFinite(points) && points >= 0 ? points : null;
}

function pointResult(raw) {
    const point = raw?.EventPoint;
    const date = calendarDay(point?.Date);
    const eventName = label(point?.EventName);
    const name = label(raw?.EventName) ?? label(eventName?.split('|')[0]);
    const division = label(eventName?.split('| Class:')[1]) ?? '';
    const place = typeof point?.Standing === 'string' || Number.isSafeInteger(point?.Standing)
        ? String(point.Standing).trim() : '';
    const points = sourcePoints(point?.Points);
    const event = eventReference(raw?.EventUrl);
    const eventType = point?.EventType;
    if (!date || !name || [...name].length > 300 || [...division].length > 300 || [...place].length > 50
        || points === null || ![2, 3, 4].includes(eventType)
        || typeof point?.IsInCalculation !== 'boolean') return null;
    return {
        counted: point.IsInCalculation,
        row: { date, name, class: division, place, event_type: eventType === 4 ? 'tournament' : 'team league',
            points, ...(event?.id && { eventId: event.id }) },
    };
}

function projectPage(task, response, skip, take) {
    const owner = playerId(task.args.player_id ?? task.args.provider_id);
    const participantId = numericId(task.args.participant_id);
    const ageGroup = Number(task.args.age_group);
    const player = response?.ParticipantWithPoints;
    const participant = player?.Participant;
    const totals = player?.ParticipantPoints;
    const linked = playerId(label(player?.ParticipantUrl)?.match(
        /^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i
    )?.[1]);
    const organisationId = numericId(participant?.OrganisationRankingId);
    const rankingType = participant?.MatchTypeId;
    const edition = calendarDay(totals?.RankingDate);
    const rank = totals?.Standing;
    const points = sourcePoints(totals?.Points);
    const envelope = player?.EventPoints;
    const total = envelope?.TotalCount;
    if (!owner || owner !== linked || !participantId || numericId(participant?.Id) !== participantId
        || numericId(totals?.RankingParticipantId) !== participantId || !organisationId
        || (task.args.ranking_id && numericId(task.args.ranking_id) !== organisationId)
        || !Number.isSafeInteger(ageGroup) || ageGroup < 1 || totals?.AgeGroup !== ageGroup
        || !Number.isSafeInteger(rankingType) || rankingType < 1
        || response.WeekFromNow !== 0 || !edition || !Number.isSafeInteger(rank) || rank < 1 || points === null
        || (task.args.edition && (task.args.edition !== edition || task.args.rank !== rank || task.args.points !== points))
        || !Number.isSafeInteger(total) || total < skip || total > LIMIT
        || !Array.isArray(envelope.Payload) || envelope.Payload.length !== Math.min(take, total - skip)) return null;
    const entries = envelope.Payload.map(pointResult);
    if (entries.some(entry => entry === null)) return null;
    return { scope: { providerId: owner, participantId, organisationId, ageGroup, rankingType, edition, rank, points }, total, entries };
}

function sameScope(left, right) {
    return left && right && JSON.stringify(left) === JSON.stringify(right);
}

function rowKey({ date, name, class: division, place, event_type, points, eventId }) {
    return JSON.stringify([date, name, division, place, event_type, points, eventId ?? null]);
}

function reconciles(best, all, points) {
    const counted = all.filter(entry => entry.counted).map(entry => rowKey(entry.row)).sort();
    const selected = best.map(entry => rowKey(entry.row)).sort();
    const sum = best.reduce((total, entry) => total + entry.row.points, 0);
    return best.every(entry => entry.counted) && counted.length === selected.length
        && new Set(all.map(entry => rowKey(entry.row))).size === all.length
        && selected.every((key, index) => key === counted[index])
        && Math.abs(sum - points) <= Math.max(points, 1) * 1e-9;
}

export async function addPlayerPointsPublication(task, source, response, result) {
    if (result.issue) return result;
    const { skip, take } = pageParameters(task);
    const page = projectPage(task, response, skip, take);
    const unverified = { ...result, state: 'gap', issue: 'player_points_publication_unverified',
        nextSeconds: task.args.edition ? 3600 : result.nextSeconds, cursor: {} };
    if (!page) return task.args.edition ? unverified : result;
    const previous = skip ? task.cursor?.pointsPublication : null;
    if (skip && (!Array.isArray(previous?.entries) || previous.entries.length !== skip
        || previous.total !== page.total || !sameScope(previous.scope, page.scope))) return task.args.edition ? unverified : result;
    const all = [...(previous?.entries ?? []), ...page.entries];
    if (result.state === 'page') {
        return { ...result, cursor: { ...result.cursor, pointsPublication: { scope: page.scope, total: page.total, entries: all } } };
    }
    if (result.state !== 'done' || all.length !== page.total) return result;

    const best = [];
    let bestCount;
    for (let offset = 0; bestCount === undefined || offset < bestCount; offset += take) {
        let response;
        try {
            response = await source.get(ROUTE, {
                id: page.scope.participantId, agegroup: page.scope.ageGroup, weekfromnow: 0,
                showAll: false, language: 'en', skip: offset, take,
            });
        } catch (error) {
            if (!(error instanceof SourceIssue) || ['rate_limited', 'batch_deadline'].includes(error.code)) throw error;
            return unverified;
        }
        const counted = projectPage(task, response, offset, take);
        if (!counted || !sameScope(counted.scope, page.scope) || counted.total > page.total
            || (bestCount !== undefined && counted.total !== bestCount)) {
            return unverified;
        }
        bestCount = counted.total;
        best.push(...counted.entries);
    }
    if (!reconciles(best, all, page.scope.points)) return unverified;

    const { providerId, participantId, ageGroup, edition } = page.scope;
    const key = `published-player-points:${providerId}:${participantId}:${ageGroup}:${edition}`;
    const publication = { version: 1, coverage: 'complete-provider-feed', ...page.scope,
        bestCount, allCount: page.total, best8: best.map(entry => entry.row), allResults: all.map(entry => entry.row) };
    return { ...result, records: [...result.records, record('ranking', key, { player_ids: [providerId], publication })] };
}
