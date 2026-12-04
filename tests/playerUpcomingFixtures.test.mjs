import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['mobile/src/lib/player-upcoming-fixtures.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { readPlayerUpcomingFixtures, mergePlayerUpcomingFixtures } = await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

const id = '27';
const tournament = {
    id: '04c6039d-f775-4c30-8e95-624b7833d0db', kind: 'tournament', eventId: '7001', providerEventId: '75314',
    eventName: '4M Nationals', divisionName: 'Men Open', roundLabel: 'Round of 32',
    startsAt: '2026-12-06T10:30:00+02:00', status: 'scheduled', court: 'Court 2', venue: 'Century City',
    teamOne: ['Alex Player', 'Brett Player'], teamTwo: ['Casey Player', 'Dale Player'], playerTeam: 2,
};
const league = {
    id: 'pool-a-round-2-home-away', kind: 'league', eventId: '7002', eventName: 'Winter League',
    roundLabel: 'Round 2', startsAt: '2026-12-06T11:30:00+02:00', status: 'scheduled', court: 'Show Court',
    teamOne: ['City Padel'], teamTwo: ['West Padel'], playerTeam: 1,
};
const published = fixtures => ({ playerId: id, fixtures });
const client = (data, error) => ({ async rpc() { return { data, error }; } });

function external(matchId, options = {}) {
    const { eventId = '75314', eventUrl = `/en/tournament/${eventId}/event`, date = '06/12/2026 08:00',
        division = 'Men Open', replacementName = 'Casey Player' } = options;
    return { MatchId: matchId, Info: { EventName: 'Old Nationals label', EventUrl: eventUrl, Date: date, ClassName: division,
        Challenger: { Name: ' alex  player ' }, Challenger1: { Name: 'Brett Player' },
        Challenged: { Name: 'Dale Player' }, Challenged1: { Name: replacementName },
    } };
}

test('reads the exact published fixtures and forwards cancellation to PostgREST', async () => {
    const signal = new AbortController().signal;
    const result = await readPlayerUpcomingFixtures({
        rpc(name, args) {
            assert.equal(name, 'get_public_player_upcoming_fixtures');
            assert.deepEqual(args, { p_player_id: id });
            return Object.assign(Promise.resolve(), {
                abortSignal: async actual => {
                    assert.equal(actual, signal);
                    return { data: published([tournament, league]) };
                },
            });
        },
    }, Number(id), signal);
    assert.deepEqual(result, published([tournament, league]));
    const first = mergePlayerUpcomingFixtures(result, [])[0];
    assert.match(first.MatchId, /^4m:tournament:7001:/);
    assert.equal(first.Info.NativeFixtureId, tournament.id);
    assert.equal(first.Info.NativeEventId, '7001');
    assert.equal(first.Info.Challenger.Name, 'Casey Player');
    assert.equal(first.Info.Challenger1.Name, 'Dale Player');
    assert.equal(first.Info.Challenged.Name, 'Alex Player');
});

test('distinguishes authoritative empty schedules, absent routes and invalid or denied responses', async () => {
    assert.deepEqual(await readPlayerUpcomingFixtures(client(published([])), id), published([]));
    assert.equal(await readPlayerUpcomingFixtures(client(null), id), null);
    assert.equal(await readPlayerUpcomingFixtures(client(null, { code: 'PGRST202' }), id), null);
    assert.equal(await readPlayerUpcomingFixtures(client(null, { code: '42883' }), id), null);
    await assert.rejects(readPlayerUpcomingFixtures(client(null, { code: '42501' }), id), /could not be loaded/);
    for (const invalid of [
        { ...published([]), playerId: '81' },
        published([{ ...tournament, eventId: 'urn:75314' }]),
        published([{ ...tournament, startsAt: '2026-12-06T10:30:00' }]),
        published([{ ...tournament, status: 'private' }]),
        published([{ ...league, teamOne: ['Hidden proposed player', 'Captain'] }]),
        published([{ ...tournament, playerTeam: 3 }]),
        published([league, tournament]),
        published([tournament, tournament]),
    ]) {
        await assert.rejects(readPlayerUpcomingFixtures(client(invalid), id), /published player/);
    }
    const never = { rpc() { assert.fail('Invalid or aborted identity reached the RPC'); } };
    const cancel = new AbortController();
    cancel.abort();
    assert.equal(await readPlayerUpcomingFixtures(never, '9223372036854775808'), null);
    assert.equal(await readPlayerUpcomingFixtures(never, id, cancel.signal), null);
});

test('prefers the exact native reschedule and preserves unrelated events, divisions and opponents', () => {
    const changed = external(1);
    const furtherRound = external(2, { replacementName: 'Extra Player' });
    const anotherEvent = external(3, { eventId: '75315' });
    const cannotProveEvent = external(4, { eventUrl: 'https://elsewhere.test/tournament/75314' });
    for (const unrelated of [furtherRound, anotherEvent, cannotProveEvent]) {
        const merged = mergePlayerUpcomingFixtures(published([tournament, league]), [changed, unrelated]);
        assert.deepEqual(merged.map(item => item.MatchId), [unrelated.MatchId,
            `4m:tournament:7001:${tournament.id}`, `4m:league:7002:${league.id}`]);
        assert.equal(merged[1].Info.Date, tournament.startsAt);
        assert.equal(merged[2].Info.NativeFixtureKind, 'league');
        assert.equal(merged[2].Info.Challenger.Name, 'City Padel');
        assert.equal(merged[2].Info.Challenger1, undefined);
    }
    const otherDivision = external(5, { division: 'Mixed Open' });
    assert.equal(mergePlayerUpcomingFixtures(published([tournament]), [otherDivision])[0], otherDivision);
    assert.equal(mergePlayerUpcomingFixtures(null, [changed])[0], changed);
    assert.equal(mergePlayerUpcomingFixtures(published([]), [changed])[0], changed);
});

test('preserves distinct repeat pairings and deduplicates a known same-time fixture', () => {
    const exact = external(1, { date: '06/12/2026 10:30' });
    const rematch = external(2, { date: '06/12/2026 13:30' });
    const merged = mergePlayerUpcomingFixtures(published([tournament]), [exact, rematch]);
    assert.deepEqual(merged.map(item => item.MatchId), [`4m:tournament:7001:${tournament.id}`, 2]);
    assert.equal(mergePlayerUpcomingFixtures(published([tournament]), [rematch, external(3)])[0].MatchId, 3);
});

test('a malformed external schedule field cannot hide verified native fixtures', () => {
    const malformed = external(1);
    malformed.Info.Date = 20351206;
    malformed.Info.Challenger.Name = { text: 'not a display name' };
    const merged = mergePlayerUpcomingFixtures(published([tournament]), [malformed]);
    assert.equal(merged[0].Info.NativeFixtureId, tournament.id);
    assert.equal(merged[1], malformed);
});
