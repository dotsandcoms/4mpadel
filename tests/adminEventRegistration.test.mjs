import test from 'node:test';
import assert from 'node:assert/strict';
import { createPendingRegistrations, searchRegistrationPlayers } from '../src/utils/adminEventRegistration.js';
import { createDummyEventPlayer } from '../src/utils/dummyEventPlayer.js';
import { addProvisionalEntries, registrationPaymentLink } from '../src/utils/provisionalEntry.js';

function mockClient(rows = [], insertError = null) {
    const writes = [];
    return {
        writes,
        from() {
            return {
                select() { return { eq() { return { async eq() { return { data: rows }; } }; } }; },
                update(values) { return { async eq(_, id) { writes.push({ update: values, id }); return {}; } }; },
                insert(values, options) {
                    writes.push({ insert: values });
                    return { async select() {
                        const data = values.map((row, i) => ({
                            id: i + 1,
                            pay_token: row.pay_token === undefined && options?.defaultToNull === false ? `token-${i + 1}` : row.pay_token,
                        }));
                        return { data: insertError ? null : data, error: insertError };
                    } };
                },
            };
        },
    };
}
const team = [
    { event_id: 1, division: 'Open', email: ' A@example.com ', full_name: 'A', partner_email: 'b@example.com', partner_payment_status: 'pending' },
    { event_id: 1, division: 'Open', email: 'b@example.com', full_name: 'B', partner_email: 'a@example.com', partner_payment_status: 'pending' },
];

test('creates both teammates together with separate pending payments', async () => {
    const client = mockClient();
    const result = await createPendingRegistrations(client, team);
    assert.equal(result.data.length, 2);
    assert.equal(client.writes.length, 1);
    const rows = client.writes[0].insert;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].email, rows[1].partner_email);
    assert.equal(rows[1].email, rows[0].partner_email);
    assert.ok(rows.every((r) => r.payment_status === 'pending' && r.payment_method === null && r.status === 'registered'));
});

test('rejects the same teammate twice before writing', async () => {
    const client = mockClient();
    await assert.rejects(createPendingRegistrations(client, [team[0], { ...team[1], email: 'a@EXAMPLE.com' }]), /different teammates/);
    assert.equal(client.writes.length, 0);
});

for (const field of ['email', 'partner_email']) {
    test(`rejects existing ${field} before adding either player or archiving`, async () => {
        const client = mockClient([{ id: 4, email: team[0].email, status: 'withdrawn' }, { id: 5, [field]: 'B@example.com', status: 'registered' }]);
        await assert.rejects(createPendingRegistrations(client, team), /already entered/);
        assert.equal(client.writes.length, 0);
    });
}

test('releases withdrawn slots and then inserts the complete team', async () => {
    const client = mockClient([{ id: 4, email: 'a@example.com', status: 'withdrawn' }]);
    const result = await createPendingRegistrations(client, team);
    assert.equal(result.replacedWithdrawn, true);
    assert.deepEqual(client.writes[0], { update: { division: '__archived__/4', division_id: null }, id: 4 });
    assert.equal(client.writes[1].insert.length, 2);
});

test('surfaces a competing registration conflict without retrying individual players', async () => {
    const client = mockClient([], { code: '23505' });
    await assert.rejects(createPendingRegistrations(client, team), /already entered/);
    assert.equal(client.writes.length, 1);
});

test('preserves single-player registration', async () => {
    const client = mockClient();
    const result = await createPendingRegistrations(client, [{ ...team[0], partner_email: null, partner_payment_status: null }]);
    assert.equal(result.data.length, 1);
    assert.equal(client.writes[0].insert[0].partner_email, null);
});

test('adds a dummy teammate without sending email or giving them a payment link', async () => {
    const client = mockClient();
    const event = { id: 1, event_name: 'Club Open' };
    const dummy = createDummyEventPlayer('   Morgan Guest   ');
    const player = { name: 'Avery Player', email: 'avery@example.com' };
    const emails = [];
    const activities = [];
    const { registrations, warnings } = await addProvisionalEntries({
        client, event, division: { id: 2, name: 'Open', entry_fee: 250 },
        players: [dummy, player], registrations: [], adminEmail: 'staff@example.com',
        sendEmail: async (...args) => { emails.push(args); return { success: true }; },
        logEventActivity: async activity => { activities.push(activity); },
    });
    const [dummyRow, playerRow] = client.writes[0].insert;
    assert.equal(client.writes.length, 1);
    assert.equal(dummyRow.full_name, 'Morgan Guest');
    assert.equal(dummyRow.partner_email, player.email);
    assert.equal(playerRow.partner_email, dummy.email);
    assert.equal(dummyRow.payment_status, 'pending');
    assert.equal(registrationPaymentLink(event, registrations[0]), null);
    assert.equal(registrationPaymentLink(event, { email: dummy.email, pay_token: 'old-token' }), null);
    assert.equal(activities[0].details.player_email, null);
    assert.equal(emails.length, 1);
    assert.equal(emails[0][0], player.email);
    assert.equal(emails[0][2].partnerName, dummy.name);
    assert.match(emails[0][2].eventUrl, /pay_token=token-2$/);
    assert.deepEqual(warnings, []);
});


test('event manager search uses the registration RPC without reading the protected players table', async () => {
    const client = {
        from() { assert.fail('Event managers cannot search the players table directly'); },
        async rpc(name, args) {
            assert.equal(name, 'find_registration_partner');
            assert.deepEqual(args, { p_search: 'Lee, van Vuren' });
            return { data: [
                { id: 2, name: 'Zoe', email: 'zoe@example.com', image_url: 'avatar.png' },
                { id: 3, name: 'No account', email: null },
                { id: 1, name: 'Amy', email: 'amy@example.com' },
            ] };
        },
    };
    const result = await searchRegistrationPlayers(client, '  Lee, van Vuren  ', 1);
    assert.equal(result.error, null);
    assert.deepEqual(result.data, [{ id: 1, name: 'Amy', email: 'amy@example.com' }]);
});

test('empty or short searches do not request the player directory', async () => {
    const client = { rpc() { assert.fail('Should not search'); } };
    for (const query of ['', ' a ', null]) {
        assert.deepEqual(await searchRegistrationPlayers(client, query), { data: [], error: null });
    }
});

test('search errors remain distinguishable from no matching players', async () => {
    const error = new Error('Lookup unavailable');
    for (const rpc of [async () => ({ data: null, error }), async () => { throw error; }]) {
        assert.deepEqual(await searchRegistrationPlayers({ rpc }, 'Lee'), { data: [], error });
    }
    assert.deepEqual(await searchRegistrationPlayers({ rpc: async () => ({ data: null }) }, 'Lee'), { data: [], error: null });
});
