import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCalendar } from '../src/pages/admin-preview/calendarData.js';
import { eventManagerListed } from '../src/pages/admin-preview/eventManagerData.js';
import { saveEventReplacement } from '../src/pages/admin-preview/saveEventReplacement.js';
import { currentGroupQualification, latestUndoableGroupEdit, prepareGroupElimination, previewNativeGroupEdit } from '../src/pages/admin-preview/nativeGroupDraw.js';
import { readNativeDrawManagerEntries } from '../src/pages/admin-preview/nativeDrawManagerEntries.js';
import { registrationCsv } from '../src/pages/admin-preview/registrationExports.js';
import { divisionEntries, generateDivisionDraw } from '../src/pages/admin-preview/tournament/utils/tournament/draws.js';
import { buildDivisionListPdf } from '../src/pages/admin-preview/tournament/utils/tournament/exports.js';
import { createTournamentClient } from '../src/pages/admin-preview/tournament/rpcClient.js';
import { eventTournamentWorkspaces, tournamentDivisionForLink } from '../src/pages/admin-preview/tournament/utils/tournament/permissions.js';
import { registrationPaymentLink } from '../src/utils/provisionalEntry.js';

const ownEvent = { id: 11, organisation_id: 'org-a', event_name: 'Own event' };
const otherEvent = { id: 12, organisation_id: 'org-b', event_name: 'Other event' };
const owner = {
    role: 'org_owner', orgs: [{ id: 'org-a', member_role: 'owner' }],
    module_permissions: { 'event-mgmt': { allowedEvents: [11, 12] } },
};

function readFixture(tables) {
    const queries = [];
    const client = { from(table) {
        let data = tables[table] || [];
        const filters = [];
        const query = {
            select() { return query; }, order() { return query; },
            eq(key, value) { filters.push([key, value]); data = data.filter(row => row[key] === value); return query; },
            in(key, values) { filters.push([key, values]); data = data.filter(row => values.includes(row[key])); return query; },
            range(start, end) { queries.push({ table, filters }); return Promise.resolve({ data: data.slice(start, end + 1) }); },
        };
        return query;
    } };
    return { client, queries };
}

test('bespoke Calendar queries only the exact organisation and assigned IDs and reads related records only from its returned events', async () => {
    const { client, queries } = readFixture({
        calendar: [ownEvent, otherEvent], organisations: [{ id: 'org-a', name: 'Owner' }, { id: 'org-b', name: 'Other' }],
        event_creation_audit: [{ event_id: 11, creator_name: 'Own creator' }, { event_id: 12, creator_name: 'Other creator' }],
    });
    const result = await loadCalendar(client, undefined, { permissions: owner, scope: { id: 'org:org-a' } });
    assert.deepEqual(result.events.map(row => [row.id, row._organisation.name, row._audit.creator_name]), [[11, 'Owner', 'Own creator']]);
    assert.deepEqual(queries.find(query => query.table === 'calendar').filters, [['organisation_id', 'org-a'], ['id', [11, 12]]]);
    assert.deepEqual(queries.find(query => query.table === 'event_creation_audit').filters, [['event_id', [11]]]);
    const before = queries.length;
    await assert.rejects(loadCalendar(client, undefined, { permissions: owner, scope: { id: 'org:org-b' } }), /authorised Calendar/);
    assert.equal(queries.length, before);
});

test('Event Manager tier switch matches the published list and keeps unmanaged events excluded', () => {
    const bronze = { finance_managed: true, sapa_status: 'Bronze' };
    assert.equal(eventManagerListed(bronze, false), false);
    assert.equal(eventManagerListed(bronze, true), true);
    assert.equal(eventManagerListed({ ...bronze, sapa_status: 'S Gold' }, false), true);
    assert.equal(eventManagerListed({ ...bronze, finance_managed: false }, true), false);
});

