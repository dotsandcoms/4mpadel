import assert from 'node:assert/strict';
import test from 'node:test';
import { registrationIssues } from '../src/pages/admin-preview/tournament/utils/drawPlayerReview.js';

const event = { id: 903, license_required_default: true };
const entry = { full_name: 'Fictional player', email: 'player@example.test', partner_name: 'Fictional partner',
  partner_email: 'partner@example.test', payment_status: 'paid' };
const eligibility = (full, temporary = false) => ({ event_license: { event_id: event.id, full, temporary } });
const profiles = new Map([
  [entry.email, eligibility(true)],
  [entry.partner_email, eligibility(false)],
]);

test('each division uses its saved licence policy and optional still requires payment', () => {
  const optional = { license_required: false };
  const required = { license_required: true };
  assert.deepEqual(registrationIssues(entry, profiles, event, optional), []);
  assert.deepEqual(registrationIssues({ ...entry, payment_status: 'pending' }, profiles, event, optional),
    ['Entry payment outstanding']);
  assert.deepEqual(registrationIssues(entry, profiles, event, required), ['Fictional partner: licence not verified']);
  const covered = new Map(profiles).set(entry.partner_email, eligibility(false, true));
  assert.deepEqual(registrationIssues({ ...entry, payment_status: 'comped' }, covered, event, required), []);
});

test('a null or absent division policy preserves the existing licence check', () => {
  for (const division of [undefined, {}, { license_required: null }]) {
    assert.deepEqual(registrationIssues(entry, profiles, event, division), ['Fictional partner: licence not verified']);
  }
});
