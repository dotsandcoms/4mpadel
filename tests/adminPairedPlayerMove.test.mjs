import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hostDivisionMoveOptions } from '../src/pages/admin-preview/hostDivisionMove.js';
import { isExactMovePair } from '../src/pages/admin-preview/registrationTeamManagement.js';

const fixture = {};
const module = { exports: {} };
const { outputFiles } = await build({
  stdin: {
    contents: `
      export { default as EventMoveDialog } from './src/pages/admin-preview/EventMoveDialog.jsx';
      export { saveEventMove } from './src/pages/admin-preview/saveEventMove.js';
    `,
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  bundle: true,
  write: false,
  loader: { '.css': 'empty' },
  plugins: [{
    name: 'division-move-fixture',
    setup(builder) {
      const mocks = {
        supabaseClient: 'export const supabase = new Proxy({}, { get: (_target, key) => fixture.client[key] });',
        emails: 'export const sendEmail = (...args) => fixture.emails.push(args);',
        eventActivityLog: 'export const logEventActivity = entry => fixture.activity.push(entry);',
      };
      builder.onResolve({ filter: /\/(supabaseClient|emails|eventActivityLog)$/ }, ({ path }) => ({
        path: path.split('/').at(-1), namespace: 'fixture',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: mocks[path] }));
    },
  }],
});
new Function('require', 'module', 'exports', 'fixture', outputFiles[0].text)(
  createRequire(import.meta.url), module, module.exports, fixture,
);
const { EventMoveDialog, saveEventMove } = module.exports;

const event = { id: 101, event_name: 'Local paired players fixture', is_manual: true };
const source = { id: '9f24759e-8c40-4307-a5fd-b52d721d4807', name: 'Open', event_id: event.id, entry_fee: 500 };
const target = { id: 'c754dc7a-92ff-4506-8930-6d038adfd005', name: 'Advanced', event_id: event.id, entry_fee: 600 };
const divisions = [source, target];
const moving = {
  id: '08e5b10e-67a2-4bd8-9848-f482faec4df6', event_id: event.id, full_name: 'Player Moving',
  email: 'moving@example.test', partner_email: 'staying@example.test', partner_name: 'Player Staying',
  division: source.name, division_id: source.id, status: 'registered', payment_status: 'paid',
};
const staying = {
  ...moving, id: 'bbe8e3fe-bbf0-4f30-bb19-820280607446', full_name: moving.partner_name, email: moving.partner_email,
  partner_email: moving.email, partner_name: moving.full_name,
};
function mockMove({ registrations = [moving, staying], role = 'super_admin', rejection, confirmation } = {}) {
  const calls = [], reads = [], updates = [];
  const tables = { event_registrations: registrations, tournament_divisions: divisions, admin_sidebar_permissions: [{ role }] };
  fixture.activity = [];
  fixture.emails = [];
  fixture.client = {
    auth: { getUser: async () => ({ data: { user: { id: 'actor', email: 'admin@example.test' } } }) },
    from(table) {
      reads.push(table);
      const filters = [];
      const query = {
        select: () => query,
        eq(field, value) { filters.push([field, value]); return query; },
        order: () => query,
        range: async (start, end) => ({
          data: tables[table].filter(row => filters.every(([field, value]) => row[field] === value)).slice(start, end + 1),
        }),
        maybeSingle: async () => ({ data: tables[table][0] }),
        update(values) { updates.push({ table, values, filters }); return query; },
      };
      return query;
    },
    async rpc(name, args) {
      calls.push({ name, args });
      if (name !== 'admin_reviewed_move_registration_division') return {};
      if (rejection) return { error: rejection };
      return { data: confirmation ?? { entries: args.p_entries.map(({ id }) => ({ id, payment_status: 'pending' })) } };
    },
  };
  return { calls, reads, updates };
}

test('the platform review names the player who moves and the partner who stays', () => {
  const markup = renderToStaticMarkup(React.createElement(EventMoveDialog, {
    event, team: [moving], stayingPlayer: staying, divisions, onClose() {},
  }));
  assert.match(markup, /Move one player/);
  assert.match(markup, /Player Moving<\/strong><span>Moving from Open/);
  assert.match(markup, /Player Staying<\/strong><span>Stays in Open/);
  assert.match(markup, /This unpairs the team and emails the player who moves/);
  assert.match(markup, /Confirm player move/);
});

test('the individual action requires an exact pair and the host workflow still offers the whole team', () => {
  assert.equal(isExactMovePair([moving, staying], [moving, staying], divisions), true);
  const third = { ...staying, id: 'other', email: 'other@example.test' };
  assert.equal(isExactMovePair([moving, staying], [moving, staying, third], divisions), false);
  assert.equal(isExactMovePair([moving, { ...staying, division_id: null }], [moving, staying], divisions), false);
  assert.equal(isExactMovePair([moving, { ...staying, event_id: 2 }], [moving, staying], divisions), false);
  assert.equal(hostDivisionMoveOptions(event, [moving], divisions), null);
  assert.deepEqual(hostDivisionMoveOptions(event, [moving, staying], divisions), { source, targets: [target] });
});

test('an approved move submits both reviewed snapshots and leaves receipts to the server', async () => {
  const { calls, reads, updates } = mockMove();
  await saveEventMove({ event, team: [moving], stayingPlayer: staying, targetId: target.id });
  assert.deepEqual(calls[0], {
    name: 'admin_reviewed_move_registration_division',
    args: {
      p_event_id: event.id, p_target_division_id: target.id, p_source_fee: 500, p_target_fee: 600,
      p_entries: [{ id: moving.id, email: moving.email, partner_email: staying.email, division: source.name,
        division_id: source.id, status: moving.status, payment_status: moving.payment_status }],
      p_staying_entry: { id: staying.id, email: staying.email, partner_email: moving.email, division: source.name,
        division_id: source.id, status: staying.status, payment_status: staying.payment_status },
    },
  });
  assert.deepEqual(calls.slice(1).map(({ name, args }) => [name, args.p_email, args.p_is_paid]), [
    ['reassign_tournament_participant_division', moving.email, false],
  ]);
  assert.deepEqual([...new Set(reads)], ['admin_sidebar_permissions', 'event_registrations', 'tournament_divisions']);
  assert.deepEqual(updates, []);
  assert.deepEqual(fixture.emails.map(([email, _template, vars]) => [email, vars.paymentReviewRequired]), [[moving.email, true]]);
  assert.deepEqual(fixture.activity, []);
});

test('follow-up actions use the committed payment status, even when the target fee is higher', async () => {
  const { calls } = mockMove({ confirmation: { entries: [{ id: moving.id, payment_status: 'paid' }] } });
  const result = await saveEventMove({ event, team: [moving], stayingPlayer: staying, targetId: target.id });
  assert.equal(result.anyOwesMore, false);
  assert.equal(calls[1].args.p_is_paid, true);
  assert.deepEqual(fixture.emails.map(([email, _template, vars]) => [email, vars.paymentReviewRequired]), [[moving.email, false]]);
});

test('an unexpected confirmation keeps notifications and roster follow-ups unsent', async () => {
  const { calls } = mockMove({ confirmation: { entries: [{ id: staying.id, payment_status: 'paid' }] } });
  await assert.rejects(saveEventMove({ event, team: [moving], stayingPlayer: staying, targetId: target.id }), /confirmation could not be verified/);
  assert.equal(calls.length, 1);
  assert.deepEqual(fixture.emails, []);
});

test('changed fees, account and workspace stop before the move', async () => {
  for (const [changes, message] of [
    [{ expectedFees: { source: 400, target: 600 } }, /entry fees changed/],
    [{ session: { user: { id: 'another-user' } } }, /signed-in account changed/],
    [{ scopeId: 'org:other' }, /platform workspace/],
  ]) {
    const { calls, updates } = mockMove();
    await assert.rejects(saveEventMove({ event, team: [moving], stayingPlayer: staying, targetId: target.id, ...changes }), message);
    assert.deepEqual([calls, updates, fixture.emails, fixture.activity], [[], [], [], []]);
  }
});

test('the existing solo and whole-team platform moves still submit the selected rows', async () => {
  const solo = { ...moving, partner_email: null, partner_name: null };
  const soloFixture = mockMove({ registrations: [solo] });
  await saveEventMove({ event, team: [solo], targetId: target.id });
  assert.deepEqual(soloFixture.calls[0].args.p_entries.map(row => row.id), [solo.id]);
  assert.equal(Object.hasOwn(soloFixture.calls[0].args, 'p_staying_entry'), false);

  const teamFixture = mockMove();
  await saveEventMove({ event, team: [moving, staying], targetId: target.id });
  assert.deepEqual(teamFixture.calls[0].args.p_entries.map(row => row.id), [moving.id, staying.id]);
});

test('stale partners, organiser credentials and rejected RPCs stop without follow-up writes', async () => {
  for (const [options, expectedError] of [
    [{ registrations: [moving, { ...staying, status: 'withdrawn' }] }, /pair has changed/],
    [{ registrations: [moving] }, /pair has changed/],
    [{ role: 'organiser' }, /verified super-admin/],
    [{ rejection: new Error('Target has no remaining capacity') }, /no remaining capacity/],
    [{ rejection: { code: 'PGRST202' } }, /unavailable on this connection/],
  ]) {
    const { calls, updates } = mockMove(options);
    await assert.rejects(saveEventMove({ event, team: [moving], stayingPlayer: staying, targetId: target.id }), expectedError);
    assert.deepEqual(calls.map(({ name }) => name), options.rejection ? ['admin_reviewed_move_registration_division'] : []);
    assert.deepEqual([updates, fixture.emails, fixture.activity], [[], [], []]);
  }
});
