import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stagingConnection, stagingProject } from './check-paid-staging-preflight.mjs';
import { preparePaidStagingTournament } from './prepare-paid-staging-tournament.mjs';

const authIssuer = `https://${stagingProject}.supabase.co/auth/v1`;
const audience = 'authenticated';
const usage = `Usage: node scripts/prepare-paid-staging-auth.mjs RUN YYYY-MM-DD [--apply --project ${stagingProject}] [--with-scorer]`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const allowedClockSkewMs = 120_000;

const inspectAccountsSql = `
begin read only;
set local statement_timeout='10s';
with actors as (
  select * from jsonb_to_recordset(:'actors'::jsonb) as a(actor text,email text,id uuid)
)
select jsonb_build_object('readOnly',current_setting('transaction_read_only')='on','actors',jsonb_object_agg(a.actor,
  case
    when public.is_super_admin(a.email) is true
      or exists(select from public.admin_sidebar_permissions p where lower(btrim(p.email))=a.email)
      or exists(select from public.organisation_members m where lower(btrim(m.user_email))=a.email)
      or exists(select from public.tournament_access t where t.user_id=a.id or t.user_id in (
        select u.id from auth.users u where lower(btrim(u.email))=a.email
      )) then 'existing_access'
    when found.total=0 then 'missing'
    when found.total=1 and found.eligible=1 then 'confirmed'
    else 'collision'
  end
))
from actors a cross join lateral (
  select count(*) total,count(*) filter(where u.id=a.id and u.email=a.email
    and u.aud='authenticated' and u.role='authenticated' and u.email_confirmed_at is not null
    and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()) and u.is_anonymous is not true
    and u.created_at>=(:'requested_at'::timestamptz-interval '2 minutes')
    and u.raw_app_meta_data='{"provider":"email","providers":["email"]}'::jsonb
  ) eligible
  from auth.users u where u.id=a.id or lower(btrim(u.email))=a.email
) found;
rollback;
`;

function serviceCredential(value, now) {
    const parts = value?.split('.') ?? [];
    const problem = 'Supply FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY for the exact 4M Staging project.';
    if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) throw new Error(problem);
    let head;
    let claims;
    try {
        head = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch { throw new Error(problem); }
    const keyAudience = claims?.aud;
    const validAudience = keyAudience === undefined || keyAudience === audience
        || (Array.isArray(keyAudience) && keyAudience.length === 1 && keyAudience[0] === audience);
    if (head?.alg !== 'HS256' || claims?.ref !== stagingProject || claims?.role !== 'service_role'
        || !['supabase', authIssuer].includes(claims?.iss) || !validAudience
        || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= now) throw new Error(problem);
    // Claims bind the destination locally. Supabase Auth verifies the signature.
    return value;
}

async function accountJournal(path, plan, requestedAt) {
    const source = {
        version: 1, project: stagingProject, audience, slug: plan.slug, requestedAt,
        accounts: plan.accounts.map(account => ({ ...account, id: randomUUID() })),
    };
    try {
        const file = await open(path, 'wx', 0o600);
        try {
            await file.writeFile(JSON.stringify(source) + '\n', 'utf8');
            await file.sync();
            return source;
        } finally { await file.close(); }
    } catch (error) {
        if (error.code !== 'EEXIST') throw new Error('Could not reserve the private Staging Auth journal.');
    }

    let journal;
    try {
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const info = await file.stat();
            if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.size > 4096
                || (process.getuid && info.uid !== process.getuid())) throw new Error();
            journal = JSON.parse(await file.readFile('utf8'));
        } finally { await file.close(); }
    } catch { throw new Error('The Staging Auth journal must be a readable, private rehearsal journal.'); }
    const savedTime = Date.parse(journal?.requestedAt);
    if (journal?.version !== 1 || journal.project !== stagingProject || journal.audience !== audience
        || journal.slug !== plan.slug || !Number.isFinite(savedTime) || savedTime > Date.parse(requestedAt)
        || !Array.isArray(journal.accounts) || journal.accounts.length !== plan.accounts.length
        || journal.accounts.some((account, index) => account?.actor !== plan.accounts[index].actor
            || account?.email !== plan.accounts[index].email || !uuid.test(account?.id ?? ''))
        || new Set(journal.accounts.map(account => account.id)).size !== plan.accounts.length) {
        throw new Error('The Staging Auth journal belongs to a different rehearsal or account scope.');
    }
    return journal;
}

function databaseAccounts(postgres, pg, path, receipt) {
    const result = postgres('psql', [
        '--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1',
        '--set', 'actors=' + JSON.stringify(receipt.accounts), '--set', 'requested_at=' + receipt.requestedAt, '--file', '-',
    ], {
        env: { PATH: path, PGOPTIONS: '-c default_transaction_read_only=on', ...pg },
        input: inspectAccountsSql, encoding: 'utf8', timeout: 15000,
    });
    let check;
    try {
        if (!result.error && result.status === 0) check = JSON.parse(result.stdout);
    } catch { /* Raw PostgreSQL errors can contain connection data. */ }
    if (check?.readOnly !== true || receipt.accounts.some(({ actor }) =>
        !['missing', 'confirmed', 'collision', 'existing_access'].includes(check.actors?.[actor]))) {
        throw new Error('Could not verify rehearsal account ownership and grants in read-only Staging.');
    }
    for (const { actor } of receipt.accounts) {
        if (!['missing', 'confirmed'].includes(check.actors[actor])) {
            throw new Error(`The fictional ${actor} account is already in use or has access. Choose a fresh rehearsal namespace.`);
        }
    }
    return check.actors;
}

