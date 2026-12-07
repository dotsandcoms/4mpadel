import { calendarParticipationId } from '../../mobile/src/lib/calendar-participation.ts';
import { readArchivedPlayerParticipation } from '../../mobile/src/lib/player-participation-archive.ts';
import { providerTournamentFixtureId } from '../../mobile/src/lib/player-upcoming-fixtures.ts';
import { excludeProviderTournaments, providerParticipationTournamentId, rankedinTournamentReference, readTournamentHandovers } from '../../mobile/src/lib/tournament-handovers.ts';
import { archivedParticipationEvents } from './playerParticipationArchive.js';
import { readArchivedRankedinPublication } from './rankedinEventPublication.js';
import { normalizeRankedinMatchScore } from './rankedinMatchScore.js';

const HISTORY_EVENTS_LIMIT = 5;
const ARCHIVE_CONCURRENCY = 3;
const ARCHIVE_CALENDAR_BATCH_SIZE = 20;
const MATCH_CACHE_MS = 5 * 60 * 1000;

// Player history also arrives in DD/MM/YYYY form, which Date.parse interprets as US dates.
function matchDate(value) {
    const raw = String(value ?? '').trim();
    const local = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    const date = local ? new Date(Number(local[3]), Number(local[2]) - 1, Number(local[1]),
        Number(local[4] || 0), Number(local[5] || 0), Number(local[6] || 0)) : new Date(raw);
    return Number.isFinite(date.getTime()) && date.getFullYear() > 1 ? date : null;
}

function matchTime(match) {
    return (matchDate(match.Info?.Date) ?? matchDate(match.Info?.EventStartDate))?.getTime() ?? 0;
}

function sortedMatches(matches, history) {
    if (history) return [...matches].sort((a, b) => matchTime(b) - matchTime(a));
    const now = Date.now();
    return matches.filter(match => matchTime(match) >= now).sort((a, b) => matchTime(a) - matchTime(b));
}

const publicMatch = row => typeof row?.Info?.EventName === 'string'
    && Boolean(row.Info.EventName.trim()) && row.Info.EventName !== 'EventName';

async function readHistoricalEvents(events, read, signal) {
    const rows = Array(events.length).fill(null);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(ARCHIVE_CONCURRENCY, events.length) }, async () => {
        while (!signal?.aborted && next < events.length) {
            const index = next++;
            rows[index] = await read(events[index]).catch(() => null);
        }
    }));
    return rows;
}

async function linkedArchivedEvents(client, events, signal) {
    const ids = [...new Set(events.flatMap(event => providerParticipationTournamentId(event) ?? []))];
    const linked = new Map();
    for (let offset = 0; offset < ids.length && !signal?.aborted; offset += ARCHIVE_CALENDAR_BATCH_SIZE) {
        const batch = ids.slice(offset, offset + ARCHIVE_CALENDAR_BATCH_SIZE);
        const query = client.from('calendar')
            .select('id:id::text,rankedin_id,rankedin_url,is_league,is_visible,event_status,registration_access,sanction_status,start_date,end_date')
            .or([`rankedin_id.in.(${batch.join(',')})`, ...batch.map(id => `rankedin_url.ilike.*/tournament/${id}*`)].join(','));
        const { data, error } = await Promise.resolve(signal && query.abortSignal ? query.abortSignal(signal) : query)
            .catch(() => ({ error: true }));
        if (error || signal?.aborted) continue;
        for (const event of data ?? []) {
            if (event.is_league === true || event.is_visible === false || event.event_status === 'cancelled'
                || (event.registration_access && event.registration_access !== 'public')
                || (event.sanction_status && event.sanction_status !== 'approved')) continue;
            const id = rankedinTournamentReference(event.rankedin_id, event.rankedin_url, true);
            if (batch.includes(id) && calendarParticipationId(event.id)) linked.set(id, linked.has(id) ? null : event);
        }
    }
    return linked;
}

