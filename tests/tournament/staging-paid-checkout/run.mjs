import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = dirname(fileURLToPath(import.meta.url));
const root = resolve(fixture, '../../..');
const database = 'fourm_staging_paid_checkout_test';
const [socketDirectory, port] = process.argv.slice(2);

if (!socketDirectory || !isAbsolute(socketDirectory) || !/^[1-9]\d{0,4}$/.test(port ?? '') || Number(port) > 65535) {
  throw new Error('Pass the absolute disposable PostgreSQL socket directory and port.');
}
if (!(await stat(join(socketDirectory, '.s.PGSQL.' + port))).isSocket()) {
  throw new Error('A local PostgreSQL Unix socket is required.');
}

const legacyFixture = join(root, 'mobile/tests/fixtures/legacy-permission-boundaries.sql');

// Preserve the existing permission setup and assertions. Reuse its
// contents in this fixture's guarded database instead of its standalone name.
async function localFixtureSql(path) {
  const source = await readFile(path, 'utf8');
  if (path === legacyFixture) {
    const original = "current_database()<>'fourm_permission_boundary_test'";
    if (!source.includes(original)) throw new Error('The legacy fixture database guard changed.');
    return source.replace(original, "current_database()<>'" + database + "'");
  }
  const files = source.split('\n');
  const lines = await Promise.all(files.map(line => {
    const include = /^\\ir\s+(\S+)\s*$/.exec(line);
    return include ? localFixtureSql(resolve(dirname(path), include[1])) : line;
  }));
  return lines.join('\n');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' exited with ' + (result.status ?? result.signal));
}

const workspace = await mkdtemp(join(tmpdir(), 'fourm-paid-checkout-fixture-'));
try {
  const prepared = join(workspace, 'prepare.sql');
  run('python3', ['scripts/tournament-rehearsal/staging-paid-checkout/assemble.py', prepared]);
  const baseline = await localFixtureSql(join(root, 'mobile/tests/permission-boundaries.sql'));
  run('psql', [
    '-X', '-q', '--no-password', '--set', 'ON_ERROR_STOP=1', '--host', socketDirectory, '--port', port,
    '--dbname', database, '--file', join(fixture, 'guard.sql'), '--file', '-',
    '--file', join(fixture, 'before.sql'), '--file', prepared, '--file', join(fixture, 'after.sql'),
  ], {
    env: { ...process.env, PGOPTIONS: '-c fourm.disposable_fixture=on' },
    input: '\\o /dev/null\n' + baseline + '\n\\o\n',
    stdio: ['pipe', 'inherit', 'inherit'],
  });
} finally {
  await rm(workspace, { recursive: true, force: true });
}
