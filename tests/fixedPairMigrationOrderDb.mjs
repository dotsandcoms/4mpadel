import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { americanoPredecessors, readFunction } from './fixtures/americano-release-predecessors.mjs';

const licenceReview = process.argv[2] === '--licence-review';
const composed = process.argv[2] === '--composed' || licenceReview;
const root = new URL('../', import.meta.url);
const host = process.env.PGHOST || '127.0.0.1';
const loopback = ['localhost', '127.0.0.1', '::1'];
assert((loopback.includes(host) || (host.startsWith('/') && !host.includes(',')))
  && (!process.env.PGHOSTADDR || loopback.includes(process.env.PGHOSTADDR))
  && !process.env.PGSERVICE, 'Use the disposable local PostgreSQL database for this fixture.');

const setup = readFileSync(new URL('tests/fixtures/americano-roster-predecessors.sql', root), 'utf8');
const reviewedAdmin = readFunction('supabase/migrations/20260809_payments_own_insert_rls.sql', 'public', 'is_super_admin');
const temporary = mkdtempSync(join(tmpdir(), 'fourm-fixed-pair-migrations-'));
const predecessorFixture = join(temporary, 'predecessors.sql');
const checkoutIntegrityFixture = join(temporary, 'checkout-integrity.sql');

try {
  if (composed) {
    const integrity = readFileSync(new URL(
      'mobile/supabase/migrations/20261111043810_verified_payment_and_registration_integrity.sql', root,
    ), 'utf8');
    // Keep the authored migration inside the tournament fixture's rollback.
    assert.equal(integrity.match(/^begin;$/gmi)?.length, 1);
    assert.equal(integrity.match(/^commit;$/gmi)?.length, 1);
    writeFileSync(checkoutIntegrityFixture, integrity.replace(/^(?:begin|commit);$/gmi, ''));
  }
  writeFileSync(predecessorFixture, `
drop function public.is_super_admin(text);
${reviewedAdmin}
alter function public.is_super_admin(text) set search_path=pg_catalog,public,pg_temp;
alter table public.calendar add column city text,add column image_url text;
alter table public.players add column image_url text,add column account_type text not null default 'player';
create view public.players_public as select id,name,approved,account_type from public.players where approved;
${setup.replace('-- Install the reviewed Live function definitions here.',
    () => americanoPredecessors({ includeMatchPlayers: false }))}
`);
  const releaseOrders = composed ? [[false, 'Full reviewed backend release in migration order']] : [
    [true, 'Roster privacy before scoring and awards'], [false, 'Scoring and awards before roster privacy'],
  ];
  for (const [privacyFirst, order] of releaseOrders) {
    process.stdout.write(`\n${order}\n`);
    const result = spawnSync('psql', ['-X', '-q', '--host', host, '--dbname', 'fourm_prod_finish_fixture',
      '-v', 'ON_ERROR_STOP=1', '-v', 'fixed_pair_release_compatibility=1',
      '-v', `privacy_first=${privacyFirst ? 'on' : 'off'}`, '-v', `fixed_pair_predecessors=${predecessorFixture}`,
      ...(composed ? ['-v', 'composed_tournament_release=1', '-v', 'checkout_integrity=' + checkoutIntegrityFixture] : []),
      ...(licenceReview ? ['-v', 'licence_review_only=1'] : []),
      '-f', 'tests/tournament/reviewed-tournament-finish.sql'], {
      cwd: fileURLToPath(root), stdio: 'inherit',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, order);
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
