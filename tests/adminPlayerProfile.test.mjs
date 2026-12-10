import test from 'node:test';
import assert from 'node:assert/strict';
import { adminPlayerForm, adminPlayerPayload, privateProfileForm, privateProfileChanged } from '../src/utils/adminPlayerProfile.js';

test('editing preserves every player-editable field, legacy list formats and numeric zero', () => {
    const player = { id: 42, name: 'Sample Player', points: 0, win_rate: 0, level: 0,
        id_number: '0012345678901', instagram_link: '@sample', playing_hand: 'left', court_side: 'right',
        additional_images: '["https://example.com/gallery.jpg"]', sponsors: ['Sponsor A', 'Sponsor B'],
        club_id: 'club-1', home_club: 'Club One', email: 'player@example.com', age: 30 };
    const form = adminPlayerForm(player);
    assert.equal(form.id_number, '0012345678901');
    assert.equal(form.win_rate, 0);
    assert.equal(form.level, 0);
    assert.equal(form.sponsors, 'Sponsor A, Sponsor B');
    assert.deepEqual(form.additional_images, ['https://example.com/gallery.jpg']);
    const payload = adminPlayerPayload(form, [{ id: 'club-1', name: 'Club One' }]);
    for (const field of ['id_number', 'instagram_link', 'playing_hand', 'court_side']) assert.equal(payload[field], player[field]);
    assert.equal(payload.home_club, 'Club One');
    assert.equal(payload.additional_images, player.additional_images);
    assert.equal(payload.sponsors, '["Sponsor A","Sponsor B"]');
    assert.equal('age' in payload, false, 'Do not clear a legacy saved age when the birth date is unknown');
});

test('private details use separate state and never leak into public player updates', () => {
    const form = { ...adminPlayerForm({ name: 'Sample', email: 'sample@example.com' }),
        date_of_birth: '1990-02-01', playtomic_level: '0', playtomic_proof_path: '42/proof.jpg' };
    const payload = adminPlayerPayload(form);
    for (const field of ['date_of_birth', 'playtomic_level', 'playtomic_proof_path', 'playtomic_matches', 'playtomic_reliability_percent', 'playtomic_no_profile']) assert.equal(field in payload, false);
    assert.equal(typeof payload.age, 'number');
    assert.ok(payload.age > 0);
    assert.deepEqual(privateProfileForm({ date_of_birth: '1990-02-01', playtomic_level: 0, playtomic_proof_path: '42/proof.jpg' }),
        { date_of_birth: '1990-02-01', playtomic_level: 0, playtomic_proof_path: '42/proof.jpg', playtomic_no_profile:false, playtomic_extracted_level:null, playtomic_matches:null, playtomic_reliability_percent:null, playtomic_extracted_at:null });
});

test('legacy edits do not manufacture private details; clearing proof or changing DOB is detected', () => {
    const empty = adminPlayerForm();
    assert.equal(privateProfileChanged(empty, null), false);
    const original = { date_of_birth: '1990-02-01', playtomic_level: 0, playtomic_proof_path: '42/proof.jpg' };
    const form = { ...empty, ...privateProfileForm(original), playtomic_level: '0' };
    assert.equal(privateProfileChanged(form, original), false);
    assert.equal(privateProfileChanged({ ...form, playtomic_proof_path: '' }, original), true);
    assert.equal(privateProfileChanged({ ...form, date_of_birth: '1990-02-02' }, original), true);
});

test('cleared optional preferences and a custom club remain explicit on save', () => {
    const form = { ...adminPlayerForm(), name: ' Sample ', email: ' sample@example.com ', club_id: 'Other', home_club: 'My Club', playing_hand: '', court_side: '' };
    const payload = adminPlayerPayload(form);
    assert.equal(payload.name, 'Sample'); assert.equal(payload.email, 'sample@example.com');
    assert.equal(payload.home_club, 'My Club'); assert.equal(payload.club_id, null);
    assert.equal(payload.playing_hand, null); assert.equal(payload.court_side, null);
    assert.equal(payload.additional_images, '[]');
});

test('preview player teams are optional on creation and can be set or cleared on edit', async () => {
    const { playerCreationPayload } = await import('../src/pages/admin-preview/playerAccountActions.js');
    const { createPlayerProfileDraft, profilePatch } = await import('../src/pages/admin-preview/playerProfileEdit.js');
    const profile = { id: 42, name: 'Sample Player', player_team: 'nox' };
    const draft = createPlayerProfileDraft(profile);
    assert.equal(draft.player_team, 'nox');
    assert.deepEqual(profilePatch(profile, draft), {});
    assert.deepEqual(profilePatch(profile, { ...draft, player_team: '' }), { player_team: null });
    assert.deepEqual(profilePatch(profile, { ...draft, player_team: 'varlion' }), { player_team: 'varlion' });
    assert.throws(() => profilePatch(profile, { ...draft, player_team: 'constructor' }), /listed player team/);
    assert.equal(Object.hasOwn(playerCreationPayload({ name: 'New Player' }), 'player_team'), false);
    assert.equal(playerCreationPayload({ name: 'New Player', player_team: 'babolat' }).player_team, 'babolat');
});

