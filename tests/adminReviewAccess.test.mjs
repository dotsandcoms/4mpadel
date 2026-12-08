import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyHostedReviewAccess } from '../src/pages/admin-preview/hostedReviewAccess.js';
import { canOpenReviewPage, previewScopes, restrictPreviewEvents, reviewPages } from '../src/pages/admin-preview/access.js';

const actor = { id: 'fixture-actor', email: 'owner_a@fixture.invalid' };
const other = { id: 'fixture-other', email: 'owner-b@fixture.invalid' };

function clientFixture({ tables = {}, superAdmin = false, active = true, tournaments = [], identities = [actor, actor, actor],
  openMessagingEvents = [], messagingEvents = [], messagingUnavailable = false } = {}) {
  const calls = [];
  const userQueue = [...identities];
  const client = {
    auth: { getUser: async () => ({ data: { user: userQueue.shift() } }) },
    rpc: async (name, args) => {
      calls.push([name, args]);
      if (name === 'messaging_event_directory' || name === 'messaging_api') {
        if (messagingUnavailable) throw new Error('Synthetic network failure');
        return { data: name === 'messaging_event_directory' ? openMessagingEvents : messagingEvents };
      }
      return { data: name === 'account_is_active' ? active : name === 'tm_list_events' ? tournaments : superAdmin };
    },
    from: table => {
      const rows = tables[table] || [];
      let start = 0, end = rows.length;
      const builder = {
        select: () => builder,
        eq: (column, value) => { calls.push([table, 'eq', column, value]); return builder; },
        ilike: (column, value) => { calls.push([table, 'ilike', column, value]); return builder; },
        in: (column, values) => { calls.push([table, 'in', column, values]); return builder; },
        order: () => builder,
        range: (first, last) => { start = first; end = last + 1; return builder; },
        maybeSingle: async () => ({ data: rows[0] || null }),
        then: resolve => Promise.resolve({ data: rows.slice(start, end) }).then(resolve),
      };
      return builder;
    },
  };
  return { client, calls };
}

const organisation = (id, name, status = 'approved') => ({ id, name, status });
const membership = (org, role = 'owner', email = actor.email) => ({ user_email: email, role, organisations: org });

test('verified organisation admin can open their own operations, never account-wide finance or licences', async () => {
  const north = organisation('north', 'North Court');
  const south = organisation('south', 'South Court');
  const { client, calls } = clientFixture({ tables: {
    organisation_members: [membership(north), membership(south, 'owner', other.email), membership(organisation('pending', 'Pending', 'pending'))],
    admin_sidebar_permissions: [{ email: actor.email, role: 'custom', allowed_tabs: ['finance', 'licenses', 'players', 'event-mgmt'], module_permissions: { finance: { allowedTabs: ['transactions'] } } }],
  } });
  const access = await verifyHostedReviewAccess(client, actor);
  assert.equal(access.user.id, actor.id);
  assert.deepEqual(access.permissions.orgs.map(row => row.id), ['north']);
  assert.deepEqual(calls.find(([name]) => name === 'is_super_admin'), ['is_super_admin', { user_email: actor.email }]);
  assert.deepEqual(calls.find(([name]) => name === 'organisation_members'), ['organisation_members', 'ilike', 'user_email', 'owner\\_a@fixture.invalid']);
  for (const page of ['events', 'calendar', 'reports', 'payouts', 'organisations', 'messaging', 'help', 'security']) assert.equal(canOpenReviewPage(access.permissions, page), true, page);
  for (const page of ['home', 'licenses', 'players', 'payments', 'team-access']) assert.equal(canOpenReviewPage(access.permissions, page), false, page);
  for (const page of ['events', 'reports', 'organisations', 'payouts']) assert.deepEqual(previewScopes(access.permissions, page).map(scope => scope.id), ['org:north']);
});

test('staff and separately assigned event managers receive distinct navigation', async () => {
  const { client: staffClient } = clientFixture({ tables: { organisation_members: [membership(organisation('north', 'North Court'), 'staff')] } });
  const { permissions: staff } = await verifyHostedReviewAccess(staffClient, actor);
  assert.equal(canOpenReviewPage(staff, 'organisations'), true);
  for (const page of ['events', 'reports', 'payouts', 'messaging', 'licenses']) assert.equal(canOpenReviewPage(staff, page), false, page);
  const { client: assignedClient } = clientFixture({ tables: {
    admin_sidebar_permissions: [{ email: actor.email, role: 'custom', allowed_tabs: [], module_permissions: { 'event-mgmt': { allowedEvents: [42] } } }],
  } });
  const { permissions: assigned } = await verifyHostedReviewAccess(assignedClient, actor);
  assert.deepEqual(assigned.module_permissions['event-mgmt'].allowedEvents, [42]);
  assert.equal(canOpenReviewPage(assigned, 'events'), true);
  assert.equal(canOpenReviewPage(assigned, 'payouts'), false);
  assert.equal(canOpenReviewPage(assigned, 'licenses'), false);
});

