import assert from 'node:assert/strict';
import test from 'node:test';
import { loadOrganisationActivity, loadOrganisationActivityDetails, loadSanctionHistory } from '../src/pages/admin-preview/organisationActivityData.js';

const context = { userId: 'staff', scopeId: 'all', signal: new AbortController().signal };
function fixture(...responses) {
  const queries = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: context.userId, email: 'staff@example.test' } } }) },
    rpc: async name => ({ data: ['account_is_active', 'is_super_admin'].includes(name) }),
    from(table) {
      assert.equal(table, 'org_audit_log');
      const query = { order: [] };
      queries.push(query);
      return {
        select(fields) { query.fields = fields; return this; },
        in(...filter) { query.filter = filter; return this; },
        eq(...filter) { (query.matches ??= []).push(filter); return this; },
        limit(count) { query.limit = count; return this; },
        order(field, options) { query.order.push([field, options.ascending]); return this; },
        range(...range) { query.range = range; return this; },
        abortSignal(signal) { query.signal = signal; return this; },
        maybeSingle() { return responses.shift(); },
        then(resolve) { resolve(responses.shift()); },
      };
    },
  };
  return { client, queries };
}

test('activity uses the live organisation_id, filters both historical spellings and keeps one lookahead row', async () => {
  const data = Array.from({ length: 26 }, (_, id) => ({ id, organisation_id: 'club' }));
  const { client, queries } = fixture({ data });
  const page = await loadOrganisationActivity(client, context, 'organisation', 2);
  assert.deepEqual(page, { rows: data.slice(0, 25), hasMore: true });
  assert.equal(queries.length, 1);
  assert.ok(queries[0].fields.split(',').includes('organisation_id'));
  assert.doesNotMatch(queries[0].fields, /organization_id|\*/);
  assert.deepEqual(queries[0].filter, ['entity_type', ['organisation', 'organization']]);
  assert.deepEqual(queries[0].range, [25, 50]);
  assert.deepEqual(queries[0].order, [['created_at', false], ['id', false]]);
  assert.equal(queries[0].signal, context.signal);
});

test('only a missing organisation_id triggers the original migration alias, retaining filters and paging', async () => {
  const { client, queries } = fixture(
    { error: { code: '42703', message: 'column org_audit_log.organisation_id does not exist' } },
    { data: [{ id: '42', organisation_id: 'club' }] },
  );
  const page = await loadOrganisationActivity(client, context, 'event', 1);
  assert.deepEqual(page, { rows: [{ id: '42', organisation_id: 'club' }], hasMore: false });
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[0].filter, ['entity_type', ['event', 'division']]);
  assert.deepEqual(queries[1], { ...queries[0], fields: queries[0].fields.replace('organisation_id', 'organisation_id:organization_id') });
});

test('unrelated database errors are returned without a second query', async () => {
  for (const error of [
    { code: '42703', message: 'column org_audit_log.actor_email does not exist' },
    { code: '42501', message: 'permission denied' },
  ]) {
    const { client, queries } = fixture({ error });
    await assert.rejects(loadOrganisationActivity(client, context, '', 1), actual => actual === error);
    assert.equal(queries.length, 1);
  }
});

test('activity and details stay platform-only and details are loaded for the selected ID', async () => {
  const details = { changes: { status: { from: 'pending', to: 'approved' } } };
  const { client, queries } = fixture({ data: { id: '42', details } });
  const scoped = { ...context, scopeId: 'org:club' };
  await assert.rejects(loadOrganisationActivity(client, scoped, '', 1), /platform super-admin/);
  await assert.rejects(loadOrganisationActivityDetails(client, scoped, '42'), /platform super-admin/);
  assert.equal(queries.length, 0);
  assert.deepEqual(await loadOrganisationActivityDetails(client, context, '42'), details);
  assert.equal(queries[0].fields, 'id,details');
  assert.deepEqual(queries[0].matches, [['id', '42']]);
});

test('sanction history only reads the selected host and exact event for an active platform reviewer', async () => {
  const venue = { from: 'Central Courts', to: 'Riverside' };
  const { client, queries } = fixture(
    { error: { code: '42703', message: 'column org_audit_log.organisation_id does not exist' } },
    { data: [
      { created_at: '2026-12-10', venue, payment_account_number: { from: 'private', to: 'private' } },
      { action: 'event.created', created_at: '2026-12-08', initial: 'pending' },
    ] },
    { error: { code: '42501' } },
  );
  const id = '9007199254740993';
  const grant = { superAdmin: true };
  assert.equal(await loadSanctionHistory(client, context, { superAdmin: false }, id, 'club'), null);
  assert.equal(await loadSanctionHistory(client, { ...context, scopeId: 'org:club' }, grant, id, 'club'), null);
  assert.equal(await loadSanctionHistory(client, context, grant, id, null), null);
  assert.equal(queries.length, 0);
  const history = await loadSanctionHistory(client, context, grant, id, 'club');
  assert.deepEqual(history.edits, [{ at: '2026-12-10', fields: { venue } }]);
  assert.equal(history.submittedAt, '2026-12-08');
  assert.deepEqual(queries[1].matches, [['entity_type', 'event'], ['entity_id', id], ['organization_id', 'club']]);
  assert.match(queries[1].fields, /venue:details->changes->venue/);
  assert.match(queries[1].fields, /status:details->changes->federation_sanction_status/);
  assert.doesNotMatch(queries[1].fields, /actor_email|payment|\*|,details(,|$)/);
  assert.deepEqual(await loadSanctionHistory(client, context, grant, id, 'club'), { unavailable: true });
});

test('4M publication reviews use the platform submission boundary for saved edits', async () => {
  const { client, queries } = fixture({ data: [
    { created_at: '2026-12-16', status: { from: 'draft', to: 'pending' }, sapa_status: { from: 'None', to: 'Silver' } },
    { created_at: '2026-12-10', venue: { from: 'Old', to: 'New' } },
  ] });
  const history = await loadSanctionHistory(client, context, { superAdmin: true }, '10', 'club', 'sanction_status');
  assert.match(queries[0].fields, /status:details->changes->sanction_status/);
  assert.doesNotMatch(queries[0].fields, /federation_sanction_status/);
  assert.deepEqual(history.edits, [{ at: '2026-12-16', fields: { sapa_status: { from: 'None', to: 'Silver' } } }]);
});
