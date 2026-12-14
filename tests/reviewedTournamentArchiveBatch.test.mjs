import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { savedTournamentSnapshot } from './fixtures/rankedin-event-publication.mjs';

const prepare = fileURLToPath(new URL('../scripts/prepare-reviewed-tournament-archive-batch.mjs', import.meta.url));
const prepareCached = fileURLToPath(new URL('../scripts/prepare-cached-tournament-archive.mjs', import.meta.url));
const foundation = fileURLToPath(new URL('../supabase/migrations/20261123114507_rankedin_history_archive.sql', import.meta.url));
const importTestDatabase = process.env.FOURM_ARCHIVE_IMPORT_TEST_DATABASE;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const run = (...args) => execFileSync(process.execPath,[prepare,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(),'fourm-archive-review-'));
    t.after(() => rm(directory,{recursive:true,force:true}));
    const manifest = join(directory,'manifest.json');
    const file = 'reviewed.json';
    const record = {
        kind:'event',key:'published-tournament:88',event_key:'tournament:88',
        data:{version:1,providerId:'88',capturedAt:'2020-11-29T12:00:00.000Z',
            classes:[{IsPublished:true}],draws:[{}],matches:[{}],winners:[]},
    };
    const capture = JSON.stringify({
        format:'4m-rankedin-tournament-publication',version:1,
        source:{provider:'RankedIn',tournamentId:'88',capturedAt:record.data.capturedAt},
        coverage:{provider_id:'88',published_classes:1,matches:{published_results:1}},
        record,recordSha256:sha256(JSON.stringify(record)),
    });
    await writeFile(join(directory,file),capture);
    const row = { eventId:'9007199254740993',providerId:'88',endDate:'2020-11-28',file,fileSha256:sha256(capture) };
    await writeFile(manifest,JSON.stringify([row]));
    return { directory, manifest, row };
}

test('a reviewed archive prepares an exact private package without replacing an existing file',async t => {
    const { directory, manifest } = await fixture(t);
    const output = join(directory,'approved.sql');
    const receipt = JSON.parse(run(manifest,output));
    assert.deepEqual(receipt.reviewed.map(row => row.eventId),['9007199254740993']);
    assert.match(receipt.batchSha256,/^[a-f0-9]{64}$/);
    assert.equal((await stat(output)).mode & 0o777,0o600);
    const sql = await readFile(output,'utf8');
    assert.ok(sql.includes(receipt.batchSha256));
    assert.throws(() => run(manifest,output),/EEXIST/);
    assert.equal(await readFile(output,'utf8'),sql);
});

test('a changed capture, duplicate scope or mismatched provider cannot create a package',async t => {
    const { directory, manifest, row } = await fixture(t);
    const output=join(directory,'rejected.sql');
    for (const [rows,error] of [
        [[row,{...row,eventId:'2'}],/distinct Calendar and RankedIn IDs/],
        [[{...row,fileSha256:'a'.repeat(64)}],/archive capture.*changed/],
        [[{...row,providerId:'89'}],/does not match Calendar event/],
        [[{...row,endDate:'2026-11-31'}],/reviewed end date/],
    ]) {
        await writeFile(manifest,JSON.stringify(rows));
        assert.throws(() => run(manifest,output),error);
        await assert.rejects(stat(output),{code:'ENOENT'});
    }
});

test('the batch rejects unpublished events and imports a public past event exactly once',{skip:!importTestDatabase},async t => {
    assert.equal(importTestDatabase,'fourm_reviewed_archive_import_test');
    const directory = await mkdtemp(join(tmpdir(), 'fourm-cached-archive-replay-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const snapshot = await savedTournamentSnapshot();
    const snapshotPath = join(directory, 'snapshot.json');
    const manifestPath = join(directory, 'reviewed.json');
    const output = join(directory, 'approved.sql');
    await writeFile(snapshotPath, JSON.stringify(snapshot), { mode: 0o600 });
    const manifest = execFileSync(process.execPath, [prepareCached, snapshotPath, join(directory, 'archive.json')], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    await writeFile(manifestPath, manifest, { mode: 0o600 });
    run(manifestPath, output);
    const sql = (statement,...args) => execFileSync('psql',[
        '-X','-qAt','-v','ON_ERROR_STOP=1','-d',importTestDatabase,...args,
    ],{encoding:'utf8',input:statement,stdio:['pipe','pipe','pipe']}).trim();

    sql(`
        do $$begin
            if current_database()<>'fourm_reviewed_archive_import_test'
                or exists (select from pg_namespace where nspname in ('auth','private'))
                or exists (select from pg_class where relnamespace='public'::regnamespace) then
                raise exception 'Use the empty disposable archive import database';
            end if;
            if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
            if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
            if not exists (select from pg_roles where rolname='service_role') then create role service_role; end if;
        end$$;
        create table public.calendar (
            id bigint primary key, rankedin_id text, rankedin_url text, is_visible boolean, is_league boolean,
            event_status text, registration_access text, sanction_status text, start_date date, end_date date,
            cancelled_at timestamptz
        );
        insert into public.calendar values
            (9007199254740993,'75314',null,true,false,'draft','public','approved','2026-10-09','2026-10-10',null);
    `,'-f','-','-f',foundation);

    const importBatch = () => sql(undefined,'-f',output);
    const archiveCount = () => sql(undefined,'-c','select count(*) from private.rankedin_history_records');
    for (const statusChange of [
        "event_status=' Draft '", "event_status='pending'", "event_status='PRIVATE'", "event_status='withdrawn'",
        "event_status='cancelled'", "event_status='canceled'", "event_status='active',cancelled_at=now()",
    ]) {
        sql(undefined,'-c','update public.calendar set ' + statusChange);
        assert.throws(importBatch,/Calendar event 9007199254740993 or its saved public link changed/);
        assert.equal(archiveCount(),'0');
    }

    sql(undefined,'-c',"update public.calendar set cancelled_at=null where event_status='active'");
    importBatch();
    importBatch();
    assert.equal(archiveCount(),'1');
    assert.equal(sql(undefined, '-c', "select record_key || ':' || jsonb_array_length(data->'classes') from private.rankedin_history_records"),
        'published-tournament:75314:2');
});
