import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dedupePairRegistrations } from '../../src/utils/drawPairing.js';
import { tournamentRehearsalFixture } from '../../scripts/tournament-rehearsal-fixture.mjs';
import { rehearsalConnection } from '../../scripts/seed-tournament-rehearsal.mjs';

test('the rehearsal inputs preserve Nationals-sized pair and shared-player cases', () => {
    const fixture = tournamentRehearsalFixture('venue-check', '2028-02-27');
    const profiles = new Map(fixture.players.map(player => [player.key, player]));
    const sharedTeams = fixture.registrations.filter(row => row.divisionKey === 'men-advanced'
        && fixture.registrations.some(early => early.divisionKey === 'men-elite' && early.playerKey === row.playerKey));
    assert.equal(sharedTeams.length, 6);
    assert.equal(fixture.players.length, 196);
    assert.equal(new Set(fixture.players.map(player => player.email)).size, 196);
    assert.ok(fixture.players.every(player => player.email.endsWith('@example.test') && player.licenceSeason === 2028));
    assert.equal(fixture.registrations.length, 201);
    const counts = fixture.divisions.map(division => {
        const rows = fixture.registrations.filter(row => row.divisionKey === division.key);
        const registrations = rows.map(row => {
            assert.equal(row.is_test, true);
            assert.equal(row.payment_status, 'paid');
            return { email: profiles.get(row.playerKey).email, partner_email: profiles.get(row.partnerKey).email };
        });
        return [rows.length, dedupePairRegistrations(registrations).length];
    });
    assert.deepEqual(counts, [[38, 19], [20, 10], [94, 47], [49, 25]]);
    assert.deepEqual(fixture.playDays.map(day => day.play_date), ['2028-02-27', '2028-02-28', '2028-02-29', '2028-03-01']);
    assert.equal(fixture.event.end_date, '2028-03-01');
    assert.equal(fixture.event.allow_payments, false);
    assert.equal(fixture.event.is_visible, false);
});

test('successive runs use separate synthetic emails and event slugs', () => {
    const first = tournamentRehearsalFixture('a', '2035-09-07');
    const next = tournamentRehearsalFixture('b', '2035-09-07');
    const rescheduled = tournamentRehearsalFixture('a', '2035-09-08');
    assert.equal(new Set([first.event.slug, next.event.slug, rescheduled.event.slug]).size, 3);
    assert.equal(new Set([first, next, rescheduled].flatMap(fixture => fixture.players.map(player => player.email))).size, 196 * 3);
});

test('the generator writes only JSON and rejects a rolled-over date', () => {
    const script = fileURLToPath(new URL('../../scripts/tournament-rehearsal-fixture.mjs', import.meta.url));
    const run = date => spawnSync(process.execPath, [script, 'stage-check', date], { encoding: 'utf8' });
    const accepted = run('2035-09-07');
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.deepEqual(JSON.parse(accepted.stdout), tournamentRehearsalFixture('stage-check', '2035-09-07'));
    const rejected = run('2035-02-29');
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /valid start date/);
});

test('the seed preview needs no connection and identifies exactly which synthetic rows will be created', () => {
    const script = fileURLToPath(new URL('../../scripts/seed-tournament-rehearsal.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script, 'preview', '2027-01-04'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
        synthetic: true, slug: 'nationals-rehearsal-preview-2027-01-04',
        players: 196, registrations: 201, divisions: 4, playDays: 4,
    });
});

test('the organiser preview uses the same isolated namespace as the import packet', () => {
    const generator = fileURLToPath(new URL('../../scripts/tournament-rehearsal-fixture.mjs', import.meta.url));
    const importer = fileURLToPath(new URL('../../scripts/seed-tournament-rehearsal.mjs', import.meta.url));
    const args = ['host-trial', '2027-01-04', '--organiser'];
    const generated = spawnSync(process.execPath, [generator, ...args], { encoding: 'utf8' });
    const previewed = spawnSync(process.execPath, [importer, ...args], { encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    assert.equal(previewed.status, 0, previewed.stderr);
    const packet = JSON.parse(generated.stdout);
    assert.deepEqual(JSON.parse(previewed.stdout).organiser, packet.organiser);
    assert.deepEqual(packet.organiser, {
        slug: 'nationals-rehearsal-host-trial-2027-01-04-host',
        name: 'Fictional rehearsal organiser (host-trial)',
        email: 'rehearsal-host-trial-2027-01-04-organiser@example.test',
    });
    assert.ok(packet.players.every(player => player.email !== packet.organiser.email));
    assert.equal(packet.event.allow_payments, false);
    const wrongTarget = spawnSync(process.execPath, [importer, ...args, '--apply', 'uzglrpbixubfijvjbtgz'], { encoding: 'utf8' });
    assert.equal(wrongTarget.status, 1);
    assert.match(wrongTarget.stderr, /Live 4M is excluded/);
});

test('seed connections must use the exact isolated project and verified TLS', () => {
    const target = 'stagingfixture000001';
    const production = 'uzglrpbixubfijvjbtgz';
    const direct = `postgresql://postgres:fictional@db.${target}.supabase.co:5432/postgres`;
    assert.equal(rehearsalConnection(target, direct).PGSSLMODE, 'verify-full');
    assert.equal(rehearsalConnection(target, direct).PGHOST, `db.${target}.supabase.co`);
    assert.equal(rehearsalConnection(target, `postgresql://postgres.${target}:fictional@aws-0-region.pooler.supabase.com:5432/postgres`).PGUSER,
        `postgres.${target}`);
    assert.throws(() => rehearsalConnection(production, direct), /Live 4M is excluded/);
    for (const invalid of [
        direct.replace(target, production), direct.replace('supabase.co', 'supabase.co.example.test'),
        direct.replace(':5432', ':6543'), direct.replace('/postgres', '/otherdb'),
        `${direct}?host=other.example.test`, direct.replace('postgres:fictional', 'service:fictional'),
    ]) {
        assert.throws(() => rehearsalConnection(target, invalid), /direct or session-pooler/);
    }
});
