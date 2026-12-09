import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const predecessors = {
  'supabase/migrations/20260916110000_tournament_schedule.sql': ['tm_match_players'],
  'supabase/migrations/20261012083248_event_manager_draw_workflow_dependencies.sql': ['save_americano_draw'],
  'mobile/supabase/migrations/20260925120000_tournament_notifications.sql': [
    'notification_match_recipients', 'notification_match_state', 'notify_draw_published',
  ],
  'mobile/supabase/migrations/20261007140000_following_americano_results.sql': ['record_following_native_result'],
  'mobile/supabase/migrations/20261007150000_following_tournament_updates.sql': ['following_tournament_changed'],
  'mobile/supabase/migrations/20261008065214_following_important_tournament_updates.sql': ['notify_followed_draw_published'],
};
const installed = Object.entries(predecessors).flatMap(([file, names]) => {
  const sql = readFileSync(new URL(file, root), 'utf8');
  return names.map(name => {
    const pattern = new RegExp(String.raw`create\s+(?:or\s+replace\s+)?function\s+public\.${name}\s*\([^$]+?\bas\s*(\$[\w]*\$).*?\1\s*;`, 'is');
    const definition = sql.match(pattern)?.[0];
    assert(definition, `Missing reviewed predecessor in ${file}: ${name}`);
    return definition;
  });
}).join('\n');

const host = process.env.PGHOST || '127.0.0.1';
const localAddresses = ['localhost', '127.0.0.1', '::1'];
assert(((host.startsWith('/') && !host.includes(',')) || localAddresses.includes(host))
    && (!process.env.PGHOSTADDR || localAddresses.includes(process.env.PGHOSTADDR))
    && !process.env.PGSERVICE, 'Use the disposable local PostgreSQL database for this fixture.');
const fixture = readFileSync(new URL('tests/fixtures/americano-roster-privacy.sql', root), 'utf8');
assert.equal(fixture.split('-- Install the reviewed Live function definitions here.').length, 2);
const result = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', host, '-d', 'fourm_americano_privacy_test'], {
  cwd: fileURLToPath(root), stdio: ['pipe', 'inherit', 'inherit'],
  input: fixture.replace('-- Install the reviewed Live function definitions here.', () => installed),
});
assert.ifError(result.error);
assert.equal(result.status, 0);
