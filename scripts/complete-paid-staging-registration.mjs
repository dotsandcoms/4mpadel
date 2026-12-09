import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stagingConnection, stagingProject } from './check-paid-staging-preflight.mjs';

const handoffSql = fileURLToPath(new URL('./tournament-rehearsal/complete-paid-staging-registration.sql', import.meta.url));
const usage = 'Usage: node scripts/complete-paid-staging-registration.mjs EVENT_ID SLUG PAYER_AUTH_ID --apply --project cefmzkwabdqqoagxhekc';

export function completePaidStagingRegistration(args, env = process.env, postgres = spawnSync) {
    const [eventId, slug, payerAuthId, apply, projectFlag, project] = args;
    if (args.length !== 6 || apply !== '--apply' || projectFlag !== '--project' || project !== stagingProject
        || !/^[1-9][0-9]{8,9}$/.test(eventId) || Number(eventId) < 800000000 || Number(eventId) >= 1100000000
        || !/^paid-rehearsal-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(slug)
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(payerAuthId)) {
        throw new Error(usage);
    }

    const pg = stagingConnection(env.FOURM_REHEARSAL_DATABASE_URL, env.FOURM_REHEARSAL_CA_FILE);
    const result = postgres('psql', [
        '--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1',
        '--set', 'handoff_event_id=' + eventId, '--set', 'handoff_slug=' + slug,
        '--set', 'handoff_payer_auth_id=' + payerAuthId, '--file', handoffSql,
    ], { env: { PATH: env.PATH, ...pg }, encoding: 'utf8', timeout: 35000 });
    if (result.error || result.status !== 0) {
        throw new Error('The isolated registration handoff failed. Verify the test receipt, pending checkouts and exact fictional roster before retrying.');
    }

    let receipt;
    try {
        receipt = JSON.parse(result.stdout);
    } catch {
        throw new Error('Staging returned no valid handoff receipt. Check the tournament before retrying.');
    }
    if (receipt?.eventId !== eventId || receipt.slug !== slug || receipt.paid !== 2 || receipt.comped !== 6 || receipt.teams !== 4
        || receipt.registrationClosed !== true || receipt.publicReadback !== true || typeof receipt.alreadyCompleted !== 'boolean') {
        throw new Error('Staging returned an unexpected handoff receipt. Check the tournament before retrying.');
    }
    return {
        project, eventId, slug, paid: receipt.paid, comped: receipt.comped, teams: receipt.teams,
        registrationClosed: receipt.registrationClosed, publicReadback: receipt.publicReadback, alreadyCompleted: receipt.alreadyCompleted,
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        console.log(JSON.stringify(completePaidStagingRegistration(process.argv.slice(2)), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
