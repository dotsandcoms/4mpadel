import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSapaRequest, requiresTourLicence, sapaSubmission, submitSapaRequest } from '../src/utils/sapaSubmission.js';

const federations = [{ id: 'other', slug: 'local' }, { id: 'the-federation', slug: 'sapa' }];
const form = { sapa_status: 'Silver' };
const divisions = [
  { id: 'a', name: 'Open', requested_ranking_category: 1, originalCategory: '1' },
  { name: 'Inactive', is_active: false }, { name: 'Cancelled', cancelled_at: '2026-12-18' },
];

test('new Bronze and Silver tournaments use SAPA and need a valid category per active division', () => {
  for (const sapa_status of ['Bronze','Silver']) {
    const event = { sapa_status };
    const request = sapaSubmission(event, null, divisions, federations);
    assert.equal(request.needsReview, true);
    assert.equal(request.error, '');
    const payload = { is_visible: true };
    prepareSapaRequest(payload, request, 'draft');
    assert.deepEqual(payload, { is_visible: false, federation_id: 'the-federation', sanction_requested: true,
      federation_sanction_status: 'not_requested', sanction_status: 'draft' });
    assert.match(sapaSubmission(event, null, [], federations).error, /active division/);
    assert.match(sapaSubmission(event, null, divisions, []).error, /SAPA could not/);
    for (const value of [null, 0, 4, '2.5', '']) {
      assert.match(sapaSubmission(event, null, [{name: 'Mixed', requested_ranking_category: value}], federations).error, /Mixed/);
    }
    for (const excluded of ['is_league', 'is_weekly', 'is_quick_event']) {
      assert.equal(sapaSubmission({ ...event, [excluded]: true }, null, [], []).needsReview, false);
    }
  }
});

test('approved settings survive an unrelated edit and category changes require a new review', () => {
  const approved = { ...form, id: 1, is_visible: true, sanction_status: 'approved', federation_sanction_status: 'approved' };
  assert.equal(sapaSubmission(form, approved, [], federations).managed, false);
  const reviewed = { ...approved, sapa_sanction_key: 'key' };
  assert.equal(sapaSubmission(form, reviewed, divisions, federations).needsReview, false);
  assert.equal(sapaSubmission(form, reviewed, [{...divisions[0], requested_ranking_category: 3}], federations).needsReview, true);
  assert.equal(sapaSubmission(form, reviewed, divisions, federations, ['old']).needsReview, true);
  assert.equal(sapaSubmission(form, { ...approved, is_visible: false, federation_sanction_status: 'not_requested' }, divisions, federations).needsReview, true);
});

test('a stale or incomplete submission cannot be reported to the organiser as approved or pending', async () => {
  const payload = { sapa_status: 'Bronze', federation_id: 'fed', sanction_status: 'draft' };
  for (const result of [null, { is_visible: true, sanction_status: 'approved' }, { is_visible: false, sanction_status: 'pending' }]) {
    const filters = {};
    const query = { update() { return this; }, eq(k,v) { filters[k] = v; return this; }, select() { return this; },
      maybeSingle: async () => ({ data: result }) };
    await assert.rejects(submitSapaRequest({ from: () => query }, '400', payload, 'org'), /not confirmed/);
    assert.deepEqual(filters, { id: '400', organisation_id: 'org', sanction_status: 'draft', sapa_status: 'Bronze', federation_id: 'fed' });
    assert.equal(payload.sanction_status, 'draft');
  }
});

test('all Pro Tour divisions require a licence regardless of the editable default or tier label', () => {
  for (const sapa_status of ['Gold','Super Gold','Major','S Gold',' GOLD ']) {
    assert.equal(requiresTourLicence({ sapa_status, license_required_default: false }), true);
  }
  assert.equal(requiresTourLicence({ ...form, is_sapa_pro_tour: true }), true);
  assert.equal(requiresTourLicence(form), false);
  assert.equal(requiresTourLicence({ sapa_status: 'Gold', is_league: true }), false);
});
