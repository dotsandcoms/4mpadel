import { readArchivedPlayerHistory } from '../../mobile/src/lib/player-match-archive.ts';
import { mergePlayerUpcomingFixtures, readPlayerUpcomingFixtures } from '../../mobile/src/lib/player-upcoming-fixtures.ts';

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

export function profileFixtureDateLabel(match) {
    const date = match.Info?.Date;
    const time = Date.parse(date);
    return isNativePlayerFixture(match) && Number.isFinite(time) ? `${nativeFixtureDate.format(time)} SAST` : date;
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

export async function loadProfilePastMatches({ client, playerId, rankedinId, getPlayerMatches, onArchive, signal, take }) {
    if (!rankedinId) return { matches: [], archived: false };
    const archive = await readArchivedPlayerHistory(client, playerId, rankedinId, signal, take);
    if (signal?.aborted) return { matches: [], archived: false };
    if (archive) {
        onArchive?.(archive.matches);
        return { matches: archive.matches, archived: true };
    }
    return { matches: await getPlayerMatches(rankedinId, true, take, signal) || [], archived: false };
}

export async function loadProfileUpcomingMatches({ client, playerId, rankedinId, getPlayerMatches, signal, take }) {
    const [native, provider] = await Promise.allSettled([
        readPlayerUpcomingFixtures(client, playerId, signal),
        rankedinId ? Promise.resolve().then(() => getPlayerMatches(rankedinId, false, take, signal)) : [],
    ]);
    if (signal?.aborted) return { matches: [], available: false, unavailable: false };
    const legacy = provider.status === 'fulfilled' && Array.isArray(provider.value) ? provider.value : [];
    const verified = native.status === 'fulfilled' ? native.value : null;
    return {
        matches: mergePlayerUpcomingFixtures(verified, legacy),
        available: verified !== null,
        unavailable: native.status === 'rejected',
    };
}

export async function loadProfileMatchSources({ client, playerId, rankedinId, getPlayerMatches, getPlayerEvents, onArchive, signal }) {
    const [upcoming, past, events] = await Promise.all([
        loadProfileUpcomingMatches({ client, playerId, rankedinId, getPlayerMatches, signal }),
        loadProfilePastMatches({ client, playerId, rankedinId, getPlayerMatches, onArchive, signal }).catch(() => ({ matches: [], archived: false })),
        rankedinId && getPlayerEvents ? Promise.resolve().then(() => getPlayerEvents(rankedinId, signal)).catch(() => []) : [],
    ]);
    return { upcoming: upcoming.matches, upcomingUnavailable: upcoming.unavailable, history: past.matches, events: events || [], archived: past.archived };
}
