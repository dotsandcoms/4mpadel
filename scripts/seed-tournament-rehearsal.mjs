import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tournamentRehearsalFixture } from './tournament-rehearsal-fixture.mjs';

const productionProject = 'uzglrpbixubfijvjbtgz';
const usage = 'Usage: node scripts/seed-tournament-rehearsal.mjs RUN YYYY-MM-DD [--apply PROJECT_REF]';
const readSql = name => readFileSync(new URL(name, import.meta.url), 'utf8');

export function rehearsalConnection(project, databaseUrl, caFile) {
    if (!/^[a-z0-9]{20}$/.test(project) || project === productionProject) {
        throw new Error('Supply the exact isolated Supabase project reference. Live 4M is excluded.');
    }
    let url;
    let user;
    let password;
    try {
        url = new URL(databaseUrl);
        user = decodeURIComponent(url.username);
        password = decodeURIComponent(url.password);
    } catch {
        throw new Error('Supply FOURM_REHEARSAL_DATABASE_URL for the isolated project.');
    }
    const direct = url.hostname === `db.${project}.supabase.co` && user === 'postgres';
    const sessionPooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && user === `postgres.${project}`;
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !(direct || sessionPooler)
        || url.pathname !== '/postgres' || (url.port && url.port !== '5432') || url.hash || !password
        || [...url.searchParams.keys()].some(key => key !== 'sslmode')) {
        throw new Error('Use a direct or session-pooler Postgres URL for the selected isolated Supabase project.');
    }
    return {
        PGHOST: url.hostname, PGPORT: '5432', PGDATABASE: 'postgres', PGUSER: user, PGPASSWORD: password,
        PGSSLMODE: 'verify-full', PGSSLROOTCERT: caFile || 'system', PGCONNECT_TIMEOUT: '10',
    };
}

export function rehearsalSeedTransaction() {
    return `begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
create temporary table rehearsal_seed_readiness on commit drop as
${readSql('./check-tournament-rehearsal.sql')}
do $$ begin
  if (select count(*) from rehearsal_seed_readiness where phase_ready
      and phase in ('Account and licensing','Preparation and draws')) <> 2 then
    raise exception 'The isolated project needs its account, licensing and draw preparation prerequisites before importing.';
  end if;
end $$;
${readSql('./seed-tournament-rehearsal.sql')}
create temporary table rehearsal_seed_verification on commit drop as
${readSql('./check-tournament-rehearsal-inputs.sql')}
do $$ begin
  if exists(select from rehearsal_seed_verification where passed is distinct from true)
    or (select count(*) from rehearsal_seed_verification) <> 15 then
    raise exception 'The new rehearsal did not pass all 15 input checks. The import was rolled back.';
  end if;
end $$;
select jsonb_build_object('eventId',event_id::text,'slug',event->>'slug','inputChecks',15,'players',196,'registrations',201,
  'divisions',4,'playDays',4) as rehearsal_receipt from rehearsal_seed_packet \\gset
commit;
select :'rehearsal_receipt'::jsonb;
`;
}

function run(args) {
    if (args.length === 1 && args[0] === '--help') {
        console.log(usage);
        return;
    }
    if (args.length !== 2 && !(args.length === 4 && args[2] === '--apply')) throw new Error(usage);
    const [name, date, apply, project] = args;
    const fixture = tournamentRehearsalFixture(name, date);
    const year = fixture.players[0].licenceSeason;
    if (year < 2026 || year > 2200) throw new Error('Choose a valid licence season from 2026 to 2200.');
    if (!apply) {
        console.log(JSON.stringify({ synthetic: true, slug: fixture.event.slug, players: fixture.players.length,
            registrations: fixture.registrations.length, divisions: fixture.divisions.length, playDays: fixture.playDays.length }, null, 2));
        return;
    }

    const connection = rehearsalConnection(project, process.env.FOURM_REHEARSAL_DATABASE_URL, process.env.FOURM_REHEARSAL_CA_FILE);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
    const result = spawnSync('psql', [
        '--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1',
        `--set=rehearsal_fixture=${JSON.stringify(fixture)}`,
    ], { env: { ...env, ...connection }, input: rehearsalSeedTransaction(), encoding: 'utf8' });
    if (result.error) throw new Error('Could not run psql. Install a client that supports certificate verification against the system trust store.');
    if (result.status !== 0) {
        const diagnostic = result.stderr.trim().split('\n').find(line => /ERROR:|^psql: error:/.test(line));
        throw new Error(diagnostic ? diagnostic.replaceAll(connection.PGPASSWORD, '[redacted]') : 'The rehearsal import did not complete.');
    }
    const receipt = JSON.parse(result.stdout.trim());
    if (receipt.slug !== fixture.event.slug || !/^[1-9]\d*$/.test(receipt.eventId) || receipt.inputChecks !== 15) {
        throw new Error('The importer did not return the exact rehearsal receipt. Check the isolated Calendar before retrying.');
    }
    console.log(JSON.stringify(receipt, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        run(process.argv.slice(2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
