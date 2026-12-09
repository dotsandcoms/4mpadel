import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { collectSapaMainRankingEdition } from './lib/sapa-main-rankings.mjs';

// The first page also matches the 4M cache's reviewed JSONB digest
// 5d60593f39f7d225c9d454b1431fa4c7. Pin both captured files independently.
const reviewedPages = new Map([
    [0, 'bb8f5c3d83ac560ec207a762057f68436711fad2d7c34775abe60ef9c6a78a47'],
    [1000, '434182823832d330841d8a2a67f551b58a3c0634670b65f11a6c394a7969cbe6'],
]);
const edition = '2026-12-07';
const sourceCount = 1462;
const sha256 = value => createHash('sha256').update(value).digest('hex');

const [firstPage, nextPage, outputPath, ...extra] = process.argv.slice(2);
if (!firstPage || !nextPage || extra.length) {
    throw new Error('Supply the reviewed page-0.json and page-1000.json files, with an optional new SQL output path.');
}
const paths = new Map([[0, firstPage], [1000, nextPage]]);
const snapshot = await collectSapaMainRankingEdition('men', async offset => {
    const data = await readFile(paths.get(offset));
    if (sha256(data) !== reviewedPages.get(offset)) {
        throw new Error(`The saved Men’s rankings page at offset ${offset} differs from the reviewed capture.`);
    }
    return JSON.parse(data.toString('utf8'));
});
if (snapshot.edition !== edition || snapshot.sourceCount !== sourceCount) {
    throw new Error('The reviewed source must contain all 1,462 entries for 7 December 2026.');
}

const rows = Buffer.from(JSON.stringify(snapshot.rows));
const receipt = { category: snapshot.category, edition, sourceCount, rowsSha256: sha256(rows) };
if (outputPath) {
    const template = await readFile(new URL('./import-reviewed-sapa-main-men-december.sql', import.meta.url), 'utf8');
    const sql = "\\set sapa_december_rows_hex '" + rows.toString('hex') + "'\n" + template;
    await writeFile(outputPath, sql, { flag: 'wx', mode: 0o600 });
}
console.log(JSON.stringify(receipt));
