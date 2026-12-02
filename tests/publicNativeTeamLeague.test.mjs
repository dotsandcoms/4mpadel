import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { eventCompetitionTab, publicTeamLeagueEventId, readPublicNativeTeamLeague } from '../src/utils/publicNativeTeamLeague.js';
import { pooledSeason } from './fixtures/nativeTeamLeaguePools.mjs';

const event = { id: 65, is_manual: true, is_league: true, is_visible: true };
const edition = { eventId: '65', revision: 4, state: 'published', pools: [], teams: [], fixtures: [], rules: { gamesPerFixture: 4 } };

test('the calendar publishes the team-league sections only for an exact first-party league', () => {
    assert.equal(publicTeamLeagueEventId(event), '65');
    for (const facts of [{ id: 'wrong' }, { is_manual: false }, { is_league: false }, { is_weekly: true }, { is_quick_event: true },
        { is_visible: false }, { event_status: 'cancelled' }, { sanction_status: 'pending' }, { registration_access: 'code' }]) {
        assert.equal(publicTeamLeagueEventId({ ...event, ...facts }), null);
    }
    assert.equal(eventCompetitionTab('players', true), 'league-teams');
    assert.equal(eventCompetitionTab('league-fixtures', false), 'draws');
    assert.equal(eventCompetitionTab('media', true), 'media');
    const source = readFileSync(new URL('../src/pages/EventDetails.jsx', import.meta.url), 'utf8');
    assert.match(source, /readPublicNativeTeamLeague\(supabase, teamLeagueEventId, controller\.signal\)/);
    assert.match(source, /<PublicNativeTeamLeague season=\{publishedTeamLeague\} tab=\{currentTab\}\s+client=\{supabase\} actorId=\{leagueActorId\}/);
    const host = readFileSync(new URL('../src/pages/admin-preview/OrganisationHostEventsWorkspace.jsx', import.meta.url), 'utf8');
    assert.match(host, /setEditor\(\{ initialTeamLeague: true \}\)\}>Create team league/);
    assert.match(host, /tab=team-league[^>]+>Manage team league/);
});

test('public league reads reject a draft, an old API, a foreign receipt and stale responses', async () => {
    const calls = [];
    const use = (data, signal, error) => readPublicNativeTeamLeague({ async rpc(name, args) {
        calls.push([name, args]);
        return { data, error };
    } }, 65, signal);
    assert.equal(await use(edition), edition);
    assert.deepEqual(calls[0], ['get_public_native_team_league_with_pools', { p_event: '65' }]);
    for (const invalid of [null, { ...edition, eventId: 66 }, { ...edition, revision: 0 }, { ...edition, state: 'draft' }, { ...edition, fixtures: null }]) {
        assert.equal(await use(invalid), null);
    }
    assert.equal(await use(edition, undefined, { code: 'PGRST202' }), null);
    const controller = new AbortController();
    let finish;
    const pending = readPublicNativeTeamLeague({ rpc: () => new Promise(resolve => { finish = resolve; }) }, 65, controller.signal);
    controller.abort();
    finish({ data: edition });
    assert.equal(await pending, null);
});

test('only a missing pool endpoint can fall back to the single-table reader', async () => {
    const { pools, ...oldReceipt } = edition;
    const calls = [];
    const read = (first, legacy = oldReceipt) => readPublicNativeTeamLeague({ async rpc(name, args) {
        calls.push([name, args]);
        return name.endsWith('_with_pools') ? first : { data: legacy };
    } }, 65);
    assert.equal(await read({ error: { code: 'PGRST202' } }), oldReceipt);
    assert.deepEqual(calls.splice(0), ['get_public_native_team_league_with_pools', 'get_public_native_team_league'].map(name => [name, { p_event: '65' }]));
    for (const invalid of [{ data: oldReceipt }, { data: null }, { error: { code: '42501' } }]) {
        assert.equal(await read(invalid), null);
        assert.deepEqual(calls.splice(0), [['get_public_native_team_league_with_pools', { p_event: '65' }]]);
    }
    assert.equal(await read({ error: { code: '42883' } }, pooledSeason), null);
    assert.equal(await read({ data: pooledSeason }), pooledSeason);
});
