import { readArchivedPlayerHistory } from '../../mobile/src/lib/player-match-archive.ts';
import { readPlayerCompletedMatches } from '../../mobile/src/lib/player-completed-matches.ts';
import { mergePlayerUpcomingFixtures, providerTournamentFixtureId, readPlayerUpcomingFixtures, readUpcomingFixtureHandovers } from '../../mobile/src/lib/player-upcoming-fixtures.ts';
import { excludeProviderTournaments, providerParticipationTournamentId, readTournamentHandovers } from '../../mobile/src/lib/tournament-handovers.ts';

const nativeFixtureDate = new Intl.DateTimeFormat('en-ZA', {
    timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const calendarIdPattern = /^[1-9]\d{0,18}$/;
const fixtureIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function nativePlayerFixtureHref(match) {
    const { NativeEventId: eventId, NativeFixtureId: fixtureId, NativeFixtureKind: kind } = match.Info || {};
    if (!calendarIdPattern.test(eventId) || !fixtureIdPattern.test(fixtureId)) return null;
    if (kind === 'tournament') return `/native-draws/${eventId}?tab=order-of-play&match=${fixtureId}`;
    if (kind === 'league') return `/calendar/${eventId}?tab=fixtures&match=${fixtureId}`;
    return null;
}

export function isNativePlayerFixture(match) {
    const info = match.Info;
    return Boolean(info?.NativeFixtureId && (info.NativeFixtureKind === 'tournament' || info.NativeFixtureKind === 'league'));
}

export function nativePlayerResultHref(match) {
    const { NativeEventId: eventId, NativeResultId: resultId } = match.Info || {};
    if (typeof eventId !== 'string' || !calendarIdPattern.test(eventId)
        || typeof resultId !== 'string' || !fixtureIdPattern.test(resultId)) return null;
    return `/native-draws/${eventId}?tab=results&match=${resultId}`;
}

export function profileFixtureDateLabel(match) {
    const date = match.Info?.Date;
    const time = Date.parse(date);
    return (isNativePlayerFixture(match) || nativePlayerResultHref(match)) && Number.isFinite(time) ? `${nativeFixtureDate.format(time)} SAST` : date;
}

export function profileFixtureStatusLabel(match) {
    if (!isNativePlayerFixture(match)) return 'Upcoming';
    if (match.Info.NativeFixtureStatus === 'live') return 'In progress';
    return Date.parse(match.Info.Date) < Date.now() ? 'Awaiting start' : 'Scheduled';
}

export function profileMatchOutcome(match, archived) {
    const info = match.Info || {};
    if (typeof info.IsWinner === 'boolean' || archived) return info.IsWinner;
    return info.Challenger?.IsWinner;
}

function nativeResultRow(result) {
    const [first, firstPartner] = result.teamOne;
    const [second, secondPartner] = result.teamTwo;
    const summarized = !result.sets.length && result.resultSummary !== null;
    const scores = summarized ? [result.resultSummary] : result.sets;
    return {
        MatchId: result.id,
        Info: {
            EventName: result.eventName, Date: result.playedAt,
            Challenger: { Name: first, IsWinner: result.winnerTeam === 1 },
            Challenged: { Name: second, IsWinner: result.winnerTeam === 2 },
            ...(firstPartner && { Challenger1: { Name: firstPartner } }),
            ...(secondPartner && { Challenged1: { Name: secondPartner } }),
            IsWinner: result.winnerTeam === result.playerTeam,
            NativeEventId: result.eventId, NativeResultId: result.id, NativeDivisionName: result.divisionName,
            NativeRoundLabel: result.roundLabel, NativeRetired: result.retired,
        },
        Score: { Score: scores.map(([Score1, Score2]) => ({ Score1, Score2 })), IsSummary: summarized },
    };
}

export async function loadProfilePastMatches({ client, playerId, rankedinId, getPlayerMatches, onPastPreview, signal, take }) {
    let native = [];
    let historical = [];
    let archived = false;
    const results = () => ({ matches: [...native, ...historical], archived });
    const nativeRequest = readPlayerCompletedMatches(client, playerId, signal).catch(() => null).then(receipt => {
        if (signal?.aborted || !receipt?.matches.length) return;
        native = receipt.matches.map(nativeResultRow);
        onPastPreview?.(results());
    });
    const historicalRequest = async () => {
        if (!rankedinId) return;
        const archive = await readArchivedPlayerHistory(client, playerId, rankedinId, signal, take).catch(() => null);
        if (signal?.aborted) return;
        if (archive) {
            historical = archive.matches;
            archived = true;
            onPastPreview?.(results());
        } else {
            const matches = await getPlayerMatches(rankedinId, true, take, signal, playerId);
            if (Array.isArray(matches)) {
                const handovers = await readUpcomingFixtureHandovers(client, matches, signal);
                historical = excludeProviderTournaments(matches, handovers, providerTournamentFixtureId);
                if (!signal?.aborted && historical.length) onPastPreview?.(results());
            }
        }
    };
    await Promise.all([nativeRequest, historicalRequest().catch(() => {})]);
    return signal?.aborted ? { matches: [], archived: false } : results();
}

export async function loadProfileUpcomingMatches({ client, playerId, rankedinId, getPlayerMatches, onNative, signal, take }) {
    const [native, provider] = await Promise.allSettled([
        readPlayerUpcomingFixtures(client, playerId, signal).then(receipt => {
            if (receipt && !signal?.aborted) onNative?.(mergePlayerUpcomingFixtures(receipt, []));
            return receipt;
        }),
        rankedinId ? Promise.resolve().then(() => getPlayerMatches(rankedinId, false, take, signal)) : [],
    ]);
    if (signal?.aborted) return { matches: [], available: false, unavailable: false };
    const legacy = provider.status === 'fulfilled' && Array.isArray(provider.value) ? provider.value : [];
    const verified = native.status === 'fulfilled' ? native.value : null;
    const handovers = await readUpcomingFixtureHandovers(client, legacy, signal);
    if (signal?.aborted) return { matches: [], available: false, unavailable: false };
    return {
        matches: mergePlayerUpcomingFixtures(verified, legacy, handovers),
        available: verified !== null,
        unavailable: native.status === 'rejected' || handovers.unverified.size > 0,
    };
}

async function loadProviderMatchEvents(client, rankedinId, getPlayerEvents, signal) {
    if (!rankedinId || !getPlayerEvents) return [];
    const events = await getPlayerEvents(rankedinId, signal);
    if (!Array.isArray(events) || signal?.aborted) return [];
    const handovers = await readTournamentHandovers(client, events.flatMap(event => providerParticipationTournamentId(event) ?? []), signal);
    return signal?.aborted ? [] : excludeProviderTournaments(events, handovers, providerParticipationTournamentId);
}

export async function loadProfileMatchSources({ client, playerId, rankedinId, getPlayerMatches, getPlayerEvents, onPastPreview, signal }) {
    const [upcoming, past, events] = await Promise.all([
        loadProfileUpcomingMatches({ client, playerId, rankedinId, getPlayerMatches, signal }),
        loadProfilePastMatches({ client, playerId, rankedinId, getPlayerMatches, onPastPreview, signal }),
        loadProviderMatchEvents(client, rankedinId, getPlayerEvents, signal).catch(() => []),
    ]);
    return { upcoming: upcoming.matches, upcomingUnavailable: upcoming.unavailable, history: past.matches, events: events || [], archived: past.archived };
}
