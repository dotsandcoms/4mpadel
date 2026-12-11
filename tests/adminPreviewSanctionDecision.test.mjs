import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEntityDecision, loadEntityDecisionTargets, saveEntityDecision } from '../src/pages/admin-preview/entityDecisions.js';

const context = { userId: 'fixture-user', scopeId: 'all' };
const organisation = { id: 'organisation', name: 'Fixture organiser', status: 'approved' };
const federation = { id: 'federation', name: 'Fixture federation' };
const event = {
  id: 95,
  event_name: 'Fixture tournament',
  organisation_id: organisation.id,
  federation_id: federation.id,
  sanction_status: 'pending',
  federation_sanction_status: 'pending',
  is_visible: false,
  event_status: null,
  cancelled_at: null,
};

function setup(events = [event], { beforeUpdate, asFederation = false } = {}) {
  const rows = events.map(item => ({ ...item }));
  const writes = [];
  const delivered = [];
  const tables = {
    calendar: rows,
    organisations: [{ ...organisation, federation_id: federation.id, contact_email: 'host@example.test' }],
    federation_members: [{ federation_id: federation.id, user_email: 'reviewer@example.test', role: 'owner' }],
    admin_sidebar_permissions: [],
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: context.userId, email: 'reviewer@example.test' } } }) },
    async rpc(method) {
      if (method === 'account_is_active') return { data: true };
      if (method === 'is_super_admin') return { data: !asFederation };
      assert.fail(`Unexpected RPC: ${method}`);
    },
    functions: { invoke: async (_method, { body }) => { delivered.push(body); return { data: {} }; } },
    from(table) {
      const predicates = [];
      let patch;
      const matched = () => tables[table].filter(row => predicates.every(matches => matches(row)));
      const query = {
        select() { return query; },
        eq(field, value) { predicates.push(row => row[field] === value); return query; },
        is(field, value) { predicates.push(row => (row[field] ?? null) === value); return query; },
        in(field, values) { predicates.push(row => values.includes(row[field])); return query; },
        ilike(field, pattern) { predicates.push(row => row[field] === pattern.slice(1, -1)); return query; },
        or(condition) {
          assert.equal(condition, 'event_status.is.null,event_status.neq.cancelled');
          predicates.push(row => row.event_status !== 'cancelled');
          return query;
        },
        order() { return query; },
        async range(first, last) { return { data: matched().slice(first, last + 1).map(row => ({ ...row })) }; },
        update(value) { patch = value; beforeUpdate?.(rows[0]); return query; },
        async maybeSingle() {
          const matches = matched();
          assert.ok(matches.length < 2);
          const row = matches[0];
          if (patch && row) {
            writes.push(patch);
            Object.assign(row, patch);
          }
          return { data: row ? { ...row } : null };
        },
      };
      return query;
    },
  };
  return { client, rows, writes, delivered };
}

const readPlatform = (client, target = event) => loadEntityDecision(client, 'organisations', organisation, 'sanction', target, context);
const submitPlatform = (client, review, outcome, notes = '') =>
  saveEntityDecision(client, 'organisations', organisation, review, outcome, notes, context);

test('platform approval waits for federation review and still permits rejection', async () => {
  for (const federationStatus of ['pending', 'rejected', 'unknown']) {
    const { client, writes, delivered } = setup([{ ...event, federation_sanction_status: federationStatus }]);
    const review = await readPlatform(client);
    assert.match(review.approvalBlock, /federation/i);
    await assert.rejects(submitPlatform(client, review, 'approve'), /federation/i);
    assert.equal(writes.length, 0);
    assert.equal(delivered.length, 0);

    await submitPlatform(client, review, 'reject', 'Review declined');
    assert.deepEqual(writes, [{ sanction_status: 'rejected', is_visible: false, rejection_notes: 'Review declined' }]);
    assert.equal(delivered[0].template, 'event_rejected');
  }
});

test('platform approval accepts every legacy eligible federation state and keeps that decision', async () => {
  for (const federationStatus of [null, 'not_requested', 'approved']) {
    const { client, rows, writes, delivered } = setup([{ ...event, federation_sanction_status: federationStatus }]);
    const review = await readPlatform(client);
    assert.equal(review.approvalBlock, undefined);
    await submitPlatform(client, review, 'approve');
    assert.deepEqual(writes, [{ sanction_status: 'approved', is_visible: true }]);
    assert.equal(rows[0].federation_sanction_status, federationStatus);
    assert.equal(delivered[0].template, 'event_sanctioned');
  }
});

test('approval compares federation and cancellation fields at the moment of the write', async () => {
  for (const change of [
    { federation_sanction_status: 'pending' },
    { federation_id: 'different-federation' },
    { event_status: 'cancelled' },
    { cancelled_at: '2026-12-09T09:00:00Z' },
  ]) {
    const { client, rows, writes, delivered } = setup([{ ...event, federation_sanction_status: 'approved' }], {
      beforeUpdate: row => Object.assign(row, change),
    });
    const review = await readPlatform(client);
    await assert.rejects(submitPlatform(client, review, 'approve'), /did not confirm/i);
    assert.equal(rows[0].sanction_status, 'pending');
    assert.equal(rows[0].is_visible, false);
    assert.equal(writes.length, 0);
    assert.equal(delivered.length, 0);
  }
});

test('cancelled sanction requests are excluded from both queues and cannot be opened directly', async () => {
  const events = [
    event,
    { ...event, id: 96, event_status: 'cancelled' },
    { ...event, id: 97, cancelled_at: '2026-12-09T09:00:00Z' },
    { ...event, id: 98, event_status: 'scheduled' },
  ];
  for (const [kind, entity] of [['organisations', organisation], ['federations', federation]]) {
    const { client } = setup(events);
    const result = await loadEntityDecisionTargets(client, kind, entity, context);
    assert.deepEqual(result.sanctions.map(row => row.id), [95, 98]);
    for (const cancelled of events.slice(1, 3)) {
      await assert.rejects(loadEntityDecision(client, kind, entity, 'sanction', cancelled, context), /cancelled/i);
    }
  }
});

test('the assigned federation owner can review its pending request', async () => {
  const { client, rows, writes } = setup([event], { asFederation: true });
  const review = await loadEntityDecision(client, 'federations', federation, 'sanction', event, context);
  assert.equal(review.approvalBlock, undefined);
  await saveEntityDecision(client, 'federations', federation, review, 'approve', '', context);
  assert.deepEqual(writes, [{ sanction_status: 'approved', federation_sanction_status: 'approved', is_visible: true }]);
  assert.equal(rows[0].is_visible, true);
});
