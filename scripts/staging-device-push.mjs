import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stagingConnection, stagingProject } from './check-paid-staging-preflight.mjs';

const productionExpoProject = '3ed962c3-654a-4a9c-8586-3ee01cd6cb10';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const states = new Set(['unregistered', 'registered', 'claimed', 'accepted', 'receipt_ok', 'failed', 'uncertain']);
const usage = 'Usage: node scripts/staging-device-push.mjs EVENT_ID TEST_AUTH_ID ISOLATED_EXPO_ID '
    + '[--configure|--status|--send --project cefmzkwabdqqoagxhekc [--check-receipt|--confirm]]';

function parseScope(args) {
    const [event, recipientAuthId, expoProjectId, mode, projectFlag, project, option] = args;
    const eventId = Number(event);
    if (!/^[1-9]\d*$/.test(event ?? '') || eventId < 800_000_000 || eventId >= 1_100_000_000
        || !uuid.test(recipientAuthId ?? '') || !uuid.test(expoProjectId ?? '') || expoProjectId === productionExpoProject
        || (args.length !== 3 && (!['--configure', '--status', '--send'].includes(mode) || projectFlag !== '--project'
            || project !== stagingProject || args.length > 7 || (mode === '--configure' && args.length !== 6)
            || (mode === '--status' && args.length !== 6 && option !== '--check-receipt')
            || (mode === '--send' && option !== '--confirm')))) throw new Error(usage);
    return { scope: { eventId, recipientAuthId, expoProjectId }, mode, option };
}

function safeReceipt(data, scope, fromDatabase = false) {
    if (!data || (fromDatabase ? String(data.eventId) !== String(scope.eventId) : data.eventId !== scope.eventId)
        || data.recipientAuthId !== scope.recipientAuthId || data.expoProjectId !== scope.expoProjectId
        || !states.has(data.state)) throw new Error('Staging returned an unexpected rehearsal scope or state.');
    return { project: stagingProject, ...scope, state: data.state };
}

function configure(scope, env, postgres) {
    const digest = env.FOURM_STAGING_PUSH_TOKEN_SHA256;
    if (!/^[0-9a-f]{64}$/.test(digest ?? '')) {
        throw new Error('Set FOURM_STAGING_PUSH_TOKEN_SHA256 to the reviewed fingerprint shown on the isolated device.');
    }
    const connection = stagingConnection(env.FOURM_REHEARSAL_DATABASE_URL, env.FOURM_REHEARSAL_CA_FILE);
    const sql = fileURLToPath(new URL('./tournament-rehearsal/install-staging-device-push.sql', import.meta.url));
    const result = postgres('psql', [
        '--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1',
        '--set', 'push_event_id=' + scope.eventId, '--set', 'push_recipient_id=' + scope.recipientAuthId,
        '--set', 'push_expo_project_id=' + scope.expoProjectId, '--file', sql,
    ], {
        env: { PATH: env.PATH, ...connection, FOURM_STAGING_PUSH_TOKEN_SHA256: digest },
        encoding: 'utf8', timeout: 45000,
    });
    if (result.error || result.status !== 0) {
        throw new Error('Staging could not configure the exact rehearsal. Check the approved event enrolment and existing configuration before retrying.');
    }
    let data;
    try { data = JSON.parse(result.stdout); } catch { throw new Error('Staging returned no configuration receipt. Check the installed state before retrying.'); }
    return safeReceipt(data, scope, true);
}

function stagingPublicKey(value) {
    if (/^sb_publishable_[A-Za-z0-9_-]{10,128}$/.test(value ?? '')) return value;
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value ?? '')) {
        throw new Error('Set FOURM_STAGING_PUSH_SUPABASE_ANON_KEY to the Staging public API key.');
    }
    try {
        const claims = JSON.parse(Buffer.from(value.split('.')[1], 'base64url'));
        if (claims.role === 'anon' && claims.ref === stagingProject) return value;
    } catch { /* Only the exact Staging project's public key is useful here. */ }
    throw new Error('Set FOURM_STAGING_PUSH_SUPABASE_ANON_KEY to the Staging public API key.');
}

async function operate(scope, mode, option, env, fetchImpl) {
    const key = stagingPublicKey(env.FOURM_STAGING_PUSH_SUPABASE_ANON_KEY);
    const operatorSecret = env.FOURM_STAGING_PUSH_OPERATOR_SECRET;
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(operatorSecret ?? '')) {
        throw new Error('Set FOURM_STAGING_PUSH_OPERATOR_SECRET to the dedicated Staging operator secret.');
    }

    const send = mode === '--send';
    const body = send
        ? { action: 'send', confirm: true, expectedScope: scope }
        : { action: 'status', ...(option === '--check-receipt' && { checkReceipt: true }), expectedScope: scope };
    let data;
    try {
        const response = await fetchImpl('https://' + stagingProject + '.supabase.co/functions/v1/staging-device-push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: key, 'x-fourm-staging-push-secret': operatorSecret },
            body: JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: 'error', cache: 'no-store',
        });
        if (!response.ok) throw new Error();
        data = await response.json();
    } catch {
        throw new Error(send
            ? 'The send result is unconfirmed. Check the saved Staging status before any further action.'
            : 'Could not check the exact Staging rehearsal status.');
    }
    return safeReceipt(data, scope);
}

export async function stagingDevicePush(args, env = process.env, { postgres = spawnSync, fetchImpl = fetch } = {}) {
    const { scope, mode, option } = parseScope(args);
    if (!mode) return { project: stagingProject, ...scope, operation: 'plan' };
    if (mode === '--configure') return configure(scope, env, postgres);
    return operate(scope, mode, option, env, fetchImpl);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    stagingDevicePush(process.argv.slice(2))
        .then(receipt => console.log(JSON.stringify(receipt, null, 2)))
        .catch(error => {
            console.error(error.message);
            process.exitCode = 1;
        });
}
