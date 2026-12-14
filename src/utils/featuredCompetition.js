import { eligibleHomeResult, homeResultProviderId, readHomeCompetitionResults } from '../../mobile/src/lib/home-competition-results.ts';
import { readRankedinEventArchive } from '../../mobile/src/lib/rankedin-event-archive.ts';
import { loadPublicCompetitionSource, nativeCompetitionPath, resolvePublishedHandover, withExactEventId } from './publicEventArchive.js';

export async function readFeaturedDrawPath(client, record) {
    const event = withExactEventId(record);
    if (!event || !eligibleHomeResult(event)) return null;
    const providerId = homeResultProviderId(event);
    const competition = await loadPublicCompetitionSource(client, event, providerId);
    if (competition.source === 'native') return competition.hasDraw ? nativeCompetitionPath(event) : null;
    if (!providerId) return null;

    const moved = await resolvePublishedHandover(client, providerId);
    if (moved !== undefined) {
        if (!moved) return null;
        const published = await loadPublicCompetitionSource(client, moved, null);
        return published.hasDraw ? nativeCompetitionPath(moved) : null;
    }

    const archive = await readRankedinEventArchive(client, event, providerId, 'classes');
    if (!archive?.payload.some(division => division?.IsPublished === true
        && Array.isArray(division.TournamentDraws) && division.TournamentDraws.length)) return null;
    return `/draws/${encodeURIComponent(event.slug && !/^\d+$/.test(event.slug) ? event.slug : providerId)}`;
}

export async function readFeaturedResults(client, events) {
    const candidates = events.filter(eligibleHomeResult);
    const competitions = await readHomeCompetitionResults(client, candidates, true, { allowLegacyCache: false });
    return candidates.flatMap(event => {
        const competition = competitions.get(event.id);
        if (!competition?.divisions.length) return [];
        const featured = competition.divisions.find(({ division }) =>
            /\bmen(?:['’]s)?\b/i.test(division) && /\bopen\b/i.test(division)) ?? competition.divisions[0];
        return [{ event, winnerName: featured.winners.map(winner => winner.name).join(' / ') }];
    });
}
