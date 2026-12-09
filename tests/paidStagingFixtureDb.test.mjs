import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

const version = spawnSync('psql', ['--version'], { encoding: 'utf8' }).stdout;
const available = Number(version?.match(/([0-9]+)\./)?.[1]) >= 16 && ['initdb', 'pg_ctl', 'createdb', 'psql'].every(command =>
    spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0);
const database = 'fourm_paid_staging_fixture_test';
const namespace = 'fixture-2199-05-08';
const slug = 'paid-rehearsal-' + namespace;
const payer = '11111111-1111-4111-8111-111111111111';
const code = 'fictional_access_code';
const prepare = 'scripts/tournament-rehearsal/prepare-paid-staging-tournament.sql';
const preflight = 'scripts/tournament-rehearsal/paid-staging-preflight.sql';

test('disposable database seeds only a protected paid fixture and preserves all existing records', {
    skip: available ? false : 'Put PostgreSQL 16 or newer server tools on PATH to run the disposable fixture',
}, () => {
    const socket = mkdtempSync(join(tmpdir(), '4m-paid-'));
    const storage = join(socket, 'db');
    const env = { PATH: process.env.PATH, LC_ALL: 'C', FOURM_PAID_STAGING_ACCESS_CODE: code };
    const checked = (command, args, settings = {}) => {
        const r = spawnSync(command, args, { env, encoding: 'utf8', ...settings });
        if (r.error || r.status !== 0) throw new Error(r.stderr || r.error?.message || command + ' failed');
        return r.stdout.trim();
    };
    const psql = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', '5432', '-d', database];
    const fixtureArgs = ['-v', 'paid_run=fixture', '-v', 'paid_day=2199-05-08'];
    const checkedSql = (sql, extra = []) => checked('psql', [...psql, ...extra, '-c', sql]);
    const settings = { env: { ...env, PGOPTIONS: '-c fourm.disposable_fixture=on' } };
    let started = false;
    try {
        checked('initdb', ['-D', storage, '-A', 'trust', '--no-instructions', '--encoding=UTF8']);
        checked('pg_ctl', ['-D', storage, '-l', join(socket, 'server.log'), '-o', "-k " + socket + " -h ''", '-w', 'start']);
        started = true;
        checked('createdb', ['-h', socket, database]);
        checked('psql', [...psql, ...fixtureArgs, '-f', 'tests/tournament/paid-staging-fixture-schema.sql']);
        const original = () => checkedSql(
            "select jsonb_build_array((select jsonb_agg(to_jsonb(c) order by id) from public.calendar c where id in(514,515)),"
            + "(select to_jsonb(p) from public.players p where id=42),"
            + "(select to_jsonb(r) from public.event_registrations r where event_id=514),"
            + "(select to_jsonb(p) from public.payments p where event_id=514))");
        const before = original();

        assert.throws(() => checked('psql', [...psql, ...fixtureArgs, '-f', prepare]), /isolated Staging project/);
        assert.equal(checkedSql('select count(*) from public.calendar'), '2');
        checkedSql('alter table public.calendar drop column paystack_subaccount_checkout');
        assert.throws(() => checked('psql', [...psql, ...fixtureArgs, '-f', prepare], settings), /checked registration and tournament staging prerequisites/);
        assert.equal(checkedSql('select count(*) from public.calendar'), '2');
        checkedSql('alter table public.calendar add column paystack_subaccount_checkout boolean default false');
        assert.deepEqual(JSON.parse(original()), JSON.parse(before));

        checkedSql("update auth.users set email_confirmed_at=null where email like '%-001@example.test'");
        assert.throws(() => checked('psql', [...psql, ...fixtureArgs, '-f', prepare], settings), /dedicated, confirmed fictional/);
        assert.equal(checkedSql('select count(*) from public.organisations'), '0');
        checkedSql("update auth.users set email_confirmed_at=now() where email like '%-001@example.test'");

        const result = JSON.parse(checked('psql', [...psql, ...fixtureArgs, '-f', prepare], settings));
        assert.equal(result.slug, slug);
        assert.equal(result.payerAuthId, payer);
        assert.equal(result.registrations, 0);
        assert.match(result.eventId, /^[1-9][0-9]{8,9}$/);
        const event = Number(result.eventId);
        assert.equal(checkedSql('select count(*) from public.players'), '9');
        assert.equal(checkedSql("select count(*) from public.players where license_type='full' and paid_registration and id<>42"), '8');
        assert.equal(checkedSql("select count(*) from public.annual_licenses where source='complimentary'"), '8');
        assert.equal(checkedSql('select count(*) from public.tournament_divisions where event_id=' + event + ' and entry_limit=4 and license_required'), '1');
        assert.equal(checkedSql('select count(*) from public.event_play_days where event_id=' + event + ' and courts_count=2'), '1');
        assert.equal(checkedSql('select count(*) from public.event_registrations where event_id=' + event), '0');
        assert.equal(checkedSql('select count(*) from public.payments where event_id=' + event), '0');
        assert.equal(checkedSql("select crypt('" + code + "',code_hash)=code_hash from public.event_access_settings where event_id=" + event), 't');
        assert.deepEqual(JSON.parse(original()), JSON.parse(before));

        const check = id => JSON.parse(checked('psql', [...psql, '-v', 'event_id=' + event,
            '-v', 'event_slug=' + slug, '-v', 'payer_auth_id=' + id, '-f', preflight]));
        const evidence = check(payer);
        assert.equal(evidence.paymentColumns, true);
        assert.equal(evidence.fixtureProtected, true);
        assert.equal(evidence.payerConfirmed, true);
        assert.equal(evidence.testOnlyRosterAndReceipts, true);
        assert.equal(evidence.verifiedCheckoutRoutines, false, 'schema fixture intentionally lacks the production checkout bodies');
        assert.equal(check('22222222-2222-4222-8222-222222222222').payerConfirmed, false);

        assert.throws(() => checked('psql', [...psql, ...fixtureArgs, '-f', prepare], settings), /namespace is already in use/);
        assert.equal(checkedSql('select count(*) from public.calendar'), '3');
        assert.deepEqual(JSON.parse(original()), JSON.parse(before));
    } finally {
        if (started) checked('pg_ctl', ['-D', storage, '-m', 'fast', '-w', 'stop']);
        rmSync(socket, { recursive: true, force: true });
    }
});
