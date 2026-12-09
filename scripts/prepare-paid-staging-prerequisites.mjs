import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stagingConnection, stagingProject } from './check-paid-staging-preflight.mjs';
import { preparePaidStagingTournament } from './prepare-paid-staging-tournament.mjs';

const usage = 'Usage: node scripts/prepare-paid-staging-prerequisites.mjs RUN YYYY-MM-DD [--check|--apply --project cefmzkwabdqqoagxhekc]';
const checks = [
    'registrationWindowOpen', 'calendarPaymentSupport', 'drawAndCourtAdapters', 'scorerAdapter',
    'checkoutSchema', 'checkoutRoutines', 'licenceSeason', 'goldCategoryOne', 'payerConfirmed', 'organiserConfirmed',
];

export function preparePaidStagingPrerequisites(args, env = process.env, postgres = spawnSync) {
    const [run, day, mode, projectFlag, project] = args;
    if (args.length !== 2 && (args.length !== 5 || !['--check', '--apply'].includes(mode)
        || projectFlag !== '--project' || project !== stagingProject)) throw new Error(usage);

    const { slug, payer, organiser } = preparePaidStagingTournament([run, day]);
    const plan = { project: stagingProject, slug, day, year: Number(day.slice(0, 4)), tier: 'gold', category: 1, payer, organiser };
    if (!mode) return { ...plan, operation: 'plan' };

    const connection = stagingConnection(env.FOURM_REHEARSAL_DATABASE_URL, env.FOURM_REHEARSAL_CA_FILE);
    const checkOnly = mode === '--check';
    const sqlFile = checkOnly ? 'paid-staging-prerequisites-check.sql' : 'bootstrap-paid-staging-prerequisites.sql';
    const sql = fileURLToPath(new URL('./tournament-rehearsal/' + sqlFile, import.meta.url));
    const result = postgres('psql', [
        '--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1',
        '--set', 'paid_run=' + run, '--set', 'paid_day=' + day, '--file', sql,
    ], {
        env: { PATH: env.PATH, ...connection, ...(checkOnly ? { PGOPTIONS: '-c default_transaction_read_only=on' } : {}) },
        encoding: 'utf8', timeout: 40000,
    });
    if (result.error || result.status !== 0) {
        throw new Error(checkOnly ? 'The isolated Staging prerequisite check failed.' :
            'Staging could not prepare the licence season and Gold rules. Run the read-only prerequisite check before retrying.');
    }

    let receipt;
    try { receipt = JSON.parse(result.stdout); } catch { throw new Error('Staging returned no valid prerequisite receipt.'); }
    if (checkOnly) {
        if (!receipt || checks.some(check => typeof receipt[check] !== 'boolean')) {
            throw new Error('Staging returned incomplete prerequisite evidence.');
        }
        const catalogue = Object.fromEntries(checks.map(check => [check, receipt[check]]));
        return { ...plan, operation: 'check', catalogue, fixturePrerequisitesMet: checks.every(check => catalogue[check]) };
    }
    if (receipt?.year !== plan.year || receipt.tier !== 'gold' || receipt.category !== 1 || receipt.rules !== 6
        || typeof receipt.createdSeason !== 'boolean' || typeof receipt.createdTier !== 'boolean'
        || !Number.isInteger(receipt.createdRules) || receipt.createdRules < 0 || receipt.createdRules > receipt.rules) {
        throw new Error('Staging returned an unexpected setup receipt. Run the read-only prerequisite check before retrying.');
    }
    const { createdSeason, createdTier, createdRules, rules } = receipt;
    return { ...plan, operation: 'apply', createdSeason, createdTier, createdRules, rules };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        const report = preparePaidStagingPrerequisites(process.argv.slice(2));
        console.log(JSON.stringify(report, null, 2));
        if (report.operation === 'check' && !report.fixturePrerequisitesMet) process.exitCode = 2;
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
