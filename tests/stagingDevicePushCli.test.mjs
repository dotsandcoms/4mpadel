import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stagingDevicePush } from '../scripts/staging-device-push.mjs';

const project = 'cefmzkwabdqqoagxhekc';
const scope = { eventId: 900000102, recipientAuthId: '6faaf189-ac39-483a-9f83-b3e898bb083b',
    expoProjectId: '12e7d9d6-e300-4834-a437-9cf8b0045193' };
const args = [String(scope.eventId), scope.recipientAuthId, scope.expoProjectId];
const active = mode => [...args, mode, '--project', project];
const secret = 'x'.repeat(50);
const password = 'fixture-db-password';
const key = 'sb_publishable_' + 'p'.repeat(30);
const env = {
    FOURM_STAGING_PUSH_OPERATOR_SECRET: secret,
    FOURM_STAGING_PUSH_SUPABASE_ANON_KEY: key,
    FOURM_STAGING_PUSH_TOKEN_SHA256: 'a'.repeat(64),
    FOURM_REHEARSAL_DATABASE_URL: 'postgresql://postgres:' + password + '@db.' + project + '.supabase.co/postgres',
};
const fail = () => assert.fail('unexpected external request');

test('the dry run is local and rejects a wrong project, production Expo ID or unconfirmed send', async () => {
    const dependencies = { postgres: fail, fetchImpl: fail };
    assert.deepEqual(await stagingDevicePush(args, {}, dependencies), { project, ...scope, operation: 'plan' });
    await assert.rejects(stagingDevicePush([...args, '--configure', '--project', 'production'], env, dependencies), /Usage/);
    await assert.rejects(stagingDevicePush([...args.slice(0, 2), '3ed962c3-654a-4a9c-8586-3ee01cd6cb10'], env, dependencies), /Usage/);
    await assert.rejects(stagingDevicePush(active('--send'), env, dependencies), /Usage/);
    await assert.rejects(stagingDevicePush([...active('--send'), '--confirm', '--confirm'], env, dependencies), /Usage/);
});

test('configuration pins only the approved digest through the checked TLS database connection', async () => {
    const received = { ...scope, eventId: String(scope.eventId), state: 'unregistered', unrelated: 'ignored' };
    const result = await stagingDevicePush(active('--configure'), env, {
        fetchImpl: fail,
        postgres(command, params, options) {
            assert.equal(command, 'psql');
            assert.ok(params.some(arg => arg.endsWith('install-staging-device-push.sql')));
            assert.ok(params.includes('push_event_id=' + scope.eventId));
            assert.ok(params.every(arg => !arg.includes(env.FOURM_STAGING_PUSH_TOKEN_SHA256) && !arg.includes(password)));
            assert.equal(options.env.FOURM_STAGING_PUSH_TOKEN_SHA256, env.FOURM_STAGING_PUSH_TOKEN_SHA256);
            assert.equal(options.env.PGSSLMODE, 'verify-full');
            return { status: 0, stdout: JSON.stringify(received) };
        },
    });
    assert.deepEqual(result, { project, ...scope, state: 'unregistered' });
    await assert.rejects(stagingDevicePush(active('--configure'), {
        ...env, FOURM_REHEARSAL_DATABASE_URL: env.FOURM_REHEARSAL_DATABASE_URL.replace(project, 'wrong'),
    }, { postgres: fail, fetchImpl: fail }), /4M Padel Staging/);
});

test('operator actions assert the exact scope on the fixed Edge URL and never retry a send', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
        assert.equal(url, 'https://' + project + '.supabase.co/functions/v1/staging-device-push');
        assert.equal(options.headers.apikey, key);
        assert.equal(options.headers['x-fourm-staging-push-secret'], secret);
        assert.equal(options.headers.Authorization, undefined);
        assert.equal(options.redirect, 'error');
        const body = JSON.parse(options.body);
        calls.push(body);
        const state = body.action === 'send' ? 'accepted' : body.checkReceipt ? 'receipt_ok' : 'registered';
        return new Response(JSON.stringify({ ...scope, state, credential: 'discarded' }));
    };
    const dependencies = { postgres: fail, fetchImpl };
    assert.deepEqual(await stagingDevicePush(active('--status'), env, dependencies), { project, ...scope, state: 'registered' });
    assert.deepEqual(await stagingDevicePush([...active('--status'), '--check-receipt'], env, dependencies),
        { project, ...scope, state: 'receipt_ok' });
    assert.deepEqual(await stagingDevicePush([...active('--send'), '--confirm'], env, dependencies),
        { project, ...scope, state: 'accepted' });
    assert.deepEqual(calls, [
        { action: 'status', expectedScope: scope },
        { action: 'status', checkReceipt: true, expectedScope: scope },
        { action: 'send', confirm: true, expectedScope: scope },
    ]);
    let attempts = 0;
    await assert.rejects(stagingDevicePush([...active('--send'), '--confirm'], env, {
        postgres: fail, fetchImpl: () => { attempts += 1; throw new Error(secret); },
    }), error => error.message.includes('unconfirmed') && !error.message.includes(secret));
    assert.equal(attempts, 1);
    await assert.rejects(stagingDevicePush(active('--status'), env, {
        postgres: fail, fetchImpl: () => new Response(JSON.stringify({ ...scope, eventId: 900000103, state: 'accepted' })),
    }), /unexpected rehearsal scope/);
});
