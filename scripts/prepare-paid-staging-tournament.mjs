import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stagingConnection, stagingProject } from './check-paid-staging-preflight.mjs';

const sql = fileURLToPath(new URL('./tournament-rehearsal/prepare-paid-staging-tournament.sql', import.meta.url));
const usage = 'Usage: node scripts/prepare-paid-staging-tournament.mjs RUN YYYY-MM-DD [--apply --project cefmzkwabdqqoagxhekc]';

export function preparePaidStagingTournament(args, env = process.env, postgres = spawnSync) {
    const [run, day, apply, projectFlag, project] = args;
    const date = new Date(day + 'T00:00:00Z');
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(run ?? '') || run.length > 24
        || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day ?? '')
        || date.getUTCFullYear() < 2026 || date.getUTCFullYear() > 2200
        || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day
        || (args.length !== 2 && (args.length !== 5 || apply !== '--apply' || projectFlag !== '--project' || project !== stagingProject))) {
        throw new Error(usage);
    }

    const slug = 'paid-rehearsal-' + run + '-' + day;
    const prefix = 'rehearsal-' + run + '-' + day;
    const fixture = {
        project: stagingProject, slug, day,
        payer: prefix + '-001@example.test',
        organiser: prefix + '-organiser@example.test',
        players: 8, divisions: 1, registrations: 0,
    };
    if (args.length === 2) return { ...fixture, applied: false };

    const accessCode = env.FOURM_PAID_STAGING_ACCESS_CODE;
    if (!/^[a-zA-Z0-9_-]{20,64}$/.test(accessCode ?? '')) {
        throw new Error('Supply the fictional event access code in FOURM_PAID_STAGING_ACCESS_CODE.');
    }
    const pg = stagingConnection(env.FOURM_REHEARSAL_DATABASE_URL, env.FOURM_REHEARSAL_CA_FILE);
    const result = postgres('psql', [
        '--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1',
        '--set', 'paid_run=' + run, '--set', 'paid_day=' + day, '--file', sql,
    ], {
        env: { PATH: env.PATH, ...pg, FOURM_PAID_STAGING_ACCESS_CODE: accessCode },
        encoding: 'utf8', timeout: 35000,
    });
    if (result.error || result.status !== 0) {
        // Raw psql diagnostics can contain SQL values or connection information.
        throw new Error('The isolated tournament could not be prepared. Check the Staging fixture prerequisites.');
    }

    let receipt;
    try {
        receipt = JSON.parse(result.stdout);
    } catch {
        throw new Error('The isolated database returned no setup receipt. Check the fixture before retrying.');
    }
    if (receipt?.slug !== slug || !/^[1-9][0-9]{8,9}$/.test(receipt?.eventId ?? '')
        || Number(receipt.eventId) < 800000000 || Number(receipt.eventId) >= 1100000000
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(receipt.payerAuthId ?? '')
        || receipt.registrations !== 0) {
        throw new Error('The isolated database returned an unexpected setup receipt. Check the fixture before retrying.');
    }
    return { ...fixture, eventId: receipt.eventId, payerAuthId: receipt.payerAuthId, applied: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        console.log(JSON.stringify(preparePaidStagingTournament(process.argv.slice(2)), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
