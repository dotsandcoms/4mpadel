import assert from 'node:assert/strict';
import test from 'node:test';
import { loadUpcomingRankingSetup } from '../src/pages/admin-preview/tournament/rankingSetup.js';

const today = '2026-12-11';
const user = { id: 'test-admin', email: 'test-admin@example.test' };
const event = (id, changes = {}) => ({
    id, event_name: `Competition ${id}`, venue: 'Test courts', start_date: '2026-12-12', end_date: '2026-12-13',
    sapa_status: 'S Gold', is_manual: true, is_visible: true, event_status: 'active', cancelled_at: null,
    ...changes,
});
const division = (event_id, number, changes = {}) => ({
    id: `${event_id}-${number}`, event_id, name: `Division ${number}`, sort_order: number, is_active: null,
    format: 'Knockout', ranking_tier_id: null, ranking_category: null, ...changes,
});
const draw = (event_id, number, changes = {}) => ({
    id: `draw-${event_id}-${number}`, event_id, division_id: `${event_id}-${number}`,
    draw_kind: 'main', status: 'draft', format: 'group_knockout', ...changes,
});

function fixture(tables, hooks = {}) {
    const reads = [];
    const calls = [];
    const client = {
        auth: { async getUser() {
            const actor = hooks.user?.() ?? user;
            calls.push('auth');
            return { data: { user: actor } };
        } },
        async rpc(name) {
            calls.push(name);
            assert.ok(['account_is_active', 'is_super_admin'].includes(name));
            return { data: hooks[name]?.() ?? true };
        },
        from(table) {
            const filters = [];
            const orders = [];
            let fields;
            let range;
            let dateFilter;
            let signal;
            const query = {
                select(value) { fields = value; return query; },
                eq(field, value) { filters.push(row => row[field] === value); return query; },
                neq(field, value) { filters.push(row => row[field] !== value); return query; },
                is(field, value) { filters.push(row => row[field] === value); return query; },
                in(field, values) { filters.push(row => values.includes(row[field])); return query; },
                or(value) { dateFilter = value; return query; },
                order(field) { orders.push(field); return query; },
                range(first, last) { range = [first, last]; return query; },
                abortSignal(value) { signal = value; return query; },
                async then(resolve) {
                    reads.push({ table, fields, dateFilter, range, signal });
                    hooks.onRead?.(table);
                    assert.ok(tables[table], `Unexpected read on ${table}`);
                    const rows = tables[table].filter(row => filters.every(filter => filter(row))).sort((a, b) => {
                        for (const field of orders) {
                            if (a[field] < b[field]) return -1;
                            if (a[field] > b[field]) return 1;
                        }
                        return 0;
                    });
                    // Return small pages to exercise pagination independently of the server's row cap.
                    resolve({ data: rows.slice(range[0], range[0] + 3).map(row =>
                        Object.fromEntries(fields.split(',').map(field => {
                            if (field === 'placements:scoring_rules->ranking_points->placements') {
                                return ['placements', row.scoring_rules?.ranking_points?.placements];
                            }
                            return [field, row[field]];
                        }))) });
                },
            };
            return query;
        },
    };
    return { client, reads, calls };
}

const load = (client, overrides = {}) => loadUpcomingRankingSetup({
    client, session: { user }, scopeId: 'all', today, ...overrides,
});

test('lists public 4M ranking setup issues in date and division order', async () => {
    const { client, reads } = fixture({
        calendar: [
            event(6, { rankedin_id: '123' }), event(1, { start_date: '2026-12-10', end_date: today }),
            event(2, { start_date: today, end_date: null, sapa_status: 'Major' }),
            event(3, { sapa_status: 'None' }), event(4, { sapa_status: 'Gold' }),
            event(5, { rankedin_url: 'https://www.rankedin.com/event/5' }),
            event(7, { sapa_status: 'Silver' }), event(8, { sapa_status: 'Bronze' }), event(9),
        ],
        tournament_divisions: [
            division(1, 6, { ranking_tier_id: 'gold', ranking_category: 1 }),
            division(1, 1), division(1, 2, { ranking_category: 2 }),
            division(1, 3, { ranking_tier_id: 'gold' }),
            division(1, 4, { ranking_tier_id: 'gold', ranking_category: 4 }),
            division(1, 5, { format: 'Round Robin' }),
            division(1, 7, { format: 'Groups' }),
            division(1, 8, { format: 'TBC' }),
            division(1, 9, { format: 'Groups + Knockout' }),
            division(3, 1), division(3, 2, { ranking_category: 2 }),
            division(4, 1, { format: 'Americano' }), division(4, 2, { format: 'team_americano' }),
            division(5, 1), division(5, 2), division(5, 3),
            division(6, 1, { format: 'Groups' }), division(6, 2),
            division(7, 1, { is_active: false, format: 'Americano' }),
            division(8, 1, { cancelled_at: '2026-12-01' }),
            division(9, 1, { is_active: false }),
        ],
        draws: [
            draw(1, 9, { format: 'group_only' }), draw(5, 1, { status: 'archived' }),
            draw(5, 2, { draw_kind: 'silver' }), draw(5, 3, { draw_kind: 'bronze' }),
            draw(6, 1), draw(9, 1, { format: 'americano' }),
        ],
        ranking_points_table: [
            { tier_id: 'gold', category: 1, round_code: 'winner', points: 100 },
            { tier_id: 'gold', category: 1, round_code: 'finalist', points: 60 },
        ],
    });
    const result = await load(client);
    assert.deepEqual(result.map(row => [row.event.id, row.issues.map(issue => issue.divisionId)]), [
        [1, ['1-1', '1-2', '1-3', '1-4', '1-5', '1-8', '1-9']], [2, [null]], [3, ['3-2']], [6, ['6-1']], [8, [null]],
    ]);
    assert.deepEqual(result[0].event, {
        id: 1, event_name: 'Competition 1', venue: 'Test courts', start_date: '2026-12-10',
        end_date: today, sapa_status: 'S Gold',
    });
    assert.deepEqual(result[0].issues.slice(0, 4), [
        { divisionId: '1-1', divisionName: 'Division 1', message: 'Missing ranking tier and ranking category.' },
        { divisionId: '1-2', divisionName: 'Division 2', message: 'Missing ranking tier.' },
        { divisionId: '1-3', divisionName: 'Division 3', message: 'Missing ranking category.' },
        { divisionId: '1-4', divisionName: 'Division 4', message: 'No points rules are configured for this ranking tier and category.' },
    ]);
    assert.ok(reads.some(({ table, range }) => table === 'calendar' && range[0] > 0));
    assert.ok(reads.every(({ fields }) => fields && fields !== '*'));
});

