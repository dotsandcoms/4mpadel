import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStagingDevicePushHandler } from '../mobile/supabase/functions/staging-device-push/worker.mjs';
import { stagingDevicePush } from '../scripts/staging-device-push.mjs';

const available = ['initdb', 'pg_ctl', 'createdb', 'psql'].every(command =>
    spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0);
const project = 'cefmzkwabdqqoagxhekc';
const database = 'fourm_staging_device_push_test';
const recipientAuthId = '11111111-1111-4111-8111-111111111111';
const recipientEmail = 'rehearsal-push-2199-05-08-001@example.test';
const expoProjectId = '77777777-7777-4777-8777-777777777777';
const expoToken = 'ExpoPushToken[fixture-only-device]';
const ticketId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const operatorSecret = 'o'.repeat(50);
const deviceJwt = 'test-device-jwt';
const providerSecret = 'expo_fixture_service_key';
const gatewayKey = 'sb_publishable_' + 'p'.repeat(30);
const endpoint = 'https://' + project + '.supabase.co/functions/v1/staging-device-push';
const sqlString = value => value == null ? 'null' : "'" + String(value).replaceAll("'", "''") + "'";
const rpcSignatures = {
    register_staging_device_push: [['p_token', 'text']],
    claim_staging_device_push: [],
    get_staging_device_push: [],
    finish_staging_device_push: [['p_claim_id', 'uuid'], ['p_state', 'text'], ['p_ticket_id', 'text']],
};

