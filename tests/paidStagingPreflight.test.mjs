import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPaidStagingPreflight } from '../scripts/check-paid-staging-preflight.mjs';

const project = 'cefmzkwabdqqoagxhekc';
const scope = ['812345678', 'paid-rehearsal-checkout-2031-05-08', '11111111-1111-4111-8111-111111111111'];
const args = [...scope, '--project', project];
const direct = `postgresql://postgres:sample%21only@db.${project}.supabase.co:5432/postgres?sslmode=require`;
const environment = url => ({ FOURM_REHEARSAL_DATABASE_URL: url, PATH: '/fixture/bin' });
const fullCatalog = {
    paymentColumns: true,
    fixtureProtected: true,
    payerConfirmed: true,
    testOnlyRosterAndReceipts: true,
    verifiedCheckoutRoutines: true,
    privateCheckoutTables: true,
    paymentIntegrityTrigger: true,
    privateHoldTriggerEnabled: true,
    quoteCaptureEnabled: true,
    legacyWhatsappDormant: true,
    knownCheckoutTriggerBodies: true,
};
const fixtureResponse = value => ({ status: 0, stdout: JSON.stringify(value) });

test('only the selected protected Staging project reaches the read-only catalog command', () => {
    const report = checkPaidStagingPreflight(args, environment(direct), (cmd, flags, options) => {
        assert.equal(cmd, 'psql');
        assert.ok(flags.includes('--no-psqlrc'));
        assert.ok(flags.includes('--set=ON_ERROR_STOP=1'));
        assert.equal(flags.some(flag => flag.includes('sample')), false);
        assert.equal(options.env.PGSSLMODE, 'verify-full');
        assert.equal(options.env.PGOPTIONS, '-c default_transaction_read_only=on');
        assert.equal(options.env.PGPASSWORD, 'sample!only');
        assert.ok(flags.at(-1).endsWith('/paid-staging-preflight.sql'));
        return fixtureResponse({ ...fullCatalog, ignoredReceiptMetadata: 'never print' });
    });
    assert.deepEqual(report.catalog, fullCatalog);
    assert.equal(report.admission, 'blocked');
    assert.equal(JSON.stringify(report).includes('never print'), false);
});

test('rejects other projects, database options and unscoped fixture inputs before contacting a database', () => {
    const neverConnect = () => assert.fail('unexpected database connection');
    const other = 'aaaaaaaaaaaaaaaaaaaa';
    const attempts = [
        [[...scope, '--project', other], direct],
        [[...scope, '--project', project, 'extra'], direct],
        [['724', ...args.slice(1)], direct],
        [[args[0], 'real-event', ...args.slice(2)], direct],
        [[args[0], 'nationals-rehearsal-checkout-2031-05-08', ...args.slice(2)], direct],
        [[...args.slice(0, 2), 'invalid-payer-id', ...args.slice(3)], direct],
        [args, direct.replace(project, other)],
        [args, direct.replace('5432', '6543')],
        [args, direct + '&options=unsafe'],
        [args, `postgresql://postgres.${other}:sample@aws-0-example.pooler.supabase.com:5432/postgres`],
    ];
    for (const [input, url] of attempts) assert.throws(() => checkPaidStagingPreflight(input, environment(url), neverConnect));
});

test('accepts the staging session pooler with its project-bound username and keeps catalog failures visible', () => {
    const url = `postgresql://postgres.${project}:sample@aws-0-example.pooler.supabase.com:5432/postgres`;
    const report = checkPaidStagingPreflight(args, environment(url), (_cmd, _flags, options) => {
        assert.equal(options.env.PGUSER, `postgres.${project}`);
        return fixtureResponse({ ...fullCatalog, paymentColumns: false, payerConfirmed: false, legacyWhatsappDormant: false });
    });
    assert.equal(report.catalog.paymentColumns, false);
    assert.equal(report.catalog.payerConfirmed, false);
    assert.equal(report.catalog.legacyWhatsappDormant, false);
    assert.equal(report.admission, 'blocked');
});

test('rejects incomplete evidence and hides database error details', () => {
    for (const value of [null, {}, { ...fullCatalog, fixtureProtected: 'true' }]) {
        assert.throws(() => checkPaidStagingPreflight(args, environment(direct), () => fixtureResponse(value)), /incomplete checkout evidence/);
    }
    assert.throws(() => checkPaidStagingPreflight(args, environment(direct),
        () => ({ status: 3, stderr: 'sensitive connection context' })), /^Error: The verified read-only Staging catalog check failed\.$/);
});