function playerTeamFixture({ legacy = false, readbackMismatch = false, rowTeam = 'nox', grant = true, role = 'super_admin', active = true, isSuperAdmin = role === 'super_admin' } = {}) {
    const reads = [], writes = [], roleChecks = [];
    const actor = { id: 'authorised-reviewer', email: 'reviewer@example.test' };
    const row = { id: 42, name: 'Sample Player', player_team: rowTeam };
    const context = { userId: actor.id, scopeId: 'all', isCurrent: () => true };
    const client = {
        auth: { async getUser() { return { data: { user: actor } }; } },
        async rpc(name, args) {
            roleChecks.push(name);
            if (name === 'account_is_active') return { data: active };
            assert.equal(name, 'is_super_admin');
            assert.deepEqual(args, { user_email: actor.email });
            return { data: isSuperAdmin };
        },
        from(table) {
            if (table === 'admin_sidebar_permissions') return {
                select() { return this; }, ilike() { return this; },
                async maybeSingle() { return { data: grant ? { role, allowed_tabs: ['players'] } : {} }; },
            };
            let selection = '', values;
            const filters = [];
            return {
                select(fields) { selection = fields; return this; },
                order() { return this; },
                eq(key, value) { filters.push([key, value]); return this; },
                is(key, value) { filters.push([key, value]); return this; },
                update(patch) { values = patch; return this; },
                async range(offset) {
                    if (table === 'clubs' || offset) return { data: [] };
                    const result = await this.single();
                    return { ...result, data: result.data ? [result.data] : null };
                },
                async single() {
                    assert.equal(table, 'players');
                    reads.push(selection);
                    const hasTeam = selection.split(',').includes('player_team');
                    if (legacy && hasTeam) return { error: { code: '42703' } };
                    if (values) {
                        writes.push({ values, filters });
                        Object.assign(row, values);
                    }
                    const result = { id: row.id, name: row.name };
                    if (hasTeam) result.player_team = values && readbackMismatch ? null : row.player_team;
                    return { data: result };
                },
            };
        },
    };
    return { client, context, reads, writes, roleChecks };
}

test('older preview schemas keep profile editing available without writing a team field', async () => {
    const { loadDirectory } = await import('../src/pages/admin-preview/playersData.js');
    const { loadEditablePlayer, savePlayerProfile } = await import('../src/pages/admin-preview/playerProfileEdit.js');
    const { client, context, reads, writes } = playerTeamFixture({ legacy: true });
    const directory = await loadDirectory(client);
    assert.equal(directory.playerTeamsAvailable, false);
    assert.equal(directory.players[0].name, 'Sample Player');
    const profile = await loadEditablePlayer(client, 42, context);
    assert.equal(Object.hasOwn(profile, 'player_team'), false);
    await assert.rejects(savePlayerProfile(client, profile, { ...profile, player_team: 'nox' }, [], context), /team editing is not available/);
    assert.equal(writes.length, 0);
    await savePlayerProfile(client, profile, { ...profile, name: 'Edited Player' }, [], context);
    assert.deepEqual(writes[0].values, { name: 'Edited Player' });
    assert.ok(reads.some(fields => fields.endsWith(',player_team')));
    assert.equal(reads.at(-1).includes('player_team'), false);
});

test('preview team changes require active super-admin access and compare the reviewed and saved team', async () => {
    const { loadDirectory } = await import('../src/pages/admin-preview/playersData.js');
    const { savePlayerProfile } = await import('../src/pages/admin-preview/playerProfileEdit.js');
    const profile = { id: 42, name: 'Sample Player', player_team: 'nox' };
    const draft = { ...profile, player_team: '' };
    const fixture = playerTeamFixture();
    const directory = await loadDirectory(fixture.client);
    assert.equal(directory.playerTeamsAvailable, true);
    assert.equal(directory.players[0].player_team, 'nox');
    const saved = await savePlayerProfile(fixture.client, profile, draft, [], fixture.context);
    assert.equal(saved.player_team, null);
    assert.deepEqual(fixture.writes, [{ values: { player_team: null }, filters: [['id', 42], ['player_team', 'nox']] }]);
    assert.deepEqual(fixture.roleChecks, ['account_is_active', 'is_super_admin']);

    const stale = playerTeamFixture({ rowTeam: 'babolat' });
    await assert.rejects(savePlayerProfile(stale.client, profile, draft, [], stale.context), /profile changed/);
    assert.equal(stale.writes.length, 0);

    const denied = playerTeamFixture({ grant: false });
    await assert.rejects(savePlayerProfile(denied.client, profile, draft, [], denied.context), /Players admin grant/);
    assert.equal(denied.writes.length, 0);

    const uncertain = playerTeamFixture({ readbackMismatch: true });
    await assert.rejects(savePlayerProfile(uncertain.client, profile, { ...draft, player_team: 'varlion' }, [], uncertain.context), /save could not be confirmed/);
});


test('ordinary profile edits remain available without team assignment permission', async () => {
    const { savePlayerProfile } = await import('../src/pages/admin-preview/playerProfileEdit.js');
    const profile = { id: 42, name: 'Sample Player', player_team: 'nox' };
    const delegated = playerTeamFixture({ role: 'custom' });
    await assert.rejects(savePlayerProfile(delegated.client, profile, { ...profile, player_team: 'varlion' }, [], delegated.context), /super admin/);
    assert.equal(delegated.writes.length, 0);
    await savePlayerProfile(delegated.client, profile, { ...profile, name: 'Updated name' }, [], delegated.context);
    assert.deepEqual(delegated.writes[0].values, { name: 'Updated name' });
    assert.deepEqual(delegated.roleChecks, ['account_is_active', 'is_super_admin']);

    for (const restriction of [{ isSuperAdmin: false }, { active: false }]) {
        const current = playerTeamFixture(restriction);
        await assert.rejects(savePlayerProfile(current.client, profile, { ...profile, player_team: '' }, [], current.context), /super admin|active signed-in account/);
        assert.equal(current.writes.length, 0);
    }
});
