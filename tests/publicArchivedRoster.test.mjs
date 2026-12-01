import assert from 'node:assert/strict';
import test from 'node:test';
import { readArchivedRankedinRoster } from '../src/utils/rankedinEventPublication.js';
import { addPublicPlayerPaymentStatuses } from '../src/utils/publicPlayerPayment.js';

const event = { id: 121, rankedin_id: '75314', start_date: '2026-10-24', event_status: 'completed', is_visible: true };
const receipt = { source: 'archive', section: 'roster', eventId: 121, providerId: '75314', payload: [{ classId: '20', name: 'Open', teams: [
    { entryId: '42', position: 1, players: [{ name: 'Player One', rankedinId: 'R000000001', country: 'ZA' }, { name: 'Player Two' }] },
    { entryId: '61', position: 2, players: [{ name: 'Solo Fixture' }] },
] }] };

test('the archived roster keeps source order and never infers a payment badge from a player name', async () => {
    const client = { async rpc(name, args) {
        assert.equal(name, 'get_rankedin_event_roster');
        assert.deepEqual(args, { p_event: 121, p_rankedin_id: '75314' });
        return { data: receipt };
    } };
    const archive = await readArchivedRankedinRoster(client, event, event.rankedin_id);
    assert.deepEqual(archive.divisions, [{ Id: '20', Name: 'Open' }]);
    const rows = archive.participants['20'];
    assert.deepEqual(rows.map(({ Participant }) => [Participant.Id, Participant.Players.map(player => player.Name)]), [
        ['42', ['Player One', 'Player Two']], ['61', ['Solo Fixture']],
    ]);
    assert.equal(rows[0].Participant.Players[0].RankedinId, 'R000000001');
    assert.deepEqual(addPublicPlayerPaymentStatuses(rows, [{ full_name: 'Player One', division: 'Open', payment_status: 'paid' }], archive.divisions[0]), rows);
    assert.equal(rows[0].Participant.Players[0].PaymentStatus, undefined);
});

test('a wrong event receipt or an unavailable archive keeps the existing lookup path available', async () => {
    const client = { rpc: async () => ({ data: { ...receipt, eventId: 122 } }) };
    assert.equal(await readArchivedRankedinRoster(client, event, event.rankedin_id), null);
    assert.equal(await readArchivedRankedinRoster({ rpc: async () => ({ data: null }) }, event, event.rankedin_id), null);
    const noCall = { rpc: async () => assert.fail('A private event must not request the public roster') };
    assert.equal(await readArchivedRankedinRoster(noCall, { ...event, registration_access: 'code' }, event.rankedin_id), null);
});
