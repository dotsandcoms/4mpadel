import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { captureTournamentPublication } from './lib/rankedin-history-publication.mjs';

// Usage: node scripts/prepare-cached-tournament-archive.mjs snapshot.json [publication.json]
// The private snapshot contains eventId, providerId, endDate, capturedAt and responses [{ url, payload }].
// With an output path, stdout is the one-event manifest accepted by prepare-reviewed-tournament-archive-batch.mjs.
const origin = 'https://api.rankedin.com';
const readerEndpoints = new Map([
    ['getstandingsasync', { required: ['id'], eventKey: 'id' }],
    ['getclassesanddrawnamesasync', { required: ['tournamentid'], eventKey: 'tournamentid' }],
    ['getdrawsforstageandstrengthasync', { required: ['drawstage', 'drawstrength', 'isreadonly', 'language', 'tournamentclassid'] }],
    ['getresultsasync', { required: ['classid', 'language', 'rankingid', 'tournamentid'], eventKey: 'tournamentid' }],
    ['getmatchessectionasync', { required: ['id', 'isreadonly', 'languagecode'], eventKey: 'id' }],
    ['getplayerstabasync', { required: ['id', 'language'], eventKey: 'id' }],
    ['getplayersforclassasync', { required: ['language', 'tournamentclassid', 'tournamentid'], eventKey: 'tournamentid' }],
]);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const exactId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    && BigInt(value) <= 9223372036854775807n;
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' });
const matchesDate = /^([1-9]\d{3}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function isDate(value) {
    if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function expectedParameter(key, value) {
    if (['id', 'classid', 'tournamentclassid', 'tournamentid'].includes(key)) return exactId(value);
    if (['drawstage', 'drawstrength', 'rankingid'].includes(key)) {
        return value === '0' || exactId(value);
    }
    if (key === 'isreadonly') return value.toLowerCase() === 'true';
    return value.toLowerCase() === 'en';
}

function requestKey(url, providerId, description) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error(description + ' needs an absolute RankedIn API URL.'); }
    const name = /^\/v1\/tournament\/([a-z]+)\/?$/i.exec(parsed.pathname)?.[1]?.toLowerCase();
    const endpoint = readerEndpoints.get(name);
    if (parsed.origin !== origin || parsed.hash || parsed.username || parsed.password || !endpoint) {
        throw new Error(description + ' is outside the supported public tournament endpoints.');
    }
    const params = new Map();
    for (const [key, raw] of parsed.searchParams) {
        const id = key.toLowerCase();
        if (params.has(id) || !endpoint.required.includes(id) || !expectedParameter(id, raw)) {
            throw new Error(description + ' has invalid, duplicate or filtered tournament request parameters.');
        }
        params.set(id, raw.toLowerCase());
    }
    if (endpoint.required.some(key => !params.has(key))) throw new Error(description + ' is missing a request parameter.');
    if (endpoint.eventKey && params.get(endpoint.eventKey) !== providerId) {
        throw new Error(description + ' identifies another provider tournament.');
    }
    return name + '?' + new URLSearchParams(endpoint.required.map(key => [key, params.get(key)]));
}

const hasPrivateFlag = row => row?.IsPublished === false || row?.IsVisible === false || row?.IsHidden === true
    || row?.IsPrivate === true;
const withheld = row => hasPrivateFlag(row) || row?.ShowResult === false;

function containsPrivateData(data) {
    return data !== null && typeof data === 'object'
        && (hasPrivateFlag(data) || Object.values(data).some(containsPrivateData));
}

function offlineSource(snapshot) {
    const stored = new Map();
    const evidence = { sapaResults: new Map(), problem: null };
    const missing = new Set();
    let lastRequest = null;
    snapshot.responses.forEach((response, index) => {
        const description = 'Saved response ' + (index + 1);
        if (typeof response?.url !== 'string' || response.payload === null || typeof response.payload !== 'object') {
            throw new Error(description + ' needs a URL and a JSON payload.');
        }
        const key = requestKey(response.url, snapshot.providerId, description);
        const digest = sha256(JSON.stringify(response.payload));
        const previous = stored.get(key);
        if (previous && previous.digest !== digest) {
            throw new Error('Conflicting saved responses for ' + key + '.');
        }
        if (!previous) stored.set(key, { payload: response.payload, digest });
    });
    return {
        missing,
        evidence,
        lastRequest: () => lastRequest,
        async get(route, args) {
            const url = new URL('/v1/' + route, origin);
            url.search = new URLSearchParams(args);
            lastRequest = requestKey(url, snapshot.providerId, 'The publication validator request');
            const saved = stored.get(lastRequest);
            if (saved) {
                const { payload } = saved;
                if (route === 'tournament/GetStandingsAsync') evidence.standings = payload;
                if (route === 'tournament/GetClassesAndDrawNamesAsync/') evidence.classes = payload;
                if (route === 'tournament/GetResultsAsync' && args.rankingId === '15809') {
                    evidence.sapaResults.set(args.classId, payload);
                }
                if (hasPrivateFlag(payload)
                    || (route === 'tournament/GetDrawsForStageAndStrengthAsync' && containsPrivateData(payload))
                    || (route === 'tournament/GetMatchesSectionAsync' && Array.isArray(payload.Matches)
                        && payload.Matches.some(match => match?.ShowResult !== false && containsPrivateData(match)))) {
                    evidence.problem = new Error('Saved response ' + lastRequest + ' contains private or unpublished data.');
                    throw evidence.problem;
                }
                return payload;
            }
            missing.add(lastRequest);
            throw new Error('Missing saved response for ' + lastRequest + '.');
        },
    };
}

