import assert from 'node:assert/strict';
import { fetchArchivePage, pilotTargets } from '../../scripts/lib/rankedin-history-worker.mjs';
import { tournamentPublicationWithAwardsFixture } from './rankedin-event-publication.mjs';

const [target] = pilotTargets('publication:75314');
const { source } = tournamentPublicationWithAwardsFixture();
const page = await fetchArchivePage(target, source);

assert.equal(page.state, 'done');
assert.equal(page.issue ?? null, null);
assert.equal(page.records.length, 1);
console.log(JSON.stringify({ target, page }));
