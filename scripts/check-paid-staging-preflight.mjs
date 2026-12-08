import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const stagingProject = 'cefmzkwabdqqoagxhekc';
const preflightSql = fileURLToPath(new URL('./tournament-rehearsal/paid-staging-preflight.sql', import.meta.url));
const usage = 'Usage: node scripts/check-paid-staging-preflight.mjs EVENT_ID SLUG PAYER_AUTH_ID --project cefmzkwabdqqoagxhekc';

export function stagingConnection(databaseUrl, caFile) {
    let url;
    let user;
    let password;
    try {
        url = new URL(databaseUrl);
        user = decodeURIComponent(url.username);
        password = decodeURIComponent(url.password);
    } catch {
        throw new Error('Supply FOURM_REHEARSAL_DATABASE_URL for 4M Padel Staging.');
    }
    const direct = url.hostname === 'db.cefmzkwabdqqoagxhekc.supabase.co' && user === 'postgres';
    const sessionPooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && user === 'postgres.cefmzkwabdqqoagxhekc';
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !(direct || sessionPooler)
        || url.pathname !== '/postgres' || (url.port && url.port !== '5432') || url.hash || !password
        || [...url.searchParams.keys()].some(key => key !== 'sslmode')) {
        throw new Error('Use the direct or session-pooler database URL for 4M Padel Staging.');
    }
    return {
        PGHOST: url.hostname, PGPORT: '5432', PGDATABASE: 'postgres', PGUSER: user, PGPASSWORD: password,
        PGSSLMODE: 'verify-full', PGSSLROOTCERT: caFile || 'system', PGCONNECT_TIMEOUT: '10',
    };
}

export function checkPaidStagingPreflight(args, env = process.env, postgres = spawnSync) {
    const [eventId, slug, payerAuthId, option, project] = args;
    if (args.length !== 5 || option !== '--project' || project !== stagingProject
        || !/^[1-9][0-9]{8,9}$/.test(eventId) || Number(eventId) < 800000000 || Number(eventId) >= 1100000000
        || !/^paid-rehearsal-[a-z0-9]+(?:-[a-z0-9]+)*-\d{4}-\d{2}-\d{2}$/.test(slug)
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(payerAuthId)) throw new Error(usage);

    const pg = stagingConnection(env.FOURM_REHEARSAL_DATABASE_URL, env.FOURM_REHEARSAL_CA_FILE);
    const result = postgres('psql', [
        '--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1',
        '--set', `event_id=${eventId}`, '--set', `event_slug=${slug}`, '--set', `payer_auth_id=${payerAuthId}`,
        '--file', preflightSql,
    ], { env: { PATH: env.PATH, PGOPTIONS: '-c default_transaction_read_only=on', ...pg },
        encoding: 'utf8', timeout: 15000 });

    // A libpq or SQL error can include connection details. Report neither stderr nor input records.
    if (result.error || result.status !== 0) throw new Error('The verified read-only Staging catalog check failed.');
    let evidence;
    try {
        evidence = JSON.parse(result.stdout);
    } catch {
        throw new Error('The Staging catalog returned no valid checkout evidence.');
    }
    const checks = ['paymentColumns', 'fixtureProtected', 'payerConfirmed', 'testOnlyRosterAndReceipts',
        'verifiedCheckoutRoutines', 'privateCheckoutTables', 'paymentIntegrityTrigger',
        'privateHoldTriggerEnabled', 'quoteCaptureEnabled', 'legacyWhatsappDormant', 'knownCheckoutTriggerBodies'];
    if (evidence === null || checks.some(check => typeof evidence[check] !== 'boolean')) {
        throw new Error('The Staging catalog returned incomplete checkout evidence.');
    }
    return {
        project,
        eventId,
        catalog: Object.fromEntries(checks.map(check => [check, evidence[check]])),
        admission: 'blocked',
        pending: [
            'Verify the deployed checkout and callback revisions, one-event and one-payer configuration, Paystack test credentials and isolated notification delivery.',
            'Complete a test payment in the native Staging client and verify the resulting entries before admitting a draw.',
        ],
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        const report = checkPaidStagingPreflight(process.argv.slice(2));
        console.log(JSON.stringify(report, null, 2));
        process.exitCode = 2;
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