function snapshotMetadata(snapshot) {
    if (!exactId(snapshot?.eventId) || !exactId(snapshot?.providerId) || !isDate(snapshot?.endDate)) {
        throw new Error('Supply exact Calendar and RankedIn IDs and the reviewed Calendar end date.');
    }
    const parts = typeof snapshot.capturedAt === 'string' && matchesDate.exec(snapshot.capturedAt);
    const captured = parts && new Date(snapshot.capturedAt);
    if (!parts || !isDate(parts[1]) || !Number.isFinite(+captured) || +captured > Date.now()
        || snapshot.endDate > calendar.format(captured)) {
        throw new Error('Supply the saved capture timestamp on or after the Calendar end date, with its time zone.');
    }
    if (!Array.isArray(snapshot.responses) || !snapshot.responses.length) {
        throw new Error('Supply the saved tournament API responses in the snapshot.');
    }
    return captured.toISOString();
}

function completeClassCatalogue({ standings, classes }) {
    const known = new Set(standings.Classes.map(division => String(division.Id)));
    return classes.length === known.size && classes.every(division => known.has(String(division.Id)));
}

function completeSapaAwards(data, sapaResults) {
    if (data.pointsStatus === 'no-sapa') return true;
    if (data.pointsStatus !== 'verified' || sapaResults.size !== data.classes.length) return false;
    return data.classes.every((division, index) => {
        const raw = sapaResults.get(division.Id)?.Data;
        if (!Array.isArray(raw)) return false;
        const eligible = raw.filter(row => !withheld(row) && String(row.RankingPoint?.RankingId) === '15809'
            && row.RankingPoint.IsActive !== false);
        return eligible.every(row => row.RankingPoint.IsActive === true && !withheld(row.RankingPoint))
            && eligible.length === data.points?.divisions[index]?.rows.length;
    });
}

function publicationCoverage(record) {
    const { providerId, classes, draws, matches, roster, pointsStatus, points } = record.data;
    return {
        provider_id: providerId,
        published_classes: classes.length,
        published_bracket_sections: draws.reduce((count, draw) => count + draw.payload.length, 0),
        matches: {
            published_results: matches.length,
            scored: matches.filter(match => match.MatchResult?.IsPlayed === true && match.MatchResult.Score).length,
            explicitly_withheld_schedule: matches.filter(match => match.ScheduleWithheld === true).length,
        },
        roster_teams: roster.reduce((sum, division) => sum + division.teams.length, 0),
        points_status: pointsStatus,
        points_rows: points?.divisions.reduce((sum, division) => sum + division.rows.length, 0) ?? 0,
    };
}

async function run([snapshotPath, outputPath, ...extra]) {
    if (!snapshotPath || extra.length) throw new Error('Supply an offline snapshot and an optional new publication file.');
    const bytes = await readFile(snapshotPath);
    const snapshot = JSON.parse(bytes.toString('utf8'));
    const capturedAt = snapshotMetadata(snapshot);
    const cache = offlineSource(snapshot);
    let result;
    try {
        result = await captureTournamentPublication({ args: { event_id: snapshot.providerId } }, cache);
    } catch (error) {
        if (cache.missing.size || cache.evidence.problem) throw error;
        const issue = error.code === 'historical_publication_unavailable' ? 'is not published or finished' : 'is incomplete or inconsistent';
        throw new Error('The saved tournament ' + issue + ' at ' + (cache.lastRequest() ?? 'its source identity') + '.');
    }
    const record = result.records[0];
    if (result.state !== 'done' || result.issue || result.records.length !== 1
        || record?.key !== 'published-tournament:' + snapshot.providerId || record.data.providerId !== snapshot.providerId) {
        throw new Error('The saved responses did not produce an exact tournament publication.');
    }
    if (!completeClassCatalogue(cache.evidence)) {
        throw new Error('The saved class catalogue differs from the finished tournament standings.');
    }
    if (record.data.rosterStatus !== 'verified') {
        throw new Error('The saved roster does not verify every published division.');
    }
    if (!completeSapaAwards(record.data, cache.evidence.sapaResults)) {
        throw new Error('The saved SAPA awards are incomplete. Supply the verified results for every published division.');
    }

    record.data.capturedAt = capturedAt;
    const coverage = publicationCoverage(record);
    if (!outputPath) {
        console.log(JSON.stringify({ eventId: snapshot.eventId, capturedAt, coverage }, null, 2));
        return;
    }
    const publication = {
        format: '4m-rankedin-tournament-publication',
        version: 1,
        source: { provider: 'RankedIn', tournamentId: snapshot.providerId, capturedAt, cacheSnapshotSha256: sha256(bytes) },
        coverage,
        record,
        recordSha256: sha256(JSON.stringify(record)),
    };
    const printable = JSON.stringify(publication, null, 2) + '\n';
    const file = resolve(outputPath);
    await writeFile(file, printable, { flag: 'wx', mode: 0o600 });
    const { eventId, providerId, endDate } = snapshot;
    console.log(JSON.stringify([{ eventId, providerId, endDate, file, fileSha256: sha256(printable) }], null, 2));
}

run(process.argv.slice(2)).catch(error => {
    if (error instanceof SyntaxError) {
        console.error('The saved tournament snapshot is not valid JSON.');
    } else {
        console.error(error.message);
    }
    process.exitCode = 1;
});
