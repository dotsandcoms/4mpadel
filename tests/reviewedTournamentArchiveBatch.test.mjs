import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const prepare = fileURLToPath(new URL('../scripts/prepare-reviewed-tournament-archive-batch.mjs', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const run = (...args) => execFileSync(process.execPath,[prepare,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(),'fourm-archive-review-'));
    t.after(() => rm(directory,{recursive:true,force:true}));
    const manifest = join(directory,'manifest.json');
    const file = 'reviewed.json';
    const record = {
        kind:'event',key:'published-tournament:88',event_key:'tournament:88',
        data:{version:1,providerId:'88',capturedAt:'2026-11-29T12:00:00.000Z',
            classes:[{IsPublished:true}],draws:[{}],matches:[{}],winners:[]},
    };
    const capture = JSON.stringify({
        format:'4m-rankedin-tournament-publication',version:1,
        source:{provider:'RankedIn',tournamentId:'88',capturedAt:record.data.capturedAt},
        coverage:{provider_id:'88',published_classes:1,matches:{published_results:1}},
        record,recordSha256:sha256(JSON.stringify(record)),
    });
    await writeFile(join(directory,file),capture);
    const row = { eventId:'9007199254740993',providerId:'88',endDate:'2026-11-28',file,fileSha256:sha256(capture) };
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
