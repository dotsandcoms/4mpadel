import { job } from '../../scripts/lib/rankedin-history-source.mjs';
import { fetchArchivePage, pilotTargets, syncArchive } from '../../scripts/lib/rankedin-history-worker.mjs';

const owner = 'R000000128';
const internal = '45';
const target = job('participation', `${owner}:${internal}`, { player_id: owner, internal_id: internal });
const source = { async get(route) {
    if (route === 'player/playerprofileinfoasync') return { Id: 45, Header: { PlayerId: 45, RankedinId: owner } };
    if (route !== 'player/ParticipatedEventsAsync') throw new Error('Unexpected fixture route');
    return { TotalCount: 2, Payload: [
        { Id: 201, Type: 4, Name: 'Verified Open', StartDate: '2025-10-04T08:00:00', State: 4,
            Link: '/en/tournament/201/verified-open', PlayerEmail: 'private-fixture@example.invalid' },
        { Id: 202, Type: 3, Name: 'Running League', StartDate: '2025-10-05T08:00:00', State: 3,
            Link: '/en/teamleague/202/running-league?pool=203' },
    ] };
} };
let page;
if (process.argv.includes('--reviewed')) {
    await syncArchive({
        playerParticipationStatus: async () => ({ reviewed: 1, pending: page ? 0 : 1, running: 0 }),
        claimPlayerParticipation: async () => page ? null : target,
        finish: async (_, result) => { page = result; return true; },
    }, { targets: pilotTargets(owner), source, playerParticipationOnly: true });
} else {
    page = await fetchArchivePage(target, source);
}
if (page.state !== 'done') throw new Error('The synthetic participant archive did not complete');
console.log(JSON.stringify({ target, page }));