test('Event Manager includes finance-managed Quick Events without a SAPA tier', () => {
    const quick = { finance_managed: true, is_quick_event: true };
    assert.equal(eventManagerListed({ ...quick, sapa_status: 'None' }, false), true);
    assert.equal(eventManagerListed({ ...quick, sapa_status: null }, false), true);
    assert.equal(eventManagerListed({ ...quick, sapa_status: 'Bronze' }, false), false);
    assert.equal(eventManagerListed({ ...quick, sapa_status: 'Bronze' }, true), true);
    assert.equal(eventManagerListed({ ...quick, is_quick_event: false, sapa_status: 'None' }, true), false);
    assert.equal(eventManagerListed({ ...quick, finance_managed: false, sapa_status: 'None' }, true), false);
});

test('staff checkout uses the saved pending-entry token and never builds an EFT or free payment URL', () => {
    const event = { id: 11, slug: 'own-event', payment_method: 'platform' };
    const url = new URL(registrationPaymentLink(event, { pay_token: 'test-token' }));
    assert.equal(url.origin + url.pathname, 'https://4mpadel.co.za/calendar/own-event');
    assert.equal(url.searchParams.get('pay_token'), 'test-token');
    assert.equal(registrationPaymentLink({ ...event, payment_method: 'eft' }, { pay_token: 'test-token' }), null);
    assert.equal(registrationPaymentLink(event, {}), null);
});

test('substitution uses the atomic replacement RPC with both original teammate fields and rejects out-of-scope input before writes', async () => {
    const calls = [];
    const client = { async rpc(name, input) { calls.push({ name, input }); return { data: { registration_id: 'reg-a', new_email: 'new@example.invalid' } }; } };
    const args = {
        client, event: { id: 11 }, registration: { id: 'reg-a', event_id: 11, email: 'old@example.invalid', partner_email: 'mate@example.invalid' },
        replacement: { id: 22, email: 'new@example.invalid' }, expectedUserId: 'owner', scopeId: 'org:org-a',
        verifyAccess: async ({ scopeId }) => { assert.equal(scopeId, 'org:org-a'); return { event: { id: 11, is_manual: true } }; },
    };
    await saveEventReplacement(args);
    assert.deepEqual(calls, [{ name: 'replace_registration_player', input: {
        p_registration_id: 'reg-a', p_expected_email: 'old@example.invalid', p_expected_partner_email: 'mate@example.invalid', p_new_player_id: 22,
    } }]);
    await assert.rejects(saveEventReplacement({ ...args, registration: { ...args.registration, event_id: 12 } }), /active entry/);
    await assert.rejects(saveEventReplacement({ ...args, isCurrent: () => false }), /workspace changed/);
    assert.equal(calls.length, 1);
});

function groupSnapshot(status = 'pending') {
    const groups = [{ id: 'ga', name: 'Group A' }, { id: 'gb', name: 'Group B' }].map((group, index) => ({
        ...group, entries: [0, 1].map(offset => ({ id: `team-${index * 2 + offset + 1}`, team_name: `Team ${index * 2 + offset + 1}`, group_id: group.id, seed_number: index * 2 + offset + 1 })),
    }));
    const matches = groups.map((group, index) => ({
        id: `match-${index}`, group_id: group.id, stage: 'group', round_number: 1, round_code: 'group', round_label: 'Group', bracket_position: 1,
        updated_at: 'version', entry_one: group.entries[0], entry_two: group.entries[1],
        entry_one_id: group.entries[0].id, entry_two_id: group.entries[1].id,
        winner_entry_id: status === 'completed' ? group.entries[0].id : null, status,
    }));
    return {
        draw: { id: 'draw-1', status: status === 'completed' ? 'published' : 'draft', format: 'group_knockout', advancers_per_group: 1, updated_at: 'draw-version', generated_at: 'generation' },
        groups, matches, entries: groups.flatMap(group => group.entries), audit: [], matchSets: [],
    };
}

