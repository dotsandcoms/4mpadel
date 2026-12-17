import assert from 'node:assert/strict';
import test from 'node:test';
import { saveCalendarRecordAction } from '../src/pages/admin-preview/calendarRecordActions.js';
import { filterCalendar } from '../src/pages/admin-preview/calendarData.js';

const silver = { id: 23, event_name: 'Nabob Grand Slam', sapa_status: 'Silver', is_sapa_pro_tour: false };
const gold = { id: 21, event_name: 'Season Opener', sapa_status: 'Gold', is_sapa_pro_tour: false };

function calendar({ admin = true, fresh = silver, conflict = false } = {}) {
    const writes = [];
    const client = {
        auth: { getUser: async () => ({ data: { user: { id: 'admin', email: 'admin@example.com' } } }) },
        rpc: async name => ({ data: name === 'account_is_active' || (name === 'is_super_admin' && admin) }),
        from(table) {
            assert.equal(table, 'calendar');
            const filters = {};
            let update;
            return {
                eq(key, value) { filters[key] = value; return this; },
                update(values) { update = values; return this; },
                select(fields) {
                    if (!update) {
                        assert.ok(fields.split(',').includes('is_sapa_pro_tour'));
                        return this;
                    }
                    writes.push({ update, filters });
                    return { data: conflict ? [] : [{ id: filters.id }] };
                },
                single: async () => ({ data: fresh }),
            };
        },
    };
    const save = (event = fresh) => saveCalendarRecordAction({
        client, event, action: 'sapa-pro-tour', expectedUserId: 'admin',
        scopeId: 'all', isCurrent: () => true, onAttempt() {},
    });
    return { writes, save };
}

test('adding and removing SAPA Pro Tour changes just the selected event and preserves its tier', async () => {
    for (const enabled of [true, false]) {
        const fresh = { ...silver, is_sapa_pro_tour: enabled };
        const { save, writes } = calendar({ fresh });
        await save();
        assert.deepEqual(writes, [{
            update: { is_sapa_pro_tour: !enabled },
            filters: { id: silver.id, is_sapa_pro_tour: enabled },
        }]);
    }
    const marked = { ...silver, is_sapa_pro_tour: true };
    assert.deepEqual(filterCalendar([marked, gold], { flag: 'is_sapa_pro_tour' }), [marked]);
});

test('tour changes require an active super admin and a current event', async () => {
    const denied = calendar({ admin: false });
    await assert.rejects(denied.save(), /super-admin/);
    assert.deepEqual(denied.writes, []);
    const stale = calendar({ fresh: { ...silver, is_sapa_pro_tour: true } });
    await assert.rejects(stale.save(silver), /event changed/);
    assert.deepEqual(stale.writes, []);
    await assert.rejects(calendar({ conflict: true }).save(), /Could not verify/);
});