test('nonpublic club owners have venue tools and cannot use stale standalone platform grants', async () => {
  const direct = (id, status, role = 'owner', email = actor.email) => ({ user_email: email, role, clubs: { id, name: id, status } });
  const { client } = clientFixture({ tables: {
    club_members: [direct('unclaimed', 'unclaimed'), direct('draft', 'draft', 'admin'), direct('archived', 'archived', 'admin'),
      direct('pending', 'pending'), direct('rejected', 'rejected'), direct('staff', 'draft', 'staff'), direct('foreign', 'unclaimed', 'owner', other.email)],
    admin_sidebar_permissions: [{ email: actor.email, role: 'custom', allowed_tabs: ['clubs', 'finance', 'email-broadcast'],
      module_permissions: { finance: { allowedTabs: ['transactions', 'summary', 'users'] } } }],
  } });
  const { permissions } = await verifyHostedReviewAccess(client, actor);
  assert.equal(permissions.hasDirectClubMembership, true);
  assert.deepEqual(permissions.clubs, []);
  assert.equal(canOpenReviewPage(permissions, 'clubs'), true);
  assert.deepEqual(previewScopes(permissions, 'clubs').map(scope => scope.id), ['club:archived', 'club:draft', 'club:unclaimed']);
  for (const page of ['events', 'registrations', 'calendar', 'reports', 'payments', 'email', 'push']) {
    assert.equal(canOpenReviewPage(permissions, page), false, page);
  }
});

test('the Clubs grant discovers only exact manageable venues linked to a directly managed organisation', async () => {
  const north = organisation('north', 'North');
  const south = organisation('south', 'South');
  const link = (organisation_id, club_id, status = 'published', id = club_id) => ({ organisation_id, club_id, clubs: { id, name: club_id, status } });
  const tables = {
    organisation_members: [membership(north, 'admin'), membership(south, 'owner', other.email)],
    club_organisations: [link('north', 'north-venue'), link('north', 'under-review', 'in_review'),
      link('north', 'invalid', 'published', 'different'), link('south', 'south-venue')],
  };
  const withoutGrant = clientFixture({ tables });
  const { permissions: denied } = await verifyHostedReviewAccess(withoutGrant.client, actor);
  assert.equal(canOpenReviewPage(denied, 'clubs'), false);
  assert.equal(withoutGrant.calls.some(([table]) => table === 'club_organisations'), false);
  const { client, calls } = clientFixture({ tables: { ...tables,
    admin_sidebar_permissions: [{ email: actor.email, role: 'custom', allowed_tabs: ['clubs'] }],
  } });
  const { permissions } = await verifyHostedReviewAccess(client, actor);
  assert.deepEqual(calls.find(([table]) => table === 'club_organisations'), ['club_organisations', 'in', 'organisation_id', ['north']]);
  assert.equal(canOpenReviewPage(permissions, 'clubs'), true);
  assert.equal(permissions.hasDirectClubMembership, false);
  assert.deepEqual(permissions.clubDirectoryClubs.map(club => [club.id, club.directory_authority]), [['north-venue', 'organisation']]);
  assert.deepEqual(previewScopes(permissions, 'clubs').map(scope => scope.id), ['club:north-venue']);
  for (const page of ['events', 'calendar', 'registrations', 'reports']) {
    assert.deepEqual(previewScopes(permissions, page).map(scope => scope.id), ['org:north']);
  }
});