function matchWinner(fixture) {
    const { Challenger, Challenged, MatchResult } = fixture;
    const score = MatchResult.Score;
    const winner = calendarParticipationId(MatchResult.WinnerParticipantId ?? score?.WinnerParticipantId);
    if (winner) {
        const sideWon = side => [side?.Id, side?.EventParticipantId, side?.Player1Id].some(id => calendarParticipationId(id) === winner);
        if (sideWon(Challenger) !== sideWon(Challenged)) return sideWon(Challenger);
    }
    if (typeof score?.IsFirstParticipantWinner === 'boolean') return score.IsFirstParticipantWinner;
    const first = score?.FirstParticipantScore == null ? NaN : Number(score.FirstParticipantScore);
    const second = score?.SecondParticipantScore == null ? NaN : Number(score.SecondParticipantScore);
    if (Number.isFinite(first) && Number.isFinite(second) && first !== second) return first > second;
    return typeof MatchResult.IsFirstParticipantWinner === 'boolean' ? MatchResult.IsFirstParticipantWinner : undefined;
}

function playerResults(fixtures, event, playerId, verified) {
    const tournamentId = providerParticipationTournamentId(event);
    const includesPlayer = side => [side?.Player1Id, side?.Player2Id].some(id => calendarParticipationId(id) === playerId);
    return fixtures.flatMap(fixture => {
        if (fixture?.MatchResult?.IsPlayed !== true || fixture.ShowResult === false) return [];
        const id = calendarParticipationId(fixture.Id);
        const first = includesPlayer(fixture.Challenger);
        if (first === includesPlayer(fixture.Challenged)) return [];
        const score = normalizeRankedinMatchScore(fixture.MatchResult.Score);
        if (verified && (!id || fixture.Cancellation || fixture.MatchResult.HasCancellation || !score.Score.length
            || score.Score.some(set => ![set.Score1, set.Score2].every(value => Number.isSafeInteger(value) && value >= 0)))) return [];
        const won = matchWinner(fixture);
        const date = matchDate(fixture.Date) ?? matchDate(event.start_date);
        const dayLabel = date ? [date.getDate(), date.getMonth() + 1, date.getFullYear()].map(value => String(value).padStart(2, '0')).join('/') : '';
        const timeLabel = date ? [date.getHours(), date.getMinutes()].map(value => String(value).padStart(2, '0')).join(':') : '';
        return [{
            ...(id && { ChallengeId: id }),
            Info: {
                EventName: event.event_name, EventStartDate: event.start_date, EventUrl: event.providerUrl,
                ...(tournamentId && { TournamentId: tournamentId }),
                Date: date ? `${dayLabel} ${timeLabel}` : '', Court: fixture.Court, Location: null, Venue: null,
                Challenger: { Name: fixture.Challenger?.Name, Id: fixture.Challenger?.Player1Id, IsWinner: won },
                Challenger1: { Name: fixture.Challenger?.Player2Name, Id: fixture.Challenger?.Player2Id },
                Challenged: { Name: fixture.Challenged?.Name, Id: fixture.Challenged?.Player1Id, IsWinner: won === undefined ? undefined : !won },
                Challenged1: { Name: fixture.Challenged?.Player2Name, Id: fixture.Challenged?.Player2Id },
                IsWinner: won === undefined ? undefined : first ? won : !won,
            },
            Score: score,
        }];
    });
}

function tournamentFixtures(payload) {
    if (Array.isArray(payload)) return payload.flatMap(tournamentFixtures);
    if (Array.isArray(payload?.Matches)) return payload.Matches;
    return Array.isArray(payload?.Matches?.Matches) ? payload.Matches.Matches : [];
}