test('checks both final placements within the exact tier and category, including saved draw rules', async () => {
    const placements = (number, values, changes) => draw(1, number, {
        scoring_rules: { ranking_points: { placements: values } }, ...changes,
    });
    const { client, reads } = fixture({
        calendar: [event(1)],
        tournament_divisions: Array.from({ length: 11 }, (_, index) => division(1, index + 1, {
            ranking_tier_id: index === 2 ? 'silver' : 'gold',
            ranking_category: index === 1 ? 2 : index === 9 ? 3 : 1,
        })),
        draws: [
            placements(4, { '2nd': 0 }), placements(5, { '2nd': 30 }),
            placements(6, { '2nd': '30' }), placements(7, { '2nd': -1 }),
            placements(8, { '2nd': 0.5 }), placements(9, { '2nd': 2147483648 }),
            placements(10, { '1st': 100, '2nd': 80 }),
            placements(11, { '2nd': 50 }, { status: 'archived' }),
        ],
        ranking_points_table: [
            { tier_id: 'gold', category: 1, round_code: 'winner', points: 0 },
            { tier_id: 'gold', category: 2, round_code: 'finalist', points: 50 },
            { tier_id: 'silver', category: 1, round_code: 'semifinal', points: 20 },
        ],
    });
    const [{ issues }] = await load(client);
    assert.deepEqual(issues.map(issue => issue.divisionId), ['1-1', '1-2', '1-3', '1-6', '1-7', '1-8', '1-9', '1-10', '1-11']);
    assert.equal(issues[0].message, 'Missing points for the runner-up.');
    assert.equal(issues[1].message, 'Missing points for the winner.');
    assert.equal(issues[2].message, 'Missing points for the winner and runner-up.');
    assert.match(issues[7].message, /No points rules/);
    assert.ok(reads.filter(read => read.table === 'draws').every(({ fields }) =>
        fields.includes('placements:scoring_rules->ranking_points->placements') && !fields.split(',').includes('scoring_rules')));
});

test('limits the calendar to eligible dated competitions', async () => {
    const excluded = [
        { is_manual: false }, { is_visible: false }, { cancelled_at: '2026-12-02' }, { is_league: true },
        { is_weekly: true }, { is_quick_event: true }, { registration_access: 'members' }, { sanction_status: 'pending' },
        { event_status: ' DRAFT ' }, { event_status: 'private' }, { event_status: 'finished' },
        { end_date: '2026-12-10' }, { start_date: '2026-12-10', end_date: null }, { start_date: '2026-02-30' },
        { end_date: '2026-12-01' }, { end_date: '2026-02-30' },
    ];
    const { client, reads } = fixture({
        calendar: [event(100, { registration_access: ' public ', sanction_status: ' ' }),
            ...excluded.map((changes, index) => event(index + 1, changes))],
        tournament_divisions: [],
        draws: [],
    });
    const result = await load(client);
    assert.deepEqual(result.map(row => row.event.id), [100]);
    assert.equal(reads[0].dateFilter, `end_date.gte.${today},and(end_date.is.null,start_date.gte.${today})`);
    await assert.rejects(load(client, { today: '2026-12-11,or(id.gt.0)' }), /valid date/);
});

test('requires a currently authorised All 4M Padel admin before reading records', async () => {
    const { client, reads, calls } = fixture({}, { is_super_admin: () => false });
    await assert.rejects(load(client, { scopeId: 'organiser' }), /All 4M Padel scope/);
    assert.deepEqual(calls, []);
    await assert.rejects(load(client), /currently authorised super admin/);
    assert.deepEqual(reads, []);
    assert.deepEqual(calls, ['auth', 'account_is_active', 'is_super_admin']);
});

test('withholds results when platform admin access is revoked during loading', async () => {
    let currentAdmin = true;
    const { client, reads } = fixture({ calendar: [event(1)], tournament_divisions: [], draws: [] }, {
        is_super_admin: () => currentAdmin,
        onRead: () => { currentAdmin = false; },
    });
    await assert.rejects(load(client), /currently authorised super admin/);
    assert.ok(reads.length > 0);
});

test('cancels pending reads when the setup screen changes', async () => {
    const controller = new AbortController();
    const { client, reads } = fixture({ calendar: [event(1)] }, { onRead: () => controller.abort() });
    await assert.rejects(load(client, { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(reads.length, 1);
    assert.equal(reads[0].signal, controller.signal);
});
