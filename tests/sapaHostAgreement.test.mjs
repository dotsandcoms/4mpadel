import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { agreementTitle, agreementIntro, agreementTerms, agreementText } from '../supabase/functions/_shared/sapa-host-agreement.js';
import { hostAgreementEmail } from '../supabase/functions/deliver-sapa-host-agreements/template.ts';
import { deliverHostAgreements } from '../supabase/functions/deliver-sapa-host-agreements/delivery.ts';

const sender = 'notifications.example.org';
const details = {
  email: 'host@example.org',
  summary: { id: '616', host: 'Tour & Club', event: 'JHB <Open>', tier: 'Super Gold', start: '2027-04-09', end: '2027-04-12' },
};

test('the approved text, signed-in review and email all use the same 14 terms', () => {
  const migration = readFileSync('supabase/migrations/20261218080537_sapa_host_agreement.sql', 'utf8');
  assert.ok(migration.includes(createHash('sha256').update(agreementText).digest('hex')));
  assert.equal(agreementTerms.length, 14);
  const { subject, to, html } = hostAgreementEmail(details, sender);
  assert.deepEqual(to, [details.email]);
  assert.equal(subject, 'SAPA host invitation | JHB <Open>');
  for (const expected of ['<!-- 4M email content -->', 'Tour &amp; Club', 'JHB &lt;Open&gt;', '9–12 April 2027',
    'Super Gold', agreementTitle, agreementIntro, ...agreementTerms.flat(), 'https://4mpadel.co.za/admin/calendar?calendarEvent=616']) {
    assert.ok(html.includes(expected), expected);
  }
  assert.doesNotMatch(html, /<Open>|host@example|review_key|decide_sapa_event/);
  assert.throws(()=>hostAgreementEmail({ ...details, email: 'unrelated@example.org,host@example.org' }, sender));
  assert.throws(()=>hostAgreementEmail({ ...details, summary: { ...details.summary, id: '5&action=accept' } }, sender));
  assert.throws(()=>hostAgreementEmail(details, 'onboarding@resend.dev'));
});

test('a retry sends a single copy with the same provider key and holds stale invitations', async () => {
  const calls = [];
  let current = true;
  const db = { rpc(method, { p_action, p_data }) {
    assert.equal(method, 'sapa_host_email_jobs');
    if (p_action === 'claim') return { data: [{ id: 'review', lease: 'lease', details }] };
    assert.equal(p_data.lease, 'lease');
    if (p_action === 'prepare') {
      assert.equal(p_data.email, details.email);
      assert.deepEqual(p_data.summary, details.summary);
      return { data: current };
    }
    return { data: true };
  } };
  const send = async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    const message = JSON.parse(init.body);
    assert.deepEqual(message.to, [details.email]);
    assert.ok(!message.cc && !message.bcc);
    calls.push([init.headers['Idempotency-Key'], init.body]);
    return Response.json({ id: 'ok' }, { status: calls.length === 1 ? 429 : 200 });
  };
  assert.equal((await deliverHostAgreements(db, 'mock', sender, send)).pending, 1);
  assert.equal((await deliverHostAgreements(db, 'mock', sender, send)).accepted, 1);
  current = false;
  assert.equal((await deliverHostAgreements(db, 'mock', sender, send)).held, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'sapa-host/review');
  assert.deepEqual(calls[0], calls[1]);
});
