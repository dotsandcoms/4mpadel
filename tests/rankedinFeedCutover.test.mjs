import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const entries = {
    'syncRankedinRankings.js': ['--main-only'],
    'scrapePlayerInfo.js': ['--shard-index', '2', '--shard-count', '3', '--player', 'Fictional'],
    'syncPlayerMatches.js': [],
    'repairAllPlayerRankings.js': ['--only-bad', '--limit', '1', '--rankedin-id', 'R999999999', '--dry-run'],
};

const workflows = {
    'sync_rankings_interday.yml': { sync_rankings: 'node scripts/syncRankedinRankings.js' },
    'scrape_player_info.yml': {
        'rankings-sync': 'node scripts/syncRankedinRankings.js',
        scrape: 'node scripts/scrapePlayerInfo.js --shard-index ${{ matrix.shard }} --shard-count 3',
    },
    'sync-player-matches.yml': { 'sync-player-matches': 'node scripts/syncPlayerMatches.js' },
    'repair_player_rankings.yml': { repair: 'node scripts/repairAllPlayerRankings.js' },
};

function readWorkflow(name) {
    return readFileSync(new URL('../.github/workflows/' + name, import.meta.url), 'utf8');
}

test('all scheduled and manually dispatched legacy feed jobs check the same switch before starting', () => {
    for (const [filename, expectedJobs] of Object.entries(workflows)) {
        const workflow = readWorkflow(filename);
        assert.match(workflow, /^ {2}schedule:/m);
        assert.match(workflow, /^ {2}workflow_dispatch:/m);
        const jobSection = workflow.split('\njobs:\n')[1];
        const jobs = [...jobSection.matchAll(/^ {2}([\w-]+):\n/gm)];
        assert.deepEqual(jobs.map(match => match[1]), Object.keys(expectedJobs));
        for (const [index, job] of jobs.entries()) {
            const body = jobSection.slice(job.index + job[0].length, jobs[index + 1]?.index);
            assert.match(body, /^ {4}if: \$\{\{ vars\.FOURM_ONLY_RANKEDIN_FEEDS != 'true' \}\}/);
            assert.match(body, /^ {10}FOURM_ONLY_RANKEDIN_FEEDS: \$\{\{ vars\.FOURM_ONLY_RANKEDIN_FEEDS \}\}$/m);
            assert(body.split('\n').includes('        run: ' + expectedJobs[job[1]]));
            if (job[1] === 'scrape') {
                assert.match(body, /^ {4}needs: rankings-sync$/m);
                assert.match(body, /^ {8}shard: \[0, 1, 2\]$/m);
            }
        }
    }
});

test('the reviewed archive retains its independent scheduled opt-in and manual entry point', () => {
    const archive = readWorkflow('rankedin-history-sync.yml');
    assert.match(archive, /^ {2}workflow_dispatch:$/m);
    assert.match(archive, /^ {4}if: github\.event_name == 'workflow_dispatch' \|\| vars\.RANKEDIN_HISTORY_ENABLED == 'true'$/m);
    assert.match(archive, /^ {8}run: node scripts\/syncRankedinHistory\.mjs$/m);
    assert.doesNotMatch(archive, /FOURM_ONLY_RANKEDIN_FEEDS/);
});

const fixtureNetwork = `
const repair = process.argv[1]?.endsWith('/repairAllPlayerRankings.js');
if (repair) {
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => realSetTimeout(callback, delay === 200 ? 0 : delay, ...args);
}
globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.origin !== 'https://api.rankedin.com') throw new Error('Unexpected fixture URL');
    const ageGroup = url.searchParams.get('ageGroup');
    console.log('Provider fixture:', url.pathname, ageGroup || '');
    if (url.pathname === '/v1/Ranking/GetRankingsAsync' && (repair || ['82', '83'].includes(ageGroup))) {
        return Response.json({ Payload: [] });
    }
    if (url.pathname === '/v1/player/getlayoutinfoasync') return Response.json({ AnonymousToken: 'fixture' });
    throw new Error('Unexpected provider fixture request');
};
`;

const fixturePackages = {
    dotenv: `
        import { existsSync, readFileSync } from 'node:fs';
        export function config({ path }) {
            console.log('Loaded fixture dotenv');
            if (existsSync(path)) {
                process.env.FOURM_ONLY_RANKEDIN_FEEDS ??= readFileSync(path, 'utf8').trim().split('=')[1];
            }
        }
    `,
    '@supabase/supabase-js': `
        export function createClient(url) {
            if (url !== 'https://feed.fixture.invalid') throw new Error('Unexpected fixture database');
            console.log('Created fixture database client');
            return { from(table) { return {
                select() { return this; }, eq() { return this; }, not() { return this; }, order() { return this; },
                async range() { console.log('Fixture database read:', table); return { data: [] }; },
                async upsert() { console.log('Fixture database write:', table); return {}; },
            }; } };
        }
    `,
    puppeteer: `
        export default { async launch() {
            console.log('Launched fixture browser');
            return { async newPage() { return { async close() {} }; }, async close() {} };
        } };
    `,
    ws: 'export default class FixtureWebSocket {}',
};

