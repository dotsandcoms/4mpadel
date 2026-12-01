import test from 'node:test';
import assert from 'node:assert/strict';
import { generateDivisionDraw } from '../../src/utils/tournament/draws.js';
import { generateDivisionDraw as generateAdminDraw, moveDivisionPreviewMatch, swapDivisionPreviewPositions } from '../../src/pages/admin-preview/tournament/utils/tournament/draws.js';
const data = { players: [], registrations: Array.from({ length: 16 }, (_, i) => ({ id: `r${i}`, division_id: 'd', full_name: `Player ${i}`, partner_name: `Partner ${i}`, email: `p${i}@test.local`, partner_email: `q${i}@test.local` })) };
const review = { excluded: [], seeds: data.registrations.map(r => r.id) };
test('tournament generation honours protected seed count and manual priority', () => {
    const draft = generateDivisionDraw(data, 'd', { format: 'knockout', seeded_team_count: 4 }, review);
    assert.deepEqual(draft.entries.filter(e => e.seed_number).map(e => e.source_registration_id).sort(), ['r0','r1','r2','r3']);
    assert.equal(draft.entries.filter(e => e.seed_number === null).length, 12);
});
test('custom placement selections retain feeders and do not create unrelated ranges', () => {
    const draft = generateDivisionDraw(data, 'd', { format: 'knockout', seeded_team_count: 0, plate_mode: ['places_13_16'] }, review);
    assert.ok(draft.entries.every(e => e.seed_number === null));
    assert.ok(draft.matches.some(m => m.round_code.startsWith('places_13_16')));
    assert.ok(draft.matches.some(m => m.round_code.startsWith('places_9_16')));
    assert.ok(!draft.matches.some(m => m.round_code.startsWith('places_5_8')));
    const ids = new Set(draft.matches.map(m => m.id));
    for (const match of draft.matches) for (const target of [match.winner_to_match_id, match.loser_to_match_id]) if (target) assert.ok(ids.has(target));
});

test('PDF exports contain the full list, wrap long names and paginate', async () => {
    const { buildDivisionListPdf } = await import('../../src/utils/tournament/exports.js');
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: i, full_name: `Player ${i} with a long full name`, partner_name: `Partner ${i}`, payment_status: 'paid' }));
    const options = { event: { event_name: 'Test event' }, division: { name: 'Test division' }, rows, entries: rows.map(r => ({ team_name: r.full_name, seeding_value: 5 })), review: {}, seededCount: 4 };
    const players = buildDivisionListPdf(options);
    assert.ok(players.getNumberOfPages() > 1);
    assert.ok(players.output().includes('Player 99'));
    const seeds = buildDivisionListPdf({ ...options, seeded: true });
    assert.ok(seeds.output().includes('Seed 4'));
    assert.ok(seeds.output().includes('Unseeded'));
    assert.ok(seeds.output().includes('Working copy - not confirmed'));
});


test('moving a team to another opening bye recalculates who advances and preserves the draw routes', () => {
    const field = { ...data, registrations: data.registrations.slice(0, 9) };
    const preview = generateAdminDraw(field, 'd', { format: 'knockout', plate_mode: 'double' }, review);
    const openingMatches = preview.matches.filter(match => match.stage === 'knockout' && match.round_number === 1);
    const source = openingMatches.find(match => match.entry_one_id && match.entry_two_id);
    const bye = openingMatches.find(match => Boolean(match.entry_one_id) !== Boolean(match.entry_two_id));
    const moved = swapDivisionPreviewPositions(preview,
        { matchKey: source.key, slotIndex: 0 }, { matchKey: bye.key, slotIndex: bye.entry_one_id ? 1 : 0 });
    const changedSource = moved.matches.find(match => match.id === source.id);
    const changedBye = moved.matches.find(match => match.id === bye.id);
    assert.equal(changedSource.status, 'walkover');
    assert.equal(changedSource.winner_entry_id, source.entry_two_id);
    assert.equal(changedBye.winner_entry_id, null);
    assert.ok([changedBye.entry_one_id, changedBye.entry_two_id].includes(source.entry_one_id));
    assert.equal(moved.matches.find(match => match.id === source.winner_to_match_id)[source.winner_to_slot === 1 ? 'entry_one_id' : 'entry_two_id'], source.entry_two_id);
    assert.deepEqual(moved.matches.map(match => [match.id, match.winner_to_match_id, match.loser_to_match_id]),
        preview.matches.map(match => [match.id, match.winner_to_match_id, match.loser_to_match_id]));
    const otherBye = openingMatches.find(match => match.id !== bye.id && Boolean(match.entry_one_id) !== Boolean(match.entry_two_id));
    assert.throws(() => swapDivisionPreviewPositions(preview, { matchKey: otherBye.key, slotIndex: otherBye.entry_one_id ? 0 : 1 },
        { matchKey: bye.key, slotIndex: bye.entry_one_id ? 1 : 0 }), /Each opening match needs at least one team/);
});

test('moving an opening pairing shifts intervening matches and keeps feeder IDs and bye winners consistent', () => {
    const field = { ...data, registrations: data.registrations.slice(0, 13) };
    const preview = generateAdminDraw(field, 'd', { format: 'knockout', plate_mode: 'double' }, review);
    const opening = draft => draft.matches.filter(match => match.stage === 'knockout' && match.round_number === 1)
        .sort((a, b) => a.bracket_position - b.bracket_position);
    const pair = match => [match.entry_one_id, match.entry_two_id];
    const original = opening(preview);
    const source = original.at(-1);
    const target = original[0];
    const moved = moveDivisionPreviewMatch(preview, source.key, target.key);
    const after = opening(moved);
    assert.deepEqual(after.map(pair), [source, ...original.slice(0, -1)].map(pair));
    assert.strictEqual(moved.entries, preview.entries);
    assert.deepEqual(moved.matches.map(match => [match.id, match.winner_to_match_id, match.loser_to_match_id]),
        preview.matches.map(match => [match.id, match.winner_to_match_id, match.loser_to_match_id]));
    for (const match of after) {
        const onlyTeam = match.entry_one_id && match.entry_two_id ? null : match.entry_one_id || match.entry_two_id;
        assert.equal(match.winner_entry_id, onlyTeam);
        assert.equal(match.status, onlyTeam ? 'walkover' : 'pending');
        const feederTarget = moved.matches.find(next => next.id === match.winner_to_match_id);
        assert.equal(feederTarget[match.winner_to_slot === 1 ? 'entry_one_id' : 'entry_two_id'], onlyTeam);
    }
    assert.deepEqual(opening(moveDivisionPreviewMatch(moved, target.key, source.key)).map(pair), original.map(pair));
    assert.strictEqual(moveDivisionPreviewMatch(preview, source.key, source.key), preview);
    assert.throws(() => moveDivisionPreviewMatch(preview, 'unknown', target.key), /Choose two opening-round matches/);
});