async function liveTournamentResults({ event, apiBase, fetchWithCache, playerId, signal, tournamentOnly }) {
    if (signal?.aborted || (tournamentOnly && event.providerType !== 4)) return [];
    const id = calendarParticipationId(event.id);
    if (!id) return [];
    const teamChallenge = id === '68674' || event.event_name?.toLowerCase().includes('north vs south');
    const url = teamChallenge
        ? `${apiBase}/tournament/GetTournamentTeamsMatchesAsync?tournamentId=${id}&challengeId=6404918&language=en`
        : `${apiBase}/tournament/GetMatchesSectionAsync?Id=${id}&LanguageCode=en&IsReadonly=true`;
    const payload = await fetchWithCache(url, { signal }).catch(() => null);
    return signal?.aborted ? [] : playerResults(tournamentFixtures(payload), event, playerId, false);
}

async function verifiedTournamentResults({ client, events, playerId, verifiedIdentity, signal, verifiedParticipation = false }) {
    if (signal?.aborted || !Array.isArray(events)) return { matches: [], missing: [] };
    const elapsed = events.filter(event => matchDate(event?.start_date)?.getTime() < Date.now());
    const ids = elapsed.flatMap(event => providerParticipationTournamentId(event) ?? []);
    const handovers = verifiedParticipation ? undefined : await readTournamentHandovers(client, ids, signal);
    if (signal?.aborted) return { matches: [], missing: [] };
    const ordered = excludeProviderTournaments(elapsed, handovers, providerParticipationTournamentId)
        .sort((a, b) => matchDate(b.start_date) - matchDate(a.start_date));
    const selected = verifiedParticipation ? ordered : ordered.slice(0, HISTORY_EVENTS_LIMIT);
    const needCalendar = verifiedParticipation ? selected.filter(event => !event.calendarId) : selected;
    const archives = verifiedIdentity ? await linkedArchivedEvents(client, needCalendar, signal).catch(() => new Map()) : new Map();
    const rows = await readHistoricalEvents(selected, async event => {
        const tournamentId = providerParticipationTournamentId(event);
        const calendar = verifiedParticipation && event.calendarId && tournamentId
            ? { id: event.calendarId } : archives.get(tournamentId);
        if (!calendar) return null;
        const publication = await readArchivedRankedinPublication(client, calendar, tournamentId, 'matches');
        if (signal?.aborted || publication?.stale !== false) return null;
        const matches = playerResults(publication.payload, event, playerId, true);
        return verifiedParticipation || matches.length ? matches : null;
    }, signal);
    return { matches: rows.flatMap(matches => matches ?? []), missing: selected.filter((_, i) => rows[i] === null) };
}

async function directPlayerMatches({ apiBase, fetchWithCache, getAnonymousToken, playerId, history, take, signal }) {
    const token = await getAnonymousToken();
    if (signal?.aborted) return [];
    const url = `${apiBase}/player/GetPlayerMatchesAsync?playerid=${playerId}&takehistory=${history}&skip=0&take=${take}&language=en`;
    const headers = { Accept: 'application/json', ...(token && { 'x-anonymous-token': token }) };
    const response = await fetchWithCache(url, { signal, headers }, MATCH_CACHE_MS);
    return Array.isArray(response?.Payload) ? response.Payload.filter(publicMatch) : [];
}

const mergeMatchHistory = (verified, supplemental) => {
    const ids = new Set(verified.flatMap(match => calendarParticipationId(match.ChallengeId) ?? []));
    return [...verified, ...supplemental.filter(match => !ids.has(calendarParticipationId(match.ChallengeId)))];
};

async function liveResultsFor(events, options) {
    const results = await readHistoricalEvents(events, event => liveTournamentResults({ ...options, event }), options.signal);
    return results.flatMap(matches => matches ?? []);
}

function uncoveredProviderMatches(matches, tournamentIds) {
    return matches.filter(match => {
        const id = providerTournamentFixtureId(match);
        if (id) return tournamentIds.has(id);
        // Keep legacy records without a tournament reference, including team
        // and club history, but never use a conflicting tournament reference.
        return match.Info?.TournamentId == null
            && ![match.Info?.EventUrl, match.EventUrl].some(url => rankedinTournamentReference(null, url));
    });
}