function makeFixture(t, withDependencies) {
    const root = mkdtempSync(join(tmpdir(), 'fourm-rankedin-feed-test-'));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    for (const relative of ['scripts/lib', 'src/utils', ...Object.keys(entries).map(entry => 'scripts/' + entry)]) {
        mkdirSync(dirname(join(root, relative)), { recursive: true });
        cpSync(new URL('../' + relative, import.meta.url), join(root, relative), { recursive: true });
    }
    if (withDependencies) {
        for (const [name, source] of Object.entries(fixturePackages)) {
            const dependency = join(root, 'node_modules', name);
            mkdirSync(dependency, { recursive: true });
            writeFileSync(join(dependency, 'package.json'), '{"type":"module","exports":"./index.js"}');
            writeFileSync(join(dependency, 'index.js'), source);
        }
    }
    return root;
}

function runFixture(root, entry, env, extra = []) {
    const preload = 'data:text/javascript;base64,' + Buffer.from(fixtureNetwork).toString('base64');
    const result = spawnSync(process.execPath, [
        '--import', preload, join(root, 'scripts', entry), ...entries[entry], ...extra,
    ], { cwd: tmpdir(), env, encoding: 'utf8', timeout: 5_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result;
}

const fakeCredentials = {
    VITE_SUPABASE_URL: 'https://feed.fixture.invalid',
    VITE_SUPABASE_SERVICE_ROLE_KEY: 'fictional-feeds-key',
};
const stoppedMessage = 'Legacy RankedIn ranking and player feeds are disabled in 4M-only mode.';

test('every entry point stops before packages or credentials even with arguments', t => {
    const root = makeFixture(t, false);
    for (const entry of Object.keys(entries)) {
        const result = runFixture(root, entry, { FOURM_ONLY_RANKEDIN_FEEDS: 'TRUE' }, ['--help']);
        assert.equal(result.stdout.trim(), stoppedMessage);
        assert.equal(result.stderr, '');
    }
});

test('exported or local cutover flags stop all feed work, including provider and database calls', t => {
    const root = makeFixture(t, true);
    for (const entry of Object.keys(entries)) {
        const result = runFixture(root, entry, { ...fakeCredentials, FOURM_ONLY_RANKEDIN_FEEDS: 'true' });
        assert.equal(result.stdout.trim(), stoppedMessage);
        assert.equal(result.stderr, '');
    }
    writeFileSync(join(root, '.env'), 'FOURM_ONLY_RANKEDIN_FEEDS=true\n');
    for (const entry of Object.keys(entries)) {
        const result = runFixture(root, entry, fakeCredentials);
        assert.deepEqual(result.stdout.trim().split('\n'), ['Loaded fixture dotenv', stoppedMessage]);
        assert.equal(result.stderr, '');
    }
});

test('unset and false flags keep the existing ranking, profile, match, and repair commands available', t => {
    const root = makeFixture(t, true);
    for (const env of [fakeCredentials, { ...fakeCredentials, FOURM_ONLY_RANKEDIN_FEEDS: 'false' }]) {
        const ranking = runFixture(root, 'syncRankedinRankings.js', env).stdout;
        assert.match(ranking, /Starting Rankedin Sync: SAPA Men-Main \+ Women-Main only/);
        assert.deepEqual(ranking.match(/^Provider fixture: \S+ \d+$/gm), [
            'Provider fixture: /v1/Ranking/GetRankingsAsync 82',
            'Provider fixture: /v1/Ranking/GetRankingsAsync 83',
        ]);
        assert.equal((ranking.match(/^Fixture database write: rankedin_cache$/gm) || []).length, 2);

        const profile = runFixture(root, 'scrapePlayerInfo.js', env).stdout;
        assert.match(profile, /^Fixture database read: players$/m);
        assert.match(profile, /^Launched fixture browser$/m);
        assert.match(profile, /^Done\.$/m);

        const matches = runFixture(root, 'syncPlayerMatches.js', env).stdout;
        assert.match(matches, /^Fixture database read: calendar$/m);
        assert.match(matches, /^Provider fixture: \/v1\/player\/getlayoutinfoasync/m);
        assert.match(matches, /^Synchronization complete!$/m);

        const repaired = runFixture(root, 'repairAllPlayerRankings.js', env).stdout;
        assert.match(repaired, /^Downloading Rankedin category lists/m);
        assert.match(repaired, /Provider fixture: \/v1\/Ranking\/GetRankingsAsync 82/);
        assert.match(repaired, /^Fixture database read: players$/m);
        assert.match(repaired, /^Repairing 0 players/m);
        assert.doesNotMatch(repaired, /Fixture database write:/);
    }
});
