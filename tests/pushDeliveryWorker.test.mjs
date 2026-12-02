import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

const modules = {
    'npm:@supabase/supabase-js@2': 'export const createClient = () => fixture.client;',
    './messaging.ts': 'export const deliverMessagingPush = async () => {};',
    '../_shared/app-badge.ts': 'export const cachedAppBadge = async () => 2; export const appBadgeForToken = async () => 2;',
    './pro-match-alerts.ts': 'export const getLiveMatchIds = async () => []; export const refreshProMatchAlerts = async () => {};',
    './pro-live-score-auto.ts': 'export const refreshAutoScorePins = async () => {};',
    './pro-live-scores.ts': 'export const refreshPinnedScores = async () => {};',
    './following-activity.ts': 'export const refreshFollowingActivity = async () => {};',
    '../_shared/padel-api.ts': 'export const createPadelFetch = () => () => { throw new Error("Unexpected provider call"); };',
};

const { outputFiles } = await build({
    entryPoints: ['mobile/supabase/functions/deliver-push/index.ts'], bundle: true, write: false, format: 'iife',
    plugins: [{ name: 'push-worker-fixtures', setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => Object.hasOwn(modules, args.path) ? { path: args.path, namespace: 'fixture' } : null);
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: modules[args.path] }));
    } }],
});

function deliveryFixture() {
    const outbox = { id: 'notice-1', email: 'player@example.test', type: 'admin_broadcast', title: 'Play starts at 8',
        body: 'Check your start time in the app.', path: '/events/101?tab=Draws', created_at: new Date().toISOString() };
    const token = { id: 'device-1', email: outbox.email, token: 'ExponentPushToken[fixture]', token_kind: 'expo' };
    const job = { id: 'delivery-1', outbox_id: outbox.id, token_id: token.id, lease_id: 'lease-1', attempts: 1 };
    const provider = [], updates = [], warnings = [];
    const success = data => Promise.resolve({ data, error: null });
    const client = {
        rpc(name, args) {
            if (name === 'refresh_tournament_notifications') return Promise.resolve({ error: new Error('Synthetic refresh failure') });
            if (name === 'claim_push_deliveries') {
                assert.equal(args.p_recipient_emails, null);
                return success([{ ...job }]);
            }
            assert.equal(name, 'push_delivery_context');
            assert.equal(args.p_outbox, outbox.id);
            return success({ preferences: {} });
        },
        from(table) {
            const filters = new Map();
            let write;
            const query = {
                select() { return this; },
                update(values) { write = values; return this; },
                eq(key, value) { filters.set(key, value); return this; },
                single() { assert.equal(table, 'push_outbox'); assert.equal(filters.get('id'), outbox.id); return success(outbox); },
                maybeSingle() { assert.equal(table, 'player_push_tokens'); assert.equal(filters.get('id'), token.id); return success(token); },
                then(resolve, reject) {
                    assert.equal(table, 'push_deliveries');
                    assert.equal(filters.get('id'), job.id);
                    assert.equal(filters.get('lease_id'), job.lease_id);
                    updates.push(write);
                    Object.assign(job, write);
                    return success(null).then(resolve, reject);
                },
            };
            return query;
        },
    };
    let handler;
    runInNewContext(outputFiles[0].text, {
        fixture: { client }, Response, AbortSignal,
        Deno: { env: { get: name => name === 'PUSH_WORKER_SECRET' ? 'fixture-secret' : undefined }, serve: callback => { handler = callback; } },
        console: { warn: message => warnings.push(message) },
        fetch: async (url, request) => {
            assert.equal(request.method, 'POST');
            provider.push([url, JSON.parse(request.body)]);
            if (url === 'https://exp.host/--/api/v2/push/send') return Response.json({ data: { status: 'ok', id: 'fixture-ticket' } });
            assert.equal(url, 'https://exp.host/--/api/v2/push/getReceipts');
            return Response.json({ data: { 'fixture-ticket': { status: 'ok' } } });
        },
    });
    const run = (authorization = 'Bearer fixture-secret') => handler(new Request('http://fixture.invalid/', { method: 'POST', headers: { Authorization: authorization } }));
    return { run, outbox, provider, updates, warnings };
}

test('a failed tournament refresh does not stop a queued broadcast or its delivery receipt', async () => {
    const { run, outbox, provider, updates, warnings } = deliveryFixture();
    const sent = await run();
    assert.equal(sent.status, 200);
    assert.deepEqual(await sent.json(), { processed: 1 });
    assert.deepEqual(provider[0], ['https://exp.host/--/api/v2/push/send', {
        to: 'ExponentPushToken[fixture]', title: outbox.title, body: outbox.body, sound: 'default', channelId: 'default', badge: 2,
        data: { type: outbox.type, path: outbox.path, notificationId: outbox.id },
    }]);
    assert.equal(updates[0].status, 'accepted');
    assert.equal(updates[0].ticket_id, 'fixture-ticket');
    const checked = await run();
    assert.equal(checked.status, 200);
    assert.deepEqual(provider[1], ['https://exp.host/--/api/v2/push/getReceipts', { ids: ['fixture-ticket'] }]);
    assert.equal(updates[1].status, 'sent');
    assert.equal(updates[1].error, null);
    assert.deepEqual(warnings, ['Tournament notification refresh failed', 'Tournament notification refresh failed']);
});

test('a player credential cannot run the delivery worker', async () => {
    const { run, provider, updates } = deliveryFixture();
    assert.equal((await run('Bearer fixture-player')).status, 401);
    assert.deepEqual(provider, []);
    assert.deepEqual(updates, []);
});
