import assert from 'node:assert/strict';
import test from 'node:test';
import { hostDivisionMoveNoticeScope, sendReviewedHostDivisionMoveNotices } from '../supabase/functions/send-email/host-division-move-notices.mjs';
import { sendHostDivisionMoveNotices } from '../src/pages/admin-preview/hostDivisionMoveNotices.js';

const eventId = '9007199254740997';
const organisationId = '50000000-0000-4000-8000-000000000001';
const reviewToken = 'a'.repeat(64);
const scope = { p_event: eventId, p_organisation: organisationId, p_review_token: reviewToken };
const notices = [
  { id: '50000000-0000-4000-8000-000000000011', to: 'one@example.invalid', playerName: '<Player One>',
    eventName: 'Synthetic Open', fromDivision: 'Open', toDivision: 'A & B', feeChange: 'same', paymentPending: false },
  { id: '50000000-0000-4000-8000-000000000012', to: 'two@example.invalid', playerName: 'Player Two',
    eventName: 'Synthetic Open', fromDivision: 'Open', toDivision: 'A & B', feeChange: 'higher', paymentPending: true },
];

test('notice scope keeps the exact calendar ID and ignores browser recipients', () => {
  const input = { eventId, organisationId, reviewToken, to: 'unrelated@example.invalid' };
  assert.deepEqual(hostDivisionMoveNoticeScope(input), scope);
  for (const event of [Number(eventId), '9223372036854775808', '063', '1.2']) {
    assert.equal(hostDivisionMoveNoticeScope({ ...input, eventId: event }), null);
  }
  assert.equal(hostDivisionMoveNoticeScope({ ...input, reviewToken: 'fake' }), null);
});

test('a lost receipt acknowledgement retries the exact provider key and never moves the entry again', async () => {
  const accepted = new Set(), provider = new Map(), requests = [];
  let loseAcknowledgement = true;
  const run = () => sendReviewedHostDivisionMoveNotices({
    scope, from: '4M Padel <fixture@example.invalid>', apiKey: 'fictional',
    caller: { async rpc(name, args) {
      assert.deepEqual([name, args], ['get_host_division_move_notices', scope]);
      return { data: { eventId, organisationId, accepted: accepted.size, pending: 2 - accepted.size,
        notices: notices.filter(row => !accepted.has(row.id)) } };
    } },
    service: { async rpc(name, args) {
      assert.equal(name, 'record_host_division_move_email');
      assert.equal(args.p_provider_id, provider.get(`host-division-move/${args.p_notice}`));
      if (!loseAcknowledgement || args.p_notice === notices[0].id) accepted.add(args.p_notice);
      return { data: accepted.has(args.p_notice) };
    } },
    send: async (url, options) => {
      assert.equal(url, 'https://api.resend.com/emails');
      const key = options.headers['Idempotency-Key'];
      requests.push({ key, body: JSON.parse(options.body) });
      if (!provider.has(key)) provider.set(key, `resend-${provider.size+1}`);
      return Response.json({ id: provider.get(key) });
    },
  });
  assert.deepEqual((await run()).body, { eventId, organisationId, accepted: 1, pending: 1 });
  loseAcknowledgement = false;
  assert.deepEqual((await run()).body, { eventId, organisationId, accepted: 2, pending: 0 });
  await run();
  assert.equal(requests.length, 3);
  assert.equal(provider.size, 2);
  assert.deepEqual(requests[1], requests[2]);
  assert.deepEqual(requests.slice(0, 2).map(({ body }) => body.to[0]), ['one@example.invalid', 'two@example.invalid']);
  assert.match(requests[0].body.html, /&lt;Player One&gt;.*A &amp; B/);
  assert.match(requests[1].body.html, new RegExp(`/calendar/${eventId}`));
});

test('only exact authorised saved notices can open the email provider', async () => {
  const run = result => sendReviewedHostDivisionMoveNotices({
    scope, caller: { rpc: async () => result }, service: { rpc: () => assert.fail('Unverified receipt') },
    from: '4M', apiKey: 'fictional', send: async () => assert.fail('Unverified provider dispatch'),
  });
  assert.equal((await run({ error: { code: '42501' } })).status, 403);
  assert.equal((await run({ data: null })).status, 404);
  const reviewData = { eventId, organisationId, accepted: 0, pending: 2, notices };
  assert.equal((await run({ data: { ...reviewData, eventId: '517' } })).status, 503);
  assert.equal((await run({ data: { ...reviewData, notices: [notices[0], notices[0]] } })).status, 503);
});

test('New Admin only accepts the saved move’s notice counters', async () => {
  const args = { eventId, organisationId, reviewToken };
  const invoke = data => ({ functions: { async invoke(name, { body }) {
    assert.equal(name, 'send-email');
    assert.deepEqual(body, { ...args, action: 'host_division_move_notices' });
    return { data };
  } } });
  const result = { eventId, organisationId, accepted: 1, pending: 1 };
  assert.deepEqual(await sendHostDivisionMoveNotices({ ...args, client: invoke(result) }), { accepted: 1, pending: 1 });
  await assert.rejects(sendHostDivisionMoveNotices({ ...args, client: invoke({ ...result, eventId: '517' }) }), /status is unavailable/);
});
