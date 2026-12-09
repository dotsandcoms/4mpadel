import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stagingConnection, stagingProject } from './check-paid-staging-preflight.mjs';

const packageRoot = fileURLToPath(new URL('./tournament-rehearsal', import.meta.url));
const usage = 'Usage: node scripts/prepare-paid-staging-database.mjs OUTPUT_SQL [--apply --project cefmzkwabdqqoagxhekc --sha256 DIGEST]';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function runAssembler(relativePath, outputPath, env) {
    const result = spawnSync('python3', ['-I', join(packageRoot, relativePath), outputPath], {
        env: { PATH: env.PATH }, encoding: 'utf8', timeout: 15000,
    });
    if (result.error || result.status !== 0) {
        throw new Error('Could not assemble the exact reviewed Staging database sources. Check the pinned Git sources and Python 3.');
    }
}

function buildInstallSql(env) {
    const scratch = mkdtempSync(join(tmpdir(), 'fourm-staging-package-'));
    try {
        const forward = join(scratch, 'forward');
        const checkoutFile = join(scratch, 'checkout.sql');
        runAssembler('staging-forward/assemble.py', forward, env);
        runAssembler('staging-paid-checkout/assemble.py', checkoutFile, env);
        const guard = readFileSync(join(packageRoot, 'paid-staging-install-guard.sql'), 'utf8');
        const draw = readFileSync(join(forward, 'staging-fixed-draw-forward.sql'), 'utf8');
        const scorer = readFileSync(join(forward, 'staging-scorer-finish.sql'), 'utf8');
        const checkout = readFileSync(checkoutFile, 'utf8');
        if (checkout.match(/^begin;$/gm)?.length !== 1 || checkout.match(/^commit;$/gm)?.length !== 1
            || !checkout.trimEnd().endsWith('commit;') || /^(begin;|commit;|rollback;)$/m.test(draw + '\n' + scorer)) {
            throw new Error('The reviewed database scripts changed their transaction boundaries.');
        }
        const checkoutBody = checkout.replace(/^begin;\n/m, '').replace(/^commit;\n?$/m, '');
        return [guard, draw, scorer, checkoutBody, `
select jsonb_build_object('project','${stagingProject}','drawAndCourtAdapters',true,'scorerAdapter',true,'checkoutAdapter',true);
commit;
`].join('\n');
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

export function preparePaidStagingDatabase(args, env = process.env, postgres = spawnSync, assemble = buildInstallSql) {
    const [filename, apply, projectFlag, project, digestFlag, digest] = args;
    if (!filename || filename.startsWith('-') || !filename.endsWith('.sql')
        || (args.length !== 1 && (args.length !== 6 || apply !== '--apply' || projectFlag !== '--project'
            || project !== stagingProject || digestFlag !== '--sha256' || !/^[a-f0-9]{64}$/.test(digest ?? '')))) throw new Error(usage);

    const output = resolve(filename);
    const connection = apply ? stagingConnection(env.FOURM_REHEARSAL_DATABASE_URL, env.FOURM_REHEARSAL_CA_FILE) : null;
    const expected = Buffer.from(assemble(env));
    const reviewedSha256 = sha256(expected);
    if (!apply) {
        writeFileSync(output, expected, { flag: 'wx', mode: 0o600 });
        return { project: stagingProject, output, sha256: reviewedSha256, applied: false };
    }

    if (digest !== reviewedSha256 || !readFileSync(output).equals(expected)) {
        throw new Error('The Staging SQL differs from the exact reviewed package or its supplied SHA-256.');
    }
    const result = postgres('psql', [
        '--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1', '--file', '-',
    ], { env: { PATH: env.PATH, ...connection }, input: expected, encoding: 'utf8', timeout: 120000 });
    if (result.error || result.status !== 0) {
        throw new Error('The isolated Staging database install failed. Check the read-only installed state before retrying.');
    }
    let receipt;
    try { receipt = JSON.parse(result.stdout); } catch { throw new Error('Staging returned no install receipt. Check the read-only installed state before retrying.'); }
    if (receipt?.project !== stagingProject || receipt.drawAndCourtAdapters !== true
        || receipt.scorerAdapter !== true || receipt.checkoutAdapter !== true) {
        throw new Error('Staging returned an unexpected receipt. Check the read-only installed state before retrying.');
    }
    return { project: stagingProject, drawAndCourtAdapters: true, scorerAdapter: true, checkoutAdapter: true,
        sha256: reviewedSha256, applied: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        console.log(JSON.stringify(preparePaidStagingDatabase(process.argv.slice(2)), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
