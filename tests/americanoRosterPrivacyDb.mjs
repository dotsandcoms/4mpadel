import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { americanoPredecessors } from './fixtures/americano-release-predecessors.mjs';

const root = new URL('../', import.meta.url);
const host = process.env.PGHOST || '127.0.0.1';
const localAddresses = ['localhost', '127.0.0.1', '::1'];
assert(((host.startsWith('/') && !host.includes(',')) || localAddresses.includes(host))
    && (!process.env.PGHOSTADDR || localAddresses.includes(process.env.PGHOSTADDR))
    && !process.env.PGSERVICE, 'Use the disposable local PostgreSQL database for this fixture.');
const fixture = readFileSync(new URL('tests/fixtures/americano-roster-privacy.sql', root), 'utf8');
const setup = readFileSync(new URL('tests/fixtures/americano-roster-predecessors.sql', root), 'utf8');
const fullFixture = fixture.replace('-- Install the shared reviewed Live predecessor fixture here.',
  () => setup.replace('-- Install the reviewed Live function definitions here.', () => americanoPredecessors()));
const result = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', host, '-d', 'fourm_americano_privacy_test'], {
  cwd: fileURLToPath(root), stdio: ['pipe', 'inherit', 'inherit'],
  input: fullFixture,
});
assert.ifError(result.error);
assert.equal(result.status, 0);
