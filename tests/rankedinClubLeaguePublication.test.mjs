import assert from 'node:assert/strict';
import test from 'node:test';
import { job, SourceIssue } from '../scripts/lib/rankedin-history-source.mjs';
import { fetchArchivePage, pilotTargets, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';

const leagueId = '4322';
const eventKey = 'clubleague:' + leagueId;
const target = () => pilotTargets('club-league-publication:' + leagueId)[0];

function person(id) {
    const providerId = 'R' + String(id).padStart(9, '0');
    return { Name: `Athlete ${id}`, RankedinId: providerId, PlayerUrl: '/en/player/' + providerId,
        Email: 'private@example.invalid' };
}

function score(home, away) {
    return { FirstParticipantScore: home, SecondParticipantScore: away };
}

function cell(id, options, reverse) {
    const { played = true, detailed = true, scheduled = false } = options;
    const orient = (home, away) => reverse ? score(away, home) : score(home, away);
    return { MatchCell: {
        MatchId: id, ChallengeId: id + 500, IsPublished: true, ShowResult: played,
        AwaitingResultConfirmation: false, ShowDate: scheduled, AwaitingAcceptDate: false,
        Date: scheduled ? '12/08/2025 18:30' : '13/08/2025 17:00', Court: scheduled ? 'Main Court' : 'Private Court',
        MatchResults: played ? {
            IsPlayed: true, HasScore: true, HasCancellation: false, IsFirstParticipantWinner: !reverse,
            Score: { ...orient('2', '0'), ...(detailed && { DetailedScoring: [orient(6, 4), orient(6, 2)] }) },
        } : {
            IsPlayed: false, HasScore: false, HasCancellation: false,
        },
    } };
}

function pool(id, entries, firstFixture, fixtureOptions, firstEntry) {
    const anchor = Players => ({ ParticipantCell: { Players } });
    const grid = [[{ PoolNameCell: {} }, ...entries.map(anchor), { ResultCell: {} }],
        ...entries.map(entry => [anchor(entry), ...entries.map(() => ({})), { ResultCell: {} }])];
    let fixture = 0;
    for (let row = 0; row < entries.length; row++) {
        for (let col = row + 1; col < entries.length; col++) {
            const number = firstFixture + fixture;
            const options = fixtureOptions[fixture++];
            grid[row + 1][col + 1] = cell(number, options, false);
            grid[col + 1][row + 1] = cell(number, options, true);
        }
    }
    return {
        PoolId: id, Name: `Pool ${id}`, ClubLeagueId: +leagueId, TournamentId: 0, Pool: grid,
        Standings: entries.map(([one, two], index) => ({
            ParticipantId: firstEntry + index, Standing: index + 1, Wins: 0, Draws: 0, Losses: 0,
            DoublesPlayer1Model: { Name: one.Name, PlayerUrl: one.PlayerUrl },
            DoublesPlayer2Model: { Name: two.Name, PlayerUrl: two.PlayerUrl },
        })),
    };
}

function fixture() {
    const entrants = Array.from({ length: 5 }, (_, index) => [person(index * 2 + 1), person(index * 2 + 2)]);
    return {
        info: { EventState: 4, CanAccess: false, StartDate: '2025-05-01', EndDate: '2025-08-31', PlayersCount: 10, Rankings: [] },
        roster: { IsDoubles: true, Participants: entrants.map(([FirstPlayer, SecondPlayer]) => ({ Participant: { FirstPlayer, SecondPlayer } })) },
        pools: [pool(10, entrants.slice(0, 3), 100, [{ scheduled: true }, { detailed: false }, { played: false }], 20),
            pool(11, entrants.slice(3), 103, [{ scheduled: true }], 23)],
        standings: { ClubLeagueId: +leagueId, Rankings: [],
            Results: [...entrants.map(Players => ({ Players, IsCurrentRoundParticipant: true, Points: 100 })),
                { IsCurrentRoundParticipant: false, Players: [person(100), person(101)], Points: 44 }] },
    };
}

function fromFixture(input, secondRead = input) {
    let reads = 0;
    const skips = [];
    return {
        skips,
        get reads() { return reads; },
        async get(route, query) {
            if (route === 'ClubLeague/GetClubleagueInfoAsync') reads++;
            const api = reads === 1 ? input : secondRead;
            switch (route) {
                case 'ClubLeague/GetClubleagueInfoAsync':
                    assert.deepEqual(query, { id: leagueId, language: 'en' });
                    return api.info;
                case 'clubleague/GetClubleaguePlayersAsync':
                    assert.deepEqual(query, { id: leagueId, language: 'en' });
                    return api.roster;
                case 'clubleague/GetClubLeaguePoolsPagedAsync':
                    assert.deepEqual(query, { clubleagueid: leagueId, language: 'en', skip: query.skip, take: 5 });
                    skips.push(query.skip);
                    return api.pages?.[query.skip] ?? api.pools.slice(query.skip, query.skip + 5);
                case 'clubleague/GetClubLeagueRankingWithPlayersAsync':
                    assert.deepEqual(query, { ClubLeagueId: leagueId, RankingId: 0 });
                    return api.standings;
                default:
                    assert.fail('Unexpected source route ' + route);
            }
        },
    };
}

test('finished Club League capture verifies the full round twice and saves one canonical publication', async () => {
    const input = fixture();
    // Different visibility or confirmation in either mirror disqualifies the booking.
    input.pools[1].Pool[2][1].MatchCell.AwaitingAcceptDate = true;
    const source = fromFixture(input);
    const result = await fetchArchivePage(target(), source);
    assert.equal(source.reads, 2);
    assert.deepEqual(source.skips, [0, 2, 0, 2]);
    assert.equal(result.state, 'done');
    assert.deepEqual(result.jobs, []);
    assert.equal(result.records.length, 1);
    const { event_key, key, kind, data } = result.records[0];
    assert.deepEqual({ event_key, key, kind }, { event_key: eventKey, key: 'published-club-league:' + leagueId, kind: 'event' });
    const { pools, ...header } = data.publication;
    assert.deepEqual(header, { version: 1, leagueId, coverage: 'complete-published-round', title: 'Club League 4322',
        startsOn: '2025-05-01', endsOn: '2025-08-31', pointsStatus: 'not_linked' });
    assert.deepEqual(pools.map(group => [group.id, group.entries.length, group.standings.length]), [['10', 3, 3], ['11', 2, 2]]);
    assert.deepEqual(pools[0].entries[0], { id: '20', name: 'Athlete 1 / Athlete 2',
        players: [{ name: 'Athlete 1', providerId: 'R000000001' }, { name: 'Athlete 2', providerId: 'R000000002' }] });
    assert.deepEqual(pools[0].standings[0], { entryId: '20', position: 1, wins: 0, draws: 0, losses: 0 });
    assert.deepEqual(pools.flatMap(group => group.fixtures), [
        { id: '100', homeId: '20', awayId: '21', status: 'played', sets: [{ home: 6, away: 4 }, { home: 6, away: 2 }],
            dateLabel: '2025-08-12T18:30', court: 'Main Court' },
        { id: '101', homeId: '20', awayId: '22', status: 'played', scoreSummary: { home: 2, away: 0 } },
        { id: '102', homeId: '21', awayId: '22', status: 'unplayed' },
        { id: '103', homeId: '23', awayId: '24', status: 'played', sets: [{ home: 6, away: 4 }, { home: 6, away: 2 }] },
    ]);
    assert.doesNotMatch(JSON.stringify(data), /private@example|Private Court|"Points"|PlayerUrl|Athlete 100/);
});

test('linked rankings are unverified and only an echoed exact public event title is accepted', async () => {
    const input = fixture();
    Object.assign(input.info, { ClubLeagueId: +leagueId, Name: 'Verified public title', Rankings: [{ Id: 42 }] });
    const result = await fetchArchivePage(target(), fromFixture(input));
    assert.equal(result.records[0].data.publication.pointsStatus, 'unverified');
    assert.equal(result.records[0].data.publication.title, 'Verified public title');
    delete input.info.ClubLeagueId;
    const alternate = await fetchArchivePage(target(), fromFixture(input));
    assert.equal(alternate.records[0].data.publication.title, 'Club League 4322');
});

test('missing or unconfirmed date evidence removes date and court from the archived fixture', async () => {
    for (const date of ['31/02/2025 18:30', '2025-08-12T25:01', 'date pending']) {
        const input = fixture();
        input.pools[0].Pool[1][2].MatchCell.Date = date;
        input.pools[0].Pool[2][1].MatchCell.Date = date;
        const result = await fetchArchivePage(target(), fromFixture(input));
        assert.equal(result.state, 'done');
        const [match] = result.records[0].data.publication.pools[0].fixtures;
        assert.equal(match.dateLabel, undefined);
        assert.equal(match.court, undefined);
    }
});

test('strict exact publication target stays independent from generic legacy jobs', async () => {
    assert.deepEqual(target(), { key: 'clubleague:publication:4322', kind: 'clubleague',
        args: { event_id: '4322', event_key: 'clubleague:4322', publication: true } });
    for (const invalid of ['0', '004322', '4322:10', '4322:', '9223372036854775808', '-4322']) {
        assert.throws(() => pilotTargets('club-league-publication:' + invalid));
    }
    const oldJob = pilotTargets('clubleague:4322')[0];
    const generic = await fetchArchivePage(oldJob, {});
    assert.equal(generic.records[0].key, eventKey);
    assert.deepEqual(generic.jobs.map(next => next.args.feed), ['roster', 'pools', 'standings']);
    const wrongScope = { ...target(), key: 'clubleague:publication:4323' };
    const wrongKey = await fetchArchivePage(wrongScope, {
        get() { assert.fail('Mismatched task should never fetch'); },
    });
    assert.equal(wrongKey.issue, 'club_league_publication_scope');
    assert.deepEqual(wrongKey.records, []);
});

test('an incomplete, foreign, duplicated or private feed never yields a partial record', async t => {
    const cases = [
        ['active event with historic date', 'unavailable', input => { input.info.EventState = 3; }],
        ['wrong event echo', 'scope', input => { input.info.ClubLeagueId = 999; }],
        ['impossible final date', 'incomplete_info', input => { input.info.EndDate = '2025-02-29'; }],
        ['incomplete roster', 'incomplete_roster', input => { input.roster.Participants.pop(); }],
        ['malformed roster entry', 'unverified_identity', input => { input.roster.Participants[0] = null; }],
        ['contradictory provider identity', 'unverified_identity', input => {
            input.roster.Participants[0].Participant.FirstPlayer.RankedinId = 'R000009999';
        }],
        ['foreign pool', 'incomplete_pools', input => { input.pools[0].ClubLeagueId = 999; }],
        ['malformed pool scope', 'incomplete_pools', input => { input.pools[0].ClubLeagueId = [4322]; }],
        ['missing pool page', 'incomplete_pools', input => { input.pools.pop(); }],
        ['replayed page', 'incomplete_pools', input => { input.pages = { 2: input.pools }; }],
        ['missing mirror', 'incomplete_pools', input => { delete input.pools[0].Pool[1][2].MatchCell; }],
        ['unpublished mirror', 'incomplete_fixtures', input => { input.pools[0].Pool[1][2].MatchCell.IsPublished = false; }],
        ['foreign mirror fixture ID', 'incomplete_fixtures', input => { input.pools[0].Pool[1][2].MatchCell.MatchId = 999; }],
        ['same entrant ID in two pools', 'incomplete_pools', input => { input.pools[1].Standings[0].ParticipantId = 20; }],
        ['played score remains private', 'unverified_score', input => { input.pools[0].Pool[1][2].MatchCell.ShowResult = false; }],
        ['result still awaiting confirmation', 'unverified_score', input => { input.pools[0].Pool[1][2].MatchCell.AwaitingResultConfirmation = true; }],
        ['mismatched mirror sets', 'unverified_score', input => {
            input.pools[0].Pool[1][2].MatchCell.MatchResults.Score.DetailedScoring[0] = score(6, 1);
        }],
        ['purportedly unplayed result includes score evidence', 'unverified_score', input => {
            input.pools[0].Pool[2][3].MatchCell.MatchResults.HasScore = true;
        }],
        ['missing standings', 'incomplete_standings', input => { input.standings.Results.shift(); }],
        ['foreign standings', 'incomplete_standings', input => { input.standings.ClubLeagueId = 999; }],
    ];
    for (const [name, issue, alter] of cases) await t.test(name, async () => {
        const input = fixture();
        alter(input);
        const result = await fetchArchivePage(target(), fromFixture(input));
        assert.equal(result.state, 'gap');
        assert.equal(result.issue, 'club_league_publication_' + issue);
        assert.deepEqual(result.records, []);
    });
});

test('a race fails atomically through the existing publication lease and finish cycle', async () => {
    const input = fixture();
    const later = fixture();
    later.pools[0].Standings[0].Wins = 1;
    const source = fromFixture(input, later);
    const raw = target();
    const existing = { event_key: eventKey, kind: 'event', key: 'published-club-league:' + leagueId,
        data: { publication: 'first verified receipt' } };
    let latest = existing;
    let receipt;
    const report = await syncArchive({
        seed: async (discovery, seeded) => {
            assert.equal(discovery, false);
            assert.deepEqual(seeded, [raw]);
        },
        claim: () => assert.fail('Dedicated jobs use the exact publication lease'),
        claimPublications: async keys => {
            assert.deepEqual(keys, [raw.key]);
            return raw;
        },
        finish: async (_, result) => {
            receipt = result;
            if (result.records.length) latest = result.records[0];
            return true;
        },
        status: async () => ({}),
    }, { targets: [raw], source, maxPages: 1 });
    assert.equal(receipt.state, 'gap');
    assert.equal(report.issues.club_league_publication_changed_during_capture, 1);
    assert.equal(latest, existing);
    const offline = { get() { throw new SourceIssue('rate_limited', { retryAfter: 120 }); } };
    await assert.rejects(() => fetchArchivePage(raw, offline), { code: 'rate_limited' });
});

test('generic Club League match refresh explicitly clears old unreleased dates and courts', async () => {
    const input = fixture();
    const legacy = job('clubleague', leagueId + ':pools', { event_id: leagueId, event_key: eventKey, feed: 'pools' });
    const result = await fetchArchivePage(legacy, { get: async () => input.pools });
    const released = result.records.find(row => row.key === 'challenge:600').data;
    const hidden = result.records.find(row => row.key === 'challenge:601').data;
    assert.deepEqual([released.date, released.court], ['2025-08-12T18:30', 'Main Court']);
    assert.deepEqual([hidden.date, hidden.court], ['', '']);
});
