import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const numericId = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
  && BigInt(value) <= 9223372036854775807n;
const editionDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !value.startsWith('0000') && Number.isFinite(+date) && date.toISOString().slice(0,10) === value;
};

const [manifestPath, destination, ...extra] = process.argv.slice(2);
if (!manifestPath || extra.length) {
  throw new Error('Supply a reviewed tournament manifest and an optional new SQL output path.');
}
const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
if (!Array.isArray(manifest) || !manifest.length || manifest.some(row => !row || typeof row!=='object' || Array.isArray(row))
  || new Set(manifest.map(row => row?.eventId)).size !== manifest.length
  || new Set(manifest.map(row => row?.providerId)).size !== manifest.length) {
  throw new Error('Use a manifest with distinct Calendar and RankedIn IDs.');
}

const input = [];
const reviewed = [];
for (const row of manifest) {
  const { eventId, providerId, endDate, file, fileSha256 } = row;
  if (!numericId(eventId) || !numericId(providerId) || !editionDay(endDate)
    || typeof file !== 'string' || !file.trim() || typeof fileSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(fileSha256)) {
    throw new Error('Each event needs exact IDs, its reviewed end date, a local file and its reviewed SHA-256.');
  }
  const bytes = await readFile(resolve(dirname(manifestPath),file));
  if (sha256(bytes)!==fileSha256) throw new Error(`The archive capture for Calendar event ${eventId} changed.`);
  const { format, version, source, coverage, record, recordSha256 } = JSON.parse(bytes.toString('utf8'));
  const publication = record?.data;
  if (format!=='4m-rankedin-tournament-publication' || version!==1
    || source?.provider!=='RankedIn' || source.tournamentId!==providerId
    || record?.kind!=='event' || record.key!==`published-tournament:${providerId}`
    || record.event_key!==`tournament:${providerId}`
    || sha256(JSON.stringify(record))!==recordSha256
    || publication?.version!==1 || publication.providerId!==providerId
    || publication.capturedAt!==source.capturedAt
    || typeof source.capturedAt!=='string' || !Number.isFinite(Date.parse(source.capturedAt))
    || !Array.isArray(publication.classes) || !publication.classes.length
    || publication.classes.some(item => item?.IsPublished!==true)
    || !Array.isArray(publication.matches) || !Array.isArray(publication.draws) || !Array.isArray(publication.winners)
    || coverage?.provider_id!==providerId || coverage.published_classes!==publication.classes.length
    || coverage.matches?.published_results!==publication.matches.length) {
    throw new Error(`The verified publication does not match Calendar event ${eventId} and source ${providerId}.`);
  }
  input.push({ eventId, providerId, endDate, publication });
  reviewed.push({ eventId, providerId, endDate, fileSha256, coverage });
}

const bytes = Buffer.from(JSON.stringify(input));
const batchSha256 = sha256(bytes);
if (destination) {
  const template = await readFile(new URL('./import-reviewed-tournament-archive-batch.sql',import.meta.url),'utf8');
  const sql = "\\set tournament_archive_batch_hex '" + bytes.toString('hex') + "'\n"
    + "\\set tournament_archive_batch_sha256 '" + batchSha256 + "'\n" + template;
  await writeFile(destination,sql,{ flag:'wx',mode:0o600 });
}
console.log(JSON.stringify({ batchSha256, reviewed },null,2));
