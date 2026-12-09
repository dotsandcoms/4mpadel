import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pilotTargets, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';
import { loadPlayerHistoryReview, queueReviewedPlayerHistory } from '../src/pages/admin-preview/playerHistoryReview.js';

const database = 'fourm_queue_reviewed_player_history_test';
const host = process.env.PGHOST;
assert(host && (host.startsWith('/') && !host.includes(',') || ['127.0.0.1', '::1'].includes(host))
    && !process.env.PGHOSTADDR && !process.env.PGSERVICE && !process.env.PGSERVICEFILE,
'Use an explicit local PostgreSQL socket or loopback.');
const player = '9007199254740995';
const provider = 'R000000113';
const workerIdentity = '113';
const platform = '10000000-0000-4000-8000-000000000001';

function sql(input, variables = {}) {
    const values = Object.entries(variables).flatMap(([name, value]) =>
        ['-v', name + '=' + (typeof value === 'string' ? value : JSON.stringify(value))]);
    return execFileSync('psql', ['-X', '-qAt', '--no-password', '-v', 'ON_ERROR_STOP=1', '-h', host, '-d', database, ...values], {
        input, encoding: 'utf8',
    }).trim();
}

function readSql(role, statement, variables) {
    return JSON.parse(sql([
        'begin;', 'set local role ' + role + ';',
        "set local fixture.email='platform@fixture.invalid';",
        "set local fixture.session='fixture-platform-session';",
        statement, 'commit;',
    ].join('\n') + '\n', variables));
}

// This runner only extends the fictional disposable queue fixture.
sql(String.raw`
do $$ begin
  if current_database()<>'fourm_queue_reviewed_player_history_test'
    or not exists(select from public.players where id=1 and name='Profile pending' and rankedin_id=' r000000101 ')
    or not exists(select from pg_extension where extname='dblink') then
    raise exception 'Use the isolated Admin history queue fixture.';
  end if;
end $$;
-- The queue fixture already proved that this cooldown blocks every worker.
-- Wait for its expiry in fixture time before starting a second, exact-player replay.
update private.rankedin_history_jobs set next_attempt_at=now()-interval '1 second'
where job_key='player_matches:R000000103:43' and issue='rate_limited';
insert into public.players values
  (9007199254740995,'Admin history pipeline fixture',true,'player','R000000113',true);
`);

const client = {
    auth: { getUser: async () => ({ data: { user: { id: platform, email: 'platform@fixture.invalid' } } }) },
    async rpc(name, args) {
        if (name === 'account_is_active' || name === 'is_super_admin') return { data: true };
        if (name === 'admin_preview_rankedin_player_history') return {
            data: readSql('authenticated', "select public.admin_preview_rankedin_player_history(:'p_search',null,:p_page,:p_page_size);", args),
        };
        if (name === 'request_admin_player_history_capture') return {
            data: readSql('authenticated',
                "select public.request_admin_player_history_capture(:'p_player',:'p_expected_provider_id',:'p_review_token');", args),
        };
        throw new Error('Unexpected Admin RPC ' + name);
    },
};
const refresh = () => loadPlayerHistoryReview({ client, search: player, status: '', page: 1 });
const before = await refresh();
assert.equal(before.rows.length, 1);
assert.equal(before.rows[0].playerId, player);
assert.equal(before.rows[0].captureStage, 'profile');
assert.equal(before.rows[0].status, 'unavailable');
assert.equal(await queueReviewedPlayerHistory({ client, row: before.rows[0], expectedUserId: platform,
    scopeId: 'all', isCurrent: () => true }), 'queued');
assert.equal((await refresh()).rows[0].captureStatus, 'queued');

const source = {
    async get(route, params) {
        assert.equal(route, 'player/playerprofileinfoasync');
        assert.equal(params.rankedinId, provider);
        return { Id: workerIdentity, Header: { RankedinId: provider },
            Statistics: { CareerWinLossDoubles: '1-0', CareerWinLossSingles: '0-0' } };
    },
    async playerMatches(params) {
        assert.equal(params.playerid, workerIdentity);
        assert.equal(params.takehistory, true);
        assert.equal(params.skip, 0);
        return { TotalCount: 1, HasMore: false, Payload: [{
            MatchId: 507, Info: { EventName: 'Verified fixture Open', Date: '08/06/2025 09:00',
                Challenger: { Name: 'Fixture Player', RankedinId: provider, IsWinner: true },
                Challenged: { Name: 'Fixture Opponent', IsWinner: false } },
            Score: { Score: [{ Score1: 6, Score2: 3 }] },
        }] };
    },
};

const role = 'service_role';
const worker = {
    seedPlayerMatches: ids => readSql(role, "select public.rankedin_history_seed_player_matches(array[:'provider']);", { provider: ids[0] }),
    claimPlayerMatches: ids => readSql(role, "select coalesce(public.rankedin_history_claim_player_matches(array[:'provider']),'null');", { provider: ids[0] }),
    finish: (task, page) => readSql(role, [
        'select to_jsonb(public.rankedin_history_finish(',
        "  :'key',:'lease',:'state',:seconds,:'cursor',null,:'records',:'jobs'));",
    ].join('\n'), { key: task.key, lease: task.lease_id, state: page.state, seconds: page.nextSeconds,
        cursor: page.cursor, records: page.records, jobs: page.jobs }),
    status: () => readSql(role, 'select public.rankedin_history_status();'),
};
const report = await syncArchive(worker, { targets: pilotTargets(provider), playerMatchesOnly: true, source });
assert.deepEqual(report.links, { eligible: 1, profilesQueued: 0, matchesQueued: 0 });
assert.equal(report.verified_player_histories, 1);
assert.equal(report.pages, 2);

const receipt = readSql('anon', "select public.get_public_player_rankedin_match_history(:'player',:'provider');", { player, provider });
assert.equal(receipt.playerId, player);
assert.equal(receipt.coverage, 'complete-provider-feed');
assert.deepEqual(receipt.matches.map(match => [match.Info.EventName, match.Score.Score]),
    [['Verified fixture Open', [{ Score1: 6, Score2: 3 }]]]);
assert.deepEqual(receipt.career, { played: 1, wins: 1, losses: 0 });
const after = (await refresh()).rows[0];
assert.equal(after.status, 'verified');
assert.equal(after.verifiedMatches, 1);
assert.equal(after.captureStatus, 'complete');
console.log('Admin review, scoped worker, signed-out archive and verified Admin readback passed.');
