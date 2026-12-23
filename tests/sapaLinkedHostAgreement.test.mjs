import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { canRespondToSapaHostAgreement } from '../src/pages/admin-preview/sapaHostAgreementNavigation.js';

const host = { id: '4m-padel-events', status: 'approved', member_role: 'owner' };
const platformHost = { role: 'super_admin', orgs: [host] };

test('host agreement eligibility requires current owner or admin membership and event access', () => {
  assert.equal(canRespondToSapaHostAgreement(platformHost, host.id, 42), true);
  assert.equal(canRespondToSapaHostAgreement({ role: 'super_admin' }, host.id, 42), false);
  assert.equal(canRespondToSapaHostAgreement({ orgs: [{ ...host, member_role: 'viewer' }] }, host.id, 42), false);
  assert.equal(canRespondToSapaHostAgreement({ orgs: [{ ...host, legacy_owner: true }] }, host.id, 42), false);
  const assignedHost = { role: 'custom', orgs: [{ ...host, member_role: 'admin' }],
    module_permissions: { 'event-mgmt': { allowedEvents: [42] } } };
  assert.equal(canRespondToSapaHostAgreement(assignedHost, host.id, '42'), true);
  assert.equal(canRespondToSapaHostAgreement(assignedHost, host.id, 43), false);
  assert.equal(canRespondToSapaHostAgreement(assignedHost, 'another-host', 42), false);
});

test('organisation linked records show the current host agreement separately from sanction', async () => {
  const bundle = await build({
    entryPoints: ['src/pages/admin-preview/EntityProfileOverview.jsx'], bundle: true,
    packages: 'external', platform: 'node', format: 'cjs', jsx: 'automatic', loader: { '.css': 'empty' }, write: false,
  });
  const module = { exports: {} };
  vm.runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports, URLSearchParams, require: createRequire(import.meta.url) });
  const { LinkedRecords } = module.exports;
  const event = { id: 42, event_name: 'SA Nationals 2027', start_date: '2027-09-09', is_manual: true,
    sapa_status: 'Major', sanction_status: 'draft', federation_sanction_status: 'approved',
    sapa_rules_status: 'pending', sapa_review_key: 'offer' };
  const render = (events, permissions = platformHost) => renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(LinkedRecords, { events, hostOrganisationId: host.id,
      canReviewHostAgreement: eventId => canRespondToSapaHostAgreement(permissions, host.id, eventId) })));
  const pending = render([event]);
  assert.match(pending, />Approved<\/span>/);
  assert.match(pending, /Awaiting host acceptance/);
  assert.match(pending, /href="\/admin\/calendar\?calendarEvent=42&amp;org=4m-padel-events"/);
  assert.doesNotMatch(render([event], { role: 'super_admin' }), /Review host agreement/);

  const accepted = render([{ ...event, sapa_rules_status: 'accepted' }]);
  assert.match(accepted, /Host agreement accepted/);
  assert.doesNotMatch(accepted, /Review host agreement/);
  assert.doesNotMatch(render([{ ...event, cancelled_at: '2026-12-01' }]), /Review host agreement|Awaiting host acceptance/);

  const legacy = { ...event, sanction_status: 'approved', sapa_rules_status: null, sapa_review_key: null };
  assert.match(render([legacy]), /No host agreement recorded/);
  assert.doesNotMatch(render([{ ...legacy, sapa_status: 'None' }]), /No host agreement recorded/);
});
