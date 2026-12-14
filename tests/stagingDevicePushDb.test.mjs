import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const version = spawnSync('psql', ['--version'], { encoding: 'utf8' }).stdout;
const available = Number(version?.match(/([0-9]+)\./)?.[1]) >= 16
    && ['initdb', 'pg_ctl', 'createdb', 'dropdb', 'psql'].every(command =>
        spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0);
const database = 'fourm_staging_device_push_test';
const rehearsal = 'scripts/tournament-rehearsal/';
const install = rehearsal + 'install-staging-device-push.sql';
const payer = '11111111-1111-4111-8111-111111111111';
const otherPayer = '22222222-2222-4222-8222-222222222222';
const expoProject = '55555555-5555-4555-8555-555555555555';
const productionProject = '3ed962c3-654a-4a9c-8586-3ee01cd6cb10';
const token = 'ExpoPushToken[fictional-device-test]';
const tokenSha256 = createHash('sha256').update(token).digest('hex');
const ticket = 'fixture-ticket';
const service = "set role service_role; set \"request.jwt.claims\" = '{\"role\":\"service_role\"}'; ";

test('one protected Staging device claim survives concurrency, receipt retries and transport uncertainty', {
    skip: available ? false : 'Put PostgreSQL 16 or newer server tools on PATH to run the disposable fixture',
}, async () => {
    const socket = mkdtempSync(join(tmpdir(), '4m-device-'));
    const storage = join(socket, 'db');
    const env = { PATH: process.env.PATH, LC_ALL: 'C' };
    const local = { ...env, PGOPTIONS: '-c fourm.disposable_fixture=on', FOURM_STAGING_PUSH_TOKEN_SHA256: tokenSha256 };
    const server = ['-h', socket, '-p', '5432'];
    const psql = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', ...server];
    const checked = (command, args, opts = {}) => {
        const result = spawnSync(command, args, { env, encoding: 'utf8', timeout: 30000, ...opts });
        if (result.error || result.status !== 0) throw new Error(result.stderr || result.error?.message || command + ' failed');
        return result.stdout.trim();
    };
    const sql = query => checked('psql', [...psql, '-d', database, '-c', query]);
    const installPacket = ({ eventId, recipient = payer, project = expoProject, target = database, settings = local, digest } = {}) =>
        JSON.parse(checked('psql', [...psql, '-d', target, '-v', 'push_event_id=' + eventId,
            '-v', 'push_recipient_id=' + recipient, '-v', 'push_expo_project_id=' + project,
            ...(digest === undefined ? [] : ['-v', 'push_token_sha256=' + digest]), '-f', install], { env: settings }));
    const rpc = (action, { eventId, recipient = payer, project = expoProject, suffix = '', auth = service }) =>
        auth + `select public.${action}_staging_device_push(${eventId}, '${recipient}', '${project}'${suffix})`;
    const worker = (action, settings) => JSON.parse(sql(rpc(action, settings)));
    const preparedScope = () => sql(`
        select jsonb_build_array((select jsonb_agg(c order by id) from public.calendar c),
          (select jsonb_agg(p order by id) from public.players p),
          (select jsonb_agg(u order by id) from auth.users u),
          (select jsonb_agg(f order by event_id) from private.staging_fixed_pair_forward_events f))`);
    const checkoutGuard = readFileSync(rehearsal + 'staging-paid-checkout/scope.sql', 'utf8')
        .split('create function private.require_staging_paid_checkout(')[0];
    const addExactCheckoutGuard = () =>
        sql(checkoutGuard + 'revoke all on function private.is_staging_paid_checkout_event(bigint) from public, anon, authenticated, service_role');
    const loadFixture = () => {
        checked('createdb', [...server, database]);
        checked('psql', [...psql, '-d', database, '-f', 'tests/tournament/staging-device-push-schema.sql'], { env: local });
        return Number(sql("select id from public.calendar where slug = 'paid-rehearsal-push-2199-05-08'"));
    };

    let started = false;
    try {
        checked('initdb', ['-D', storage, '-A', 'trust', '--no-instructions', '--encoding=UTF8']);
        checked('pg_ctl', ['-D', storage, '-l', join(socket, 'server.log'), '-o', "-k " + socket + " -h ''", '-w', 'start']);
        started = true;
        checked('psql', [...psql, '-d', 'postgres', '-c',
            'create role anon; create role authenticated; create role service_role bypassrls']);
        const eventId = loadFixture();
        const scope = { eventId };
        const original = preparedScope();
        assert.throws(() => installPacket({ ...scope, target: 'postgres' }), /verified isolated 4M Staging database/);
        assert.throws(() => installPacket({ ...scope, settings: env }), /verified isolated 4M Staging database/);
        assert.throws(() => installPacket(scope), /installed isolated paid rehearsal/);
        addExactCheckoutGuard();

        assert.throws(() => installPacket({ ...scope, recipient: otherPayer }), /enrolled fictional paid event and its active payer/);
        assert.throws(() => installPacket({ ...scope, project: productionProject }), /violates check constraint/);
        assert.throws(() => installPacket({ ...scope, digest: 'incorrect' }), /violates check constraint/);
        assert.equal(sql("select to_regclass('private.staging_device_push_rehearsal') is null"), 't');
        assert.deepEqual(installPacket(scope), { eventId, recipientAuthId: payer, expoProjectId: expoProject, state: 'unregistered' });
        assert.throws(() => installPacket(scope), /installed isolated paid rehearsal/);
        assert.equal(preparedScope(), original);

        for (const role of ['anon', 'authenticated']) {
            for (const [action, suffix] of [['get', ''], ['claim', ''], ['register', ", 'unused'"], ['finish', ", null, 'failed'"]]) {
                assert.throws(() => worker(action, { ...scope, suffix, auth: `set role ${role}; ` }), /permission denied/);
            }
        }
        assert.throws(() => worker('get', { ...scope, auth: 'set role service_role; ' }), /isolated Staging push worker/);
        assert.throws(() => sql(service + 'select * from private.staging_device_push_rehearsal'), /permission denied/);
        assert.deepEqual(worker('get', scope), { state: 'unregistered' });
        assert.deepEqual(worker('claim', scope), { state: 'unregistered' });
        const otherEvent = Number(sql("select id from public.calendar where slug = 'paid-rehearsal-other-2199-05-08'"));
        assert.throws(() => worker('get', { eventId: otherEvent, recipient: otherPayer }), /configured fictional Staging event/);
        assert.throws(() => worker('claim', { ...scope, project: productionProject }), /configured fictional Staging event/);
        assert.throws(() => worker('register', { ...scope, suffix: ", 'ExpoPushToken[wrong-fictional-device]'" }), /approved Staging token/);
        const registration = { ...scope, suffix: ", '" + token + "'" };
        assert.deepEqual(worker('register', registration), { state: 'registered' });
        assert.deepEqual(worker('register', registration), { state: 'registered' });
        assert.deepEqual(worker('get', scope), { state: 'registered' });

        sql(`update auth.users set banned_until = now() + interval '1 day' where id = '${payer}'`);
        assert.throws(() => worker('claim', scope), /configured fictional Staging event/);
        sql(`update auth.users set banned_until = null where id = '${payer}'`);
        sql(`delete from private.staging_fixed_pair_forward_events where event_id = ${eventId}`);
        assert.throws(() => worker('claim', scope), /configured fictional Staging event/);
        sql(`insert into private.staging_fixed_pair_forward_events select id, organisation_id from public.calendar where id = ${eventId}`);

        const outcomes = await Promise.all([null, null].map(async () => {
            const result = await execute('psql', [...psql, '-d', database, '-c', rpc('claim', scope)], { env, timeout: 5000 });
            return JSON.parse(result.stdout);
        }));
        assert.equal(outcomes.filter(result => result.token === token).length, 1);
        const claimId = outcomes[0].claimId;
        assert.match(claimId, /^[0-9a-f-]{36}$/);
        assert(outcomes.every(result => result.state === 'claimed' && result.claimId === claimId));
        const claim = { state: 'claimed', claimId };
        assert.deepEqual(worker('get', scope), claim);
        assert.deepEqual(worker('register', registration), claim);
        assert.equal(sql('select device_token is null from private.staging_device_push_rehearsal'), 't');

        const finish = (state, ticketId, id = claimId) =>
            worker('finish', { ...scope, suffix: `, '${id}', '${state}'${ticketId ? ", '" + ticketId + "'" : ''}` });
        assert.throws(() => finish('accepted', ticket, otherPayer), /exact claimed Staging push/);
        assert.throws(() => finish('accepted'), /outcome cannot be changed/);
        assert.throws(() => finish('receipt_ok', ticket), /outcome cannot be changed/);
        const accepted = { state: 'accepted', claimId, ticketId: ticket };
        assert.deepEqual(finish('accepted', ticket), accepted);
        assert.deepEqual(worker('get', scope), accepted);
        assert.deepEqual(finish('accepted', ticket), accepted);
        assert.throws(() => finish('receipt_ok', 'mismatched-ticket'), /outcome cannot be changed/);
        const delivered = { ...accepted, state: 'receipt_ok' };
        assert.deepEqual(finish('receipt_ok', ticket), delivered);
        assert.deepEqual(finish('receipt_ok', ticket), delivered);
        assert.deepEqual(worker('claim', scope), delivered);
        assert.equal(preparedScope(), original);

        checked('dropdb', [...server, database]);
        const secondScope = { eventId: loadFixture() };
        addExactCheckoutGuard();
        installPacket(secondScope);
        worker('register', { ...secondScope, suffix: ", '" + token + "'" });
        const ambiguous = worker('claim', secondScope);
        const uncertain = worker('finish', { ...secondScope, suffix: `, '${ambiguous.claimId}', 'uncertain'` });
        assert.deepEqual(uncertain, { state: 'uncertain', claimId: ambiguous.claimId });
        assert.deepEqual(worker('claim', secondScope), uncertain);
        assert.deepEqual(worker('register', { ...secondScope, suffix: ", '" + token + "'" }), uncertain);
        assert.deepEqual(worker('get', secondScope), uncertain);
        assert.throws(() => worker('finish', { ...secondScope, suffix: `, '${ambiguous.claimId}', 'accepted', '${ticket}'` }),
            /outcome cannot be changed/);
    } finally {
        if (started) checked('pg_ctl', ['-D', storage, '-m', 'fast', '-w', 'stop']);
        rmSync(socket, { recursive: true, force: true });
    }
});