export async function loadRankedinPlayerMatches({ client, apiBase, fetchWithCache, getAnonymousToken, getPlayerEvents, rankedinId, localPlayerId, history, take, signal }) {
    let cached = [];
    let cacheFresh = false;
    try {
        const query = client.from('player_matches').select('*').eq('rankedin_id', rankedinId).maybeSingle();
        const { data: row } = await (signal && query.abortSignal ? query.abortSignal(signal) : query);
        const timestamp = history ? row?.past_matches_updated_at : row?.upcoming_matches_updated_at;
        const payload = history ? row?.past_matches : row?.upcoming_matches;
        cached = Array.isArray(payload) ? payload.filter(publicMatch) : [];
        cacheFresh = cached.length > 0 && Date.now() - Date.parse(timestamp || row.updated_at) < MATCH_CACHE_MS;
    } catch { /* Older clients can continue without the shared match cache. */ }
    if (signal?.aborted) return [];

    try {
        const options = { client, apiBase, fetchWithCache, getAnonymousToken, history, take, signal };
        const participation = history && await readArchivedPlayerParticipation(client, localPlayerId, rankedinId, signal);
        if (signal?.aborted) return [];
        if (participation) {
            const player = { ...options, playerId: participation.providerPlayerId };
            const archived = await verifiedTournamentResults({ ...player, events: archivedParticipationEvents(participation),
                verifiedIdentity: true, verifiedParticipation: true });
            if (signal?.aborted) return [];
            if (!archived.missing.length) return sortedMatches(archived.matches, true);
            const uncovered = new Set(archived.missing.flatMap(event => providerParticipationTournamentId(event) ?? []));
            const direct = uncoveredProviderMatches(cacheFresh ? cached : await directPlayerMatches(player).catch(() => []), uncovered);
            if (signal?.aborted) return [];
            const directIds = new Set(direct.map(providerTournamentFixtureId).filter(Boolean));
            const remaining = archived.missing.filter(event => !directIds.has(providerParticipationTournamentId(event)));
            const live = await liveResultsFor(remaining, { ...player, tournamentOnly: true });
            if (signal?.aborted) return [];
            const supplemental = mergeMatchHistory(direct, live);
            return sortedMatches(mergeMatchHistory(archived.matches,
                supplemental.length ? supplemental : uncoveredProviderMatches(cached, uncovered)), true);
        }

        if (cacheFresh) return sortedMatches(cached, history);
        const profile = await fetchWithCache(`${apiBase}/player/playerprofileinfoasync?rankedinId=${encodeURIComponent(rankedinId)}&language=en`, { signal });
        const playerId = calendarParticipationId(profile?.Id || profile?.Header?.PlayerId);
        if (!playerId) throw new Error('Could not extract the RankedIn player ID.');
        const matches = await directPlayerMatches({ ...options, playerId }).catch(error => {
            if (!history) throw error;
            return [];
        });
        if (signal?.aborted) return [];
        if (!history || matches.length) return sortedMatches(matches, history);

        const requestedId = rankedinId.trim().toUpperCase();
        const claimedId = String(profile.Header?.RankedinId ?? '').trim().toUpperCase();
        const headerId = profile.Header?.PlayerId;
        const verifiedIdentity = !profile.IsFake && /^R\d{9}$/.test(requestedId) && claimedId === requestedId
            && (headerId == null || calendarParticipationId(headerId) === playerId);
        const events = await getPlayerEvents(rankedinId, signal);
        const archived = await verifiedTournamentResults({ ...options, events, playerId, verifiedIdentity });
        const live = await liveResultsFor(archived.missing, { ...options, playerId });
        const results = [...archived.matches, ...live];
        return signal?.aborted ? [] : sortedMatches(results.length ? results : cached, true);
    } catch (error) {
        if (signal?.aborted) return [];
        if (history && cached.length) return sortedMatches(cached, true);
        throw error;
    }
}
