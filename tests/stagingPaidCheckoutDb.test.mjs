import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const commands = ['initdb', 'pg_ctl', 'createdb', 'psql'];
const bindir = spawnSync('pg_config', ['--bindir'], { encoding: 'utf8' });
const locations = [process.env.POSTGRES_BIN, '', bindir.status === 0 ? bindir.stdout.trim() : null];
const postgres = locations.find(directory => {
  if (directory == null) return false;
  const postgresCommand = command => directory ? join(directory, command) : command;
  const version = spawnSync(postgresCommand('psql'), ['--version'], { encoding: 'utf8' });
  return Number(version.stdout?.match(/(\d+)\./)?.[1]) >= 16 && commands.every(command =>
    spawnSync(postgresCommand(command), ['--version'], { stdio: 'ignore' }).status === 0);
});

test('the guarded Staging adapter confirms only the named test checkout and preserves legacy payment behavior', {
  skip: postgres === undefined ? 'Install PostgreSQL 16+ server tools or set POSTGRES_BIN to run the disposable checkout fixture' : false,
}, () => {
  const replay = spawnSync('sh', ['scripts/tournament-rehearsal/staging-paid-checkout/replay.sh'], {
    cwd: root, env: { ...process.env, POSTGRES_BIN: postgres }, timeout: 60_000, encoding: 'utf8',
  });
  assert.ifError(replay.error);
  assert.equal(replay.status, 0, [replay.stdout, replay.stderr].filter(Boolean).join('\n'));
  assert.match(replay.stdout, /two paid registrations with one receipt/);
  assert.match(replay.stdout, /still reserves through the legacy registration path/);
});