test('staff draw-entry reads retain frozen details only through the selected draw RPC', async () => {
    const entries = [{ id: 'entry-a', draw_id: 'draw-1', snapshot: { clubs: ['Fixture club'] } }];
    const queries = [];
    const client = { rpc(name, args) {
        return { async range(start, end) {
            queries.push({ name, args, start });
            return { data: entries.slice(start, end + 1) };
        } };
    } };
    assert.deepEqual(await readNativeDrawManagerEntries(client, 11, 'draw-1'), entries);
    assert.deepEqual(queries, [0, 1].map(start => ({
        name: 'native_draw_manager_entries', args: { p_event: 11, p_draw: 'draw-1' }, start,
    })));
    entries[0].draw_id = 'draw-2';
    await assert.rejects(readNativeDrawManagerEntries(client, 11, 'draw-1'), /did not match this draw/);
});

test('staff draw-entry reads use legacy data only when the scoped RPC is absent', async () => {
    const entry = { id: 'entry-a', draw_id: 'draw-1', snapshot: { registration_email: 'fixture@example.test' } };
    const { client, queries } = readFixture({ draw_entries: [entry, { ...entry, draw_id: 'other-draw' }] });
    client.rpc = async () => ({ error: { code: '42501' } });
    await assert.rejects(readNativeDrawManagerEntries(client, 11, 'draw-1'), { code: '42501' });
    assert.deepEqual(queries, []);
    client.rpc = async () => ({ error: { code: 'PGRST202' } });
    assert.deepEqual(await readNativeDrawManagerEntries(client, 11, 'draw-1'), [entry]);
    assert.deepEqual(queries[0], { table: 'draw_entries', filters: [['draw_id', 'draw-1']] });
});

test('group edits carry expected draw and fixture revisions and lock after scores have been entered', () => {
    const data = groupSnapshot();
    const [from, to] = data.groups.map(group => ({ entry: group.entries[0], groupKey: group.id, position: group.name }));
    const { args } = previewNativeGroupEdit(data, from, to);
    assert.deepEqual(args.p_two_groups, ['ga', 'gb']);
    assert.equal(args.p_expected, 'draw-version');
    assert.deepEqual(args.p_versions, { 'match-0': 'version', 'match-1': 'version' });
    assert.equal(args.p_fixtures.find(row => row.id === 'match-0').entry_one_id, 'team-3');
    assert.throws(() => previewNativeGroupEdit(groupSnapshot('completed'), from, to), /no recorded play/);
    assert.equal(latestUndoableGroupEdit(groupSnapshot('completed')), null);
});

test('the reviewed group qualifiers feed only the current draw elimination bracket with the latest fixture versions', () => {
    const data = groupSnapshot('completed');
    const qualification = currentGroupQualification(data);
    const args = prepareGroupElimination(data, qualification, null, () => 'final-match');
    assert.deepEqual(args.p_qualification.advancing, ['team-1', 'team-3']);
    assert.deepEqual(args.p_versions, { 'match-0': 'version', 'match-1': 'version' });
    assert.equal(args.p_matches.length, 1);
    assert.equal(args.p_matches[0].stage, 'knockout');
    assert.equal(currentGroupQualification(groupSnapshot()), null);
});

test('registration exports escape both CSV quoting and spreadsheet formulas', () => {
    const content = registrationCsv([{ id: 'r1', full_name: '=1+1', partner_name: 'Player "B"' }]);
    assert.match(content, /"'=1\+1"/);
    assert.match(content, /"Player ""B"""/);
});

test('Tournament links use exact verified capabilities for the selected event and all-workspaces scope', () => {
    const event = { ...ownEvent, is_manual: true };
    const assigned = { tournamentAssignments: [{ id: String(event.id), capabilities: ['schedule', 'corrections'] }, { id: otherEvent.id, capabilities: ['draws'] }] };
    assert.deepEqual(eventTournamentWorkspaces(assigned, 'all', event), ['schedule', 'results']);
    assert.deepEqual(eventTournamentWorkspaces(assigned, 'org:org-a', event), []);
    assert.deepEqual(eventTournamentWorkspaces(assigned, 'all', { id: 99, is_manual: true }), []);
    assert.deepEqual(eventTournamentWorkspaces({ role: 'super_admin' }, 'all', event), ['draws', 'schedule', 'results']);
    assert.deepEqual(eventTournamentWorkspaces({ role: 'super_admin' }, 'all', ownEvent), []);
    assert.equal(tournamentDivisionForLink([{ id: 51 }], '51'), 51);
    assert.equal(tournamentDivisionForLink([{ id: 'own-division' }], 'other-division'), undefined);
});

