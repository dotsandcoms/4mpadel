import assert from 'node:assert/strict';
import test from 'node:test';
import { readArchivedPlayerHistory } from '../mobile/src/lib/player-match-archive.ts';
import { loadProfileMatchSources, loadProfilePastMatches, profileMatchOutcome } from '../src/utils/playerProfileMatchSources.js';

const playerId = 34;
const rankedinId = 'R000000034';
const matches = Array.from({ length: 101 }, (_, index) => ({ ChallengeId: index + 1,
    Info: { EventName: 'Fixture Open', IsWinner: index < 55 }, Score: { Score: [{ Score1: 6, Score2: 4 }] },
}));
const receipt = { source: 'archive', coverage: 'complete-provider-feed', playerId, rankedinId,
    snapshotId: '00000000-0000-4000-8000-000000000001',
    updatedAt: '2026-11-30T20:00:00Z', total: matches.length, career: { played: 101, wins: 55, losses: 46 },
};
function fixture(change = value => value) {
    const calls = [];
    const client = { async rpc(name, args) {
        calls.push([name, args]);
        assert.equal(name, 'get_public_player_rankedin_match_history');
        assert.equal(args.p_rankedin_id, rankedinId);
        assert.equal(args.p_player_id, playerId);
        const data = { ...receipt, matches: matches.slice(args.p_offset, args.p_offset + args.p_limit) };
        return { data: change(data, args.p_offset) };
    } };
    return { client, calls };
}

test('the shared reader verifies one complete edition and all its ordered match IDs', async () => {
    const { client, calls } = fixture();
    const history = await readArchivedPlayerHistory(client, playerId, rankedinId.toLowerCase());
    assert.deepEqual(history.matches, matches);
    assert.deepEqual(history.career, receipt.career);
    assert.deepEqual(calls.map(([, args]) => [args.p_offset, args.p_limit]), [[0, 100], [100, 100]]);
});

test('the archive never merges foreign identities, duplicate IDs, partial pages or a concurrent refresh', async () => {
    for (const replace of [
        (page, offset) => offset ? { ...page, playerId: 35 } : page,
        (page, offset) => offset ? { ...page, matches: matches.slice(0, 1) } : page,
        (page, offset) => offset ? { ...page, matches: [] } : page,
        (page, offset) => offset ? { ...page, snapshotId: '00000000-0000-4000-8000-000000000002' } : page,
        (page, offset) => offset ? { ...page, updatedAt: '2026-11-30T21:00:00Z' } : page,
        (page, offset) => offset ? { ...page, rankedinId: 'R000000035' } : page,
    ]) assert.equal(await readArchivedPlayerHistory(fixture(replace).client, playerId, rankedinId), null);
});

test('verified archived matches appear before the optional live schedule and survive its failure', async () => {
    const { client } = fixture();
    let signalReady;
    const ready = new Promise(resolve => { signalReady = resolve; });
    let rejectSchedule;
    const schedule = new Promise((_, reject) => { rejectSchedule = reject; });
    const pending = loadProfileMatchSources({ client, rankedinId, playerId, getPlayerMatches: (id, past) => {
        assert.equal(id, rankedinId);
        assert.equal(past, false);
        return schedule;
    }, getPlayerEvents: async () => { throw new Error('Provider offline'); }, onArchive: signalReady });
    assert.deepEqual(await ready, matches);
    rejectSchedule(new Error('Schedule offline'));
    assert.deepEqual(await pending, { upcoming: [], history: matches, events: [], archived: true });
});

test('My Schedule reads only the requested recent archive rows with no provider history request', async () => {
    const { client, calls } = fixture();
    const result = await loadProfilePastMatches({ client, playerId, rankedinId, take: 15, getPlayerMatches: () => assert.fail('provider contacted') });
    assert.deepEqual(result, { archived: true, matches: matches.slice(0, 15) });
    assert.equal(calls.length, 1);
});

test('a missing archive preserves old profile history and an explicitly verified empty archive stays empty', async () => {
    let fallbackCalls = 0;
    const getPlayerMatches = async () => { fallbackCalls++; return matches.slice(0, 1); };
    assert.deepEqual(await loadProfilePastMatches({ client: fixture(() => null).client, playerId, rankedinId, getPlayerMatches }),
        { matches: matches.slice(0, 1), archived: false });
    assert.deepEqual(await loadProfilePastMatches({ client: fixture(page => ({ ...page, total: 0, matches: [], career: undefined })).client, playerId, rankedinId, getPlayerMatches }),
        { matches: matches.slice(0, 1), archived: false });
    assert.deepEqual(await loadProfilePastMatches({ client: fixture(page => ({ ...page, total: 0, matches: [], career: { played: 0, wins: 0, losses: 0 } })).client, playerId, rankedinId, getPlayerMatches }),
        { matches: [], archived: true });
    assert.equal(fallbackCalls, 2);
});

test('a team winner never becomes the personal result of an archived score without a verified outcome', () => {
    const match = { Info: { Challenger: { IsWinner: true } } };
    assert.equal(profileMatchOutcome(match, false), true);
    assert.equal(profileMatchOutcome(match, true), undefined);
    assert.equal(profileMatchOutcome({ Info: { ...match.Info, IsWinner: false } }, true), false);
});
