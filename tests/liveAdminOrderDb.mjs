import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { americanoPredecessors, readFunction } from './fixtures/americano-release-predecessors.mjs';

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
const liveOrderFixture = join(temporary, 'live-order.sql');

try {
  {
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
  {
    const catalog = readFileSync(new URL('scripts/tournament-rehearsal/live-tournament-release-preflight.sql', root), 'utf8');
    const manifest = [...catalog.matchAll(/^\s*\('(20\d{12})','/gm)].map(match => match[1]);
    assert.deepEqual(manifest, [...new Set(manifest)].sort(), 'The release versions must be unique and in timestamp order');
    // Roster privacy modifies existing draw JSON. Paid-name alignment ships with its finance readers.
    const deferred = ['20261208152547', '20261210111926'];
    assert.ok(deferred.every(version => manifest.includes(version)));
    const directory = new URL('supabase/migrations/', root);
    const filenames = readdirSync(directory);
    const wave = manifest.filter(version => !deferred.includes(version));
    assert.ok(wave.includes('20261208115254') && wave.includes('20261210105229'));
    writeFileSync(liveOrderFixture, wave.map(version => {
      const matches = filenames.filter(name => name.startsWith(version + '_'));
      assert.equal(matches.length, 1, 'Expected one tracked migration for ' + version);
      const source = readFileSync(new URL(matches[0], directory), 'utf8');
      assert.doesNotMatch(source, /^[ \t]*(?:begin|start transaction|commit|rollback)[ \t]*;/im,
        'The fixed-pair replay must own the migration transaction for ' + version);
      const path = fileURLToPath(new URL(matches[0], directory)).replaceAll('\\', '\\\\').replaceAll("'", "\\'");
      return ['\\echo Installing ' + version, "\\i '" + path + "'", ''].join('\n');
    }).join(''));
  }
  const notifications = 'mobile/supabase/migrations/20260925120000_tournament_notifications.sql';
  const delivery = 'mobile/supabase/migrations/20260925100000_push_delivery.sql';
  const queue = readFileSync(new URL(notifications, root), 'utf8');
  const jobs = queue.slice(queue.indexOf('CREATE TABLE public.tournament_notification_jobs('),
    queue.indexOf('CREATE FUNCTION public.plan_tournament_push('));
  assert.ok(jobs.includes('UNIQUE(event_id,email,topic)'));
  const workerFixture = join(temporary, 'draw-notifications.sql');
  writeFileSync(workerFixture, `
alter table public.event_notification_follows add column created_at timestamptz default now();
alter table public.players add column notification_prefs jsonb default '{}';
create table public.push_outbox(id uuid primary key default gen_random_uuid(),email text,type text,title text,
  body text,path text,data jsonb,status text,obsolete boolean default false,not_before timestamptz default now(),
  created_at timestamptz default now(),expires_at timestamptz);
create table public.notification_match_snapshots(match_id uuid primary key,state jsonb);
create table public.notification_event_snapshots(event_id bigint primary key,state jsonb);
drop function public.enqueue_push(text,text,text,text,text);
drop function public.plan_tournament_push(bigint,text,text,text,text,text,text,text,jsonb,timestamptz,timestamptz);
${jobs}
${readFunction(delivery, 'public', 'enqueue_push')}
${readFunction(delivery, 'public', 'push_preferences_for_email')}
${readFunction(notifications, 'public', 'event_notification_participants').replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION')}
${readFunction(notifications, 'public', 'plan_tournament_push')}
${readFunction(notifications, 'public', 'notify_tournament_finalisation')}
create trigger notify_tournament_finalisation after insert or update on public.tournament_finalisations
  for each row execute function public.notify_tournament_finalisation();
${readFunction('supabase/migrations/20261203110148_annual_license_confirmation_email.sql', 'private', 'annual_license_email_recipient')}
${readFunction(notifications, 'public', 'notification_quiet_until')}
${readFunction('mobile/supabase/migrations/20260928120000_dynamic_event_update_copy.sql', 'public', 'notification_event_details')}
${readFunction('mobile/supabase/migrations/20260928140000_followed_registration_closed.sql', 'public', 'refresh_tournament_notifications')}
${readFunction('mobile/supabase/migrations/20261008065214_following_important_tournament_updates.sql', 'public', 'push_delivery_context')}
`);
  const result = spawnSync('psql', ['-X', '-q', '--host', host, '--dbname', 'fourm_prod_finish_fixture',
    '-v', `draw_worker=${workerFixture}`,
    '-v', 'ON_ERROR_STOP=1', '-v', 'fixed_pair_release_compatibility=1', '-v', 'privacy_first=off',
    '-v', `fixed_pair_predecessors=${predecessorFixture}`, '-v', 'composed_tournament_release=1',
    '-v', `checkout_integrity=${checkoutIntegrityFixture}`, '-v', `tournament_live_release_order=${liveOrderFixture}`,
    '-f', 'tests/tournament/live-admin-order.sql'], { cwd: fileURLToPath(root), stdio: 'inherit' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'Live Admin tournament release rehearsal');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
