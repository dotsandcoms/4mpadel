import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pushWorkerHandler } from './fixtures/push-worker.mjs';

const workspace = mkdtempSync(join(tmpdir(), 'fourm-push-'));
const socket = join(workspace, 'socket');
const cluster = join(workspace, 'data');
const database = 'fourm_push_lifecycle_test';
const connection = ['-h', socket, '-U', 'postgres'];
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PG')));
const campaignId = '8a000000-0000-4000-8000-000000000001';
const eventPath = '/events/101?tab=Draws';
const tokens = ['ExponentPushToken[ready-ios]', 'ExponentPushToken[ready-android]'];

function pg(tool, args, input) {
    const executable = env.POSTGRES_BIN ? join(env.POSTGRES_BIN, tool) : tool;
    return execFileSync(executable, args, { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

function read(sql, variables = {}, role = '') {
    const args = ['-XqAt', '-w', ...connection, '-d', database, '-v', 'ON_ERROR_STOP=1'];
    for (const [name, value] of Object.entries(variables)) args.push('-v', name + '=' + String(value));
    const output = pg('psql', args, (role ? 'set role ' + role + ';\n' : '') + sql.trim() + '\n');
    return output ? JSON.parse(output) : null;
}

const adminClaims = {
    sub: '00000000-0000-4000-8000-000000000001',
    email: 'admin@example.test',
    session_id: '90000000-0000-4000-8000-000000000001',
};
function asAdmin(sql, variables) {
    return read(
        "set request.jwt.claim.sub=:'sub'; set request.jwt.claims=:'claims';\n" + sql,
        { ...variables, sub: adminClaims.sub, claims: JSON.stringify(adminClaims) },
        'authenticated',
    );
}

function enqueue(path = eventPath, requestId = campaignId) {
    return asAdmin(
        "select public.send_push_broadcast(:'request_id', 'Draws are ready', 'Check your match time in 4M.', :'path', "
          + "public.preview_push_broadcast(array[101]::bigint[])->>'fingerprint', array[101]::bigint[]);",
        { request_id: requestId, path },
    );
}

function history() {
    const result = asAdmin('select public.list_push_broadcasts_page(1);');
    assert.equal(result.total, 1);
    return result.items[0];
}

function workerFixture() {
    const providerCalls = [];
    const warnings = [];
    let refreshes = 0;
    const ok = data => Promise.resolve({ data, error: null });
    const service = (sql, variables) => read(sql, variables, 'service_role');
    const client = {
        rpc(name, args) {
            if (name === 'refresh_tournament_notifications') {
                refreshes++;
                if (refreshes === 1) return Promise.resolve({ error: new Error('Fictional refresh outage') });
                return ok(service('select to_jsonb(public.refresh_tournament_notifications());'));
            }
            if (name === 'claim_push_deliveries') {
                assert.equal(args.p_recipient_emails, null);
                return ok(service("select coalesce(jsonb_agg(d), '[]') from public.claim_push_deliveries(null::text[]) d;"));
            }
            assert.equal(name, 'push_delivery_context');
            return ok(service("select public.push_delivery_context(:'outbox_id'::uuid);", { outbox_id: args.p_outbox }));
        },
        from(table) {
            const filters = new Map();
            let values;
            return {
                select() { return this; },
                update(next) { values = next; return this; },
                eq(key, value) { filters.set(key, value); return this; },
                single() {
                    assert.equal(table, 'push_outbox');
                    return ok(service("select to_jsonb(o) from public.push_outbox o where id=:'id'::uuid;", { id: filters.get('id') }));
                },
                maybeSingle() {
                    assert.equal(table, 'player_push_tokens');
                    return ok(service("select to_jsonb(t) from public.player_push_tokens t where id=:'id'::uuid;", { id: filters.get('id') }));
                },
                then(resolve, reject) {
                    assert.equal(table, 'push_deliveries');
                    const rows = service(
                        "with patch as (select :'patch'::jsonb x), changed as ("
                          + "update public.push_deliveries d set status=coalesce(x->>'status',d.status), "
                          + "ticket_id=coalesce(x->>'ticket_id',d.ticket_id), attempts=coalesce((x->>'attempts')::integer,d.attempts), "
                          + "error=case when x?'error' then x->>'error' else d.error end, "
                          + "available_at=coalesce((x->>'available_at')::timestamptz,d.available_at) from patch "
                          + "where d.id=:'id'::uuid and d.lease_id=:'lease'::uuid returning 1) select count(*) from changed;",
                        { patch: JSON.stringify(values), id: filters.get('id'), lease: filters.get('lease_id') },
                    );
                    assert.equal(rows, 1, 'worker must finish exactly the currently leased device');
                    return ok(null).then(resolve, reject);
                },
            };
        },
    };
    const run = pushWorkerHandler({
        client,
        warn: warning => warnings.push(warning),
        fetch: async (url, request) => {
            assert.equal(request.method, 'POST');
            const data = JSON.parse(request.body);
            providerCalls.push([url, data]);
            if (url === 'https://exp.host/--/api/v2/push/send') {
                assert.ok(tokens.includes(data.to), 'only the selected opted-in player can reach Expo');
                const id = data.to === tokens[0] ? 'fictional-ios' : 'fictional-android';
                return Response.json({ data: { status: 'ok', id } });
            }
            assert.equal(url, 'https://exp.host/--/api/v2/push/getReceipts');
            assert.equal(data.ids.length, 1);
            const [id] = data.ids;
            assert.ok(['fictional-ios', 'fictional-android'].includes(id));
            const receipt = id === 'fictional-ios' ? { status: 'ok' } : { status: 'error', details: { error: 'MessageTooBig' } };
            return Response.json({ data: { [id]: receipt } });
        },
    });
    return { run, providerCalls, warnings };
}

function deliveryStates() {
    return read(
        'select coalesce(jsonb_agg(jsonb_build_array(t.token,d.status,d.ticket_id) order by t.token),\'[]\') '
          + 'from public.push_deliveries d join public.player_push_tokens t on t.id=d.token_id;',
    );
}

let started = false;
try {
    mkdirSync(socket);
    pg('initdb', ['-D', cluster, '-U', 'postgres', '--no-locale', '--encoding=UTF8', '--auth-local=trust', '--auth-host=reject']);
    pg('pg_ctl', ['-D', cluster, '-l', join(workspace, 'postgres.log'), '-o', '-h \'\' -k \'' + socket + '\'', '-w', 'start']);
    started = true;
    pg('createdb', [...connection, database]);
    pg('psql', ['-Xq', '-w', ...connection, '-d', database, '-f',
        fileURLToPath(new URL('./fixtures/push-broadcast-lifecycle.sql', import.meta.url))]);

    const { run, providerCalls, warnings } = workerFixture();
    assert.equal((await run('Bearer fixture-player')).status, 401);
    assert.throws(() => enqueue('/events/101?tab=Draws&tab=Results'), /supported app destination/);
    assert.throws(() => enqueue('/events/987?tab=Draws'), /published event destination/);
    assert.deepEqual(enqueue(), { id: campaignId, total: 3, queued: 1, reused: false });
    assert.deepEqual(enqueue(), { id: campaignId, total: 3, queued: 1, reused: true });
    assert.deepEqual(
        read("select jsonb_agg(jsonb_build_array(email, status, path) order by email) from public.push_outbox;"),
        [['inbox@example.test', 'skipped', eventPath], ['muted@example.test', 'skipped', eventPath], ['ready@example.test', 'pending', eventPath]],
    );
    assert.equal(history().pending, 1);

    const sent = await run();
    assert.equal(sent.status, 200);
    assert.deepEqual(await sent.json(), { processed: 2 });
    assert.equal(history().sent, 0);
    const sends = providerCalls.map(([url, data]) => {
        assert.equal(url, 'https://exp.host/--/api/v2/push/send');
        assert.equal(data.title, 'Draws are ready');
        assert.equal(data.body, 'Check your match time in 4M.');
        assert.equal(data.data.type, 'admin_broadcast');
        assert.equal(data.data.path, eventPath);
        assert.match(data.data.notificationId, /^[0-9a-f-]{36}$/);
        return data.to;
    });
    assert.deepEqual(sends.sort(), [...tokens].sort());
    assert.deepEqual(deliveryStates(), [
        [tokens[1], 'accepted', 'fictional-android'], [tokens[0], 'accepted', 'fictional-ios'],
    ]);
    assert.deepEqual(warnings, ['Tournament notification refresh failed']);

    // Model receipt availability without a 15-minute wall-clock delay.
    read("update public.push_deliveries set available_at=now() where status='accepted';");
    const receipts = await run();
    assert.equal(receipts.status, 200);
    assert.deepEqual(await receipts.json(), { processed: 2 });
    assert.equal(providerCalls.length, 4);
    assert.deepEqual(deliveryStates(), [
        [tokens[1], 'failed', 'fictional-android'], [tokens[0], 'sent', 'fictional-ios'],
    ]);
    const final = history();
    assert.equal(final.recipient_count, 3);
    assert.equal(final.pending, 0);
    assert.equal(final.sent, 1);
    assert.equal(final.skipped, 2);
    assert.equal(final.failed, 0);
    assert.equal(read("select to_jsonb(sent_at is not null) from public.push_outbox where email='ready@example.test';"), true);
    assert.deepEqual(await (await run()).json(), { processed: 0 });
    assert.equal(providerCalls.length, 4, 'a settled receipt never creates a duplicate provider call');
    console.log('Push broadcast replay passed from event audience review through device receipts and Admin history.');
} finally {
    if (started) pg('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop']);
    rmSync(workspace, { recursive: true, force: true });
}
