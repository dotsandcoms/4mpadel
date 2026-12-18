import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preparePaidStagingTournament } from '../scripts/prepare-paid-staging-tournament.mjs';

const stage = 'cefmzkwabdqqoagxhekc';
const plan = ['fixture', '2031-05-08'];
const apply = [...plan, '--apply', '--project', stage];
const environment = {
    PATH: '/fixture/bin',
    FOURM_REHEARSAL_DATABASE_URL: 'postgresql://postgres:fictional-password@db.' + stage + '.supabase.co/postgres',
    FOURM_PAID_STAGING_ACCESS_CODE: 'fictional_access_code',
    PGHOST: 'live.example.invalid',
    PGOPTIONS: '-c unsafe=1',
};
const receipt = {
    slug: 'paid-rehearsal-fixture-2031-05-08',
    eventId: '812345678',
    payerAuthId: '11111111-1111-4111-8111-111111111111',
    registrations: 0,
};

test('paid plan describes an empty tournament and fictional accounts without connecting to a database', () => {
    const result = preparePaidStagingTournament(plan, {}, () => assert.fail('unexpected connection'));
    assert.deepEqual(result, {
        project: stage, slug: receipt.slug, day: plan[1], payer: 'rehearsal-fixture-2031-05-08-001@example.test',
        organiser: 'rehearsal-fixture-2031-05-08-organiser@example.test', players: 8, divisions: 1, registrations: 0, applied: false,
    });
});

test('paid setup rejects unscoped launch, unusable date, unverified project, and missing code', () => {
    const noConnect = () => assert.fail('unexpected connection');
    for (const args of [
        [...plan, '--apply'], [...apply.slice(0, -1), 'production'], ['bad_run', plan[1]], [plan[0], '2031-02-29'],
        ['a'.repeat(25), plan[1]],
    ]) assert.throws(() => preparePaidStagingTournament(args, environment, noConnect));
    assert.throws(() => preparePaidStagingTournament(apply, { ...environment,
        FOURM_REHEARSAL_DATABASE_URL: 'postgresql://postgres:test@db.production.supabase.co/postgres' }, noConnect));
    assert.throws(() => preparePaidStagingTournament(apply, { ...environment, FOURM_PAID_STAGING_ACCESS_CODE: '' }, noConnect));
});

test('paid setup pins its connection, keeps secrets out of arguments, and returns only checked evidence', () => {
    const result = preparePaidStagingTournament(apply, environment, (command, args, options) => {
        assert.equal(command, 'psql');
        assert.equal(options.env.PGHOST, 'db.' + stage + '.supabase.co');
        assert.equal(options.env.PGSSLMODE, 'verify-full');
        assert.equal(options.env.PGOPTIONS, undefined);
        assert.ok(args.includes('--no-psqlrc'));
        assert.ok(args.includes('--set=ON_ERROR_STOP=1'));
        assert.ok(args.at(-1).endsWith('/prepare-paid-staging-tournament.sql'));
        for (const parameter of ['fictional_access_code', 'fictional-password']) assert.equal(args.join(' ').includes(parameter), false);
        return { status: 0, stdout: JSON.stringify({ ...receipt, ignored: 'not for output' }) };
    });
    assert.equal(result.applied, true);
    assert.equal(result.eventId, receipt.eventId);
    assert.equal(result.payerAuthId, receipt.payerAuthId);
    assert.equal(result.ignored, undefined);
});

test('paid setup refuses an unexpected receipt and hides database diagnostics', () => {
    for (const value of [null, { ...receipt, registrations: 1 }, { ...receipt, slug: 'other-event' }]) {
        assert.throws(() => preparePaidStagingTournament(apply, environment, () => ({ status: 0, stdout: JSON.stringify(value) })),
            /unexpected setup receipt/);
    }
    assert.throws(() => preparePaidStagingTournament(apply, environment, () => ({ status: 3, stderr: 'fixture credential' })),
        /^Error: The isolated tournament could not be prepared. Check the Staging fixture prerequisites.$/);
});
