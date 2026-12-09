import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readArchivedPlayerParticipation } from '../mobile/src/lib/player-participation-archive.ts';
import { pilotTargets, previewArchive, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';
import { loadPlayerParticipationArchive, queueReviewedPlayerParticipation } from '../src/pages/admin-preview/playerHistoryReview.js';

const database = 'fourm_queue_reviewed_player_participation_test';
const host = process.env.PGHOST;
assert(host && (/^\/[^,]+$/.test(host) || ['127.0.0.1', '::1'].includes(host))
    && !process.env.PGHOSTADDR && !process.env.PGSERVICE && !process.env.PGSERVICEFILE,
'Use an explicit local PostgreSQL socket or loopback.');
const playerId = '9007199254740995';
const rankedinId = 'R000000135';
const providerPlayerId = '9007199254740993';
const platform = '10000000-0000-4000-8000-000000000001';
const selection = [rankedinId];
const archiveKey = 'published-player-participation:' + rankedinId + ':' + providerPlayerId;

function sql(input, variables = {}) {
    const values = Object.entries(variables).flatMap(([name, value]) =>
        ['-v', name + '=' + (typeof value === 'string' ? value : JSON.stringify(value))]);
    return execFileSync('psql', ['-X', '-qAt', '--no-password', '-v', 'ON_ERROR_STOP=1', '-h', host, '-d', database, ...values],
        { input, encoding: 'utf8' }).trim();
}

function rpc(role, statement, variables) {
    return JSON.parse(sql(['begin;', 'set local role ' + role + ';',
        "set local fixture.email='platform@fixture.invalid';", "set local fixture.session='fixture-platform-session';",
        statement, 'commit;', ''].join('\n'), variables));
}

// The existing queue fixture verifies failures and concurrent watches. Extend
// that database with a different, fictional player for one complete UI-to-read replay.
sql(String.raw`
do $$ begin
  if current_database()<>'fourm_queue_reviewed_player_participation_test'
    or not exists(select from public.players where id=12 and name='Isolated scoped participation fixture' and rankedin_id='R000000128')
    or not exists(select from pg_extension where extname='dblink')
    or to_regclass('private.event_competition_handovers') is not null
    or to_regprocedure('private.admin_migration_event_link(text,text,boolean,boolean)') is not null then
    raise exception 'Use the isolated Past Events queue fixture.';
  end if;
end $$;
insert into public.players values
  (9007199254740995,'Past Events pipeline fixture',true,'player','R000000135',true);
insert into public.calendar(id,rankedin_id,rankedin_url,start_date,end_date,is_visible,event_status,registration_access,sanction_status,is_league,is_quick_event)
values (187,'551','/en/tournament/551/fixture','2025-01-01','2025-01-02',true,'completed','public','approved',false,false),
  (188,'552',null,'2025-01-01','2025-01-02',false,'completed','public','approved',false,false);
`);

const client = {
    auth: { getUser: async () => ({ data: { user: { id: platform, email: 'platform@fixture.invalid' } } }) },
    async rpc(name, args) {
        if (name === 'account_is_active' || name === 'is_super_admin') return { data: true };
        if (name === 'review_admin_player_participation_capture') return {
            data: rpc('authenticated',
                "select public.review_admin_player_participation_capture(:'p_player',:'p_expected_provider_id');", args),
        };
        if (name === 'request_admin_player_participation_capture') return {
            data: rpc('authenticated',
                "select public.request_admin_player_participation_capture(:'p_player',:'p_expected_provider_id',:'p_review_token');", args),
        };
        throw new Error('Unexpected Admin RPC ' + name);
    },
};
const refresh = () => loadPlayerParticipationArchive({ client, playerId, rankedinId, signal: new AbortController().signal });
const queue = capture => queueReviewedPlayerParticipation({ client, row: { playerId, rankedinId }, capture, expectedUserId: platform,
    scopeId: 'all', isCurrent: () => true });
const getPublic = () => rpc('anon',
    "select coalesce(public.get_public_player_rankedin_participation(:'playerId',:'rankedinId'),'null');", { playerId, rankedinId });
const recordSnapshot = () => JSON.parse(sql(
    "select jsonb_build_array(to_jsonb(r),r.xmin::text) from private.rankedin_history_records r where kind='player' and record_key=:'archiveKey';\n",
    { archiveKey }));
const unrelated = () => JSON.parse(sql([
    "select jsonb_build_object('records', (select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.kind,r.record_key)",
    "  from private.rankedin_history_records r where r.record_key not in (:'archiveKey',:'rankedinId')),",
    " 'jobs', (select jsonb_agg(jsonb_build_array(to_jsonb(j),j.xmin::text) order by j.job_key) from private.rankedin_history_jobs j",
    "   where j.job_key not in ('player:'||:'rankedinId','participation:'||:'rankedinId'||':'||:'providerPlayerId')));",
].join('\n') + '\n', { archiveKey, rankedinId, providerPlayerId }));
const prior = unrelated();
const before = await refresh();
assert.equal(before.capture.stage, 'profile');
assert.equal(before.capture.captureStatus, 'idle');
assert.equal(before.coverage, null);
assert.equal(await queue(before.capture), 'queued');
assert.equal((await refresh()).capture.captureStatus, 'queued');
assert.equal(getPublic(), null);

const role = 'service_role';
const worker = {
    playerParticipationStatus: ids => rpc(role, "select public.rankedin_history_player_participation_status(array[:'provider']);", {
        provider: ids[0],
    }),
    claimPlayerParticipation: ids => rpc(role, "select coalesce(public.rankedin_history_claim_player_participation(array[:'provider']),'null');", {
        provider: ids[0],
    }),
    finish: (task, page) => rpc(role, [
        'select to_jsonb(public.rankedin_history_finish(',
        "  :'key',:'lease',:'state',:seconds,:'cursor',nullif(:'issue',''),:'records',:'jobs'));",
    ].join('\n'), { key: task.key, lease: task.lease_id, state: page.state, seconds: page.nextSeconds,
        cursor: page.cursor, issue: page.issue ?? '', records: page.records, jobs: page.jobs }),
};
const targets = pilotTargets(rankedinId);
const scope = { playerParticipationOnly: true };
const preview = await previewArchive(worker, targets, { ...scope, source: { get: () => assert.fail('Dry run contacted provider') } });
assert.deepEqual(preview.selection, { reviewed: 1, pending: 1, running: 0 });
assert.deepEqual(unrelated(), prior);
const source = {
    async get(route, query) {
        if (route === 'player/playerprofileinfoasync') {
            assert.equal(query.rankedinId, rankedinId);
            return { Id: providerPlayerId, Header: { PlayerId: providerPlayerId, RankedinId: rankedinId } };
        }
        assert.equal(route, 'player/ParticipatedEventsAsync');
        assert.equal(query.playerId, providerPlayerId);
        assert.equal(query.skip, 0);
        return { TotalCount: 3, HasMore: false, Payload: [
            { Id: 551, Type: 4, Name: 'Verified Past Open', StartDate: '2025-01-01', State: 4,
                Link: '/en/tournament/551/fixture', PlayerEmail: 'private-fixture@example.invalid' },
            { Id: 551, Type: 3, Name: 'Verified External League', StartDate: '2025-01-01', State: 4,
                Link: '/en/teamleague/551/fixture?pool=71' },
            { Id: 552, Type: 4, Name: 'Private Calendar event', StartDate: '2025-01-01', State: 4 },
        ] };
    },
};
const captured = await syncArchive(worker, { targets, ...scope, source });
assert.equal(captured.verified_player_participations, 1);
assert.equal(captured.pages, 2);
assert.deepEqual(captured.selection, { reviewed: 1, pending: 0, running: 0 });
const publicReceipt = getPublic();
assert.equal(publicReceipt.coverage, 'complete-provider-feed');
assert.equal(publicReceipt.playerId, playerId);
assert.equal(publicReceipt.providerPlayerId, providerPlayerId);
assert.deepEqual(publicReceipt.events, [
    { poolId: '71', providerId: '551', kind: 'teamleague', name: 'Verified External League', startDate: '2025-01-01', endDate: null },
    { calendarId: '187', providerId: '551', kind: 'tournament', name: 'Verified Past Open', startDate: '2025-01-01', endDate: null },
]);
assert(!JSON.stringify(publicReceipt).includes('private-fixture'));
const fromCalendar = await readArchivedPlayerParticipation({
    async rpc(name, args) {
        assert.equal(name, 'get_public_player_rankedin_participation');
        return { data: rpc('anon', [
            "select public.get_public_player_rankedin_participation(:'p_player_id',:'p_rankedin_id',",
            '  :p_offset,:p_limit);',
        ].join('\n'), args) };
    },
}, playerId, rankedinId);
assert.deepEqual(fromCalendar.events, publicReceipt.events);
const complete = await refresh();
assert.equal(complete.capture.captureStatus, 'complete');
assert.equal(complete.coverage.total, 2);
const receiptBeforeRetry = recordSnapshot();
assert.deepEqual(unrelated(), prior);

assert.equal(await queue(complete.capture), 'queued');
const failedRefresh = await syncArchive(worker, { targets, ...scope, source: { get: async () => ({ Payload: [], HasMore: false }) } });
assert.equal(failedRefresh.verified_player_participations, 0);
assert.equal(failedRefresh.issues.player_participation_total_missing, 1);
assert.equal((await refresh()).coverage.total, 2);
assert.deepEqual(getPublic(), publicReceipt);
assert.deepEqual(recordSnapshot(), receiptBeforeRetry);
assert.deepEqual(unrelated(), prior);
console.log('Admin Past Events review, scoped capture, signed-out readback and prior archive preservation passed.');