test('the real Staging SQL, Edge worker and CLI allow exactly one device delivery through a synthetic Expo receipt', {
    skip: available ? false : 'Put PostgreSQL server tools on PATH to run the cross-layer fixture',
}, async t => {
    const root = mkdtempSync(join(tmpdir(), 'fourm-push-integrated-'));
    const storage = join(root, 'db');
    const logFile = join(root, 'postgres.log');
    const port = '5432';
    const tokenHash = createHash('sha256').update(expoToken).digest('hex');
    const env = { PATH: process.env.PATH, LC_ALL: 'C',
        PGOPTIONS: '-c fourm.disposable_fixture=on', FOURM_STAGING_PUSH_TOKEN_SHA256: tokenHash };
    const run = (file, params, input) => execFileSync(file, params, {
        env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000,
    }).trim();
    const connection = ['-h', root, '-p', port, '-U', 'postgres'];
    const db = (...params) => run('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', ...connection, '-d', database, ...params]);
    let started = false;
    t.after(() => {
        if (started) run('pg_ctl', ['-D', storage, '-m', 'fast', '-w', 'stop']);
        rmSync(root, { recursive: true, force: true });
    });
    run('initdb', ['-U', 'postgres', '-D', storage, '--encoding=UTF8', '--no-locale', '--auth-local=trust', '--auth-host=reject']);
    run('pg_ctl', ['-D', storage, '-l', logFile, '-o', "-h '' -k '" + root + "' -p " + port, '-w', 'start']);
    started = true;
    run('createdb', [...connection, database]);
    db('-c', 'create role anon; create role authenticated; create role service_role bypassrls;');
    db('-f', 'tests/tournament/staging-device-push-schema.sql');
    const checkoutScope = readFileSync('scripts/tournament-rehearsal/staging-paid-checkout/scope.sql', 'utf8');
    const before = checkoutScope.indexOf('create function private.require_staging_paid_checkout(');
    assert.ok(before > 0);
    db('-c', checkoutScope.slice(0, before) + 'revoke all on function private.is_staging_paid_checkout_event(bigint) from public,anon,authenticated,service_role;');
    const eventId = Number(db('-c', "select id from public.calendar where slug='paid-rehearsal-push-2199-05-08'"));
    const scope = { eventId, recipientAuthId, expoProjectId };
    assert.ok(Number.isSafeInteger(eventId));
    const priorEvents = db('-c', 'select jsonb_agg(c order by id) from public.calendar c');
    const config = JSON.parse(db('-v', 'push_event_id=' + eventId, '-v', 'push_recipient_id=' + recipientAuthId,
        '-v', 'push_expo_project_id=' + expoProjectId, '-f', 'scripts/tournament-rehearsal/install-staging-device-push.sql'));
    assert.deepEqual(config, { ...scope, state: 'unregistered' });

    const serviceKey = 'fixture-service-role';
    const workerEnv = {
        SUPABASE_URL: 'https://' + project + '.supabase.co',
        DENO_DEPLOYMENT_ID: project + '_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa_1',
        SUPABASE_SERVICE_ROLE_KEY: serviceKey,
        SUPABASE_ANON_KEY: gatewayKey,
        FOURM_STAGING_PUSH_EVENT_ID: String(eventId),
        FOURM_STAGING_PUSH_RECIPIENT_AUTH_ID: recipientAuthId,
        FOURM_STAGING_PUSH_EXPO_PROJECT_ID: expoProjectId,
        FOURM_STAGING_PUSH_TOKEN_SHA256: tokenHash,
        FOURM_STAGING_PUSH_OPERATOR_SECRET: operatorSecret,
        FOURM_STAGING_PUSH_EXPO_ACCESS_TOKEN: providerSecret,
    };
    const createClient = (url, key) => {
        assert.equal(url, workerEnv.SUPABASE_URL);
        if (key === gatewayKey) return { auth: { async getUser(jwt) {
            if (jwt !== deviceJwt) return { error: true };
            return { data: { user: { id: recipientAuthId, email: recipientEmail, email_confirmed_at: '2026-12-09T00:00:00Z' } } };
        } } };
        assert.equal(key, serviceKey);
        return { rpc(name, parameters) {
            assert.ok(Object.hasOwn(rpcSignatures, name));
            const fields = [['p_event_id', 'bigint'], ['p_recipient_id', 'uuid'], ['p_expo_project_id', 'uuid'], ...rpcSignatures[name]];
            const values = fields.map(([field, type]) => sqlString(parameters[field]) + '::' + type);
            // The adapter emulates the Auth role carried by the hosted PostgREST call.
            try {
                return { data: JSON.parse(db('-c', "set role service_role; set request.jwt.claims = '{\"role\":\"service_role\"}';"
                    + ' select public.' + name + '(' + values.join(',') + ');')) };
            } catch (error) {
                if (String(error.stderr).includes('The device does not match')) return { error: { code: '42501' } };
                throw error;
            }
        } };
    };
    const providerCalls = [];
    let providerReceiptReady = false;
    const fetchProvider = async (url, options) => {
        assert.equal(options.headers.Authorization, 'Bearer ' + providerSecret);
        providerCalls.push(url);
        const body = JSON.parse(options.body);
        if (url.endsWith('/send')) {
            assert.equal(body.length, 1);
            assert.equal(body[0].to, expoToken);
            assert.deepEqual(body[0].data, { type: 'staging_device_push', eventId });
            return Response.json({ data: [{ status: 'ok', id: ticketId }] });
        }
        assert.equal(url, 'https://exp.host/--/api/v2/push/getReceipts');
        assert.deepEqual(body, { ids: [ticketId] });
        return Response.json({ data: providerReceiptReady ? { [ticketId]: { status: 'ok' } } : {} });
    };
    const handler = createStagingDevicePushHandler({ env: key => workerEnv[key], createClient, fetchProvider });
    const connectCli = (url, init) => {
        assert.equal(url, endpoint);
        return handler(new Request(url, init));
    };
    const runCli = (...flags) => stagingDevicePush(
        [String(eventId), recipientAuthId, expoProjectId, flags[0], '--project', project, ...flags.slice(1)],
        { FOURM_STAGING_PUSH_SUPABASE_ANON_KEY: gatewayKey, FOURM_STAGING_PUSH_OPERATOR_SECRET: operatorSecret },
        { fetchImpl: connectCli },
    );

    assert.equal((await runCli('--status')).state, 'unregistered');
    const register = await handler(new Request(endpoint, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + deviceJwt },
        body: JSON.stringify({ action: 'register', token: expoToken, expoProjectId }),
    }));
    assert.deepEqual(await register.json(), { ...scope, state: 'registered' });
    assert.equal(providerCalls.length, 0);

    assert.equal((await runCli('--send', '--confirm')).state, 'accepted');
    assert.equal((await runCli('--send', '--confirm')).state, 'accepted');
    assert.equal((await runCli('--status')).state, 'accepted');
    assert.equal((await runCli('--status', '--check-receipt')).state, 'accepted');
    providerReceiptReady = true;
    assert.equal((await runCli('--status', '--check-receipt')).state, 'receipt_ok');
    assert.equal((await runCli('--status', '--check-receipt')).state, 'receipt_ok');
    assert.equal(providerCalls.filter(url => url.endsWith('/send')).length, 1);
    assert.equal(providerCalls.filter(url => url.endsWith('/getReceipts')).length, 2);
    assert.equal(db('-c', 'select (device_token is null)::text from private.staging_device_push_rehearsal'), 'true');
    assert.equal(db('-c', 'select jsonb_agg(c order by id) from public.calendar c'), priorEvents);
});