test('verified Event Manager grants open communications without widening tenant workspaces', async () => {
  const grant = (allowed_tabs, allowedEvents = []) => [{
    email: actor.email, role: 'custom', allowed_tabs,
    module_permissions: { 'event-mgmt': { allowedEvents } },
  }];
  const ownClub = { user_email: actor.email, role: 'admin', clubs: { id: 'own-venue', name: 'Own venue', status: 'published' } };
  const fixtures = [
    [true, { admin_sidebar_permissions: grant(['event-mgmt']) }],
    [true, { admin_sidebar_permissions: grant([], [42]), club_members: [ownClub] }],
    [true, { admin_sidebar_permissions: grant(['event-mgmt']), club_members: [ownClub] }],
    [false, { admin_sidebar_permissions: grant([], ['invalid']), club_members: [ownClub] }],
    [false, { club_members: [ownClub] }],
  ];
  for (const [canCommunicate, tables] of fixtures) {
    const { permissions } = await verifyHostedReviewAccess(clientFixture({ tables }).client, actor);
    for (const page of ['messaging', 'help']) assert.equal(canOpenReviewPage(permissions, page), canCommunicate, page);
    for (const page of ['email', 'push', 'players', 'reports', 'payouts', 'payments', 'team-access']) {
      assert.equal(canOpenReviewPage(permissions, page), false, page);
    }
    if (tables.club_members) assert.deepEqual(previewScopes(permissions, 'events').map(scope => scope.id), ['club:own-venue']);
  }
});

test('ordinary accounts, inactive actors, mismatched identities and false elevated grants fail closed', async () => {
  await assert.rejects(verifyHostedReviewAccess(clientFixture().client, actor), /no Admin workspaces/);
  await assert.rejects(verifyHostedReviewAccess(clientFixture({ active: false }).client, actor), /active 4M account/);
  await assert.rejects(verifyHostedReviewAccess(clientFixture({ superAdmin: true, identities: [actor, other] }).client, actor), /changed during verification/);
  const { client } = clientFixture({ tables: { admin_sidebar_permissions: [{ email: actor.email, role: 'super_admin', allowed_tabs: ['settings'] }] } });
  await assert.rejects(verifyHostedReviewAccess(client, actor), /no Admin workspaces/);
});

test('server and browser access interruptions keep their retryable classification', async () => {
  const cancelled = new DOMException('The operation was aborted.', 'AbortError');
  for (const interruptedCall of [1, 2]) {
    const { client } = clientFixture({ superAdmin: true });
    const readUser = client.auth.getUser;
    let calls = 0;
    client.auth.getUser = async () => ++calls === interruptedCall ? { data: { user: null }, error: cancelled } : readUser();
    await assert.rejects(verifyHostedReviewAccess(client, actor), error => error === cancelled);
  }
  const { client } = clientFixture({ superAdmin: true });
  client.rpc = async () => ({ data: null, error: { message: 'upstream timeout' }, status: 503 });
  await assert.rejects(verifyHostedReviewAccess(client, actor), { status: 503 });
});

test('an exact Messaging organiser directory admits a signed-in actor to Messaging only', async () => {
  const { client, calls } = clientFixture({ openMessagingEvents: [{ id: 42 }] });
  await assert.rejects(verifyHostedReviewAccess(client, actor), { code: 'NO_ADMIN_WORKSPACES' });
  assert.equal(calls.some(([name]) => name.startsWith('messaging_')), false);
  const verified = clientFixture({ openMessagingEvents: [{ id: 42 }] });
  const { permissions } = await verifyHostedReviewAccess(verified.client, actor, undefined, { discoverMessagingAccess: true });
  assert.deepEqual(reviewPages.filter(page => canOpenReviewPage(permissions, page)), ['messaging']);
  assert.deepEqual(permissions.allowed_tabs, []);
  assert.deepEqual(permissions.module_permissions, {});
  assert.deepEqual(verified.calls.filter(([name]) => name.startsWith('messaging_')), [['messaging_event_directory', { p_query: '' }]]);
});

test('retained Messaging records need canonical manager access and the same verified actor', async () => {
  const discover = client => verifyHostedReviewAccess(client, actor, undefined, { discoverMessagingAccess: true });
  const cases = [
    { messagingEvents: [{ id: 42, manager: false }, { id: 43, manager: 'true' }, { id: 'bad', manager: true }] },
    { messagingUnavailable: true },
  ];
  for (const fixture of cases) await assert.rejects(discover(clientFixture(fixture).client), { code: 'NO_ADMIN_WORKSPACES' });
  const retained = clientFixture({ messagingEvents: [{ id: '42', manager: true }] });
  const { permissions } = await discover(retained.client);
  assert.deepEqual(reviewPages.filter(page => canOpenReviewPage(permissions, page)), ['messaging']);
  assert.deepEqual(retained.calls.find(([name]) => name === 'messaging_api'), ['messaging_api', { p_action: 'events', p_data: {} }]);
  await assert.rejects(discover(clientFixture({ openMessagingEvents: [{ id: 42 }], identities: [actor, other] }).client), /changed during verification/);
});

