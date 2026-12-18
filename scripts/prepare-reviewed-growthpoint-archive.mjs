import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const reviewedFileSha256 = '2ec2eb93c29efb3a35a78854216d2473c9fbd726bed56ff5044d69775a229df7';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const [exportPath, outputPath, ...extra] = process.argv.slice(2);
if (!exportPath || extra.length) {
    throw new Error('Supply the reviewed Growthpoint JSON export and an optional new SQL output path.');
}
const bytes = await readFile(exportPath);
if (sha256(bytes) !== reviewedFileSha256) {
    throw new Error('The saved Growthpoint publication differs from the reviewed export.');
}
const { source, coverage, record, recordSha256 } = JSON.parse(bytes.toString('utf8'));
if (source?.tournamentId !== '75314' || record?.kind !== 'event' || record.key !== 'published-tournament:75314'
    || record.event_key !== 'tournament:75314' || record.data?.providerId !== '75314'
    || sha256(JSON.stringify(record)) !== recordSha256) {
    throw new Error('The reviewed export does not identify the Growthpoint SA Nationals Open publication.');
}
if (outputPath) {
    const body = Buffer.from(JSON.stringify(record.data));
    const template = await readFile(new URL('./import-reviewed-growthpoint-archive.sql', import.meta.url), 'utf8');
    const sql = "\\set growthpoint_archive_hex '" + body.toString('hex') + "'\n" + template;
    await writeFile(outputPath, sql, { flag: 'wx', mode: 0o600 });
}
console.log(JSON.stringify({ eventId: 479, source, coverage, fileSha256: reviewedFileSha256 }));
