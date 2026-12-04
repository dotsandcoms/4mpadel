import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({ entryPoints: ['src/utils/recentWinnerSources.js'], bundle: true, format: 'esm', write: false });
const { loadRecentWinnerSources } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

const winner = (className, name) => ({ className, Winner: { Name: name }, resultSource: 'rankedin-standings' });
const archiveSummary = (eventId, providerId, winners, hasResults = true) => ({
    source: 'archive', section: 'summary', eventId, providerId, updatedAt: '2026-12-01T11:22:00Z',
    payload: { classes: [], winners, hasResults },
});

function clientFixture(calls, tables, archives) {
    return {
        async rpc(name, args) {
            calls.push([name, args]);
            return { data: archives[args.p_event] || null };
        },
        from(table) {
            let rows = tables[table] || [];
            const query = {
                select() { return query; },
                order() { return query; },
                eq(key, value) { rows = rows.filter(row => row[key] === value); return query; },
                in(key, values) {
                    calls.push([table, key, values]);
                    rows = rows.filter(row => values.includes(row[key]));
                    return query;
                },
                then(resolve) { return Promise.resolve({ data: rows }).then(resolve); },
            };
            return query;
        },
    };
}

test('website Recent Results uses 4M champions and exact archived champions even when a legacy provider read fails', async () => {
    const events = [
        { id: 1, slug: '4m-open', is_manual: true, rankedin_id: '101' },
        { id: 2, slug: 'archived open', rankedin_url: 'https://www.rankedin.com/en/tournament/102/open' },
        { id: 3, rankedin_id: '103', is_manual: true },
        { id: 4, rankedin_id: '104' },
        { id: 5, rankedin_id: '105' },
        { id: 6, rankedin_id: '106' },
        { id: 7, rankedin_id: '107', registration_access: 'code' },
        { id: 8, rankedin_id: '108', is_visible: false },
        { id: 9, rankedin_id: '109', event_status: 'cancelled' },
        { id: 10, is_manual: true },
    ];
    const legacy = winner('Open', 'Legacy & Pair');
    const tables = {
        draws: [
            { id: 'finals', event_id: 1, draw_kind: 'main', status: 'completed', tournament_divisions: { name: 'Women’s Open' } },
            { id: 'unfinished', event_id: 3, draw_kind: 'main', status: 'in_progress', tournament_divisions: { name: 'Open' } },
        ],
        draw_matches: [{ draw_id: 'finals', stage: 'knockout', round_label: 'Final', status: 'completed',
            entry_one_id: 'a', entry_two_id: 'b', winner_entry_id: 'b' }],
        draw_entries: [
            { id: 'a', draw_id: 'finals', player_one_name: 'Runner', player_two_name: 'Up' },
            { id: 'b', draw_id: 'finals', player_one_name: '4M', player_two_name: 'Champions' },
        ],
        rankedin_results_cache: events.map(event => ({ event_id: event.id, rankedin_id: '105', has_results: true, winners: [legacy] })),
    };
    const archives = {
        1: archiveSummary(1, '101', [winner('Open', 'Duplicate archive')]),
        2: archiveSummary(2, '102', [winner('Mixed', 'Archive & Winners')]),
        3: archiveSummary(3, '103', [winner('Open', 'Retired archive')]),
        4: archiveSummary(4, '104', [winner('Open', 'Premature archive')], false),
        5: archiveSummary(99, '105', [winner('Open', 'Other event')]),
        7: archiveSummary(7, '107', [winner('Open', 'Restricted archive')]),
    };
    const calls = [], provider = [];
    const result = await loadRecentWinnerSources(clientFixture(calls, tables, archives), events, {
        getTournamentStandings: async id => {
            provider.push(id);
            if (id === '106') throw new Error('Provider unavailable');
            return { IsFinished: true };
        },
        getTournamentWinners: async () => assert.fail('The exact legacy result was already verified'),
    });

    assert.deepEqual(result.map(({ event, source, href, winnerName }) => [event.id, source, href, winnerName]), [
        [1, 'native', '/native-draws/4m-open?tab=results', '4M & Champions'],
        [2, 'archive', '/calendar/archived%20open?tab=results', 'Archive & Winners'],
        [5, 'legacy', '/calendar/5?tab=results', 'Legacy & Pair'],
    ]);
    assert.deepEqual(calls.filter(([type]) => type === 'get_rankedin_event_publication').map(([, args]) => args), [
        { p_event: 2, p_rankedin_id: '102', p_section: 'summary' },
        { p_event: 4, p_rankedin_id: '104', p_section: 'summary' },
        { p_event: 5, p_rankedin_id: '105', p_section: 'summary' },
        { p_event: 6, p_rankedin_id: '106', p_section: 'summary' },
    ]);
    assert.deepEqual(calls.filter(([type]) => type === 'rankedin_results_cache'), [['rankedin_results_cache', 'event_id', [5, 6]]]);
    assert.deepEqual(provider, ['105', '106']);
});

test('website Recent Results ignores a legacy cache row scoped to another provider', async () => {
    const calls = [];
    const result = await loadRecentWinnerSources(clientFixture(calls, {
        rankedin_results_cache: [{ event_id: 1, rankedin_id: '99', has_results: true, winners: [winner('Open', 'Wrong pair')] }],
    }, {}), [{ id: 1, rankedin_id: '101' }], {
        getTournamentStandings: async id => { assert.equal(id, '101'); return { IsFinished: true }; },
        getTournamentWinners: async id => { assert.equal(id, '101'); return [winner('Open', 'Correct pair')]; },
    });
    assert.equal(result[0].winnerName, 'Correct pair');
});
