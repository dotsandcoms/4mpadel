import { randomUUID } from 'node:crypto';
import { label, numericId, playerId, record, SourceIssue } from './rankedin-history-source.mjs';

const sides = ['Challenger', 'Challenger1', 'Challenged', 'Challenged1'];
const maxMatches = 10000;
const publicText = (value, max = 250) => {
    const text = label(value);
    return text && text.length <= max ? text : undefined;
};

function dateStamp(value) {
    const date = publicText(value, 48);
    if (!date) return NaN;
    const local = date.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (local) {
        const [, day, month, year, hour = '00', minute = '00', second = '00'] = local;
        const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
        if (!Number.isFinite(+calendar) || calendar.getUTCFullYear() <= 1
            || calendar.toISOString().slice(0, 10) !== `${year}-${month}-${day}`) return NaN;
        return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}+02:00`);
    }
    if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(date)) return NaN;
    const calendar = new Date(date.slice(0, 10) + 'T00:00:00Z');
    if (!Number.isFinite(+calendar) || calendar.getUTCFullYear() <= 1
        || calendar.toISOString().slice(0, 10) !== date.slice(0, 10)) return NaN;
    if (date.length === 10) return Date.parse(date + 'T00:00:00+02:00');
    return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(date) ? date : date + '+02:00');
}

function publishedSide(raw) {
    const Name = publicText(raw?.Name);
    if (!Name || /^(bye|tbd|pending)$/i.test(Name)) return null;
    const routeId = label(raw.PlayerUrl)?.match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i)?.[1];
    const RankedinId = playerId(raw.RankedinId) ?? playerId(routeId);
    const country = publicText(raw.CountryShort, 2);
    return { Name, ...(RankedinId && { RankedinId }), ...(/^[a-z]{2}$/i.test(country ?? '') && { CountryShort: country.toUpperCase() }),
        ...(typeof raw.IsWinner === 'boolean' && { IsWinner: raw.IsWinner }) };
}

function publishedMatch(item, owner, internalId, now) {
    const info = item?.Info;
    const EventName = publicText(info?.EventName);
    const Date = publicText(info?.Date, 48);
    const occurredAt = dateStamp(Date);
    const ChallengeId = numericId(item?.ChallengeId);
    const MatchId = numericId(item?.MatchId);
    if (!EventName || /^eventname$/i.test(EventName) || !Number.isFinite(occurredAt) || occurredAt >= now
        || (!ChallengeId && !MatchId) || item.ShowResult === false || info.ShowResult === false
        || item.IsPublished === false || info.IsPublished === false
        || item.IsPlayed === false || info.IsPlayed === false) return null;

    const players = sides.map(key => publishedSide(info[key]));
    if (!players[0] || !players[2]) return null;
    const owners = players.flatMap((side, index) => {
        if (!side) return [];
        const same = side.RankedinId ? side.RankedinId === owner : numericId(info[sides[index]].PlayerId) === internalId;
        return same ? [index] : [];
    });
    if (owners.length !== 1) return null;
    players[owners[0]].RankedinId = owner;
    const wonFirst = players.slice(0, 2).some(side => side?.IsWinner === true);
    const wonSecond = players.slice(2).some(side => side?.IsWinner === true);
    if (wonFirst && wonSecond) return null;
    const proven = wonFirst || wonSecond ? owners[0] < 2 ? wonFirst : wonSecond : undefined;
    const reported = typeof info.IsWinner === 'boolean' ? info.IsWinner : undefined;
    if (reported !== undefined && proven !== undefined && reported !== proven) return null;
    const IsWinner = proven ?? reported;
    const rawSets = item.Score?.Score;
    if (rawSets != null && (!Array.isArray(rawSets) || rawSets.some(set =>
        ![set?.Score1, set?.Score2].every(points => Number.isSafeInteger(points) && points >= 0)))) return null;
    if (!rawSets?.length && IsWinner === undefined) return null;

    const Info = { EventName, Date };
    sides.forEach((key, index) => { if (players[index]) Info[key] = players[index]; });
    for (const key of ['Court', 'Location', 'Venue']) {
        const value = publicText(info[key]);
        if (value) Info[key] = value;
    }
    if (IsWinner !== undefined) Info.IsWinner = IsWinner;
    const projected = { ...(ChallengeId && { ChallengeId }), ...(MatchId && { MatchId }), Info };
    if (rawSets?.length) projected.Score = {
        Score: rawSets.map(({ Score1, Score2 }) => ({ Score1, Score2 })),
        IsSummary: item.Score.IsSummary === true,
    };
    return projected;
}

function sourceCareer(stats) {
    const format = /^([0-9]+)\s*-\s*([0-9]+)$/;
    const doubles = format.exec(label(stats?.CareerWinLossDoubles) ?? '');
    const singles = format.exec(label(stats?.CareerWinLossSingles) ?? '');
    if (!doubles || !singles) return undefined;
    const wins = Number(doubles[1]) + Number(singles[1]);
    const losses = Number(doubles[2]) + Number(singles[2]);
    const played = wins + losses;
    return Number.isSafeInteger(played) ? { played, wins, losses } : undefined;
}

function collect(task, response, rows, owner, internalId, now) {
    const skip = task.cursor?.skip ?? 0;
    const saved = skip ? task.cursor?.publication : { total: null, matches: [] };
    if (!Array.isArray(saved?.matches) || saved.matches.length !== skip || task.cursor?.issue) return null;
    const reportedTotal = response.TotalCount ?? response.totalCount;
    const hasMore = response.HasMore ?? response.hasMore;
    if (reportedTotal != null && (!Number.isSafeInteger(reportedTotal) || reportedTotal < 0)) return null;
    if (reportedTotal != null && saved.total != null && reportedTotal !== saved.total) return null;
    const total = reportedTotal ?? saved.total;
    const end = skip + rows.length;
    if (end > maxMatches || total > maxMatches || (total != null && end > total)) return null;
    if (total == null && typeof hasMore !== 'boolean') return null;
    if (hasMore != null && (typeof hasMore !== 'boolean' || total != null && hasMore !== (end < total))) return null;
    const matches = [...saved.matches, ...rows.map(row => publishedMatch(row, owner, internalId, now))];
    const seen = new Set();
    for (const match of matches) {
        if (!match) return null;
        const keys = [match.ChallengeId && 'c:' + match.ChallengeId, match.MatchId && 'm:' + match.MatchId].filter(Boolean);
        if (keys.some(key => seen.has(key))) return null;
        keys.forEach(key => seen.add(key));
    }
    return { total, matches };
}

export async function addPlayerMatchPublication(task, source, response, rows, result) {
    const owner = playerId(task.args.player_id);
    const internalId = numericId(task.args.internal_id);
    if (!owner || !internalId || result.issue) return result;
    const now = Date.now();
    const captured = collect(task, response, rows, owner, internalId, now);
    if (!captured) return result;
    if (result.state === 'page') return { ...result, cursor: { ...result.cursor, publication: captured } };
    if (result.state !== 'done' || captured.total === null || captured.matches.length !== captured.total) return result;

    let profile;
    try {
        profile = await source.get('player/playerprofileinfoasync', { rankedinId: owner, language: 'en' });
    } catch (error) {
        if (!(error instanceof SourceIssue) || error.code === 'rate_limited' || error.code === 'batch_deadline') throw error;
        return result;
    }
    if (profile?.IsFake || numericId(profile?.Id ?? profile?.Header?.PlayerId) !== internalId
        || playerId(profile?.Header?.RankedinId) !== owner) return result;
    const career = sourceCareer(profile?.Statistics);
    if ((career && career.played > captured.total) || (captured.total === 0 && career?.played !== 0)) return result;
    const verifiedCareer = career?.played === captured.total && captured.matches.every(match => typeof match.Info.IsWinner === 'boolean')
        && captured.matches.filter(match => match.Info.IsWinner).length === career.wins;
    captured.matches.sort((a, b) => dateStamp(b.Info.Date) - dateStamp(a.Info.Date));
    const snapshot = record('player', `published-player-matches:${owner}:${internalId}`, { publication: {
        version: 1, snapshotId: randomUUID(), providerId: owner, internalId,
        coverage: 'complete-provider-feed', capturedAt: new Date(now).toISOString(), ...captured,
        ...(verifiedCareer && { career }),
    } });
    return { ...result, records: [...result.records, snapshot] };
}
