import assert from 'node:assert/strict';
import test from 'node:test';
import { saveCalendarRecordAction } from '../src/pages/admin-preview/calendarRecordActions.js';

const savedEvent = { id: 41, slug: 'sample', event_name: 'Sample', is_visible: false, event_status: 'active', sanction_status: 'approved' };
const user = { id: 'admin-fixture', email: 'admin@example.invalid' };

function buildFixture(event, current = {}) {
  const filters = [], updates = [];
  let attempts = 0;
  const query = {
    eq(key, value) { filters.push([key, value]); return query; },
    is(key, value) { filters.push([key, value]); return query; },
    async select() {
      const persisted = { ...event, ...current };
      return { data: filters.every(([key, value]) => persisted[key] === value) ? [{ id: event.id }] : [] };
    },
  };
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    rpc: async () => ({ data: true }),
    from() {
      return {
        select: () => ({ eq: () => ({ single: async () => ({ data: event }) }) }),
        update(data) { updates.push(data); return query; },
      };
    },
  };
  const save = () => saveCalendarRecordAction({
    client, event, action: 'visibility', expectedUserId: user.id, scopeId: 'all',
    isCurrent: () => true, onAttempt: () => { attempts++; },
  });
  return { save, filters, updates, attempts: () => attempts };
}

test('Calendar visibility requires approved or existing public event status', async () => {
  for (const sanction_status of ['pending', 'rejected']) {
    const blocked = buildFixture({ ...savedEvent, sanction_status });
    await assert.rejects(blocked.save, /approval status/);
    assert.deepEqual(blocked.updates, []);
    assert.equal(blocked.attempts(), 0);
  }
  const alreadyVisible = buildFixture({ ...savedEvent, is_visible: true, sanction_status: 'pending' });
  assert.equal((await alreadyVisible.save()).message, 'Event is hidden from the website.');
  assert.deepEqual(alreadyVisible.updates, [{ is_visible: false }]);
});

test('Calendar visibility rechecks event and sanction status at the actual write', async () => {
  for (const current of [{ sanction_status: 'pending' }, { event_status: 'cancelled' }]) {
    const changed = buildFixture(savedEvent, current);
    await assert.rejects(changed.save, /Could not verify the event change/);
    assert.deepEqual(changed.filters, [['id', 41], ['is_visible', false], ['sanction_status', 'approved'], ['event_status', 'active']]);
  }
  const approved = buildFixture(savedEvent);
  assert.equal((await approved.save()).message, 'Event is visible on the website.');
});
