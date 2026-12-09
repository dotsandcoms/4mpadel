import { createRankedinSource, DAY, job, numericId, playerId, SourceIssue } from './rankedin-history-source.mjs';
import { playerTasks } from './rankedin-history-player.mjs';
import { tournamentTasks } from './rankedin-history-event.mjs';
import { leagueTasks } from './rankedin-history-league.mjs';

const handlers = { ...playerTasks, ...tournamentTasks, ...leagueTasks };
const playerMatchJobKinds = new Set(['player', 'player_matches']);

function unique(items, key) {
    return [...new Map(items.map(item => [key(item), item])).values()];
}

function scopedPlayerRecords(task, records, state) {
    if (state !== 'done') return [];
    const { player_id: providerId, internal_id: internalId } = task.args;
    const key = task.kind === 'player' ? providerId : `published-player-matches:${providerId}:${internalId}`;
    return records.filter(record => record.kind === 'player' && record.key === key);
}

export async function fetchArchivePage(task, source, { playerMatchesOnly = false } = {}) {
    if (!Object.hasOwn(handlers, task.kind)) throw new Error('Unknown archive job type');
    if (playerMatchesOnly && !playerMatchJobKinds.has(task.kind)) throw new Error('Unexpected job in the player match archive scope.');
    const result = await handlers[task.kind](task, source);
    const issue = task.cursor?.issue ?? result.issue;
    const gap = issue && result.state === 'done';
    const jobs = playerMatchesOnly ? result.jobs.filter(job => playerMatchJobKinds.has(job.kind)) : result.jobs;
    return {
        ...result,
        state: gap ? 'gap' : result.state,
        cursor: result.cursor ? { ...result.cursor, issue } : {},
        issue,
        records: unique(result.records, r => r.kind + ':' + r.key),
        jobs: unique(jobs, j => j.key),
    };
}

function recovery(task, error) {
    const cursor = task.cursor ?? {};
    if (!(error instanceof SourceIssue)) throw error;
    if (error.code === 'rate_limited') {
        return { state: 'retry', nextSeconds: Math.min(error.retryAfter, 7 * DAY), cursor, issue: error.code };
    }
    if (error.code === 'batch_deadline') return { state: 'page', nextSeconds: 0, cursor };
    if (error.permanent || task.attempts >= 4) return { state: 'gap', nextSeconds: 7 * DAY, issue: error.code };
    return { state: 'retry', nextSeconds: 60 * 2 ** task.attempts, cursor, issue: error.code };
}

function count(map, key, by = 1) {
    map[key] = (map[key] ?? 0) + by;
}

export function pilotTargets(input = '') {
    const values = input.split(',').map(value => value.trim()).filter(Boolean);
    if (values.length > 25) throw new Error('Choose at most 25 pilot targets.');
    return unique(values.map(value => {
        const player = playerId(value);
        if (player) return job('player', player, { player_id: player });
        const [kind, id, extra] = value.split(':');
        if (extra !== undefined || !['tournament', 'teamleague', 'clubleague'].includes(kind) || !numericId(id)) {
            throw new Error('Pilot targets must be Rankedin player IDs or event type and ID pairs.');
        }
        return job(kind, id, { event_id: id, event_key: kind + ':' + id });
    }), target => target.key);
}

function playerMatchTargets(targets) {
    if (targets.some(target => target.kind !== 'player' || !playerId(target.args.player_id))) {
        throw new Error('Player match backfill accepts only exact RankedIn player IDs.');
    }
    return targets.length ? targets.map(target => target.args.player_id) : null;
}

function countVerifiedMatchHistories(report, records) {
    report.verified_player_histories += records.filter(record =>
        record.kind === 'player' && record.key.startsWith('published-player-matches:')).length;
}

export async function previewArchive(database, targets, options = {}) {
    const { playerMatchesOnly = false } = options;
    const selectedPlayerIds = playerMatchesOnly ? playerMatchTargets(targets) : null;
    if (playerMatchesOnly && !selectedPlayerIds) {
        throw new Error('Choose at least one RankedIn player ID for a player match dry run.');
    }
    const source = options.source ?? createRankedinSource(options);
    const queue = [...targets];
    const known = new Set(queue.map(task => task.key));
    const report = { dry_run: true, pages: 0, found: {}, issues: {} };
    if (playerMatchesOnly) Object.assign(report, { scope: 'player_matches', verified_player_histories: 0 });
    while (queue.length && report.pages < 60) {
        const task = queue.shift();
        let result;
        try {
            result = await fetchArchivePage(task, source, { playerMatchesOnly });
        } catch (error) {
            result = recovery({ ...task, attempts: 0 }, error);
        }
        report.pages++;
        for (const record of result.records ?? []) count(report.found, record.kind);
        if (playerMatchesOnly) countVerifiedMatchHistories(report, result.records ?? []);
        if (result.issue) count(report.issues, result.issue);
        if (result.issue === 'rate_limited' || result.nextSeconds === 0 && !result.cursor?.skip) break;
        if (result.state === 'page') queue.push({ ...task, cursor: result.cursor });
        for (const next of result.jobs ?? []) {
            if (known.has(next.key)) continue;
            known.add(next.key);
            queue.push(next);
        }
    }
    report.unchecked_preview_jobs = queue.length;
    if (playerMatchesOnly) {
        report.selected_player_histories = selectedPlayerIds.length;
        report.coverage_passed = report.verified_player_histories === selectedPlayerIds.length;
    }
    if (database) report.archive = await database.status();
    return report;
}

export async function syncArchive(database, { targets = [], deadline = Date.now() + 480000,
    source = createRankedinSource({ deadline }), maxPages = 600, playerMatchesOnly = false } = {}) {
    const selectedPlayerIds = playerMatchesOnly ? playerMatchTargets(targets) : null;
    const links = playerMatchesOnly
        ? await database.seedPlayerMatches(selectedPlayerIds) : await database.seed(targets.length === 0, targets);
    const report = { links, pages: 0, saved: {}, issues: {} };
    if (playerMatchesOnly) Object.assign(report, { scope: 'player_matches', verified_player_histories: 0 });
    while (report.pages < maxPages && Date.now() < deadline - 20000) {
        const task = playerMatchesOnly ? await database.claimPlayerMatches(selectedPlayerIds) : await database.claim();
        if (!task) break;
        let result;
        try {
            result = await fetchArchivePage(task, source, { playerMatchesOnly });
        } catch (error) {
            result = recovery(task, error);
        }
        if (playerMatchesOnly && result.records) {
            result = { ...result, records: scopedPlayerRecords(task, result.records, result.state) };
        }
        const saved = await database.finish(task, result);
        if (!saved) throw new Error('Archive job lease expired before the page could be saved.');
        report.pages++;
        if (playerMatchesOnly) countVerifiedMatchHistories(report, result.records ?? []);
        for (const record of result.records ?? []) count(report.saved, record.kind);
        if (result.issue) count(report.issues, result.issue);
        if (result.issue === 'rate_limited' || result.nextSeconds === 0 && !result.cursor?.skip) break;
    }
    report.archive = await database.status();
    return report;
}
