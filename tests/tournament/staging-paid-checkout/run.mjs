import assert from 'node:assert/strict';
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
  const pgArgs = [
    '-X', '-qAt', '--no-password', '--set', 'ON_ERROR_STOP=1', '--host', socketDirectory, '--port', port,
    '--dbname', database,
  ];
  const env = { ...process.env, PGOPTIONS: '-c fourm.disposable_fixture=on' };
  run('psql', [...pgArgs, '--file', join(fixture, 'guard.sql'), '--file', '-',
    '--file', join(fixture, 'before.sql'), '--file', prepared, '--file', join(fixture, 'after.sql'),
    '--file', join(fixture, 'handoff-fixture.sql'),
  ], {
    env,
    input: '\\o /dev/null\n' + baseline + '\n\\o\n',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  function sql(args, expectedFailure) {
    const result = spawnSync('psql', [...pgArgs, '--set', 'VERBOSITY=verbose', ...args], {
      cwd: root, env, encoding: 'utf8',
    });
    assert.ifError(result.error);
    if (expectedFailure) {
      const { name, sqlState } = expectedFailure;
      assert.equal(result.status, 3, name + ' must be rejected: ' + result.stderr);
      assert.match(result.stderr, new RegExp('complete-paid-staging-registration\\.sql:\\d+: ERROR:\\s+' + sqlState + ':'),
        name + ' returned an unexpected error: ' + result.stderr);
    } else {
      assert.equal(result.status, 0, result.stderr);
    }
    return result.stdout.trim();
  }

  const scope = JSON.parse(sql(['--command',
    "select jsonb_build_object('event',event_id::text,'slug',slug,'payer',payer_actor,'teammate',teammate_actor) from paid_handoff_fixture.scope",
  ]));
  const handoff = join(root, 'scripts/tournament-rehearsal/complete-paid-staging-registration.sql');
  const snapshot = () => sql(['--command', 'select paid_handoff_fixture.all_records()']);
  const beforeHandoff = snapshot();
  const fixtureEvent = '(select event_id from paid_handoff_fixture.scope)';
  const scenarios = [
    { name: 'An unrelated event ID', sqlState: '42501', override: { event: '942001' } },
    { name: 'A different, validly formatted slug', sqlState: '42501', override: { slug: 'paid-rehearsal-other-2031-05-08' } },
    { name: 'The teammate as payer', sqlState: '42501', override: { payer: scope.teammate } },
    { name: 'The wrong enrolled organisation', sqlState: '42501',
      setup: "update private.staging_fixed_pair_forward_events set organisation_id='20000000-0000-0000-0000-000000000001' where event_id=" + fixtureEvent },
    { name: 'The wrong division capacity', sqlState: '55000',
      setup: 'update public.tournament_divisions set entry_limit=3 where event_id=' + fixtureEvent },
    { name: 'An event with a saved draw', sqlState: '55000',
      setup: 'insert into public.draws(event_id,division_id) select event_id,division_id from paid_handoff_fixture.scope' },
    { name: 'An enabled partner notification trigger', sqlState: '55000',
      setup: "create function paid_handoff_fixture.unexpected_notification() returns trigger language plpgsql as "
        + "$$ begin raise exception 'The test notification trigger must never run'; end $$; "
        + 'create trigger trigger_enqueue_partner after insert on public.event_registrations '
        + 'for each row execute function paid_handoff_fixture.unexpected_notification()' },
    { name: 'A checkout without verified registration persistence', sqlState: '55000',
      setup: "select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true); "
        + "update public.payments set metadata=metadata-'registrations_persisted' where event_id=" + fixtureEvent },
    { name: 'A checkout with an unsettled payment', sqlState: '55000',
      setup: "select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true); "
        + "select public.prepare_native_checkout_payment('MOBILE-00000000-aaaabbbb-0000-4000-8000-000000000001',"
        + "'MOBILE-PAID-STAGING-UNSETTLED-17949878596810000000055',player_id,event_id,amount,true,metadata) "
        + 'from public.payments where event_id=' + fixtureEvent },
    { name: 'A previously verified payment with an active hold', sqlState: '55000',
      setup: "update private.event_checkout_holds set state='active',expires_at=now()+interval '15 minutes' where event_id=" + fixtureEvent },
  ];

  function handoffArgs(inputs) {
    return [
      '--set', 'handoff_event_id=' + inputs.event, '--set', 'handoff_slug=' + inputs.slug,
      '--set', 'handoff_payer_auth_id=' + inputs.payer, '--file', handoff,
    ];
  }

  for (const scenario of scenarios) {
    // A rejecting operator transaction ends the session with these artificial
    // input changes still uncommitted. Compare every record after it rolls back.
    const setup = scenario.setup ? ['--command', 'begin; ' + scenario.setup] : [];
    sql([...setup, ...handoffArgs({ ...scope, ...scenario.override })], scenario);
    assert.equal(snapshot(), beforeHandoff, scenario.name + ' changed records');
  }

  // An overdue division should still be handed off with its previous cutoff
  // preserved, while the currently open Calendar window must be closed.
  const priorDivisionCutoff = sql(['--command',
    "update public.tournament_divisions set entries_close_at=now()-interval '5 minutes' where event_id=" + fixtureEvent
      + ' returning entries_close_at',
  ]);
  const confirmed = JSON.parse(sql(handoffArgs(scope)).split('\n').at(-1));
  assert.equal(confirmed.alreadyCompleted, false);
  const verification = sql(['--file', join(fixture, 'handoff-assertions.sql')]);
  process.stdout.write(verification + '\n');
  assert.equal(sql(['--command', 'select entries_close_at from public.tournament_divisions where event_id=' + fixtureEvent]),
    priorDivisionCutoff, 'Handoff moved an already-past division cutoff');
  const afterHandoff = snapshot();
  const repeated = JSON.parse(sql(handoffArgs(scope)).split('\n').at(-1));
  assert.equal(repeated.alreadyCompleted, true);
  assert.equal(snapshot(), afterHandoff, 'Repeating the handoff changed persisted records');
  process.stdout.write('Verified that unsafe handoffs roll back and a completed handoff repeats without writes.\n');
} finally {
  await rm(workspace, { recursive: true, force: true });
}
