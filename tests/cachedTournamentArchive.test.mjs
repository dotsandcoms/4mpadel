import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { savedTournamentSnapshot } from './fixtures/rankedin-event-publication.mjs';

const prepare = fileURLToPath(new URL('../scripts/prepare-cached-tournament-archive.mjs', import.meta.url));
const reviewedBatch = fileURLToPath(new URL('../scripts/prepare-reviewed-tournament-archive-batch.mjs', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const run = (script, ...args) => JSON.parse(execFileSync(process.execPath, [script, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}));

async function savedSnapshot(t) {
    const directory = await mkdtemp(join(tmpdir(), 'fourm-cached-tournament-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const snapshot = await savedTournamentSnapshot();
    const snapshotPath = join(directory, 'snapshot.json');
    const publicationPath = join(directory, 'publication.json');
    const snapshotFile = () => writeFile(snapshotPath, JSON.stringify(snapshot), { mode: 0o600 });
    await snapshotFile();
    return { directory, snapshot, snapshotFile, snapshotPath, publicationPath };
}

function response(snapshot, endpoint) {
    return snapshot.responses.find(row => new URL(row.url).pathname.endsWith('/' + endpoint));
}

test('a complete offline tournament snapshot produces the exact private manifest accepted by the archive importer', async t => {
    const { directory, snapshot, snapshotFile, snapshotPath, publicationPath } = await savedSnapshot(t);
    response(snapshot, 'getmatchessectionasync').payload.Matches[0].ShouldShowSchedule = false;
    snapshot.responses.push(structuredClone(snapshot.responses[0]));
    await snapshotFile();

    const inspection = run(prepare, snapshotPath);
    assert.equal(inspection.eventId, snapshot.eventId);
    assert.equal(inspection.capturedAt, '2026-10-11T10:30:00.000Z');
    assert.deepEqual(inspection.coverage.matches, { published_results: 3, scored: 2, explicitly_withheld_schedule: 1 });
    assert.equal(inspection.coverage.published_classes, 2);
    assert.equal(inspection.coverage.published_bracket_sections, 9);
    assert.equal(inspection.coverage.roster_teams, 4);
    assert.equal(inspection.coverage.points_status, 'verified');
    assert.ok(inspection.coverage.points_rows > 0);
    assert.deepEqual(await readdir(directory), ['snapshot.json']);

    const manifest = run(prepare, snapshotPath, publicationPath);
    assert.equal((await stat(publicationPath)).mode & 0o777, 0o600);
    const bytes = await readFile(publicationPath);
    assert.deepEqual(manifest, [{
        eventId: snapshot.eventId, providerId: snapshot.providerId, endDate: snapshot.endDate,
        file: publicationPath, fileSha256: sha256(bytes),
    }]);
    const publication = JSON.parse(bytes);
    assert.equal(publication.record.key, 'published-tournament:75314');
    assert.equal(publication.recordSha256, sha256(JSON.stringify(publication.record)));
    assert.equal(publication.source.cacheSnapshotSha256, sha256(await readFile(snapshotPath)));
    const withheld = publication.record.data.matches.find(match => match.Id === '112');
    assert.equal(withheld.ScheduleWithheld, true);
    assert.ok(!('Date' in withheld) && !('Court' in withheld));
    assert.doesNotMatch(bytes.toString(), /private-data-do-not-publish|Email|DoublesPaidSum/);

    const manifestPath = join(directory, 'manifest.json');
    const sqlOutput = join(directory, 'prepared.sql');
    await writeFile(manifestPath, JSON.stringify(manifest));
    const batch = run(reviewedBatch, manifestPath, sqlOutput);
    assert.equal(batch.reviewed[0].eventId, snapshot.eventId);
    assert.deepEqual(batch.reviewed[0].coverage, inspection.coverage);
    assert.match(await readFile(sqlOutput, 'utf8'), new RegExp(batch.batchSha256));
    assert.throws(() => run(prepare, snapshotPath, publicationPath), /EEXIST/);
    assert.deepEqual(await readFile(publicationPath), bytes);
});

test('missing, filtered, inconsistent or unpublished saved responses cannot build an archive', async t => {
    const { snapshot, snapshotFile, snapshotPath, publicationPath } = await savedSnapshot(t);
    const original = structuredClone(snapshot.responses);
    const cases = [
        ['missing finished standings', rows => rows.filter(row => row !== response(snapshot, 'getstandingsasync')),
            /Missing saved response for getstandingsasync/],
        ['missing even one draw', rows => rows.filter(row => row !== response(snapshot, 'getdrawsforstageandstrengthasync')),
            /Missing saved response for getdrawsforstageandstrengthasync/],
        ['missing roster', rows => rows.filter(row => row !== response(snapshot, 'getplayersforclassasync')),
            /Missing saved response for getplayersforclassasync/],
        ['partial class catalogue', rows => {
            response(snapshot, 'getclassesanddrawnamesasync').payload.pop();
            response(snapshot, 'getmatchessectionasync').payload.Matches = response(snapshot, 'getmatchessectionasync').payload.Matches
                .filter(match => match.TournamentClassId !== 23);
            return rows;
        }, /class catalogue differs from the finished tournament standings/],
        ['a private draw despite a public class', rows => {
            response(snapshot, 'getdrawsforstageandstrengthasync').payload[0].IsPrivate = true;
            return rows;
        }, /drawsforstageandstrengthasync.*contains private or unpublished data/],
        ['a private match despite a public match collection', rows => {
            response(snapshot, 'getmatchessectionasync').payload.Matches[0].MatchResult.IsPrivate = true;
            return rows;
        }, /matchessectionasync.*contains private or unpublished data/],
        ['old partial page', rows => {
            response(snapshot, 'getmatchessectionasync').payload.HasMore = true;
            return rows;
        }, /incomplete or inconsistent at getmatchessectionasync/],
        ['summary in place of match detail', rows => {
            response(snapshot, 'getmatchessectionasync').payload = { AreMatchesPublished: true, Summary: [] };
            return rows;
        }, /incomplete or inconsistent at getmatchessectionasync/],
        ['hidden publication', rows => {
            response(snapshot, 'getmatchessectionasync').payload.AreMatchesPublished = false;
            return rows;
        }, /not published or finished at getmatchessectionasync/],
        ['no proof of official points', rows => {
            for (const row of response(snapshot, 'getresultsasync').payload.Data) delete row.RankingPoint;
            return rows;
        }, /SAPA awards are incomplete/],
        ['one malformed active award even when other awards validate', rows => {
            response(snapshot, 'getresultsasync').payload.Data[0].RankingPoint.Points = 'unknown';
            return rows;
        }, /SAPA awards are incomplete/],
        ['private award even though the tournament result is published', rows => {
            response(snapshot, 'getresultsasync').payload.Data[0].RankingPoint.IsPrivate = true;
            return rows;
        }, /SAPA awards are incomplete/],
        ['incorrect finished tournament identity', rows => {
            response(snapshot, 'getstandingsasync').payload.TournamentId = '75315';
            return rows;
        }, /incomplete or inconsistent at getstandingsasync/],
        ['wrong roster division', rows => {
            response(snapshot, 'getplayersforclassasync').payload.TournamentClassId = '999';
            return rows;
        }, /roster does not verify every published division/],
        ['another exact provider tournament URL', rows => {
            const request = response(snapshot, 'getstandingsasync');
            request.url = request.url.replace('75314', '75315');
            return rows;
        }, /identifies another provider tournament/],
        ['external URL', rows => {
            rows[0].url = rows[0].url.replace('api.rankedin.com', 'api.rankedin.com.invalid');
            return rows;
        }, /outside the supported public tournament endpoints/],
        ['duplicate parameter', rows => {
            const request = response(snapshot, 'getstandingsasync');
            request.url += '&ID=75314';
            return rows;
        }, /invalid, duplicate or filtered/],
        ['filtered match section', rows => {
            const request = response(snapshot, 'getmatchessectionasync');
            request.url += '&tournamentClassId=21';
            return rows;
        }, /invalid, duplicate or filtered/],
        ['conflicting duplicate response', rows => [...rows, { ...rows[0], payload: { conflicting: true } }],
            /Conflicting saved responses/],
    ];

    for (const [label, change, reason] of cases) {
        snapshot.responses = structuredClone(original);
        snapshot.responses = change(snapshot.responses);
        await snapshotFile();
        assert.throws(() => run(prepare, snapshotPath, publicationPath), reason, label);
        await assert.rejects(stat(publicationPath), { code: 'ENOENT' }, label);
    }
});