test('Messaging discovery preserves unrelated exact workspace grants when the directory is unavailable', async () => {
  const tables = { organisation_members: [membership(organisation('north', 'North Court'), 'staff')] };
  const discover = client => verifyHostedReviewAccess(client, actor, undefined, { discoverMessagingAccess: true });
  const readPages = permissions => reviewPages.filter(page => canOpenReviewPage(permissions, page));
  const { permissions: baseline } = await verifyHostedReviewAccess(clientFixture({ tables }).client, actor);
  const { permissions: unavailable } = await discover(clientFixture({ tables, messagingUnavailable: true }).client);
  const { permissions: granted } = await discover(clientFixture({ tables, openMessagingEvents: [{ id: 42 }] }).client);
  assert.deepEqual(readPages(unavailable), readPages(baseline));
  assert.deepEqual(readPages(granted).filter(page => page !== 'messaging'), readPages(baseline));
  assert.equal(canOpenReviewPage(granted, 'messaging'), true);
  assert.equal(canOpenReviewPage(granted, 'help'), false);
});

test('server-verified platform admin keeps full operational navigation', async () => {
  const { permissions } = await verifyHostedReviewAccess(clientFixture({ superAdmin: true }).client, actor);
  assert.equal(permissions.role, 'super_admin');
  for (const page of ['events', 'help', 'messaging', 'security', 'payments', 'reports', 'payouts', 'licenses', 'team-access']) assert.equal(canOpenReviewPage(permissions, page), true, page);
  assert.deepEqual(previewScopes(permissions, 'reports').map(scope => scope.id), ['all']);
});

test('direct event and registration routes bind to both membership and explicit assignments', () => {
  const permissions = {
    role: 'custom', allowed_tabs: ['event-mgmt'],
    orgs: [{ id: 'north', name: 'North Court', member_role: 'owner' }],
    module_permissions: { 'event-mgmt': { allowedEvents: [42] } },
  };
  const scoped = previewScopes(permissions, 'event');
  assert.deepEqual(scoped.map(scope => scope.id), ['org:north']);
  assert.equal(canOpenReviewPage(permissions, 'event'), true);
  assert.equal(canOpenReviewPage(permissions, 'payment'), true);
  assert.equal(canOpenReviewPage(permissions, 'player'), false);
  const filters = [];
  const query = {
    eq: (field, value) => { filters.push(['eq', field, value]); return query; },
    in: (field, value) => { filters.push(['in', field, value]); return query; },
  };
  restrictPreviewEvents(query, permissions, scoped[0]);
  assert.deepEqual(filters, [['in', 'id', [42]], ['eq', 'organisation_id', 'north']]);
  assert.throws(() => restrictPreviewEvents(query, permissions, { id: 'org:south' }), /access is required/);
});

test('a standalone Finance grant requires explicit unscoped access to Paystack', () => {
  const allowed = { role: 'custom', allowed_tabs: ['finance'],
    module_permissions: { finance: { allowedTabs: ['transactions'] } } };
  assert.equal(canOpenReviewPage(allowed, 'payments'), true);
  assert.equal(canOpenReviewPage({ ...allowed, orgs: [{ id: 'north', member_role: 'staff' }] }, 'payments'), false);
  const eventOnly = { ...allowed, module_permissions: { finance: { allowedTabs: ['transactions'], allowedEvents: [42] } } };
  assert.equal(canOpenReviewPage(eventOnly, 'payments'), false);
  assert.equal(canOpenReviewPage(eventOnly, 'reports'), true);
  const legacy = { role:'custom', allowed_tabs:['finance'] };
  assert.equal(canOpenReviewPage(legacy, 'reports'), true);
  assert.equal(canOpenReviewPage(legacy, 'payments'), false);
  assert.equal(canOpenReviewPage({ ...legacy, clubs:[{ id:'club', member_role:'staff' }] }, 'reports'), false);
  const configured = { ...legacy, module_permissions:{ finance:{ allowedTabs:[] } } };
  assert.equal(canOpenReviewPage(configured, 'reports'), false);
});

test('tournament rights come from the tournament capability RPC', async () => {
  const { permissions } = await verifyHostedReviewAccess(clientFixture({ tournaments: [{ id: 42 }] }).client, actor);
  assert.equal(canOpenReviewPage(permissions, 'tournaments'), true);
  assert.equal(canOpenReviewPage(permissions, 'events'), false);
  assert.deepEqual(permissions.tournamentAssignments.map(event => event.id), [42]);
});
