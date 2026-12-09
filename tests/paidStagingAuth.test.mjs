import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stagingProject } from '../scripts/check-paid-staging-preflight.mjs';
import { preparePaidStagingAuth } from '../scripts/prepare-paid-staging-auth.mjs';
import { preparePaidStagingTournament } from '../scripts/prepare-paid-staging-tournament.mjs';

const issuer = `https://${stagingProject}.supabase.co/auth/v1`;
const day = '2033-02-04';
const requestedAt = '2033-02-02T10:00:00.000Z';
const now = Date.parse(requestedAt);
const dryArgs = ['draw-test', day];
const applyArgs = [...dryArgs, '--apply', '--project', stagingProject];
const notFound = () => Response.json({ error_code: 'user_not_found' }, { status: 404 });
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function serviceKey(claims = {}, header = {}) {
    return `${encode({ alg: 'HS256', typ: 'JWT', ...header })}.${encode({
        iss: 'supabase', ref: stagingProject, role: 'service_role', exp: Math.floor(now / 1000) + 600, ...claims,
    })}.test-signature`;
}

async function setup(t) {
    const directory = await mkdtemp(join(tmpdir(), 'fourm-rehearsal-auth-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const journalPath = join(directory, 'accounts.json');
    const env = {
        FOURM_REHEARSAL_DATABASE_URL: `postgresql://postgres:test-db-password@db.${stagingProject}.supabase.co/postgres`,
        FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY: serviceKey(),
        FOURM_PAID_STAGING_AUTH_JOURNAL: journalPath,
        FOURM_PAID_STAGING_PAYER_PASSWORD: 'payer-fictional-password-123456',
        FOURM_PAID_STAGING_ORGANISER_PASSWORD: 'organiser-fictional-password-123456',
        FOURM_PAID_STAGING_SCORER_PASSWORD: 'scorer-fictional-password-123456',
    };
    const db = new Map();
    const calls = [];
    const controls = {};
    const postgres = (program, args, options) => {
        assert.equal(program, 'psql');
        assert.equal(options.env.PGHOST, `db.${stagingProject}.supabase.co`);
        assert.equal(options.env.PGSSLMODE, 'verify-full');
        assert.equal(options.env.PGOPTIONS, '-c default_transaction_read_only=on');
        assert.match(options.input, /begin read only;/);
        for (const term of ['is_super_admin', 'admin_sidebar_permissions', 'organisation_members', 'tournament_access']) {
            assert.ok(options.input.includes(term));
        }
        assert.ok(!args.join(' ').includes('test-db-password'));
        assert.ok(!args.join(' ').includes('fictional-password'));
        const actors = JSON.parse(args.find(value => value.startsWith('actors=')).slice('actors='.length));
        calls.push({ method: 'sql', actors });
        if (controls.databaseError) return { status: 1, stderr: 'SENSITIVE TEST SQL DETAILS' };
        return { status: 0, stdout: JSON.stringify({
            readOnly: true,
            actors: Object.fromEntries(actors.map(account => [account.actor,
                controls.collision?.[account.actor] ?? (db.has(account.id) ? 'confirmed' : 'missing')])),
        }) };
    };
    const fetchImpl = async (target, request) => {
        const url = new URL(target);
        assert.equal(url.origin + '/auth/v1', issuer);
        assert.equal(request.headers['X-JWT-AUD'], 'authenticated');
        assert.equal(request.headers.apikey, env.FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY);
        assert.equal(request.headers.Authorization, 'Bearer ' + env.FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY);
        assert.equal(request.redirect, 'error');
        assert.equal(request.signal?.aborted, false);
        assert.match(url.pathname, /^\/auth\/v1\/admin\/users(?:\/[0-9a-f-]+)?$/);
        if (request.method === 'GET') {
            const id = url.pathname.split('/').at(-1);
            calls.push({ method: 'GET', id });
            if (controls.lookup) return controls.lookup(id);
            return db.has(id) ? Response.json(db.get(id)) : notFound();
        }
        assert.equal(request.method, 'POST');
        assert.equal(url.pathname, '/auth/v1/admin/users');
        const body = JSON.parse(request.body);
        const journal = JSON.parse(await readFile(journalPath, 'utf8'));
        assert.ok(journal.accounts.some(account => account.id === body.id && account.email === body.email));
        assert.deepEqual(Object.keys(body).sort(), ['email', 'email_confirm', 'id', 'password']);
        assert.equal(body.email_confirm, true);
        assert.equal(body.password, Object.entries(env).find(([name]) =>
            /_PASSWORD$/.test(name) && name.toLowerCase().includes(body.email.includes('-001@') ? 'payer'
                : body.email.includes('-scorer@') ? 'scorer' : 'organiser'))?.[1]);
        calls.push({ method: 'POST', id: body.id, email: body.email });
        const user = {
            id: body.id, email: body.email, aud: 'authenticated', role: 'authenticated', created_at: requestedAt,
            email_confirmed_at: requestedAt, is_anonymous: false, app_metadata: { provider: 'email', providers: ['email'] },
        };
        db.set(body.id, user);
        if (controls.failedReply === body.email) throw new Error('SENSITIVE TEST AUTH DETAILS');
        return Response.json(user);
    };
    const run = (args = applyArgs) => preparePaidStagingAuth(args, env, { fetchImpl, postgres, now });
    return { journalPath, directory, db, calls, controls, env, run };
}

test('dry plan derives the exact fixture emails and contacts neither Staging DB nor Auth', async t => {
    const { calls, journalPath, run } = await setup(t);
    const planned = await run(dryArgs);
    const fixture = preparePaidStagingTournament(dryArgs);
    assert.equal(planned.applied, false);
    assert.equal(planned.slug, fixture.slug);
    assert.deepEqual(planned.accounts, [
        { actor: 'payer', email: fixture.payer }, { actor: 'organiser', email: fixture.organiser },
    ]);
    const withScorer = await run([...dryArgs, '--with-scorer']);
    assert.deepEqual(withScorer.accounts.slice(-1), [{ actor: 'scorer', email: `rehearsal-draw-test-${day}-scorer@example.test` }]);
    assert.deepEqual(calls, []);
    await assert.rejects(stat(journalPath), { code: 'ENOENT' });
});

test('apply creates only exact fictional accounts in the authenticated audience and confirms them before reporting success', async t => {
    const { calls, db, env, journalPath, run } = await setup(t);
    const receipt = await run([...applyArgs, '--with-scorer']);
    assert.deepEqual(receipt.accounts.map(account => account.status), ['created', 'created', 'created']);
    assert.equal(receipt.applied, true);
    assert.equal(db.size, 3);
    assert.deepEqual(calls.map(call => call.method), ['sql', 'GET', 'GET', 'GET', 'POST', 'POST', 'POST', 'sql']);
    assert.equal((await stat(journalPath)).mode & 0o777, 0o600);
    const journal = await readFile(journalPath, 'utf8');
    assert.doesNotMatch(JSON.stringify(receipt) + journal, /fictional-password|test-signature|test-db-password/);
    assert.ok(!JSON.stringify(receipt).includes(JSON.parse(journal).accounts[0].id));
    assert.ok(!journal.includes(env.FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY));

    calls.length = 0;
    const again = await run([...applyArgs, '--with-scorer']);
    assert.deepEqual(again.accounts.map(account => account.status), ['confirmed', 'confirmed', 'confirmed']);
    assert.deepEqual(calls.map(call => call.method), ['sql', 'GET', 'GET', 'GET', 'sql']);
    assert.equal(await readFile(journalPath, 'utf8'), journal);
});

test('a lost response resumes with the same UUIDs without re-creating or changing the existing accounts', async t => {
    const { calls, controls, db, journalPath, run } = await setup(t);
    controls.failedReply = preparePaidStagingTournament(dryArgs).organiser;
    await assert.rejects(run(), error => /Reuse the same journal/.test(error.message) && !/SENSITIVE/.test(error.message));
    assert.equal(db.size, 2);
    const journal = await readFile(journalPath, 'utf8');
    calls.length = 0;
    const result = await run();
    assert.deepEqual(result.accounts.map(account => account.status), ['confirmed', 'confirmed']);
    assert.deepEqual(calls.map(call => call.method), ['sql', 'GET', 'GET', 'sql']);
    assert.equal(await readFile(journalPath, 'utf8'), journal);
});

test('a foreign, expired, opaque or non-service credential is rejected before any account lookup or journal creation', async t => {
    const { calls, env, journalPath, run } = await setup(t);
    const keys = [
        serviceKey({ ref: 'unrelated-project' }),
        serviceKey({ iss: issuer + '.invalid' }),
        serviceKey({ role: 'anon' }),
        serviceKey({ aud: ['authenticated', 'service_role'] }),
        serviceKey({ exp: 0 }),
        serviceKey({}, { alg: 'none' }),
        'sb_secret_opaque_fixture',
    ];
    for (const key of keys) {
        env.FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY = key;
        await assert.rejects(run(), /for the exact 4M Staging project/);
    }
    await assert.rejects(run([...dryArgs, '--apply', '--project', 'unrelated-project']), /Usage/);
    env.FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY = serviceKey();
    env.FOURM_REHEARSAL_DATABASE_URL = 'postgresql://postgres:synthetic@db.foreign.supabase.co/postgres';
    await assert.rejects(run(), /database URL for 4M Padel Staging/);
    assert.deepEqual(calls, []);
    await assert.rejects(stat(journalPath), { code: 'ENOENT' });
});

test('a foreign or privileged existing account blocks every create request, including on a partial-run retry', async t => {
    const { calls, controls, run } = await setup(t);
    for (const status of ['collision', 'existing_access']) {
        controls.collision = { organiser: status };
        await assert.rejects(run(), /fictional organiser account is already in use or has access/);
    }
    assert.deepEqual(calls.map(call => call.method), ['sql', 'sql']);
    controls.collision = undefined;
    controls.lookup = id => Response.json({ id, aud: 'authenticated', role: 'service_role', email: 'other@example.test' });
    await assert.rejects(run(), /unexpected payer account/);
    assert.ok(!calls.some(call => call.method === 'POST'));
});

test('a reused path must preserve exact scope and never follows a symlink or exposes service errors', async t => {
    const { calls, controls, directory, env, journalPath, run } = await setup(t);
    const alternate = join(directory, 'outside.json');
    await writeFile(alternate, 'private outside file', { mode: 0o600 });
    await symlink(alternate, journalPath);
    await assert.rejects(run(), /readable, private rehearsal journal/);
    assert.equal(await readFile(alternate, 'utf8'), 'private outside file');
    assert.deepEqual(calls, []);

    env.FOURM_PAID_STAGING_AUTH_JOURNAL = join(directory, 'safe.json');
    controls.databaseError = true;
    await assert.rejects(run(), error => /read-only Staging/.test(error.message) && !/SENSITIVE/.test(error.message));
    await assert.rejects(run([...applyArgs, '--with-scorer']), /different rehearsal or account scope/);
    assert.ok(!calls.some(call => call.method === 'POST'));
});
