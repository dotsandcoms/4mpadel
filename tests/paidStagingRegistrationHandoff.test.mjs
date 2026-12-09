import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completePaidStagingRegistration } from '../scripts/complete-paid-staging-registration.mjs';

const project = 'cefmzkwabdqqoagxhekc';
const eventId = '812345678';
const slug = 'paid-rehearsal-fixture-2031-05-08';
const payer = '11111111-1111-4111-8111-111111111111';
const args = [eventId, slug, payer, '--apply', '--project', project];
const env = { PATH: '/fixture/bin', FOURM_REHEARSAL_DATABASE_URL: 'postgresql://postgres:fictional-password@db.' + project + '.supabase.co/postgres',
    PGHOST: 'live.example.invalid' };
const receipt = { eventId, slug, paid: 2, comped: 6, teams: 4, registrationClosed: true, publicReadback: true, alreadyCompleted: false };

test('Staging handoff requires explicit application and validated target before connecting', () => {
    const noConnect = () => assert.fail('unexpected connection');
    for (const supplied of [
        args.slice(0, 3), [...args.slice(0, -1), 'live'], ['999', ...args.slice(1)], ['1100000000', ...args.slice(1)],
        [eventId, 'nationals-rehearsal-fixture-2031-05-08', ...args.slice(2)], [eventId, slug, 'not-an-account', ...args.slice(3)],
    ]) assert.throws(() => completePaidStagingRegistration(supplied, env, noConnect));
    assert.throws(() => completePaidStagingRegistration(args,
        { ...env, FOURM_REHEARSAL_DATABASE_URL: 'postgresql://postgres:test@db.production.supabase.co/postgres' }, noConnect));
});

test('Staging handoff pins the database connection and returns only exact fixture evidence', () => {
    for (const alreadyCompleted of [true, false]) {
        const result = completePaidStagingRegistration(args, env, (command, flags, options) => {
            assert.equal(command, 'psql');
            assert.equal(options.env.PGHOST, 'db.' + project + '.supabase.co');
            assert.equal(options.env.PGSSLMODE, 'verify-full');
            assert.ok(flags.includes('--no-psqlrc') && flags.includes('--set=ON_ERROR_STOP=1'));
            assert.ok(flags.includes('handoff_payer_auth_id=' + payer));
            assert.ok(flags.at(-1).endsWith('/complete-paid-staging-registration.sql'));
            assert.equal(flags.join(' ').includes('fictional-password'), false);
            return { status: 0, stdout: JSON.stringify({ ...receipt, alreadyCompleted, omitted: 'private' }) };
        });
        assert.deepEqual(result, { project, ...receipt, alreadyCompleted });
    }
});

test('Staging handoff rejects an ambiguous or incomplete receipt and redacts database errors', () => {
    for (const returned of [null, { ...receipt, eventId: '812345677' }, { ...receipt, teams: 3 }, { ...receipt, publicReadback: false }]) {
        assert.throws(() => completePaidStagingRegistration(args, env, () => ({ status: 0, stdout: JSON.stringify(returned) })),
            /unexpected handoff receipt/);
    }
    assert.throws(() => completePaidStagingRegistration(args, env, () => ({ status: 3, stderr: 'fictional-password' })),
        /^Error: The isolated registration handoff failed. Verify the test receipt, pending checkouts and exact fictional roster before retrying.$/);
});
