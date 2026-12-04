import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { excludeProviderTournaments, providerParticipationTournamentId, rankedinTournamentReference, readTournamentHandovers } from '../mobile/src/lib/tournament-handovers.ts';

const built = await build({ entryPoints: ['mobile/src/lib/player-upcoming-fixtures.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { mergePlayerUpcomingFixtures, providerTournamentFixtureId, readUpcomingFixtureHandovers } = await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

const batch = 'get_public_event_competition_handovers';
const single = 'get_public_event_competition_handover';
const moved = { status: 'moved', eventId: '9007199254740997', slug: 'fourm-open' };
const unavailable = { status: 'unavailable' };
const exact = '9007199254740999';
const fixture = (id, post) => ({ MatchId: id, Info: { EventName: 'Same event name', EventUrl: `/en/${post}`, Date: '2099-06-10T11:30:00Z' } });

test('only exact tournament references participate in a handover lookup', () => {
    assert.equal(rankedinTournamentReference(undefined, `https://www.rankedin.com/en/tournament/${exact}/pair`), exact);
    assert.equal(rankedinTournamentReference(undefined, `https://wrong.example/en/tournament/${exact}`), null);
    assert.equal(rankedinTournamentReference(undefined, `/en/tournament/${exact}0`), `${exact}0`);
    assert.equal(rankedinTournamentReference(undefined, `/en/tournament/${exact}0000`), null);
    assert.equal(rankedinTournamentReference('52', '/en/tournament/51'), null);
    assert.equal(rankedinTournamentReference(51, undefined), null);
    assert.equal(providerParticipationTournamentId({ id: 51, providerType: 4 }), '51');
    assert.equal(providerParticipationTournamentId({ id: 51, providerType: 3, providerUrl: '/en/tournament/51' }), null);
    assert.equal(providerTournamentFixtureId(fixture(1, 'teamleague/51')), null);
    assert.equal(providerTournamentFixtureId({ ...fixture(2, 'tournament/51'), EventUrl: '/en/tournament/52' }), null);
    assert.equal(providerTournamentFixtureId({ Info: { TournamentId: '51', TeamLeagueId: '52' } }), null);
});

test('the verified batch removes retired tournament fixtures before any native booking exists', async () => {
    const rows = [fixture(1, 'tournament/51'), fixture(2, 'tournament/52'), fixture(3, 'teamleague/51'), fixture(4, 'tournament/53')];
    const client = { async rpc(name, args) {
        assert.equal(name, batch);
        assert.deepEqual(args.p_provider_ids, ['51', '52', '53']);
        return { data: { 51: moved, 52: unavailable } };
    } };
    const result = await readUpcomingFixtureHandovers(client, rows);
    assert.deepEqual([...result.handovers], [['51', moved], ['52', unavailable]]);
    assert.deepEqual(mergePlayerUpcomingFixtures(null, rows, result).map(row => row.MatchId), [3, 4]);
});

test('the adapter bounds batches, validates exact receipts and keeps unrelated verified entries', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => String(i + 100));
    const called = [];
    const client = { async rpc(name, args) {
        assert.equal(name, batch);
        called.push(args.p_provider_ids);
        if (called.length === 1) return { data: { 140: { status: 'moved', eventId: 100, slug: null }, 145: moved } };
        throw new Error('Schedule connection interrupted');
    } };
    const result = await readTournamentHandovers(client, [...ids, '145', '001', '9223372036854775808']);
    assert.deepEqual(called.map(group => group.length), [100, 1]);
    assert.deepEqual([...result.unverified], ['140', '200']);
    assert.deepEqual(excludeProviderTournaments(['140', '145', '146', '200'], result, id => id), ['146']);
    const foreign = await readTournamentHandovers({ async rpc() { return { data: { 998: moved } }; } }, ['145']);
    assert.deepEqual([...foreign.unverified], ['145']);
    assert.equal(foreign.handovers.size, 0);
});

test('the old single endpoint remains usable, while an older release without handover stays compatible', async () => {
    for (const backend of ['single', 'old', 'failure']) {
        const calls = [];
        const client = { async rpc(name, args) {
            calls.push([name, args]);
            if (name === batch) return { data: null, error: { code: backend === 'failure' ? '42501' : 'PGRST202' } };
            if (backend === 'old') return { data: null, error: { code: 'PGRST202' } };
            return { data: args.p_provider_id === '51' ? moved : null };
        } };
        const result = await readTournamentHandovers(client, ['51', '52']);
        assert.deepEqual(excludeProviderTournaments(['51', '52'], result, id => id),
            { single: ['52'], old: ['51', '52'], failure: [] }[backend]);
        assert.equal(calls.length, { single: 3, old: 2, failure: 1 }[backend]);
        assert.equal(calls[1]?.[0], backend === 'failure' ? undefined : single);
    }
});
