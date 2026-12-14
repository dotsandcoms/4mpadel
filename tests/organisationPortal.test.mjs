import assert from 'node:assert/strict';
import test from 'node:test';
import {
    findOrganisationPortalEditorEvent, organisationPortalEventStatus,
    organisationReviewNotification, organisationReviewPath, pendingOrganisationEvents, readOrganisationPortalTarget, resolveOrganisationPortalMembership,
} from '../src/utils/organisationPortal.js';

const first = { id: 'org-one', slug: 'first', member_role: 'owner', status: 'approved' };
const second = { id: 'org-two', slug: 'second', member_role: 'admin', status: 'approved' };
const permissions = { org: first, orgs: [first, second], orgRole: 'owner' };
const draft = { id: 43, organisation_id: second.id, is_quick_event: true, sanction_status: 'pending', is_visible: false };

test('the portal link selects the requested membership and can open a pending Quick Event', () => {
    const target = readOrganisationPortalTarget('?tab=organisations&view=host&section=events&org=org-two&editEvent=43');
    assert.deepEqual(target, { organisation: second.id, eventId: '43', showEvents: true });
    assert.equal(resolveOrganisationPortalMembership(permissions, target.organisation), second);
    assert.equal(findOrganisationPortalEditorEvent(target, second, [draft], permissions), draft);
    assert.equal(resolveOrganisationPortalMembership(permissions, second.slug), second);
    assert.equal(resolveOrganisationPortalMembership(permissions, null), first);
});

test('an invalid link or unassigned event cannot open the editor', () => {
    assert.equal(readOrganisationPortalTarget('?tab=calendar&editEvent=43'), null);
    assert.equal(readOrganisationPortalTarget('?tab=organisations&view=host&editEvent=-43').eventId, null);
    assert.equal(resolveOrganisationPortalMembership(permissions, 'unassigned'), null);
    assert.equal(findOrganisationPortalEditorEvent({ eventId: '43' }, first, [draft], permissions), null);
    const viewer = { ...second, member_role: 'member' };
    assert.equal(findOrganisationPortalEditorEvent({ eventId: '43' }, viewer, [draft], permissions), null);
});

test('the host shows pending approval and distinguishes approval from calendar visibility', () => {
    assert.equal(organisationPortalEventStatus(draft), 'Pending approval');
    assert.equal(organisationPortalEventStatus({ ...draft, sanction_status: 'approved' }), 'Approved · Hidden');
    assert.equal(organisationPortalEventStatus({ ...draft, sanction_status: 'approved', is_visible: true }), 'Published');
});

test('admin pending alerts come from active organisation events and link to their review row', () => {
    const calls = [];
    const query = {};
    for (const method of ['from', 'select', 'eq', 'not', 'or', 'order']) {
        query[method] = (...args) => { calls.push([method, ...args]); return query; };
    }
    pendingOrganisationEvents(query, 'id,event_name');
    assert.deepEqual(calls.slice(0, 5), [
        ['from', 'calendar'], ['select', 'id,event_name', { count: 'exact' }],
        ['eq', 'sanction_status', 'pending'], ['not', 'organisation_id', 'is', null],
        ['or', 'event_status.is.null,event_status.neq.cancelled'],
    ]);
    const alert = organisationReviewNotification({ id: 43, event_name: 'Social doubles', organisations: { name: '4M Padel' } });
    assert.equal(alert.title, 'Event pending approval');
    assert.equal(alert.subtitle, 'Social doubles · 4M Padel');
    assert.equal(alert.link, '/admin?tab=organisations&reviewEvent=43');
    assert.equal(alert.eventId, '43');
    assert.equal(organisationReviewNotification({
        id: 9007199254740992, event_id_text: '9007199254740993',
    }).eventId, '9007199254740993');
});

test('Calendar and activity alerts can link to the same platform review queue', () => {
    assert.equal(organisationReviewPath(), '/admin?tab=organisations');
    assert.equal(organisationReviewPath(607), organisationReviewNotification({ id: 607 }).link);
});