function drawRegistration(index, overrides = {}) {
    return {
        id: 'registration-' + index, division_id: 'open', full_name: 'Player ' + index, email: index + '@example.invalid',
        partner_name: 'Partner ' + index, partner_email: 'partner-' + index + '@example.invalid', ...overrides,
    };
}

test('the New Admin generator collapses reciprocal rows and omits an already paired player’s separate solo registration', () => {
    const first = drawRegistration(1, { created_at: '2035-02-01' });
    const reciprocal = drawRegistration(2, {
        full_name: first.partner_name, email: first.partner_email, partner_name: first.full_name, partner_email: first.email, created_at: '2035-02-02',
    });
    const solo = drawRegistration(3, { full_name: first.full_name, email: first.email, partner_name: null, partner_email: null });
    const other = drawRegistration(4);
    const entries = divisionEntries({ registrations: [reciprocal, solo, first, other], players: [] }, 'open');
    assert.deepEqual(entries.map(entry => entry.source_registration_id).sort(), [first.id, other.id]);
});

test('the New Admin group generator uses the current seeded-snake final partial pot and full placement options', () => {
    const registrations = Array.from({ length: 11 }, (_, index) => drawRegistration(index + 1));
    const data = { registrations, players: [] };
    const review = { seeds: registrations.map(registration => registration.id) };
    let currentId = 0;
    const uuid = () => 'draft-' + (++currentId);
    const groups = generateDivisionDraw(data, 'open', { format: 'group_only', groups: 3, group_seeding: 'snake', seeded_team_count: 11 }, review, uuid);
    assert.deepEqual(groups.groups.map(group => groups.entries.filter(entry => entry.group_id === group.id).map(entry => entry.seed_number)),
        [[1, 6, 7, 10], [2, 5, 8, 11], [3, 4, 9]]);
    const top8 = generateDivisionDraw({ ...data, registrations: registrations.slice(0, 8) }, 'open', { format: 'knockout', playoff_mode: 'top8' }, review, uuid);
    assert.ok(top8.matches.some(match => match.round_code.startsWith('places_7_8_')));
});

const seedSource = 'fourm:sapa-main:men';
const seedSnapshot = {
    event: ownEvent, capabilities: ['seeds', 'draws'], hostDrawPreparation: true, organisationId: 'org-a',
    divisions: [{ id: 'open' }], registrations: [drawRegistration(1), drawRegistration(2)], players: [],
    confirmations: [{ division_id: 'open', revision: 5, players_confirmed_at: '2035-02-01', players_valid: true, review: { excluded: [] } }],
};
const editionSeedReview = {
    category: 'men', edition: '2035-02-01', editionRevision: 4, reviewToken: 'reviewed-edition-4',
    entries: [
        { registrationId: 'registration-1', points: 48.125, players: [
            { status: 'ranked', playerId: '9007199254740993', points: 48.125 }, { status: 'ambiguous', playerId: null, points: 0 },
        ] },
        { registrationId: 'registration-2', points: 0, players: [
            { status: 'unranked', playerId: '103', points: 0 }, { status: 'unmatched', playerId: null, points: 0 },
        ] },
    ],
};

