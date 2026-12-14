import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stagingProject } from '../scripts/check-paid-staging-preflight.mjs';
import { preparePaidStagingDatabase } from '../scripts/prepare-paid-staging-database.mjs';
import { preparePaidStagingPrerequisites } from '../scripts/prepare-paid-staging-prerequisites.mjs';

const fictionalPassword = 'fixture-password-only';
const env = {
    PATH: process.env.PATH,
    FOURM_REHEARSAL_DATABASE_URL: 'postgresql://postgres:' + fictionalPassword + '@db.' + stagingProject + '.supabase.co/postgres',
};
const request = ['fixture', '2199-05-08'];
const pack = 'begin;\nselect 1;\ncommit;\n';
const failIfCalled = () => assert.fail('Unexpected database access');

test('the approved SQL package is private, cannot be overwritten, and is bound to the exact target and digest', t => {
    const scratch = mkdtempSync(join(tmpdir(), 'fourm-test-staging-package-'));
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const sql = join(scratch, 'staging.sql');
    const assemble = () => pack;
    const generated = preparePaidStagingDatabase([sql], {}, failIfCalled, assemble);
    assert.equal(generated.applied, false);
    assert.equal((statSync(sql).mode & 0o777), 0o600);
    assert.equal(readFileSync(sql, 'utf8'), pack);
    assert.throws(() => preparePaidStagingDatabase([sql], {}, failIfCalled, assemble), /EEXIST/);

    const options = [sql, '--apply', '--project', stagingProject, '--sha256', generated.sha256];
    assert.throws(() => preparePaidStagingDatabase(
        [...options.slice(0, -1), '0'.repeat(64)], env, failIfCalled, assemble,
    ), /differs/);
    assert.throws(() => preparePaidStagingDatabase(
        options, { ...env, FOURM_REHEARSAL_DATABASE_URL: env.FOURM_REHEARSAL_DATABASE_URL.replace(stagingProject, 'other') },
        failIfCalled, assemble,
    ), /4M Padel Staging/);
    writeFileSync(sql, pack + 'select 2;\n');
    assert.throws(() => preparePaidStagingDatabase(options, env, failIfCalled, assemble), /differs/);
    writeFileSync(sql, pack);

    const receipt = { project: stagingProject, drawAndCourtAdapters: true, scorerAdapter: true, checkoutAdapter: true };
    const applied = preparePaidStagingDatabase(options, env, (command, args, settings) => {
        assert.equal(command, 'psql');
        assert.ok(!args.join(' ').includes(fictionalPassword));
        assert.ok(args.includes('--no-psqlrc'));
        assert.equal(settings.input.toString(), pack);
        assert.equal(settings.env.PGSSLMODE, 'verify-full');
        assert.equal(settings.env.PGHOST, 'db.' + stagingProject + '.supabase.co');
        return { status: 0, stdout: JSON.stringify(receipt) };
    }, assemble);
    assert.deepEqual(applied, { ...receipt, sha256: generated.sha256, applied: true });
    assert.throws(() => preparePaidStagingDatabase(options, env, () => ({
        status: 1, stderr: fictionalPassword,
    }), assemble), error => error.message.includes('install failed') && !error.message.includes(fictionalPassword));
});

test('the Staging prerequisite plan is dry, checks are read-only and apply requires the exact project', () => {
    const plan = preparePaidStagingPrerequisites(request, {}, failIfCalled);
    assert.equal(plan.operation, 'plan');
    assert.equal(plan.year, 2199);
    assert.equal(plan.payer, 'rehearsal-fixture-2199-05-08-001@example.test');
    assert.equal(plan.organiser, 'rehearsal-fixture-2199-05-08-organiser@example.test');
    assert.throws(() => preparePaidStagingPrerequisites(
        [...request, '--apply', '--project', 'wrong'], env, failIfCalled,
    ), /Usage/);

    const catalogue = { registrationWindowOpen: true, calendarPaymentSupport: true, drawAndCourtAdapters: true,
        scorerAdapter: true, checkoutSchema: true, checkoutRoutines: true, licenceSeason: true, goldCategoryOne: true,
        payerConfirmed: false, organiserConfirmed: false };
    const check = preparePaidStagingPrerequisites([...request, '--check', '--project', stagingProject], env, (command, args, settings) => {
        assert.equal(command, 'psql');
        assert.ok(args.some(arg => arg.endsWith('paid-staging-prerequisites-check.sql')));
        assert.equal(settings.env.PGOPTIONS, '-c default_transaction_read_only=on');
        return { status: 0, stdout: JSON.stringify({ ...catalogue, ignored: 'unused database value' }) };
    });
    assert.deepEqual(check.catalogue, catalogue);
    assert.equal(check.fixturePrerequisitesMet, false);
    const applyReceipt = { year: 2199, tier: 'gold', category: 1, createdSeason: true, createdTier: true, createdRules: 6, rules: 6 };
    const applied = preparePaidStagingPrerequisites([...request, '--apply', '--project', stagingProject], env, (command, args, settings) => {
        assert.equal(command, 'psql');
        assert.ok(args.some(arg => arg.endsWith('bootstrap-paid-staging-prerequisites.sql')));
        assert.equal(settings.env.PGOPTIONS, undefined);
        return { status: 0, stdout: JSON.stringify(applyReceipt) };
    });
    assert.deepEqual(applied, { ...plan, ...applyReceipt, operation: 'apply' });
});
