import { rankedinEventId } from '../../mobile/src/lib/event-draws.ts';
import { resultHighlights } from '../../mobile/src/lib/home-results.ts';
import { readPublishedEventWinnerEvidence } from '../../mobile/src/lib/published-event-winners.ts';
import { publicNativeDrawPath } from './publicDrawRoute.js';
import { areRankedinResultsPublished, hasVerifiedRankedinWinners } from './rankedinTournamentResults.js';

export async function loadRecentWinnerSources(client, events, { getTournamentStandings, getTournamentWinners }) {
    const { evidence, legacyEvents } = await readPublishedEventWinnerEvidence(client, events);
    const cachedByEvent = new Map();
    if (legacyEvents.length) {
        try {
            const { data, error } = await client.from('rankedin_results_cache')
                .select('event_id, rankedin_id, has_results, winners')
                .in('event_id', legacyEvents.map(event => event.id));
            if (!error) for (const row of data || []) cachedByEvent.set(row.event_id, row);
        } catch {
            // Live standings can still supply the legacy result if the cache is unavailable.
        }
    }

    await Promise.all(legacyEvents.map(async event => {
        try {
            const cached = cachedByEvent.get(event.id);
            const providerId = rankedinEventId(event) || rankedinEventId({ rankedin_id: cached?.rankedin_id });
            let winners = [];
            if (providerId) {
                const standings = await getTournamentStandings(providerId);
                if (!areRankedinResultsPublished(standings)) return;
                const sameProvider = !cached?.rankedin_id || String(cached.rankedin_id) === providerId;
                winners = sameProvider && hasVerifiedRankedinWinners(cached)
                    ? cached.winners : await getTournamentWinners(providerId, standings);
            } else if (cached?.has_results === true) {
                winners = cached.winners;
            }
            if (Array.isArray(winners) && winners.length) evidence.set(event.id, { source: 'legacy', winners });
        } catch {
            // A missing legacy result cannot replace another event's verified edition.
        }
    }));

    return events.flatMap(event => {
        const result = evidence.get(event.id);
        const divisions = resultHighlights(result?.winners);
        const featured = divisions.find(({ division }) => /men/i.test(division) && !/women/i.test(division) && /open/i.test(division))
            || divisions[0];
        if (!featured) return [];
        const path = result.source === 'native' ? publicNativeDrawPath(event) : `/calendar/${encodeURIComponent(event.slug || event.id)}`;
        return [{ event, source: result.source, href: `${path}?tab=results`, winnerName: featured.winners.map(player => player.name).join(' & ') }];
    });
}
