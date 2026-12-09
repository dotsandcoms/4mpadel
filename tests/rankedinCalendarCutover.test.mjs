import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const entry = fileURLToPath(new URL('../scripts/sync-rankedin.js', import.meta.url));
const fixtureFetch = `
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url || input.href);
  const method = init?.method || input.method || 'GET';
  console.log('Fixture request:', method, url.origin + url.pathname);
  if (url.origin === 'https://calendar.fixture.invalid') {
    if (url.pathname === '/rest/v1/calendar' && method === 'GET') return Response.json([]);
    if (url.pathname === '/rest/v1/rankedin_cache' && method === 'POST') return Response.json([]);
  }
  if (url.origin === 'https://api.rankedin.com' && method === 'GET'
      && url.pathname === '/v1/Organization/GetOrganisationEventsAsync') {
    return Response.json({ payload: [] });
  }
  throw new Error('Unexpected fixture request');
};
`;

function runSync(t, flag, { credentials = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fourm-calendar-cutover-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { DOTENV_CONFIG_QUIET: 'true' };
  if (flag !== undefined) env.FOURM_ONLY_CALENDAR = flag;
  if (credentials) {
    env.SUPABASE_URL = 'https://calendar.fixture.invalid';
    env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-calendar-key';
  }
  const preload = 'data:text/javascript;base64,' + Buffer.from(fixtureFetch).toString('base64');
  const result = spawnSync(process.execPath, ['--import', preload, entry], { cwd: root, env, encoding: 'utf8', timeout: 5_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('scheduled and manual Calendar imports use the opt-in guard before the runner and credentials', () => {
  const workflow = readFileSync(new URL('../.github/workflows/rankedin-sync.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^on:\s*\n(?:.*\n)*? {2}schedule:\s*$/m);
  assert.match(workflow, /^ {2}workflow_dispatch:\s*$/m);
  assert.match(workflow, /^jobs:\n {2}sync-events:\n(?: {4}#[^\n]*\n)* {4}if: \$\{\{ vars\.FOURM_ONLY_CALENDAR != 'true' \}\}\n {4}runs-on:/m);
  assert.match(workflow, /^ {10}FOURM_ONLY_CALENDAR: \$\{\{ vars\.FOURM_ONLY_CALENDAR \}\}$/m);
});

test('4M-only Calendar skips database and provider requests with credentials present', t => {
  const output = runSync(t, 'true');
  assert.match(output, /Legacy RankedIn Calendar sync is disabled/);
  assert.doesNotMatch(output, /Fixture request:/);
});

test('the opt-in exits before it needs credentials and agrees with GitHub expression case handling', t => {
  const output = runSync(t, 'TRUE', { credentials: false });
  assert.match(output, /Legacy RankedIn Calendar sync is disabled/);
  assert.doesNotMatch(output, /Fixture request:/);
});

for (const flag of [undefined, 'false']) {
  test(`legacy Calendar import still reads events and refreshes the cache with the flag ${flag ?? 'unset'}`, t => {
    const output = runSync(t, flag);
    const requests = output.split('\n').filter(line => line.startsWith('Fixture request:'));
    assert.deepEqual(requests, [
      'Fixture request: GET https://calendar.fixture.invalid/rest/v1/calendar',
      'Fixture request: GET https://api.rankedin.com/v1/Organization/GetOrganisationEventsAsync',
      'Fixture request: GET https://api.rankedin.com/v1/Organization/GetOrganisationEventsAsync',
      'Fixture request: POST https://calendar.fixture.invalid/rest/v1/rankedin_cache',
    ]);
    assert.match(output, /Cached raw main events payloads in Supabase/);
  });
}
