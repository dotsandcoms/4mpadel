import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dedupePairRegistrations } from '../../src/utils/drawPairing.js';
import { tournamentRehearsalFixture } from '../../scripts/tournament-rehearsal-fixture.mjs';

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
