import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { transform } from 'esbuild';
const { code } = await transform(await fs.readFile(new URL('../supabase/functions/send-email/registration-payment.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'esm' });
const { registrationEmailAllowed } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
function database(entries, failure = false, payments = []) {
  let calls = 0;
  return { get calls() { return calls; }, from(table) {
    assert.ok(['event_registrations', 'payments'].includes(table)); calls++;
    const filters = [];
    const result = () => (table === 'payments' ? payments : entries).filter(row => filters.every(filter => filter(row)));
    const error = failure ? new Error('offline') : null;
    return { select() { return this; }, eq(key, value) { filters.push(row => row[key] === value); return this; },
      neq(key, value) { filters.push(row => row[key] !== value); return this; },
      in(key, values) { filters.push(row => values.includes(row[key])); return this; },
      async maybeSingle() { return { data: result()[0] ?? null, error }; },
      then(resolve) { resolve({ data: result(), error }); } };
  } };
}
const row = { event_id: 570, division: 'Open', email: 'player@example.test', partner_email: 'partner@example.test', status: 'registered', payment_status: 'pending' };
for (const template of ['event_registration', 'payment_confirmation', 'partner_entry_paid']) {
  test(`${template}: a started checkout or unpaid record sends no confirmation`, async () => {
    for (const rows of [[], [row], [{ ...row, payment_status: 'processing' }], [{ ...row, payment_status: 'failed' }]]) {
      assert.equal(await registrationEmailAllowed(database(rows), template, { eventId: 570, paid: true }, row.email), false);
    }
  });
  test(`${template}: only the actual confirmed recipient for this event is eligible`, async () => {
    const paid = { ...row, payment_status: 'paid' };
    assert.equal(await registrationEmailAllowed(database([paid]), template, { eventId: 570 }, row.email), true);
    assert.equal(await registrationEmailAllowed(database([paid]), template, { eventId: 571 }, row.email), false);
    assert.equal(await registrationEmailAllowed(database([paid]), template, { eventId: 570 }, [row.email, 'other@example.test']), false);
    assert.equal(await registrationEmailAllowed(database([{ ...paid, status: 'withdrawn' }]), template, { eventId: 570 }, row.email), false);
  });
}
test('partner invitations wait for the booking player’s confirmed payment', async () => {
  assert.equal(await registrationEmailAllowed(database([row]), 'partner_invite', { eventId: 570 }, row.partner_email), false);
  assert.equal(await registrationEmailAllowed(database([{ ...row, payment_status: 'paid' }]), 'partner_invite', { eventId: 570 }, row.partner_email), true);
});
test('omitting the event cannot bypass the confirmation gate', async () => {
  const db = database([]);
  for (const template of ['event_registration', 'partner_invite', 'partner_entry_paid', 'payment_confirmation']) assert.equal(await registrationEmailAllowed(db, template, {}, row.email), false);
  assert.equal(db.calls, 0);
});
test('database errors stop delivery instead of sending an unverified confirmation', async () => {
  await assert.rejects(registrationEmailAllowed(database([], true), 'event_registration', { eventId: 570 }, row.email), /offline/);
});
test('a paid first division cannot authorise confirmation of an unpaid second division', async () => {
  const db = database([{ ...row, payment_status: 'paid' }, { ...row, division: 'Mixed' }]);
  assert.equal(await registrationEmailAllowed(db, 'event_registration', { eventId: 570, division: 'Mixed', paid: true }, row.email), false);
  assert.equal(await registrationEmailAllowed(db, 'event_registration', { eventId: 570, division: 'Open, Mixed', paid: true }, row.email), false);
  assert.equal(await registrationEmailAllowed(db, 'event_registration', { eventId: 570, division: 'Open', paid: true }, row.email), true);
});

test('test registrations cannot authorize player or partner email', async () => {
  const paidTest = { ...row, payment_status: 'paid', is_test: true };
  for (const template of ['event_registration', 'payment_confirmation', 'partner_entry_paid', 'partner_invite']) {
    const recipient = template === 'partner_invite' ? row.partner_email : row.email;
    assert.equal(await registrationEmailAllowed(database([paidTest]), template, { eventId: 570 }, recipient), false);
  }
});

test('a verified test receipt cannot authorize email for an existing live entry', async () => {
  const paidEntry = { ...row, payment_status: 'paid', is_test: false };
  const receipt = { reference: 'fictional-event-receipt', status: 'success', metadata: { registrant_email: row.email } };
  for (const is_test of [true, false]) {
    const db = database([paidEntry], false, [{ ...receipt, is_test }]);
    for (const variables of [{ reference: receipt.reference }, { eventId: 570, reference: receipt.reference }]) {
      assert.equal(await registrationEmailAllowed(db, 'payment_confirmation', variables, row.email), !is_test);
    }
  }
});

const emailSource = (await fs.readFile(new URL('../supabase/functions/send-email/index.ts', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '');
const emailHandler = (await transform(emailSource, { loader: 'ts', format: 'cjs' })).code;

function stagingEmailFixture(project, signedIn = true) {
  let handler;
  const reads = [], writes = [], deliveries = [];
  const env = { SUPABASE_SERVICE_ROLE_KEY: 'server-fixture', SUPABASE_ANON_KEY: 'anon-fixture', ...project };
  const registrations = database([{ ...row, payment_status: 'paid' }]);
  vm.runInNewContext(emailHandler, {
    exports: {}, Response, Request, serve: fn => { handler = fn; },
    Deno: { env: { get(name) { reads.push(name); return env[name]; } } },
    createClient: () => ({
      auth: { getUser: async () => ({ data: { user: signedIn ? { id: 'fixture-user', email: row.email } : null } }) },
      from: name => {
        if (name === 'event_registrations') return registrations.from(name);
        writes.push(name);
        throw new Error('Unexpected email database access');
      },
      async rpc() { return { error: new Error('Organisation payout access denied') }; },
    }),
    registrationEmailAllowed,
    console: { info() {}, error() {}, warn() {} },
    fetch: async url => { deliveries.push(url); throw new Error('Unexpected email request'); },
  });
  return { reads, writes, deliveries, send(template, token = 'server-fixture', extra = {}, to = row.email) {
    return handler(new Request('https://edge.example.test/send-email', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token },
      body: JSON.stringify({ template, to, bcc: row.partner_email, variables: { eventId: 570, ...extra } }),
    }));
  } };
}

for (const [identity, project] of [
  ['project URL', { SUPABASE_URL: 'https://cefmzkwabdqqoagxhekc.supabase.co/' }],
  ['deployment ID', { SUPABASE_URL: 'https://gateway.example.test', DENO_DEPLOYMENT_ID: 'cefmzkwabdqqoagxhekc_fixture_1' }],
]) {
  test('protected Staging email suppresses delivery using its ' + identity, async () => {
    const fixture = stagingEmailFixture({ ...project, RESEND_API_KEY: 'provider-fixture-key' });
    for (const template of ['payment_confirmation', 'event_registration', 'partner_invite']) {
      const response = await fixture.send(template, 'server-fixture', {}, template === 'partner_invite' ? row.partner_email : row.email);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { success: true, skipped: true, reason: 'staging_delivery_disabled' });
    }
    assert.ok(!fixture.reads.includes('RESEND_API_KEY'));
    assert.deepEqual(fixture.writes, []);
    assert.deepEqual(fixture.deliveries, []);
  });
}

test('staging delivery suppression preserves authentication and needs no provider key', async () => {
  const project = { SUPABASE_URL: 'https://cefmzkwabdqqoagxhekc.supabase.co' };
  const caller = stagingEmailFixture(project);
  const response = await caller.send('event_registration', 'user-token');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).skipped, true);
  const outsider = stagingEmailFixture(project, false);
  assert.equal((await outsider.send('event_registration', 'invalid-token')).status, 401);
  assert.ok(!outsider.reads.includes('RESEND_API_KEY'));
  assert.deepEqual(outsider.deliveries, []);
});

test('staging keeps template-specific payout authorization before suppressing delivery', async () => {
  const fixture = stagingEmailFixture({ SUPABASE_URL: 'https://cefmzkwabdqqoagxhekc.supabase.co' });
  const response = await fixture.send('organiser_payout_request', 'user-token', {
    payoutRequestId: '20000000-0000-0000-0000-000000000001',
  });
  assert.equal(response.status, 403);
  assert.ok(!fixture.reads.includes('RESEND_API_KEY'));
  assert.deepEqual(fixture.writes, []);
  assert.deepEqual(fixture.deliveries, []);
});