test('4M seeding keeps server-selected teams, exact points and manually confirmed seed order', () => {
    const [first] = seedSnapshot.registrations;
    const reciprocal = drawRegistration(3, {
        full_name: first.partner_name, email: first.partner_email, partner_name: first.full_name, partner_email: first.email,
    });
    const data = { ...seedSnapshot, registrations: [reciprocal, ...seedSnapshot.registrations],
        players: [{ email: first.email, id: '44', points: 99999 }, { email: first.partner_email, id: '45', points: 99999 }] };
    const config = { format: 'knockout', ranking_source: seedSource, seeded_team_count: 1 };
    const seeds = ['registration-2', 'registration-1'];
    const review = { seeds, native_seeding: editionSeedReview };
    const entries = divisionEntries(data, 'open', review, seedSource);
    assert.deepEqual(entries.map(row => [row.source_registration_id, row.seeding_value, row.player_one_id, row.player_two_id]),
        [['registration-2', 0, '103', null], ['registration-1', 48.125, '9007199254740993', null]]);
    assert.ok(divisionEntries(data, 'open', {}, seedSource).every(entry => entry.seeding_value === null));
    assert.throws(() => generateDivisionDraw(data, 'open', config, { seeds }), /Review and confirm the 4M rankings/);
    assert.throws(() => generateDivisionDraw(data, 'open', config, { ...review, seeds: ['registration-2', 'registration-2'] }), /seed order/);
    let id = 0;
    const draft = generateDivisionDraw(data, 'open', config, review, () => 'draft-' + (++id));
    assert.deepEqual(draft.entries.map(row => [row.source_registration_id, row.seeding_value]),
        [['registration-2', 0], ['registration-1', 48.125]]);
    const pdf = buildDivisionListPdf({ event: ownEvent, division: { name: 'Open' }, entries, review, seededCount: 1,
        seeded: true, confirmedAt: '2035-02-01T10:00:00Z' }).output();
    assert.match(pdf, /4M SAPA Men-Main edition: 2035-02-01/);
    assert.match(pdf, /Unseeded \| Ranking points: 48\.125/);
});

test('4M seed review requires current organiser and rejects foreign or malformed response rows', async () => {
    const calls = [];
    let response = editionSeedReview;
    let current = true;
    const client = createTournamentClient({ auth: { getUser: async () => ({ data: { user: { id: 'host' } } }) },
        rpc: async (name, params) => { calls.push([name, params]); return { data: response }; },
    }, { userId: 'host', scopeId: 'org:org-a', hostEvent: { id: 11, organisationId: 'org-a' }, isCurrent: () => current });
    const review = await client.reviewNativeSeeding(seedSnapshot, 'open', seedSource, 5);
    assert.deepEqual(calls[0], ['tm_review_native_sapa_seeding', { p_event: 11, p_division: 'open',
        p_expected: 5, p_organisation: 'org-a', p_source: seedSource }]);
    const config = { format: 'knockout', ranking_source: seedSource, seeded_team_count: 1 };
    const order = ['registration-2', 'registration-1'];
    response = null;
    await client.confirmNativeSeeding(seedSnapshot, 'open', config, order, 5, review.reviewToken);
    assert.deepEqual(calls[1], ['tm_confirm_native_sapa_seeding', { p_event: 11, p_division: 'open', p_expected: 5,
        p_organisation: 'org-a', p_configuration: config, p_seeds: order, p_review_token: review.reviewToken }]);
    await assert.rejects(() => client.reviewNativeSeeding({ ...seedSnapshot, event: otherEvent }, 'open', seedSource, 5), /authorised tournament/);
    await assert.rejects(() => client.reviewNativeSeeding(seedSnapshot, 'open', seedSource, 4), /Confirm the current player list/);
    await assert.rejects(() => client.confirmNativeSeeding(seedSnapshot, 'open', config, ['registration-1', 'other'], 5, review.reviewToken), /Review the 4M seed order/);
    assert.equal(calls.length, 2);
    response = { ...editionSeedReview, entries: [{ ...editionSeedReview.entries[0], registrationId: 'other' }] };
    await assert.rejects(() => client.reviewNativeSeeding(seedSnapshot, 'open', seedSource, 5), /did not match the reviewed division/);
    current = false;
    await assert.rejects(() => client.reviewNativeSeeding(seedSnapshot, 'open', seedSource, 5), /context changed/);
    assert.equal(calls.length, 3);
});