function assertAccount(user, account, requestedAt) {
    const createdAt = Date.parse(user?.created_at);
    const providers = user?.app_metadata?.providers;
    if (user?.id !== account.id || user.email !== account.email || user.aud !== audience || user.role !== 'authenticated'
        || !Number.isFinite(Date.parse(user.email_confirmed_at)) || !Number.isFinite(createdAt)
        || createdAt < Date.parse(requestedAt) - allowedClockSkewMs
        || user.is_anonymous === true || user.is_sso_user === true || user.deleted_at || user.invited_at
        || (user.banned_until && Date.parse(user.banned_until) > Date.now())
        || user.app_metadata?.provider !== 'email' || !Array.isArray(providers) || providers.length !== 1 || providers[0] !== 'email'
        || Object.keys(user.app_metadata).some(key => !['provider', 'providers'].includes(key))) {
        throw new Error(`Staging Auth returned an unexpected ${account.actor} account. The journal must be reviewed before retrying.`);
    }
}

function authClient(fetchImpl, credential) {
    return async (account, password) => {
        const lookup = password === undefined;
        let response;
        let payload;
        try {
            response = await fetchImpl(authIssuer + '/admin/users' + (lookup ? '/' + account.id : ''), {
                method: lookup ? 'GET' : 'POST',
                headers: { apikey: credential, Authorization: 'Bearer ' + credential,
                    'X-JWT-AUD': audience, 'Content-Type': 'application/json', Accept: 'application/json' },
                ...(!lookup && { body: JSON.stringify({ id: account.id, email: account.email, email_confirm: true, password }) }),
                redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000),
            });
            payload = await response.json();
        } catch {
            throw new Error(`Could not verify the ${account.actor} account in Staging Auth. Reuse the same journal after checking the connection.`);
        }
        if (lookup && response.status === 404 && (payload?.code === 'user_not_found' || payload?.error_code === 'user_not_found')) return null;
        if (!response.ok) {
            throw new Error(`Staging Auth rejected the ${account.actor} account operation. Reuse the same journal to check safely after a partial run.`);
        }
        return payload?.user ?? payload;
    };
}

export async function preparePaidStagingAuth(args, env = process.env, { fetchImpl = fetch, postgres = spawnSync, now = Date.now() } = {}) {
    const withScorer = args.at(-1) === '--with-scorer';
    const [run, day, apply, flag, project] = withScorer ? args.slice(0, -1) : args;
    const length = args.length - Number(withScorer);
    if (length !== 2 && (length !== 5 || apply !== '--apply' || flag !== '--project' || project !== stagingProject)) throw new Error(usage);
    const fixture = preparePaidStagingTournament([run, day], env);
    const accounts = [{ actor: 'payer', email: fixture.payer }, { actor: 'organiser', email: fixture.organiser }];
    if (withScorer) accounts.push({ actor: 'scorer', email: fixture.organiser.replace(/-organiser@example\.test$/, '-scorer@example.test') });
    const plan = { project: stagingProject, slug: fixture.slug, audience, accounts };
    if (length === 2) return { ...plan, applied: false };

    if (Date.parse(day + 'T07:00:00+02:00') <= now) throw new Error('Choose a fictional playing day with an open registration window.');
    const credential = serviceCredential(env.FOURM_PAID_STAGING_AUTH_SERVICE_ROLE_KEY, now);
    const passwords = accounts.map(({ actor }) => env[`FOURM_PAID_STAGING_${actor.toUpperCase()}_PASSWORD`]);
    if (passwords.some(password => !/^[!-~]{24,72}$/.test(password ?? ''))
        || new Set(passwords).size !== accounts.length) {
        throw new Error('Set a separate 24–72 character generated password for each fictional Staging account through its environment variable.');
    }
    const journalPath = env.FOURM_PAID_STAGING_AUTH_JOURNAL;
    if (!journalPath) throw new Error('Set FOURM_PAID_STAGING_AUTH_JOURNAL to a private local file path for this rehearsal.');
    const pg = stagingConnection(env.FOURM_REHEARSAL_DATABASE_URL, env.FOURM_REHEARSAL_CA_FILE);
    const journal = await accountJournal(journalPath, plan, new Date(now).toISOString());
    const existing = databaseAccounts(postgres, pg, env.PATH, journal);
    const auth = authClient(fetchImpl, credential);
    const checked = [];
    for (const account of journal.accounts) {
        const user = await auth(account);
        if (user === null && existing[account.actor] === 'confirmed') throw new Error('Staging Auth and the database disagree. No account creation started.');
        if (user !== null) assertAccount(user, account, journal.requestedAt);
        checked.push(user !== null);
    }
    for (const [index, account] of journal.accounts.entries()) {
        if (!checked[index]) assertAccount(await auth(account, passwords[index]), account, journal.requestedAt);
    }
    const confirmed = databaseAccounts(postgres, pg, env.PATH, journal);
    if (accounts.some(({ actor }) => confirmed[actor] !== 'confirmed')) throw new Error('The database did not verify all confirmed Staging accounts.');
    return { ...plan, applied: true, accounts: accounts.map((account, index) =>
        ({ ...account, status: checked[index] ? 'confirmed' : 'created' })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    preparePaidStagingAuth(process.argv.slice(2))
        .then(result => console.log(JSON.stringify(result, null, 2)))
        .catch(error => {
            console.error(error.message);
            process.exitCode = 1;
        });
}
